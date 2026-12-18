import {maxOrderFiles} from '../../packages/printing/limits';
import {issueReference,serveReference} from './document-protocol';
import {mkdirSync} from 'node:fs';
import {installedPrinters,queryCapabilities,openPrinterDialog,windowsBridge} from '../../packages/printing/windows';
import {canPrintWithoutCapabilities,isFileOutputPrinter,isPdfPrinter,isVirtualPrinter,submissionDuplex,validateSubmissionPrinter} from '../../packages/printing/capabilities';
import {normalizedSettings,type ManualFeedProfile} from '../../packages/printing/settings';
import {driverDuplex,duplexEdge,isManualDuplex} from '../../packages/printing/duplex';
import {orientedPaper} from '../../packages/printing/plan';
import {paperDimensions} from '../../packages/printing/paper';
import {paperSizes} from '../../packages/printing/calculation';
import {app,nativeTheme,BrowserWindow,clipboard,dialog,ipcMain,safeStorage,session,protocol,net,shell} from 'electron';
import {startAppUpdates} from './app-updates';
import {openLicensePurchase,performSupportAction} from '../../packages/shared/support';
import {fork,type ChildProcess} from 'node:child_process';
import {basename,extname,join,isAbsolute} from 'node:path';
import {copyFile,mkdir,mkdtemp,open,readFile,rename,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {schemas,type Operation,type Input,type Job,type Payment} from '../../packages/shared/contracts';
import {openOfflineLicense} from './offline-license';
import {cleanStudioScan,convertStudioWord,recognizeStudioScan,secureStudioPdf,writeStudioExport} from './studio-local';
import {WEBSITE_LICENSE_LIMIT as LIMIT} from '../../packages/licensing/website-license';
let main:BrowserWindow;
let startupSplash:BrowserWindow|undefined;
let child:ChildProcess|undefined;
let licensing:ReturnType<typeof openOfflineLicense>;
let licenseMonitor:NodeJS.Timeout;
let suspendingEngine=false;
let engineRetryAfter=0;
let root:string;
let lastStudioOutput:string|undefined;
let stopping=false;
let sequence=0;
const awaiting=new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timeout:NodeJS.Timeout}>();
const printViews=new Map<number,{data:unknown;waitForData?:Promise<void>;ready:(error:string)=>void}>();
const index='bloom://workspace/index.html';
const startupUrl='bloom://workspace/startup.html';
protocol.registerSchemesAsPrivileged([{scheme:'bloom',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
async function fileReference(input:Input<'fileReference'>){
  const file=await engine<{name:string}>('documentReference',input);
  return issueReference(join(root,'documents'),file.name);
}
const vault=()=>join(root,'credentials.dpapi');
function engine<T=unknown>(operation:string,input:unknown):Promise<T>{
  return new Promise((resolve,reject)=>{
    if(operation!=='printFinish')requireLicense();
    const worker=child;
    if(!worker?.connected||suspendingEngine){reject(new Error('The background engine is restarting.'));return}
    const id=++sequence;
    const timeout=setTimeout(()=>{awaiting.delete(id);reject(new Error('The engine took too long. Check the current status before retrying.'))},operation==='retryMedia'||operation==='webSync'?60*60_000:operation==='convertDocument'||operation==='importLocal'?12*60_000:120000);
    awaiting.set(id,{resolve:value=>resolve(value as T),reject,timeout});
    worker.send({id,operation,input},error=>{if(error){clearTimeout(timeout);awaiting.delete(id);reject(new Error('The engine is unavailable.'))}});
  });
}
function startEngine(){
  if(stopping||child||performance.now()<engineRetryAfter||!licensing.status().allowed)return;
  const processChild=fork(join(__dirname,'engine.cjs'),[root,process.env.BLOOMCONNECT_SMOKE_DIR?join(root,'Desktop'):app.getPath('desktop')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},serialization:'advanced',stdio:['ignore','ignore','ignore','ipc']});child=processChild;
  processChild.on('message',(msg:{id:number;type?:string;error?:string;result?:unknown})=>{
    if(msg.type==='changed'){if(main&&!main.isDestroyed())main.webContents.send('bloom:changed');return}
    const pending=awaiting.get(msg.id);if(!pending)return;
    clearTimeout(pending.timeout);awaiting.delete(msg.id);
    if(msg.error)pending.reject(new Error(msg.error));else pending.resolve(msg.result);
  });
  const stopped=()=>{child=undefined;for(const pending of awaiting.values()){clearTimeout(pending.timeout);pending.reject(new Error('The engine restarted. Check current status before retrying.'))}awaiting.clear();
    const paused=suspendingEngine;
    suspendingEngine=false;
    if(stopping)return;
    if(paused)syncLicensedEngine();
    else{
      engineRetryAfter=performance.now()+2500;
      setTimeout(syncLicensedEngine,2500).unref();
    }
  };
  processChild.once('exit',stopped);
  processChild.on('error',()=>{if(!processChild.pid&&child===processChild)stopped()});
  void restore();
}
function syncLicensedEngine(){
  const status=licensing.status();
  if(status.allowed)startEngine();
  else if(child?.connected&&!suspendingEngine){
    const worker=child;
    suspendingEngine=true;
    worker.send({operation:'suspendForLicense'},error=>{if(error&&worker.connected)worker.disconnect()});
  }
  return status;
}
function requireLicense(){
  if(!syncLicensedEngine().allowed)throw new Error('A valid BloomConnect license is required.');
}
async function restore(){
  try{if(safeStorage.isEncryptionAvailable()){const input=JSON.parse(safeStorage.decryptString(await readFile(vault())));await engine('restoreConnection',input)}}catch{ /* Missing or unavailable credentials require operator setup. */ }
}
const windowOptions={icon:join(__dirname,'ui','bloomconnect-logo.png'),webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}};
const printWindowOptions={...windowOptions,show:false,paintWhenInitiallyHidden:true,webPreferences:{...windowOptions.webPreferences,backgroundThrottling:false}};
function lock(win:BrowserWindow){win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',event=>event.preventDefault())}
function startWorkspaceWindow(window:BrowserWindow,visible:boolean,verify:boolean){
  if(!visible&&!verify)return;
  const splash=new BrowserWindow({
    width:410,height:214,show:false,center:true,frame:false,resizable:false,skipTaskbar:true,
    backgroundColor:'#0a1028',title:'Starting BloomConnect',
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}
  });
  startupSplash=splash;lock(splash);
  let stage={value:28,label:'Starting print engine'},shownAt=0,finished=false;
  async function update(value:number,label:string){
    if(splash.isDestroyed())return false;
    return splash.webContents.executeJavaScript(`(() => {
      const bar=document.getElementById('progress');
      if(!bar)return false;
      bar.value=${value};
      document.getElementById('percent').textContent=${JSON.stringify(value+'%')};
      document.getElementById('stage').textContent=${JSON.stringify(label)};
      if(bar.value===100)document.body.dataset.complete='true';
      return bar.value===${value};
    })()`).catch(()=>false) as Promise<boolean>;
  }
  const splashReady=splash.loadURL(startupUrl).then(async()=>{
    if(splash.isDestroyed())return false;
    if(visible){splash.show();shownAt=Date.now()}
    if(verify&&!await splash.webContents.executeJavaScript(`(() => {
      const bar=document.getElementById('progress');
      return document.querySelector('.brand img')?.naturalWidth>0
        && document.body.getBoundingClientRect().height===innerHeight
        && getComputedStyle(bar).backgroundColor==='rgb(44, 59, 100)';
    })()`))return false;
    return update(stage.value,stage.label);
  }).catch(()=>false);
  let resolveDone:(value:{loaded:boolean;completed:boolean;reason:string;mainWasHidden:boolean})=>void;
  const done=new Promise<{loaded:boolean;completed:boolean;reason:string;mainWasHidden:boolean}>(resolve=>{resolveDone=resolve});
  const finish=async(reason:'ready'|'fallback')=>{
    if(finished)return;
    finished=true;clearTimeout(fallback);
    const mainWasHidden=!window.isDestroyed()&&!window.isVisible();
    const loaded=await splashReady;
    const completed=loaded&&await update(100,'Opening workspace');
    if(shownAt)await new Promise(resolve=>setTimeout(resolve,Math.max(230,540-(Date.now()-shownAt))));
    if(!window.isDestroyed()&&visible)window.show();
    if(!splash.isDestroyed())splash.destroy();
    if(startupSplash===splash)startupSplash=undefined;
    resolveDone({loaded,completed,reason,mainWasHidden});
  };
  const fallback=setTimeout(()=>void finish('fallback'),12000);
  window.webContents.once('dom-ready',()=>{
    stage={value:68,label:'Loading workspace data'};
    void splashReady.then(loaded=>{if(loaded&&!finished)void update(stage.value,stage.label)});
  });
  window.once('closed',()=>{
    clearTimeout(fallback);
    if(!splash.isDestroyed())splash.destroy();
    if(startupSplash===splash)startupSplash=undefined;
  });
  return {finish,done};
}
function trusted(event:Electron.IpcMainInvokeEvent){return main&&!main.isDestroyed()&&event.sender.id===main.webContents.id&&event.senderFrame?.url===index}
const escape=(value:unknown)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]??c));
async function saveCustomerPdf(filename:string,document:string){
 const selection=await dialog.showSaveDialog(main,{defaultPath:filename,filters:[{name:'PDF',extensions:['pdf']}]});
 if(!selection.filePath)return false;
 const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});lock(win);
 try{
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<meta charset="utf-8">'+document));
  await writeFile(selection.filePath,await win.webContents.printToPDF({pageSize:'A5'}));
  return true;
 }finally{win.destroy()}
}
async function selectedPrintFiles(input:Input<'savePrintPdf'>){
 const available=await engine<{id:string;name:string}[]>('printable',{id:input.id});
 if(!input.fileSelection)return available;
 if(new Set(input.fileSelection).size!==input.fileSelection.length||input.fileSelection.some(id=>!available.some(file=>file.id===id)))throw new Error('Print selection must contain unique files from this order.');
 return input.fileSelection.map(id=>available.find(file=>file.id===id)!);
}
function startPrintWindow(){
  const win=new BrowserWindow(printWindowOptions);
  lock(win);
  const viewId=win.webContents.id;
  let allowData!:()=>void;
  const waitForData=new Promise<void>(resolve=>{allowData=resolve});
  const view={data:undefined as unknown,waitForData,ready:(_error:string)=>{}};
  printViews.set(viewId,view);
  const loaded=win.loadURL(index+'?print=1');
  // Printer validation can fail before the caller awaits the navigation.
  void loaded.catch(()=>{});
  return {
    win,
    loaded,
    async prepare(data:unknown){
      if(win.isDestroyed())throw new Error('Print view closed.');
      let timer:ReturnType<typeof setTimeout>|undefined;
      let onClosed!:()=>void;
      const rendered=new Promise<void>((resolve,reject)=>{
        timer=setTimeout(()=>reject(new Error('Print preparation timed out.')),90000);
        view.ready=error=>{if(error)reject(new Error(error));else resolve()};
        onClosed=()=>reject(new Error('Print view closed.'));
        win.once('closed',onClosed);
      });
      const continuing=view.data!==undefined;
      view.data=data;
      allowData();
      try{
        await Promise.all([continuing?win.webContents.executeJavaScript('window.__prepareNextPrintBatch()'):loaded,rendered]);
      }finally{clearTimeout(timer);win.removeListener('closed',onClosed)}
    },
    close(){
      printViews.delete(viewId);
      if(!win.isDestroyed())win.destroy();
      allowData();
    }
  };
}
let idlePrintView:{window:ReturnType<typeof startPrintWindow>;expiry:NodeJS.Timeout}|undefined;
function warmPrintView(){
  if(idlePrintView||activePrintOperations)return;
  const window=startPrintWindow();
  const discard=()=>{
    if(idlePrintView?.window!==window)return;
    clearTimeout(idlePrintView.expiry);
    idlePrintView=undefined;
    main.removeListener('closed',discard);
    window.close();
  };
  idlePrintView={window,expiry:setTimeout(discard,60_000)};
  main.once('closed',discard);
  window.win.once('closed',()=>main.removeListener('closed',discard));
  void window.loaded.catch(discard);
}
function takePrintWindow(){
  if(!idlePrintView)return startPrintWindow();
  const {window,expiry}=idlePrintView;
  idlePrintView=undefined;
  clearTimeout(expiry);
  if(!window.win.isDestroyed())return window;
  window.close();
  return startPrintWindow();
}
let activePrintOperations=0;
async function printOrder(input:Input<'print'>,test=false){
  if(isPdfPrinter(input.printer))throw new Error('Use Save as PDF for the Microsoft Print to PDF device.');
  activePrintOperations++;
  let firstWindow:ReturnType<typeof startPrintWindow>|undefined;
  try{
    firstWindow=takePrintWindow();
    return await submitPrintOrder(input,firstWindow,test);
  }finally{
    firstWindow?.close();
    activePrintOperations--;
  }
}
async function submitPrintOrder(input:Input<'print'>,firstWindow:ReturnType<typeof startPrintWindow>,test=false){
  const verified=normalizedSettings(input);
  const [capabilities,files]=await Promise.all([
    queryCapabilities(join(__dirname,'windows.ps1'),input.printer,verified,true).catch(error=>{
      if(!canPrintWithoutCapabilities(verified))throw error;
      return undefined;
    }),
    test?[]:selectedPrintFiles(input)
  ]);
  // The Windows capability query already verifies the selected printer.
  if(capabilities?.name!==input.printer){
    const printers=await installedPrinters(()=>main.webContents.getPrintersAsync());
    if(!printers.some(printer=>printer.name===input.printer))throw new Error('Select an available Windows printer.');
  }
  if(isPdfPrinter(input.printer,capabilities?.driver))throw new Error('Use Save as PDF for the Microsoft Print to PDF device.');
  const fileOutput=isFileOutputPrinter(capabilities?.port??'');
  if(fileOutput)throw new Error('This device saves files. Select a paper printer in Windows.');
  const virtual=isVirtualPrinter(input.printer)||isVirtualPrinter(capabilities?.driver??'')||fileOutput;
  if(test&&virtual)throw new Error('Select a physical printer to test double-sided output.');
  const outputMode=submissionDuplex(verified.duplex,virtual,capabilities?.duplex??false);
  const manual=isManualDuplex(outputMode);
  if(capabilities)validateSubmissionPrinter(verified,capabilities,virtual);
  if(capabilities&&Object.keys(verified.photoItems).length){
    const margins=verified.margins??{left:verified.marginMm,right:verified.marginMm,top:verified.marginMm,bottom:verified.marginMm};
    for(const edge of ['left','right','top','bottom'] as const)if(Math.max(margins[edge],verified.printable?.[edge]??0)+.1<capabilities.printable[edge])throw new Error('Photo layout exceeds this printer printable area. Refresh the printer selection and review the new layout before printing.');
  }
  // Each imposed booklet spread is a complete printer page. Bypass browser pagination.
  const native=verified.tray!==undefined||!!verified.driverDpi||(!virtual&&verified.booklet);
  if(!test&&!files.length)throw new Error('This order has no files.');
  if(input.booklet&&(input.nup!==2||input.duplex==='simplex'||!input.landscape))throw new Error('Booklets require landscape paper, two pages per side and duplex.');
  const [sheetWidth,sheetHeight]=orientedPaper(verified);
  let sheetLandscape=sheetWidth===sheetHeight?input.landscape:sheetWidth>sheetHeight;
  let edge=duplexEdge(input.duplex,sheetLandscape);
  const profile=manual&&verified.orientation!=='auto'
    ?await engine<ManualFeedProfile|null>('manualFeedProfile',{printer:input.printer,landscape:sheetLandscape,edge})
    :null;
  const first=input.manualFirstSide??profile?.first??'front',second=first==='front'?'back':'front';
  // A collated document can be rendered once and repeated by Windows as complete copies.
  const spoolCopies=!test&&!virtual&&!manual&&verified.collate&&verified.sideSelection==='all'&&
    files.length===1&&!verified.photoBatch&&!Object.keys(verified.photoItems).length
    ?verified.fileCopies[files[0].id]??verified.copies:1;
  const driverCopyLimit=Math.max(1,Math.floor(capabilities?.maximumCopies??1));
  const copyRuns=Array.from({length:Math.ceil(spoolCopies/driverCopyLimit)},(_,index)=>Math.min(driverCopyLimit,spoolCopies-index*driverCopyLimit));
  const entry=test?'':await engine<string>('printStart',{...input,manualFeedApplied:profile??undefined});
  let attempted=false;
  let cancelled=false;
  let verifiedFeed:ManualFeedProfile|undefined;
  const canBatch=!test&&!virtual&&!manual&&!verified.photoBatch&&!Object.keys(verified.photoItems).length;
  const fastStart=canBatch&&input.fastStart&&files.length===1&&!verified.booklet&&!verified.poster?.enabled&&
    (verified.fileCopies[files[0].id]??verified.copies)===1;
  async function submitBatch(printWindow:ReturnType<typeof startPrintWindow>,pass:Input<'print'>,reverse:boolean,rotate:boolean,batchOffset?:number){
    const renderInput=spoolCopies>1?{...pass,copies:1,fileCopies:{}}:pass;
    const {win}=printWindow;
    try{
      await printWindow.prepare({input:renderInput,files,testDuplex:test,batchOffset,driverCopies:spoolCopies,fastStart});
    }catch(error){
      if(attempted||files.length<2)throw error;
      throw new Error('Print group preparation failed: '+(error instanceof Error?error.message:String(error)));
    }
    if(reverse||rotate)await win.webContents.executeJavaScript(`{
      const sheets=[...document.querySelectorAll('.sheet')];
      if(${reverse})sheets[0].parentElement.append(...sheets.reverse());
      if(${rotate})for(const sheet of sheets)sheet.querySelector('canvas').style.transform='rotate(180deg)';
    }`);
    const [width,height]=paperDimensions(input.paper,input.customPaper);
    const pageSize={width:Math.round(width*1000),height:Math.round(height*1000)};
    const manifest=await win.webContents.executeJavaScript('window.__printManifest') as PrintManifest;
    if(!await confirmPrintResolution(manifest)){
      cancelled=true;
      throw new Error('Print cancelled. Select a smaller page range to keep the chosen resolution.');
    }
    const landscape=manifest.widthMm===manifest.heightMm?input.landscape:manifest.widthMm>manifest.heightMm;
    sheetLandscape=landscape;
    edge=duplexEdge(pass.duplex,sheetLandscape);
    const colour=manifest.hasColour;
    if(colour&&capabilities&&!capabilities.colour)throw new Error('The selected printer does not advertise colour printing.');
    const duplexMode=driverDuplex(outputMode,sheetLandscape);
    const runs=manifest.softwareCopies?[1]:copyRuns;
    if(native){
      const folder=await mkdtemp(join(tmpdir(),'bloom-native-print-'));
      try{
        const pages:string[]=[];
        for(let index=0;index<manifest.sides;index++){
          const png=await win.webContents.executeJavaScript(`(() => {
            const source=document.querySelectorAll('.sheet canvas')[${index}];
            if(!${rotate})return source.toDataURL('image/png');
            const output=document.createElement('canvas');output.width=source.width;output.height=source.height;
            const ctx=output.getContext('2d');ctx.translate(output.width,output.height);ctx.rotate(Math.PI);ctx.drawImage(source,0,0);
            return output.toDataURL('image/png');
          })()`) as string;
          const path=join(folder,index+'.png');
          await writeFile(path,Buffer.from(png.slice('data:image/png;base64,'.length),'base64'));
          pages.push(path);
        }
        for(const copies of runs){
          requireLicense();
          attempted=true;
          const result=await windowsBridge(join(__dirname,'windows.ps1'),'submit',{printer:input.printer,widthMm:width,heightMm:height,landscape,colour,duplex:duplexMode,tray:verified.tray,dpi:verified.driverDpi,title:input.id,pages,copies,bookletSheet:verified.booklet?{widthMm:manifest.widthMm,heightMm:manifest.heightMm}:undefined});
          if(!result?.submitted||result.pages!==pages.length)throw new Error('Windows did not confirm all prepared sides.');
        }
      }finally{await rm(folder,{recursive:true,force:true})}
      return manifest.nextBatchOffset;
    }
    for(const copies of runs){
      requireLicense();
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Windows did not confirm submission in time. Check the Windows print queue and printer output before retrying.')),60_000);
        try{
          attempted=true;
          win.webContents.print({silent:true,deviceName:input.printer,landscape,color:colour,copies,collate:copies>1,duplexMode,pageSize,margins:{marginType:'none'},printBackground:true},(success,reason)=>{
            clearTimeout(timer);
            if(success)resolve();
            else reject(new Error(reason||'Windows did not confirm submission.'));
          });
        }catch(error){clearTimeout(timer);reject(error)}
      });
    }
    return manifest.nextBatchOffset;
  }
  async function submitPass(printWindow:ReturnType<typeof startPrintWindow>,pass:Input<'print'>,reverse=false,rotate=false){
    try{
      let offset=await submitBatch(printWindow,pass,reverse,rotate,canBatch?0:undefined);
      while(offset!==undefined)offset=await submitBatch(printWindow,pass,reverse,rotate,offset);
    }finally{printWindow.close()}
  }
  try{
    await submitPass(firstWindow,manual?{...input,sideSelection:first}:input);
    if(manual){
      const result=await dialog.showMessageBox(main,{
        type:'question',title:'Manual two-sided printing',message:'Reload the '+first+'-side sheets',
        detail:(profile?profile.instructions+' ': 'Wait for the first pass. Reload the stack so the printer prints on the blank side. Keep the marked top edge in mind. Feed direction varies by printer. ')+'Confirm the '+edge+'-edge flip and set the stack order before printing the '+second+' sides.',
        buttons:['Print '+second+' sides','Print '+second+' sides in reverse order','Cancel'],defaultId:profile?.reverseSecond?1:0,cancelId:2,
        checkboxLabel:'Rotate the second pass 180 degrees',checkboxChecked:profile?.rotateSecond??false
      });
      if(result.response===2){
        cancelled=true;
        throw new Error('Manual duplex was cancelled after the first pass. Check the sheets before starting another job.');
      }
      await submitPass(startPrintWindow(),{...input,sideSelection:second},result.response===1,result.checkboxChecked);
      verifiedFeed={first,reverseSecond:result.response===1,rotateSecond:result.checkboxChecked,instructions:profile?.instructions??'Reinsert the sheets with the same face and top-edge direction used for your verified test.'};
    }
    if(entry)await engine('printFinish',{id:entry,error:'',partial:false});
    if(test){
      const check=await dialog.showMessageBox(main,{type:'question',title:'Verify double-sided printing',message:'Are both sides upright when you flip on the '+edge+' edge?',detail:'Check the FRONT and BACK arrows on the paper before saving this preset.',buttons:['Save verified preset','Close'],defaultId:1,cancelId:1});
      if(check.response===0){
        const {id:_,...settings}=input;
        const mode=input.duplex==='auto'?'Auto':manual?'Manual':'Override';
        const printerLabel=input.printer.slice(0,92);
        await engine('savePrintPreset',{name:'Verified duplex - '+printerLabel+' - '+input.paper+' '+(sheetLandscape?'landscape':'portrait')+' - '+mode+' '+edge+' edge',settings});
        if(verifiedFeed){
          const directions=['Printed side up, top edge first','Printed side up, top edge last','Printed side down, top edge first','Printed side down, top edge last'];
          const feed=await dialog.showMessageBox(main,{type:'question',title:'Save the verified paper feed',message:'How did you reload the test sheet?',detail:'Choose the face and edge that produced the upright back, or skip saving reinsertion instructions.',buttons:[...directions,'Skip'],defaultId:4,cancelId:4});
          if(feed.response<directions.length)await engine('saveManualFeedProfile',{printer:input.printer,landscape:sheetLandscape,edge,profile:{...verifiedFeed,instructions:'Reload with '+directions[feed.response].toLowerCase()+'.'},verified:true});
        }
      }
    }
  }catch(error){
    if(entry)await engine('printFinish',{id:entry,error:error instanceof Error?error.message:'Printer submission failed.',partial:attempted,cancelled});
    if(test&&cancelled)return {entry};
    throw error;
  }
  return {entry};
}
type PrintManifest={widthMm:number;heightMm:number;hasColour:boolean;sides:number;renderDpi?:number;requestedDpi?:number;nextBatchOffset?:number;softwareCopies?:boolean};
async function confirmPrintResolution(manifest:PrintManifest){
  const {renderDpi,requestedDpi}=manifest;
  if(renderDpi===undefined||requestedDpi===undefined||renderDpi>=requestedDpi)return true;
  const answer=await dialog.showMessageBox(main,{
    type:'warning',title:'Print resolution',
    message:`This job fits at ${renderDpi} DPI. You selected ${requestedDpi} DPI.`,
    detail:'To keep the selected resolution, cancel and use a smaller page range. For a booklet, print one signature at a time only if the finished binding allows it.',
    buttons:['Continue at '+renderDpi+' DPI','Cancel'],defaultId:1,cancelId:1
  });
  return answer.response===0;
}
async function savePreparedPdf(input:Input<'savePrintPdf'>){
  const files=await selectedPrintFiles(input);
  if(!files.length)throw new Error('This order has no files.');
  const filename=input.fileSelection?.length===1&&files[0].name
    ?input.id+'-'+files[0].name.replace(/\.pdf$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)+'.pdf'
    :input.id+'-prepared.pdf';
  const selected=await dialog.showSaveDialog(main,{defaultPath:filename,filters:[{name:'PDF',extensions:['pdf']}]});
  if(selected.canceled||!selected.filePath)return false;
  const win=new BrowserWindow(printWindowOptions);lock(win);
  try{
    const rendered=new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('PDF preparation timed out.')),90000);
      printViews.set(win.webContents.id,{data:{input,files},ready:error=>{clearTimeout(timer);error?reject(new Error(error)):resolve()}});
    });
    await Promise.all([win.loadURL(index+'?print=1'),rendered]);
    const manifest=await win.webContents.executeJavaScript('window.__printManifest') as PrintManifest;
    if(!await confirmPrintResolution(manifest))return false;
    const bytes=await win.webContents.printToPDF({preferCSSPageSize:true,printBackground:true,margins:{top:0,bottom:0,left:0,right:0}});
    await writeFile(selected.filePath,bytes);return true;
  }finally{printViews.delete(win.webContents.id);win.destroy()}
}
if(process.env.BLOOMCONNECT_SMOKE_DIR){mkdirSync(process.env.BLOOMCONNECT_SMOKE_DIR,{recursive:true});app.setPath('userData',process.env.BLOOMCONNECT_SMOKE_DIR)}
if(!app.requestSingleInstanceLock())app.quit();
else void app.whenReady().then(async()=>{
  nativeTheme.themeSource='dark';
  if(process.env.BLOOMCONNECT_SMOKE_DIR)app.setPath('userData',process.env.BLOOMCONNECT_SMOKE_DIR);
  app.setName('BloomConnect');
  if(process.platform==='win32')app.setAppUserModelId('lk.bloomconnect.desktop');
  root=app.getPath('userData');await mkdir(root,{recursive:true});
  licensing=openOfflineLicense(root);
  protocol.handle('bloom',request=>{
    const url=new URL(request.url);
    if(url.pathname.startsWith('/document/')){
      if(!licensing.status().allowed)return new Response(null,{status:403});
      return serveReference(join(root,'documents'),request).catch(()=>new Response(null,{status:404}));
    }
    if(request.method!=='GET'||url.host!=='workspace'||!/^\/(?:index\.html|startup\.(?:html|css)|bloomconnect-logo\.png|assets\/(?:pdfjs\/(?:cmaps|standard_fonts|wasm|iccs)\/)?[\w-]+(?:\.[\w-]+)*)$/.test(url.pathname))return new Response('Not found',{status:404});
    return net.fetch(pathToFileURL(join(__dirname,'ui',url.pathname.slice(1))).href);
  });
  session.defaultSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  syncLicensedEngine();
  licenseMonitor=setInterval(syncLicensedEngine,1000);
  licenseMonitor.unref();
  main=new BrowserWindow({...windowOptions,webPreferences:{...windowOptions.webPreferences,backgroundThrottling:process.env.BLOOMCONNECT_SMOKE_VISUAL!=='1'&&process.env.BLOOMCONNECT_SMOKE_PRINT!=='1'},width:1450,height:950,minWidth:1000,minHeight:700,backgroundColor:'#0a1028',show:false,paintWhenInitiallyHidden:true,title:'BloomConnect',autoHideMenuBar:true});
  lock(main);
  startAppUpdates(main,trusted,()=>activePrintOperations>0||printViews.size>(idlePrintView?1:0));
  ipcMain.handle('bloom:license',async(event,action:unknown,value:unknown)=>{
    if(!trusted(event))throw new Error('Unauthorized license request.');
    if(action==='status')return syncLicensedEngine();
    if(action==='copy'){clipboard.writeText(licensing.status().deviceId);return}
    if(action==='paste'){
      const text=clipboard.readText();
      if(text.length>LIMIT)throw new Error('The clipboard text exceeds the license size limit.');
      return text.trim();
    }
    if(action==='support')return performSupportAction('whatsapp',url=>shell.openExternal(url),value=>clipboard.writeText(value));
    if(action==='buy'){
      if(typeof value!=='string'||value.length>160)throw new Error('Enter a shop name of up to 160 characters.');
      return openLicensePurchase(licensing.status().deviceId,value,url=>shell.openExternal(url));
    }
    let code:string;
    if(action==='import'){
      const selected=await dialog.showOpenDialog(main,{properties:['openFile'],filters:[{name:'BloomConnect license',extensions:['bclicense','txt']}]});
      if(selected.canceled)return null;
      const file=await open(selected.filePaths[0],'r');
      try{
        const buffer=Buffer.alloc(LIMIT+1);
        let size=0;
        while(size<=LIMIT){
          const {bytesRead}=await file.read(buffer,size,buffer.length-size);
          if(!bytesRead)break;
          size+=bytesRead;
        }
        if(size>LIMIT)throw new Error('Invalid license file size.');
        code=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size));
      }finally{await file.close()}
    }else if(action==='activate'&&typeof value==='string'&&value.length<=LIMIT)code=value;
    else throw new Error('Invalid license request.');
    const result=licensing.activate(code);
    syncLicensedEngine();
    return result;
  });
  const startup=startWorkspaceWindow(main,!process.env.BLOOMCONNECT_SMOKE_DIR,process.env.BLOOMCONNECT_SMOKE_STARTUP==='1');
  ipcMain.handle('bloom:startup-ready',event=>{if(trusted(event))void startup?.finish('ready')});
  ipcMain.handle('bloom:drop-files',async(event,paths:unknown,customer:unknown)=>{if(!trusted(event))throw new Error('Untrusted import request.');const owner=schemas.import.parse({customer});if(!Array.isArray(paths)||!paths.length||paths.length>maxOrderFiles||paths.some(path=>typeof path!=='string'||path.length>4096||!isAbsolute(path)))throw new Error('Drop between 1 and '+maxOrderFiles+' local files.');return engine('importLocal',{paths,customer:owner.customer})});
  ipcMain.handle('bloom:print-data',async event=>{
    const view=printViews.get(event.sender.id);
    await view?.waitForData;
    return view?.data;
  });
  ipcMain.on('bloom:print-file',(event,file:unknown)=>{
    const data=printViews.get(event.sender.id)?.data as {input?:{id:string};files?:{id:string}[]}|undefined;
    if(data?.input?.id&&typeof file==='string'&&data.files?.some(item=>item.id===file)&&!main.isDestroyed())
      main.webContents.send('bloom:print-file',data.input.id,file);
  });
  ipcMain.on('bloom:print-ready',(event,error:unknown)=>{if(typeof error==='string')printViews.get(event.sender.id)?.ready(error.slice(0,500))});
  ipcMain.handle('bloom:call',async(event,operation:unknown,data:unknown)=>{
    if(typeof operation!=='string'||!Object.hasOwn(schemas,operation))throw new Error('Invalid operation.');
    const op=operation as Operation;
    if(!trusted(event)){
      const print=printViews.get(event.sender.id)?.data as {files:{id:string}[]}|undefined;
      if((op==='preview'||op==='fileReference')&&print&&event.senderFrame?.url===index+'?print=1'){
        const input=schemas[op].parse(data);
        if(!print.files.some(file=>file.id===input.id))throw new Error('Unauthorized print file.');
        return op==='fileReference'?fileReference(input):engine('getPreview',input);
      }
      throw new Error('Unauthorized request.');
    }
    const input=schemas[op].parse(data);
    requireLicense();
    switch(op){
      case 'appInfo':return {version:app.getVersion()};
      case 'supportAction':return performSupportAction(schemas.supportAction.parse(input).action,url=>shell.openExternal(url),value=>clipboard.writeText(value));
      case 'printers':return installedPrinters(()=>main.webContents.getPrintersAsync());
      case 'printerCapabilities':{
        const request=schemas.printerCapabilities.parse(input);
        const settings=request.settings?normalizedSettings(request.settings):undefined;
        if(request.warmPrintView)warmPrintView();
        return queryCapabilities(join(__dirname,'windows.ps1'),request.printer,settings,request.reuseRecent);
      }
      case 'testDuplex':{
        const request=schemas.testDuplex.parse(input);
        await printOrder({id:'Duplex test',...request,nup:request.booklet?2:1,copies:1,colour:false,range:'',rotation:0,fit:'contain',layout:'single'},true);
        return;
      }
      case 'printerDialog':{const request=schemas.printerDialog.parse(input);const installed=await installedPrinters(()=>main.webContents.getPrintersAsync());if(!installed.some(p=>p.name===request.printer))throw new Error('Select an installed printer.');return openPrinterDialog(request.printer,request.kind)}
      case 'openPrinterSettings':return shell.openExternal('ms-settings:printers');
      case 'savePrintPdf':return savePreparedPdf(schemas.savePrintPdf.parse(input));
      case 'connect':{
        if(!safeStorage.isEncryptionAvailable())throw new Error('Windows credential protection is unavailable.');
        const config=schemas.connect.parse(input);
        const temp=vault()+'.'+randomUUID();
        await writeFile(temp,safeStorage.encryptString(JSON.stringify(config)));
        try{await engine('connect',config);await rename(temp,vault())}catch(error){await unlink(temp).catch(()=>{});throw error}return;
      }
      case 'logout':await engine(op,input);await unlink(vault()).catch(error=>{if(error.code!=='ENOENT')throw error});return;
      case 'import':{
        const selection=await dialog.showOpenDialog(main,{properties:['openFile','multiSelections'],filters:[{name:'Printable documents and images',extensions:['pdf','ppt','pptx','doc','docx','xls','xlsx','txt','jpg','jpeg','png','webp','tif','tiff','heic','heif']}]});
        if(selection.canceled)return 0;
        return engine('importLocal',{...schemas.import.parse(input),paths:selection.filePaths});
      }
      case 'cleanStudioScan':{
        const request=schemas.cleanStudioScan.parse(input);
        return cleanStudioScan(request.bytes,request.settings);
      }
      case 'recognizeStudioScan':{
        const request=schemas.recognizeStudioScan.parse(input);
        return recognizeStudioScan(request.bytes,request.language);
      }
      case 'convertStudioWord':return convertStudioWord(schemas.convertStudioWord.parse(input).bytes);
      case 'secureStudioPdf':return secureStudioPdf(schemas.secureStudioPdf.parse(input));
      case 'revealStudioOutput':if(lastStudioOutput)shell.showItemInFolder(lastStudioOutput);return;
      case 'saveStudioDocument':{
        const {format,name,bytes}=schemas.saveStudioDocument.parse(input);
        const safeName=basename(name).replace(/[^\p{L}\p{N} ._-]/gu,'_').replace(/[. ]+$/,'')||'document';
        const selection=await dialog.showSaveDialog(main,{title:'Save PDF Studio output',defaultPath:safeName+'.'+format,filters:[{name:format.toUpperCase(),extensions:[format]}]});
        if(!selection.filePath||selection.canceled)return false;
        await writeStudioExport(selection.filePath,format,bytes);
        lastStudioOutput=selection.filePath;
        return true;
      }
      case 'fileReference':return fileReference(schemas.fileReference.parse(input));
      case 'retryMedia':return engine('startMedia',input);
      case 'preview':return engine('getPreview',input);
      case 'print':return printOrder(schemas.print.parse(input));
      case 'exportScannedPdf':{
        const {id}=schemas.exportScannedPdf.parse(input);
        const selected=await dialog.showSaveDialog(main,{defaultPath:'BloomConnect processed scan.pdf',filters:[{name:'PDF',extensions:['pdf']}]});
        if(selected.canceled||!selected.filePath)return false;
        const file=await engine<{mime:string;path:string}>('attachmentData',{id});
        if(file.mime!=='application/pdf')throw new Error('Select a processed PDF to export.');
        await copyFile(file.path,selected.filePath);return true;
      }
      case 'backup':{
        const selection=await dialog.showOpenDialog(main,{properties:['openDirectory','createDirectory']});if(selection.canceled)return false;
        return engine('saveBackup',{path:join(selection.filePaths[0],'BloomConnect-backup-'+randomUUID())});
      }
      case 'receipt':{
        const {payment,shop}=await engine<{payment:Payment;shop:string}>('receiptData',input);
        const doc='<h1>'+escape(shop)+'</h1><h2>Payment receipt</h2><p>Receipt '+escape(payment.id)+'</p><p>Order '+escape(payment.job_id)+'</p><p>'+escape(new Date(payment.created).toLocaleString('en-LK',{timeZone:'Asia/Colombo'}))+'</p><p>'+escape(payment.method)+' · LKR '+(payment.amount/100).toFixed(2)+'</p>';
        return saveCustomerPdf('Receipt-'+payment.job_id+'.pdf',doc);
      }
      case 'bill':{
        const {order,customer,shop,files}=await engine<{order:Job;customer:string;shop:string;files:string[]}>('billData',input);
        const amount=(value:number)=>'LKR '+(value/100).toFixed(2);
        const doc='<style>body{font:14px system-ui;overflow-wrap:anywhere}h1,h2{margin:0}dt{font-weight:600}dd{margin:0 0 8px}</style><h1>'+escape(shop)+'</h1><h2>Order bill</h2><p>'+escape(order.id)+' · '+escape(customer)+'</p><p>'+escape(new Date(order.created).toLocaleDateString('en-LK',{timeZone:'Asia/Colombo'}))+'</p>'+(order.status==='Cancelled'?'<p>Cancelled order</p>':'')+'<ul>'+files.map(file=>'<li>'+escape(file)+'</li>').join('')+'</ul><dl><dt>Total</dt><dd>'+amount(order.total)+'</dd><dt>Paid</dt><dd>'+amount(order.paid)+'</dd><dt>Balance</dt><dd>'+amount(order.total-order.paid)+'</dd></dl>';
        return saveCustomerPdf('Bill-'+order.id+'.pdf',doc);
      }
      case 'saveAttachment':{
        const file=await engine<{name:string;path:string}>('attachmentForSave',input);
        const name=basename(file.name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_');
        const selection=await dialog.showSaveDialog(main,{defaultPath:extname(name)?name:name+extname(file.path)});
        if(!selection.filePath)return false;
        await copyFile(file.path,selection.filePath);
        return true;
      }
      default:return engine(op,input);
    }
  });
  await main.loadURL(index);
  if(process.env.BLOOMCONNECT_SMOKE_DIR){
    try{
      if(startup&&process.env.BLOOMCONNECT_SMOKE_STARTUP==='1'){
        const result=await startup.done;
        if(!result.loaded||!result.completed||!result.mainWasHidden||result.reason!=='ready')throw new Error('Startup popup did not complete after the workspace loaded.');
        await writeFile(join(root,'startup-smoke.json'),JSON.stringify(result));
      }
      const snapshot=await engine<{settings:unknown}>('snapshot',null);
      if(process.env.BLOOMCONNECT_SMOKE_VISUAL==='1'&&!snapshot.settings){
        await main.webContents.executeJavaScript(`(async()=>{
          for(let i=0;i<100&&!document.querySelector('.onboarding-card');i++)await new Promise(resolve=>setTimeout(resolve,50));
          if(!document.querySelector('.onboarding-card'))throw new Error('Setup wizard did not render.');
          await new Promise(resolve=>setTimeout(resolve,180));
        })()`);
        await writeFile(join(root,'setup-wizard.png'),(await main.capturePage()).toPNG());
        await main.webContents.executeJavaScript(`(async()=>{
          const action=label=>[...document.querySelectorAll('.wizard-actions button')].find(button=>button.textContent.trim()===label);
          const wait=()=>new Promise(resolve=>setTimeout(resolve,70));
          action('Continue').click();await wait();
          const shop=document.querySelector('.onboarding-card input');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(shop,'Smoke test');
          shop.dispatchEvent(new Event('input',{bubbles:true}));await wait();
          for(let i=0;i<5;i++){action('Continue').click();await wait()}
          action('Finish setup').click();
          for(let i=0;i<100&&!document.querySelector('main[data-page="Dashboard"]');i++)await new Promise(resolve=>setTimeout(resolve,60));
          if(!document.querySelector('main[data-page="Dashboard"]'))throw new Error('Setup wizard did not finish.');
        })()`);
      }
      await engine('setup',{shop:'Smoke test',language:'en',printer:'',mono:1000,colour:5000,photo:10000});
      await main.loadURL(index);
      const verify=await engine<{settings:{shop:string}}>('snapshot',null);
      const rendered=await main.webContents.executeJavaScript("new Promise(resolve => { const t = Date.now(); const poll = setInterval(() => { const shown = document.body.innerText.includes('Welcome to Smoke test.'); if (shown || Date.now()-t > 10000) { clearInterval(poll); resolve(shown) } }, 100) })");
      if(process.env.BLOOMCONNECT_SMOKE_STARTUP==='1'&&!await main.webContents.executeJavaScript("document.querySelector('.hero-brand img')?.decode().then(()=>true,()=>false)"))throw new Error('Dashboard logo did not load.');
      if(process.env.BLOOMCONNECT_SMOKE_ABOUT==='1'){
        main.setSize(1000,700);
        const result=await main.webContents.executeJavaScript(`(async()=>{
          const wait=async(test)=>{for(let i=0;i<120;i++){const result=test();if(result)return result;await new Promise(resolve=>setTimeout(resolve,60))}throw Error('About test expected content did not appear')};
          const button=(name,scope=document)=>[...scope.querySelectorAll('button')].find(b=>!b.disabled&&b.textContent.trim()===name);
          (await wait(()=>document.querySelector('nav button[aria-label="Settings"]'))).click();
          (await wait(()=>button('About BloomConnect'))).click();
          const about=await wait(()=>document.querySelector('.about-page'));
          await wait(()=>about.innerText.includes('Version '+${JSON.stringify(app.getVersion())}));
          const updates=await window.bloomUpdates.call('status');
          if(updates.version!==${JSON.stringify(app.getVersion())}||updates.state!=='unavailable')throw Error('Offline update status did not load.');
          await wait(()=>document.querySelector('main')?.innerText.includes('This installation has no automatic update channel.'));
          const click=async(name,scope)=>{(await wait(()=>button(name,scope))).click();await new Promise(resolve=>setTimeout(resolve,100))};
          for(const action of ['Chat on WhatsApp','Call Support','Copy Phone Number'])await click(action,about);
          await wait(()=>about.innerText.includes('Support number copied.'));
          const footer=await wait(()=>document.querySelector('.app-footer'));
          await click('076 766 0922',footer);
          await click('WhatsApp',footer);
          const themes=[document.documentElement.dataset.theme];
          if(themes[0]!=='dark'||getComputedStyle(document.documentElement).colorScheme!=='dark'||document.querySelector('button[aria-label="Toggle theme"]'))throw Error('Expected dark mode only');
          if(footer.scrollWidth>footer.clientWidth+1||getComputedStyle(footer).position==='fixed')throw Error('Footer does not fit compact layout');
          let rejected=false;
          try{await window.bloom.call('supportAction',{action:'whatsapp',url:'https://example.com'})}catch{rejected=true}
          if(!rejected)throw Error('Support link overrides must be rejected');
          return {version:${JSON.stringify(app.getVersion())},themes,compact:true,invalidUrlRejected:true};
        })()`);
        await writeFile(join(root,'about-smoke.json'),JSON.stringify(result));
      }
      if(verify.settings.shop!=='Smoke test'||!rendered)throw new Error('Smoke assertion failed');
      const sample=join(root,'smoke-sample.pdf');
      const scanFixture=process.env.BLOOMCONNECT_SMOKE_SCAN;
      if(scanFixture)await writeFile(sample,await readFile(scanFixture));
      else{
        const sampleWindow=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        try{
          await sampleWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<h1>BloomConnect print test</h1><p>A sample PDF for the document workflow.</p>'));
          await writeFile(sample,await sampleWindow.webContents.printToPDF({pageSize:'A4'}));
        }finally{sampleWindow.destroy()}
      }
      await engine('importLocal',{paths:[sample],customer:null});
      await main.loadURL(index);
      const preview=await main.webContents.executeJavaScript(`(async()=>{
        const wait=async(test,label='PDF preview')=>{
          for(let i=0;i<${scanFixture||process.env.BLOOMCONNECT_SMOKE_QUICK_PDF==='1'?600:100};i++){const value=test();if(value)return value;await new Promise(resolve=>setTimeout(resolve,100))}
          throw new Error(label+' '+document.body.innerText.slice(-2200));
        };
        const button=label=>[...document.querySelectorAll('button')].find(item=>item.textContent.trim()===label);
        (await wait(()=>button('Documents'))).click();
        (await wait(()=>button('smoke-sample.pdf'))).click();
        const canvas=await wait(()=>document.querySelector('.preview canvas:not([hidden])'));
        if(${JSON.stringify(process.env.BLOOMCONNECT_SMOKE_QUICK_PDF==='1')}){
          (await wait(()=>button('Print PDF'))).click();
          const popup=await wait(()=>document.querySelector('dialog[open][aria-label="PDF Print Preview"]'));
          await wait(()=>popup.querySelector('.preview small')?.textContent?.includes('210 x 297'),'rendered A4 sheet');
          await wait(()=>popup.querySelector('.print-calculation-summary'),'sheet estimate');
          if([...popup.querySelectorAll('button')].some(item=>item.textContent.trim()==='Advanced options'))throw Error('Print options must be directly accessible.');
          if(![...popup.querySelectorAll('.print-calculation-summary>div')].some(item=>item.querySelector('small')?.textContent==='Physical sheets'&&item.querySelector('strong')?.textContent==='1'))throw Error('Popup did not calculate the physical sheet count');
          if(!popup.querySelector('.quick-pdf-help')?.textContent.includes('1-3, 5'))throw Error('Print example missing');
          for(const label of ['Actual size','Match paper to PDF page size','Page Setup','Landscape']){
            if(!popup.textContent.includes(label))throw Error('Missing PDF print setting: '+label);
          }
          const scaling=popup.querySelector('select[aria-label="Page scaling"]');
          if(!scaling?.getClientRects().length||![...scaling.options].some(option=>option.value==='actual'))throw Error('Page scaling must be directly accessible.');
          const submit=popup.querySelector('.print-sticky-actions button[type="submit"]');
          if(!submit||!submit.textContent.includes('Print Now'))throw Error('Print Now action missing');
          if(!submit.form.checkValidity())throw Error([...submit.form.querySelectorAll(':invalid')].map(el=>el.closest('label')?.innerText+' '+el.validationMessage).join(' | '));
          const saveOrder=await wait(()=>[...popup.querySelectorAll('button')].find(item=>item.textContent.trim()==='Save order for later'&&!item.disabled));
          saveOrder.click();
          await wait(()=>[...popup.querySelectorAll('[role="status"]')].some(item=>item.textContent.startsWith('Order BC-')&&item.textContent.endsWith('saved')),'order confirmation');
          const printer=popup.querySelector('select[aria-label="Printer"]');
          const devices=await window.bloom.call('printers',null);
          if(!devices.every(device=>[...printer.options].some(option=>option.value===device.name)))throw Error('Windows printer missing from the list');
          const pdfDevice=devices.find(device=>device.name.includes('Microsoft Print to PDF'));
          if(pdfDevice){
            const setValue=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
            setValue.call(printer,pdfDevice.name);printer.dispatchEvent(new Event('change',{bubbles:true}));
            await wait(()=>submit.dataset.blocked==='true'&&submit.textContent.includes('Print Now')&&popup.innerText.includes('This printer creates a PDF file'),'PDF file destination action');
            setValue.call(printer,'');printer.dispatchEvent(new Event('change',{bubbles:true}));
            await wait(()=>submit.textContent.includes('Print Now')&&submit.dataset.blocked==='true','unavailable printer action');
          }
          if(printer.options.length===1&&submit.dataset.blocked!=='true')throw Error('Print enabled with no Windows printers installed');
          if(![...popup.querySelectorAll('button')].some(item=>item.textContent.trim()==='Save prepared PDF'))throw Error('Explicit PDF export is missing');
          popup.querySelector('button[aria-label="Close details"]').click();
          await wait(()=>!popup.isConnected,'popup close');
        }
        if(!${JSON.stringify(!!scanFixture)})return canvas.width>0&&canvas.height>0;
        const checkScan=(surface,label)=>{
          const pixels=surface.getContext('2d').getImageData(0,0,surface.width,surface.height).data;
          let dark=0;
          for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>200&&pixels[i]<110&&pixels[i+1]<110&&pixels[i+2]<110)dark++;
          if(dark<surface.width*surface.height*.005)throw new Error(label+' scanned page body did not render. Dark pixels: '+dark);
        };
        checkScan(canvas,'Source');
        const snapshot=await window.bloom.call('snapshot',null);
        const file=snapshot.attachments.find(item=>item.name==='smoke-sample.pdf');
        const printSettings={printer:'',paper:'A4',copies:1,colour:false,landscape:false,duplex:'manualLongEdge',range:'',rotation:0,fit:'contain',layout:'single'};
        const id=await window.bloom.call('order',{customer:null,files:[file.id],copies:1,paper:'A4',colour:false,price:0,discount:0,charge:0,printSettings});
        (await wait(()=>document.querySelector('nav button[aria-label="Print Studio"]'))).click();
        const order=await wait(()=>document.querySelector('select[aria-label="Order"]'));
        await wait(()=>[...order.options].some(option=>option.value===id));
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(order,id);
        order.dispatchEvent(new Event('change',{bubbles:true}));
        const sheet=await wait(()=>document.querySelector('.studio-workspace .preview canvas:not([hidden])'));
        checkScan(sheet,'Final sheet');
        if(sheet.getBoundingClientRect().height>sheet.parentElement.clientHeight+1)throw new Error('Fit preview clipped the scanned sheet');
        return true;
      })()`);
      if(!preview)throw new Error('PDF preview smoke assertion failed');
      if(process.env.BLOOMCONNECT_SMOKE_SCANNER==='1'){
        const sharp=(await import('sharp')).default;
        const paths:string[]=[];
        for(const [index,shade] of ['#daca9f','#bdbdbd'].entries()){
          const filename=join(root,'scanner-photo-'+index+'.png');
          const sample=Buffer.from('<svg width="410" height="570"><rect width="410" height="570" fill="#4a423b"/><path d="M55 26 L371 60 L345 543 L39 511 Z" fill="'+shade+'"/><path d="M91 155h207 M91 176h210 M91 195h167 M91 216h212 M91 237h190" stroke="#36342c" stroke-width="4"/><circle cx="263" cy="390" r="26" stroke="#af2639" stroke-width="4" fill="none"/></svg>');
          await writeFile(filename,await sharp(sample).png().toBuffer());paths.push(filename);
        }
        await engine('importLocal',{paths,customer:null});
        await main.loadURL(index);
        const verification=await main.webContents.executeJavaScript(`(async()=>{
          const wait=async(test)=>{for(let i=0;i<180;i++){const value=test();if(value)return value;await new Promise(r=>setTimeout(r,80))}throw Error('Scanner smoke failed: '+document.body.innerText.slice(-1400))};
          const button=(text,root=document)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);
          (await wait(()=>document.querySelector('nav button[aria-label="Documents"]'))).click();
          for(const i of [0,1])(await wait(()=>document.querySelector('input[aria-label="Select scanner-photo-'+i+'.png"]'))).click();
          (await wait(()=>button('Scan selected photos'))).click();
          const editor=await wait(()=>document.querySelector('dialog[open][aria-label="Document Scanner"]'));
          (await wait(()=>button('Auto Scan Selected',editor))).click();
          await wait(()=>editor.querySelectorAll('.scan-page-row').length===2&&[...editor.querySelectorAll('.scan-page-row')].every(row=>row.innerText.includes('Ready to review')));
          await wait(()=>editor.querySelector('img[alt="Original document photo"]')?.naturalWidth&&editor.querySelector('img[alt="Cleaned document preview"]')?.naturalWidth);
          (await wait(()=>editor.querySelector('button[aria-label="Move page 2 earlier"]'))).click();
          await wait(()=>editor.querySelector('.scan-page-row')?.innerText.includes('scanner-photo-1'));
          (await wait(()=>button('Print All',editor))).click();
          await wait(()=>document.querySelector('main[data-page="Print Studio"]')&&document.body.innerText.includes('Processed scan (2 pages).pdf'));
          const state=await window.bloom.call('snapshot',null);
          if(!state.jobs.some(job=>job.calculations?.some(calc=>calc.settings.documentPages===2)))throw Error('Scanned PDF did not reach order pricing');
          return {beforeAfter:true,processedPages:2,reordered:true,openedPrintStudio:true};
        })()`);
        await writeFile(join(root,'scanner-smoke.json'),JSON.stringify(verification));
      }
      if(process.env.BLOOMCONNECT_SMOKE_PRINT==='1'){
        const source=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
        const fixture=join(root,'advanced-ten-pages.pdf');
        try{
          await source.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<style>@page{size:A4;margin:10mm}body{margin:0}section{height:260mm;break-after:page;font:80px sans-serif}section:last-child{break-after:auto}</style>'+Array.from({length:10},(_,i)=>'<section>Page '+(i+1)+'</section>').join('')));
          await writeFile(fixture,await source.webContents.printToPDF({pageSize:'A4',preferCSSPageSize:true}));
        }finally{source.destroy()}
        await engine('importLocal',{paths:[fixture],customer:null});
        await main.loadURL(index);
        const result=await main.webContents.executeJavaScript(`(async()=>{
          const wait=async(test)=>{for(let i=0;i<200;i++){const result=test();if(result)return result;await new Promise(resolve=>setTimeout(resolve,80))}throw new Error('Advanced studio wait failed: '+document.body.innerText.slice(-2000))};
          const snapshot=await window.bloom.call('snapshot',null);
          const file=snapshot.attachments.find(item=>item.name==='advanced-ten-pages.pdf');
          const printSettings={printer:'',paper:'A4',renderDpi:300,copies:1,colour:false,landscape:false,duplex:'longEdge',range:'',rotation:0,fit:'contain',layout:'single',nup:2,booklet:false,binding:'left',marginMm:5,gapMm:2,borders:true};
          const id=await window.bloom.call('order',{customer:null,files:[file.id],copies:1,paper:'A4',colour:false,price:0,discount:0,charge:0,printSettings,calculations:[{id:file.id,settings:{documentPages:10,pagesPerSide:2,duplex:'longEdge',pricing:{basis:'sheet',mono:1000,colour:5000}}}]});
          (await wait(()=>[...document.querySelectorAll('nav button')].find(button=>button.getAttribute('aria-label')==='Print Studio'))).click();
          const order=await wait(()=>document.querySelector('select[aria-label="Order"]'));
          await wait(()=>[...order.options].some(option=>option.value===id));
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(order,id);order.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>document.querySelector('.print-calculation-summary'));
          const field=label=>[...document.querySelectorAll('.studio-workspace label')].find(item=>item.textContent.startsWith(label))?.querySelector('select');
          const value=label=>[...document.querySelectorAll('.print-calculation-summary>div')].find(item=>item.querySelector('small')?.textContent===label)?.querySelector('strong')?.textContent;
          await wait(()=>value('Physical sheets')==='3');
          if(value('Selected pages')!=='10')throw new Error('Expected genuine ten-page PDF');
          (await wait(()=>document.querySelector('.quick-pdf-sizing'))).open=true;
          const nup=field('Pages per side');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(nup,'4');nup.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>value('Physical sheets')==='2');
          const button=(name,root=document)=>[...root.querySelectorAll('button')].find(item=>item.textContent.trim()===name);
          const notes=[...document.querySelectorAll('.studio-workspace label')].find(item=>item.textContent.includes('Three slides with writing lines')).querySelector('input');
          notes.closest('details').open=true;
          notes.click();
          await wait(()=>value('Physical sheets')==='2'&&field('Pages per side')?.value==='3');
          (await wait(()=>button('Booklet'))).click();
          const wizard=await wait(()=>document.querySelector('dialog[open][aria-label="Booklet Wizard"]'));
          const duplex=await wait(()=>[...wizard.querySelectorAll('label')].find(label=>label.textContent.startsWith('Duplex'))?.querySelector('select'));
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(duplex,'shortEdge');duplex.dispatchEvent(new Event('change',{bubbles:true}));
          (await wait(()=>button('Apply and preview',wizard))).click();
          await wait(()=>value('Physical sheets')==='3');
          await wait(()=>document.querySelector('.studio-workspace .preview canvas:not([hidden])')&&!document.body.innerText.includes('Rendering final sheet'));
          return {id,file:file.id,selectedPages:value('Selected pages'),sheets:value('Physical sheets'),preview:document.querySelector('.studio-workspace .preview canvas').toDataURL()};
        })()`);
        main.webContents.debugger.attach('1.3');
        await main.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:1366,height:900,deviceScaleFactor:1,mobile:false});
        await main.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        await new Promise(resolve=>setTimeout(resolve,250));
        await writeFile(join(root,'advanced-studio-booklet.png'),(await main.capturePage()).toPNG());
        main.webContents.debugger.detach();
        const options=schemas.print.parse({id:result.id,printer:'Smoke only - no submission',paper:'A4',renderDpi:300,copies:2,collate:true,colour:false,landscape:true,duplex:'shortEdge',range:'',rotation:0,fit:'contain',layout:'single',nup:2,booklet:true,binding:'left',marginMm:5,gapMm:2,borders:true});
        warmPrintView();
        const warmed=idlePrintView?.window;
        if(!warmed)throw new Error('The print renderer did not start in advance.');
        await warmed.loaded;
        const printWindow=takePrintWindow();
        try{
          if(printWindow!==warmed)throw new Error('Printing did not reuse the warmed renderer.');
          await printWindow.prepare({input:options,files:[{id:result.file}]});
          const output=await printWindow.win.webContents.executeJavaScript(`(() => {
            const sheets=[...document.querySelectorAll('.sheet canvas')];
            return {sides:sheets.length,first:sheets[0].toDataURL(),dpi:window.__printManifest.renderDpi,
              copiesMatch:sheets.slice(0,6).every((sheet,index)=>sheet.toDataURL()===sheets[index+6]?.toDataURL())};
          })()`);
          if(output.dpi!==300)throw new Error('Booklet must retain its selected 300 DPI.');
          if(output.sides!==12||!output.copiesMatch)throw new Error('The two booklet copies must each contain the same six imposed sides in order.');
          if(output.first!==result.preview)throw new Error('Preview does not match the submitted raster layout.');
          const printers=await installedPrinters(()=>main.webContents.getPrintersAsync());
          await writeFile(join(root,'advanced-print-smoke.json'),JSON.stringify({logicalPages:Number(result.selectedPages),physicalSheets:Number(result.sheets),imposedSides:output.sides/2,preparedCopies:2,renderDpi:output.dpi,previewMatchesPreparedSide:true,threeUpHandoutVerified:true,bookletWizardVerified:true,availablePrinters:printers.map(printer=>printer.name),physicalPrintingExecuted:false}));
        }finally{printWindow.close()}
      }

      if(process.env.BLOOMCONNECT_SMOKE_LARGE_PRINT==='1'){
        const phone='94770000123';
        await engine('customer',{name:'Large print test',phone,notes:'',tag:''});
        const customer=(await engine<{customers:{id:string;phone:string}[]}>('snapshot',null)).customers.find(item=>item.phone===phone)!.id;
        const pdf=await readFile(sample);
        const path=join(root,'large-file.pdf');
        const bytes=400*1024**2;
        const objects=[
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents 4 0 R >>',
          '<< /Length 16 >>\nstream\n0 0 20 20 re f \nendstream'
        ];
        let header='%PDF-1.4\n';
        const offsets=objects.map((object,index)=>{
          const offset=header.length;
          header+=(index+1)+' 0 obj\n'+object+'\nendobj\n';
          return offset;
        });
        offsets.push(header.length);
        const streamHeader='5 0 obj\n<< /Length ';
        const streamFooter='\nendstream\nendobj\n';
        const trailer=(xref:number)=>'xref\n0 6\n0000000000 65535 f \n'+offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+
          'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+String(xref).padStart(10,'0')+'\n%%EOF\n';
        const xref=bytes-trailer(0).length;
        const streamPrefix=header+streamHeader;
        const streamSuffix=' >>\nstream\n';
        const streamLength=xref-streamFooter.length-streamPrefix.length-10-streamSuffix.length;
        const large=await open(path,'w');
        try{
          await large.write(streamPrefix+String(streamLength).padStart(10,'0')+streamSuffix);
          await large.write(streamFooter+trailer(xref),xref-streamFooter.length);
        }finally{await large.close()}
        const paths=[path];
        for(let index=1;index<maxOrderFiles;index++){
          const file=join(root,'small-'+index+'.pdf');
          await writeFile(file,Buffer.concat([pdf,Buffer.from('\n% fixture '+index+'\n')]));
          paths.push(file);
        }
        if(await engine<number>('importLocal',{paths,customer})!==maxOrderFiles)throw new Error('Could not import all 100 PDFs.');
        const files=(await engine<{attachments:{id:string;name:string;customer_id:string;bytes:number}[]}>('snapshot',null)).attachments.filter(file=>file.customer_id===customer);
        const big=files.find(file=>file.name==='large-file.pdf');
        if(!big||big.bytes!==bytes)throw new Error('The 400 MB PDF did not retain its original size.');
        const id=await engine<string>('order',{customer,files:files.map(file=>file.id),copies:100,paper:'A4',colour:false,price:0,discount:0,charge:0});
        const options=normalizedSettings({printer:'',paper:'A4',copies:100,colour:false,landscape:false,duplex:'longEdge',
          range:'',rotation:0,fit:'contain',layout:'single',renderDpi:300});
        const printWindow=startPrintWindow();
        try{
          const data={input:{id,...options},files:[big],batchOffset:0};
          await printWindow.prepare(data);
          const first=await printWindow.win.webContents.executeJavaScript('window.__printManifest') as PrintManifest;
          if(first.nextBatchOffset!==2||first.sides!==2||first.renderDpi!==300)throw new Error('The first batch must send one complete duplex sheet at 300 DPI.');
          await printWindow.prepare({...data,batchOffset:first.nextBatchOffset});
          const next=await printWindow.win.webContents.executeJavaScript('window.__printManifest') as PrintManifest;
          if(!next.nextBatchOffset||next.nextBatchOffset<=first.nextBatchOffset||next.sides%2)throw new Error('The second batch did not continue.');
        }finally{printWindow.close()}
        const {readdir,stat}=await import('node:fs/promises');
        const folder=join(root,'Desktop','BloomConnect PDFs',phone);
        let exported:string[]=[];
        for(let attempt=0;attempt<200;attempt++){
          exported=(await readdir(folder).catch(()=>[])).filter(name=>name.endsWith('.pdf'));
          if(exported.length===maxOrderFiles)break;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        const archived=exported.find(name=>name.startsWith('large-file - '));
        if(!archived||exported.length!==maxOrderFiles||(await stat(join(folder,archived))).size!==bytes)throw new Error('Customer PDF archive is incomplete.');
        await writeFile(join(root,'large-print-smoke.json'),JSON.stringify({bytes,orderFiles:files.length,archiveFiles:exported.length,
          copies:options.copies,sequentialDuplexBatches:true,physicalPrintingExecuted:false}));
      }

      if(process.env.BLOOMCONNECT_SMOKE_PHOTO==='1'){
        const sharp=(await import('sharp')).default;
        const paths=[];
        for(const [i,background] of ['#c42c46','#176ca4'].entries()){
          const path=join(root,'photo-fixture-'+i+(i?'.jpg':'.png'));
          const image=sharp({create:{width:600,height:400,channels:3,background}});
          await writeFile(path,await (i?image.jpeg():image.png()).toBuffer());paths.push(path);
        }
        await engine('customer',{name:'Photo test customer',phone:'',notes:'',tag:''});
        const customers=await engine<{customers:{id:string;name:string}[]}>('snapshot',null);
        const customer=customers.customers.find(item=>item.name==='Photo test customer')!.id;
        await engine('importLocal',{paths,customer});
        const snapshot=await engine<{attachments:{id:string;customer_id:string|null;mime:string}[]}>('snapshot',null);
        const photos=snapshot.attachments.filter(a=>a.mime.startsWith('image/')&&a.customer_id===customer);
        const settings=normalizedSettings({printer:'',paper:'A4',copies:1,colour:false,landscape:false,duplex:'simplex',range:'',rotation:0,fit:'contain',layout:'single',marginMm:5,gapMm:2,autoRotate:true,photoBatch:true,photoGrid:{rows:2,columns:2},photoItems:Object.fromEntries(photos.map((p,i)=>[p.id,{widthMm:i?50.8:101.6,heightMm:i?50.8:152.4,quantity:i?6:2,rotation:0,fit:'contain',brightness:110,contrast:95,saturation:85,sharpness:20,flipX:true,crop:{x:.05,y:.1,width:.9,height:.8}}]))});
        const id=await engine<string>('order',{customer,files:photos.map(p=>p.id),copies:1,paper:'A4',colour:false,price:20000,discount:0,charge:0,printSettings:settings});
        await main.loadURL(index);
        const preview=await main.webContents.executeJavaScript(`(async()=>{
          const wait=async(test)=>{for(let i=0;i<250;i++){const result=test();if(result)return result;await new Promise(r=>setTimeout(r,80))}throw new Error('Photo smoke timeout: '+document.body.innerText.slice(-1500))};
          (await wait(()=>[...document.querySelectorAll('nav button')].find(b=>b.getAttribute('aria-label')==='Print Studio'))).click();
          const select=await wait(()=>document.querySelector('select[aria-label="Order"]'));
          await wait(()=>[...select.options].some(o=>o.value===${JSON.stringify(id)}));
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,${JSON.stringify(id)});select.dispatchEvent(new Event('change',{bubbles:true}));
          const studio=await wait(()=>document.querySelector('.photo-studio-workspace'));
          const button=(text,scope=studio)=>[...scope.querySelectorAll('button')].find(b=>b.textContent.trim()===text&&!b.disabled);
          (await wait(()=>button('Clear selection'))).click();
          await wait(()=>studio.querySelector('.photo-selection-panel small')?.textContent==='0 selected');
          (await wait(()=>button('Select all matching photos'))).click();
          const summary=await wait(()=>{const text=studio.querySelector('.photo-review-panel .panel-head small')?.textContent;return text?.includes('8 prints / 2 sheets')&&text});
          const setCopyCount=(control,value)=>{control.value=String(value);control.dispatchEvent(new Event('change',{bubbles:true}))};
          const layoutCopies=await wait(()=>[...studio.querySelectorAll('label')].find(label=>label.textContent.startsWith('Copies of finished layout'))?.querySelector('select'));
          setCopyCount(layoutCopies,3);
          await wait(()=>studio.querySelector('.photo-review-panel .panel-head small')?.textContent.includes('24 prints / 6 sheets'));
          setCopyCount(layoutCopies,1);
          const photoCopies=await wait(()=>[...studio.querySelectorAll('select[aria-label^="Copies of "]')].find(control=>control.value==='2'));
          setCopyCount(photoCopies,3);
          await wait(()=>studio.querySelector('.photo-review-panel .panel-head small')?.textContent.includes('9 prints / 3 sheets'));
          setCopyCount(photoCopies,2);
          await wait(()=>studio.querySelector('.photo-review-panel .panel-head small')?.textContent.includes('8 prints / 2 sheets'));
          const canvas=await wait(()=>studio.querySelector('.preview canvas:not([hidden])'));
          const first=canvas.toDataURL();
          (await wait(()=>button('More print settings'))).click();
          const settings=await wait(()=>document.querySelector('dialog[open][aria-label="Photo print settings"]'));
          (await wait(()=>[...settings.querySelectorAll('button')].find(b=>b.textContent.startsWith('Fill A4 landscape')))).click();
          await wait(()=>settings.querySelector('.preview small')?.textContent.includes('Landscape')&&studio.querySelector('.photo-review-panel .panel-head small')?.textContent.includes('8 prints / 2 sheets'));
          (await wait(()=>button('Full page: 1 photo per side',settings))).click();
          const sides=await wait(()=>[...settings.querySelectorAll('label')].find(label=>label.textContent.startsWith('Print sides'))?.querySelector('select'));
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(sides,'manualLongEdge');sides.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>studio.querySelector('.photo-review-panel .panel-head small')?.textContent.includes('8 prints / 4 sheets')&&settings.innerText.includes('Sheet 1 / 4 (Front)'));
          (await wait(()=>button('Next',settings))).click();
          await wait(()=>settings.querySelector('.preview canvas:not([hidden])')&&settings.innerText.includes('Sheet 1 / 4 (Back)'));
          settings.querySelector('button[aria-label="Close details"]').click();
          const filter=await wait(()=>[...studio.querySelectorAll('.photo-main-tools select')].find(select=>[...select.options].some(option=>option.value==='mono')));
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(filter,'mono');
          filter.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>[...studio.querySelectorAll('.photo-review-panel [role="status"]')].some(status=>status.textContent.includes('Black & white applied to 2 photos')));
          (await wait(()=>button('Edit photos'))).click();
          const editor=await wait(()=>document.querySelector('dialog[open][aria-label="Edit photos"]'));
          await wait(()=>editor.querySelectorAll('.photo-editor-order-item').length===2);
          editor.querySelector('button[aria-label="Close details"]').click();
          (await wait(()=>document.querySelector('button[title="Shop settings"]'))).click();
          (await wait(()=>button('Print Pricing',document))).click();
          const board=await wait(()=>[...document.querySelectorAll('fieldset')].find(group=>group.querySelector('legend')?.textContent==='Photo print board A4'));
          const fields=[...board.querySelectorAll('input[type="number"]')];
          if(fields.length!==4)throw new Error('Each stock must have four distinct sheet rates.');
          const setRate=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
          fields.forEach((input,index)=>{setRate.call(input,String(10+index));input.dispatchEvent(new Event('input',{bubbles:true}))});
          (await wait(()=>button('Save rates',board.closest('form')))).click();
          await wait(()=>[...document.querySelectorAll('[role="status"],[role="alert"]')].some(status=>status.textContent.includes('Print rates saved')));
          const savedRates=(await window.bloom.call('pricingRules',null)).filter(rule=>rule.media==='Photo board').sort((a,b)=>Number(a.duplex)-Number(b.duplex));
          if(JSON.stringify(savedRates.map(rule=>[rule.policy.mono,rule.policy.colour]))!=='[[1000,1100],[1200,1300]]')throw new Error('Photo board rates did not save independently.');
          return {first,summary,landscapeGridVerified:true,fullPageDuplexVerified:true,singleScreenVerified:true};
        })()`);
        const win=new BrowserWindow(printWindowOptions);lock(win);
        try{
          const prepared=new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Photo preparation timeout')),60000);printViews.set(win.webContents.id,{data:{input:{id,...settings},files:photos},ready:error=>{clearTimeout(timer);error?reject(new Error(error)):resolve()}})});
          await Promise.all([win.loadURL(index+'?print=1'),prepared]);
          const output=await win.webContents.executeJavaScript(`(async()=>{
            const photo=await window.bloom.call('preview',{id:${JSON.stringify(photos.find(photo=>photo.mime==='image/jpeg')!.id)},compatibleImage:true});
            const bitmap=await createImageBitmap(new Blob([photo.bytes],{type:photo.mime}));
            const compatiblePhotoDecoded=photo.mime==='image/png'&&bitmap.width===600&&bitmap.height===400;
            bitmap.close();
            return {compatiblePhotoDecoded,first:document.querySelector('.sheet canvas').toDataURL(),sheets:document.querySelectorAll('.sheet').length,manifest:window.__printManifest};
          })()`);
          if(!output.compatiblePhotoDecoded)throw new Error('The print window could not decode the compatible PNG.');
          if(output.manifest.hasColour||output.manifest.faces.some(Boolean))throw new Error('Black-and-white one-sided photo settings were not applied.');
          if(output.first!==preview.first)throw new Error('Photo preview and prepared output differ.');
          const exported=await win.webContents.printToPDF({preferCSSPageSize:true,printBackground:true,margins:{top:0,bottom:0,left:0,right:0}});await writeFile(join(root,'photo-prepared.pdf'),exported);
          await writeFile(join(root,'photo-smoke.json'),JSON.stringify({photos:photos.length,requestedPrints:8,sheets:output.sheets,previewMatchesPrepared:true,pdfExported:true,physicalPrintingExecuted:false,summary:preview.summary,landscapeGridVerified:preview.landscapeGridVerified,fullPageDuplexVerified:preview.fullPageDuplexVerified,singleScreenVerified:preview.singleScreenVerified}));
          await writeFile(join(root,'photo-studio.png'),(await main.capturePage()).toPNG());
        }finally{printViews.delete(win.webContents.id);win.destroy()}
      }

      if(process.env.BLOOMCONNECT_SMOKE_VISUAL==='1'){
        await engine('customer',{name:'Visual test customer',phone:'',notes:'',tag:'Sample'});
        const docs=await engine<{attachments:{id:string}[]}>('snapshot',null);
        const order=await engine<string>('order',{customer:null,files:[docs.attachments[0].id],copies:1,paper:'A4',colour:false,price:15000,discount:0,charge:0});
        await engine('payment',{id:order,amount:5000,method:'Cash'});
        await engine('rule',{name:'Visual test reply',trigger:'message',keyword:'',actions:['reply'],text:'Thank you for your message.',enabled:false,graph:''});
        await main.loadURL(index);
        const devtools=main.webContents.debugger;
        devtools.attach('1.3');
        await devtools.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
        async function capture(name:string){
          await writeFile(join(root,'visual-progress.txt'),name);
          const screenshot=await main.capturePage();
          if(screenshot.isEmpty())throw new Error('Desktop screenshot was empty: '+name);
          await writeFile(join(root,name+'.png'),screenshot.toPNG());
        }
        const size=(width:number,height:number)=>devtools.sendCommand('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        const routes=['Dashboard','WhatsApp Inbox','Customers','Documents','Automation Engine','Workflow Builder','Auto Replies','Engine Logs','Print Studio','Print Queue','Orders','Print History','Payments','Reports','Settings','Backup'];
        async function navigate(route:string){
          return main.webContents.executeJavaScript(`(async()=>{
            const route=${JSON.stringify(route)};
            for(let i=0;i<120;i++){
              const action=[...document.querySelectorAll('nav[aria-label="Workspace"] button')].find(button=>button.getAttribute('aria-label')===route);
              if(action){action.click();break}
              await new Promise(resolve=>setTimeout(resolve,80));
            }
            for(let i=0;i<100;i++){
              const heading=document.querySelector('main h1');
              if(heading?.textContent===route&&document.querySelector('.page-surface > *'))break;
              await new Promise(resolve=>setTimeout(resolve,60));
            }
            const shell=document.querySelector('.workspace');
            if(document.querySelector('main h1')?.textContent!==route||!shell)throw new Error('Page did not render: '+route);
            if(shell.scrollWidth-shell.clientWidth>3)throw new Error('Page overflows the workspace: '+route);
            if(!document.fonts.check('400 13px "Inter Variable"'))await document.fonts.ready;
          })()`);
        }
        try{
          await size(1366,768);
          for(const route of routes){
            await navigate(route);
            await capture('1366-'+route.toLowerCase().replaceAll(' ','-'));
            await main.webContents.executeJavaScript(`(async()=>{
              const route=${JSON.stringify(route)};
              const checks={'Customers':['Visual test customer','dialog[open]'], 'Orders':[${JSON.stringify(order)},'dialog[open]'],'Payments':['Preview','dialog[open]'],'Print Queue':['Board','.queue-lanes'],'Print Studio':['smoke-sample.pdf','.preview canvas:not([hidden])'],'Workflow Builder':['Visual mode','.react-flow'],'Auto Replies':['Visual test reply','.reply-preview'],'Settings':['Print Pricing','input[type=number]']};
              const check=checks[route];if(!check)return;
              if(route==='Workflow Builder'){
                for(const label of ['Next: Actions','Next: Review']){
                  const next=[...document.querySelectorAll('main button')].find(button=>button.textContent.trim()===label);
                  if(!next)throw new Error('Workflow wizard step did not render.');
                  next.click();await new Promise(resolve=>setTimeout(resolve,70));
                }
              }
              const button=[...document.querySelectorAll('main button')].find(button=>{
                const text=button.textContent.trim();
                return route==='Customers'?text.endsWith(check[0]):route==='Print Studio'?text.startsWith(check[0]):text===check[0];
              });
              if(!button)throw new Error('Control missing: '+route+' '+check[0]);
              button.click();
              for(let i=0;i<75&&!document.querySelector(check[1]);i++)await new Promise(resolve=>setTimeout(resolve,40));
              if(!document.querySelector(check[1]))throw new Error('Control did not open: '+route+' '+check[0]);
              document.querySelector('dialog[open] button[aria-label="Close details"]')?.click();
            })()`);
            if(['Workflow Builder','Print Studio','Auto Replies'].includes(route))await capture('1366-'+route.toLowerCase().replaceAll(' ','-')+'-detail');
          }
          await size(1440,900);await navigate('Documents');await capture('1440-documents');
          await size(1920,1080);await navigate('Dashboard');
          await main.webContents.executeJavaScript(`(async()=>{
            document.querySelector('button[aria-label="Collapse sidebar"]').click();
            for(let i=0;i<60;i++){
              if(document.querySelector('.app-shell').dataset.collapsed==='true'&&document.documentElement.dataset.theme==='dark')return;
              await new Promise(resolve=>setTimeout(resolve,40));
            }
            throw new Error('Expected a collapsed sidebar in dark mode.');
          })()`);
          await capture('1920-dashboard-dark');
          await main.webContents.executeJavaScript(`(async()=>{
            const language=document.querySelector('select[aria-label="Language"]');
            language.value='si';language.dispatchEvent(new Event('change',{bubbles:true}));
            for(let i=0;i<100;i++){
              if(document.querySelector('main h1')?.textContent==='මුල් පිටුව'){await document.fonts.ready;return}
              await new Promise(resolve=>setTimeout(resolve,60));
            }
            throw new Error('The Sinhala navigation did not render.');
          })()`);
          await capture('1920-sinhala');
        }finally{devtools.detach()}
        await writeFile(join(root,'visual.json'),JSON.stringify({routes:routes.length,resolutions:[1366,1440,1920],dark:true,sinhala:true}));
      }
      await writeFile(join(root,'smoke.json'),JSON.stringify({persistedBeforeRun:!!snapshot.settings,rendered,pdfPreview:preview,setup:true}));app.exit(0);
    }catch(error){await writeFile(join(root,'smoke-error.txt'),String(error));app.exit(1)}
  }
}).catch(async error=>{
  if(process.env.BLOOMCONNECT_SMOKE_DIR)await writeFile(join(process.env.BLOOMCONNECT_SMOKE_DIR,'smoke-error.txt'),String(error)).catch(()=>{});
  else dialog.showErrorBox('BloomConnect could not start',error instanceof Error?error.message:'Application startup failed.');
  app.exit(1);
});
app.on('second-instance',()=>{if(startupSplash&&!startupSplash.isDestroyed()&&startupSplash.isVisible()){startupSplash.focus();return}if(main&&!main.isDestroyed()){if(main.isMinimized())main.restore();main.focus()}});
app.on('window-all-closed',()=>app.quit());
let waitingForEngineExit=false;
app.on('before-quit',event=>{
  if(waitingForEngineExit){event.preventDefault();return}
  if(stopping)return;
  stopping=true;
  clearInterval(licenseMonitor);
  licensing?.flush();
  const worker=child;
  if(!worker||worker.exitCode!==null||worker.signalCode!==null)return;
  event.preventDefault();
  waitingForEngineExit=true;
  const finish=()=>{
    clearTimeout(deadline);
    worker.off('exit',finish);
    waitingForEngineExit=false;
    app.quit();
  };
  const deadline=setTimeout(finish,46_000);
  worker.once('exit',finish);
  if(worker.connected)worker.disconnect();
});
