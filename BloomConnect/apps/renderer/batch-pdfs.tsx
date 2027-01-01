import {explainPrintBlock,printResult,pdfPrintProgress} from './print-result';
import {maxOrderFiles,maxPdfBatchFiles} from '../../packages/printing/limits';
import {findDocumentProductRate,printProducts} from '../../packages/printing/print-products';
import {SkipAutoMessages} from './print-settings';
import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {ArrowDown,ArrowUp,BookOpen,Printer} from 'lucide-react';
import {calculateBulk,documentPricing,type CalculationInput} from '../../packages/printing/calculation';
import {isPdfPrinter,isVirtualPrinter} from '../../packages/printing/capabilities';
import {planDocument,plannedOutput,type DocumentInfo} from '../../packages/printing/plan';
import {defaultDocumentDpi,maxRasterPixels,rasterPixels} from '../../packages/printing/raster-budget';
import {batchPdfFileSchema,normalizedSettings,type BatchPdfFile} from '../../packages/printing/settings';
import type {PricingRule} from '../../packages/shared/contracts';
import {usePaperPrinter,Button,Panel,PrinterPropertiesButton,money,useData} from './context';
import {ImposedPreview,inspectDocument,needsPixelAnalysis} from './pdf';
import {useWorkspace} from './state';
import {PageLayoutChoices} from './design';
import {paperNames} from '../../packages/printing/paper';
import {BookletWizard,DuplexOptions,DuplexTest,PrintEstimate} from './print-settings';
import {isManualDuplex} from '../../packages/printing/duplex';

const defaults:BatchPdfFile={paper:'A4',copies:1,nup:1,colour:false,landscape:false,duplex:'auto',range:''};
const settingsFor=(printer:string,file:BatchPdfFile)=>{
 const adaptive=file.adaptiveRenderDpi===true||file.renderDpi===undefined;
 return normalizedSettings({
  rotation:0,fit:'contain',layout:'single',...file,printer,
  renderDpi:file.renderDpi??defaultDocumentDpi(file.paper,file.customPaper),
  adaptiveRenderDpi:adaptive
 });
};
function printError(error:unknown){
 return (error instanceof Error?error.message:String(error)).replace(/^Error invoking remote method 'bloom:call':\s*(?:Error:\s*)?/,'');
}

export type BatchPdfEditor={id:string;settings:ReturnType<typeof settingsFor>;apply:(settings:ReturnType<typeof settingsFor>)=>void};
export function BatchPdfStudio({initialFile,initialFiles,onSubmitted,renderEditor,renderBill}:{initialFile?:string;initialFiles?:string[];onSubmitted?:(id:string)=>void;renderEditor:(editor:BatchPdfEditor)=>ReactNode;renderBill:(id:string,onClose:()=>void)=>ReactNode}){
 const {data,refresh,error,printers}=useData(),workspace=useWorkspace();
 const queryClient=useQueryClient();
 const printerStatusId=useId();
 const initial=data.attachments.find(file=>file.id===initialFile);
 const active=initialFile?undefined:data.jobs.find(job=>job.id===workspace.job&&job.printSettings?.batchPdfFiles);
 const [orderId,setOrderId]=useState(active?.id??'');
 const [customer,setCustomer]=useState(active?active.customer_id??'walk-in':initial?initial.customer_id??'walk-in':workspace.customer);
 const {printer,suggested,select:setPrinter}=usePaperPrinter(active?.printSettings?.printer??data.settings?.printer??'','lastDocumentPrinter');
 const [selected,setSelected]=useState<string[]>(active?.files??(initialFiles?.length?initialFiles:(initialFile?[initialFile]:[])));
 const [fileSearch,setFileSearch]=useState('');
 const [fileSettings,setFileSettings]=useState<Record<string,BatchPdfFile>>(active?.printSettings?.batchPdfFiles??{});
 const [editing,setEditing]=useState(active?.files[0]??initialFile??'');
 const [editorOpen,setEditorOpen]=useState(false);
 const [bookletFile,setBookletFile]=useState('');
 const [charge,setCharge]=useState(0),[discount,setDiscount]=useState(0);
 const [infos,setInfos]=useState<Record<string,DocumentInfo>>({});
 const [rules,setRules]=useState<PricingRule[]>();
 const [loadProblem,setLoadProblem]=useState('');
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const submitting=useRef(false);
 const [billOpen,setBillOpen]=useState(false);
 const [refreshingPrinters,setRefreshingPrinters]=useState(false);
 const [submissions,setSubmissions]=useState<string[]>([]);
 const [exports,setExports]=useState<string[]>([]);
 const [pdfDrivers,setPdfDrivers]=useState<string[]>([]);
 const paperPrinters=printers.filter(item=>!isVirtualPrinter(item.name)&&!isVirtualPrinter(item.displayName));
 const preferred=printers.find(item=>item.name===printer);
 const pdfDestination=isPdfPrinter(printer,preferred?.displayName)||pdfDrivers.includes(printer);
 const virtualPrinter=isVirtualPrinter(printer)||isVirtualPrinter(preferred?.displayName??'');
 const owner=customer==='walk-in'?null:customer;
 const [skipAutoMessages,setSkipAutoMessages]=useState(active?.skipAutoMessages??false);
 useEffect(()=>setSkipAutoMessages(active?.skipAutoMessages??false),[owner,active?.id,active?.skipAutoMessages]);
 const files=data.attachments.filter(file=>file.status==='Ready'&&file.mime==='application/pdf'&&file.customer_id===owner);
 const matchedFiles=files.filter(file=>orderId?selected.includes(file.id):file.name.toLowerCase().includes(fileSearch.trim().toLowerCase()));
 const visibleFiles=[...selected.flatMap(id=>matchedFiles.filter(file=>file.id===id)),...matchedFiles.filter(file=>!selected.includes(file.id))];
 const current=selected.includes(editing)?editing:selected[0];
 const currentFile=files.find(file=>file.id===current);
 const currentSettings=fileSettings[current]??defaults;
 const [inspectedKey,setInspectedKey]=useState('');
 const [inspectedCount,setInspectedCount]=useState(0);
 const inspectionKey=JSON.stringify(selected.map(id=>[id,needsPixelAnalysis(fileSettings[id]??defaults)]));
 const savedOrder=data.jobs.find(job=>job.id===orderId);
 useEffect(()=>{void window.bloom.call('pricingRules',null).then(setRules).catch(error)},[]);
 useEffect(()=>{void queryClient.invalidateQueries({queryKey:['printers']})},[queryClient]);
 useEffect(()=>{
  let live=true;
  setLoadProblem('');
  setInspectedCount(0);
  void (async()=>{
   const documents:Record<string,DocumentInfo>={};
   const entries=JSON.parse(inspectionKey) as [string,boolean][];
   let next=0,complete=0;
   const worker=async()=>{
    while(live&&next<entries.length){
     const [id,analyse]=entries[next++];
     documents[id]=await inspectDocument(id,analyse);
     if(live)setInspectedCount(++complete);
    }
   };
   await Promise.all(Array.from({length:Math.min(3,entries.length)},worker));
   if(live){setInfos(documents);setInspectedKey(inspectionKey)}
  })().catch(e=>{if(live){setInfos({});setLoadProblem(e instanceof Error?e.message:String(e))}});
  return()=>{live=false};
 },[inspectionKey]);
 const covered=new Set(submissions);
 const sendingFiles=new Set<string>(),unconfirmedFiles=new Set<string>();
 for(const entry of data.queue){
  if(entry.job_id!==orderId||!['Printing','Submitted','Unconfirmed','Completed'].includes(entry.status))continue;
  const selection=JSON.parse(entry.settings??'{}').fileSelection??selected;
  for(const id of selection)covered.add(id);
  if(entry.status==='Printing')for(const id of selection)sendingFiles.add(id);
  if(entry.status==='Unconfirmed')for(const id of selection)unconfirmedFiles.add(id);
 }
 const remaining=selected.filter(id=>!covered.has(id));
 const firstPendingSettings=remaining.length?fileSettings[remaining[0]]??defaults:undefined;
 useEffect(()=>{
  if(!printer||virtualPrinter||pdfDestination||busy||!firstPendingSettings)return;
  // Query the first job's printer settings while the operator reviews the batch.
  void (async()=>window.bloom.call('printerCapabilities',{
   printer,settings:settingsFor(printer,firstPendingSettings),reuseRecent:true,warmPrintView:true
  }))().catch(()=>{});
 },[printer,virtualPrinter,pdfDestination,busy,firstPendingSettings]);
 const printerProblem=pdfDestination?'Select a paper printer. To save files, use Export options.':savedOrder?.status==='Cancelled'&&!pdfDestination?'Reopen the cancelled order before printing.':!printers.length?'Install or connect a printer in Windows, then click Refresh printers.':!preferred?'Select a paper printer or add one in Windows.':'';
 const ready=rules!==undefined&&inspectedKey===inspectionKey&&selected.length>0&&selected.every(id=>!!infos[id]);
 let problem=loadProblem,quote:ReturnType<typeof calculateBulk>|undefined;
 let calculations:{id:string;settings:CalculationInput}[]=[];
 try{
  if(savedOrder?.calculations?.length){
   quote=calculateBulk(savedOrder.calculations.map(item=>({...item,customer:savedOrder.customer_id})));
  }else if(ready){
   calculations=selected.map(id=>{
    const file=batchPdfFileSchema.parse(fileSettings[id]??defaults);
    const options=settingsFor(printer,file);
    const plan=planDocument(options,infos[id]);
    const method=options.booklet?'booklet':options.poster?.enabled?'poster':options.nup>1?'nup':'ordinary';
    const productRule=options.documentMedia&&findDocumentProductRate(rules,file.paper,options.documentMedia,file.duplex!=='simplex');
    const policy=productRule?.policy??rules.find(rule=>rule.method===method&&rule.paper===file.paper&&rule.duplex===(file.duplex!=='simplex')&&(!rule.media||rule.media==='Default'))?.policy??documentPricing(data.settings!,file.duplex,'sheet',file.paper);
    const mode=options.ink==='auto'||options.ink==='mixed'?'mixed':options.ink==='grayscale'?'grayscale':options.ink==='mono'?'mono':options.ink==='colour'||options.colour?'colour':'mono';
    const colourPages=[...new Set(plan.sides.flatMap(side=>side.placements.filter(p=>p.colour).map(p=>p.page)))];
    return {id,settings:{documentPages:infos[id].pages.length,selectedPages:plan.selected,copies:options.copies,paper:options.paper,
     customPaper:options.customPaper,mode,colourPages,uncertainPages:plan.needsConfirmation?plan.selected.filter(page=>infos[id].pages[page-1].ink==='uncertain'):[],
     pagesPerSide:options.nup,duplex:options.duplex,imposition:method==='booklet'||method==='poster'?method:'ordinary',
     signaturePages:options.signaturePages,binding:options.binding,posterTiles:method==='poster'?plan.sides.map(side=>side.placements[0].page):undefined,pricing:policy}};
   });
   quote=calculateBulk(calculations.map(item=>({...item,customer:owner})));
  }
 }catch(e){problem=e instanceof Error?e.message:String(e)}

 const adjustments={charge:Math.round(charge*100),discount:Math.round(discount*100)};
 const estimatedTotal=quote?quote.finalTotal+adjustments.charge-adjustments.discount:undefined;
 if(!orderId&&!problem){
  if(Object.values(adjustments).some(value=>!Number.isInteger(value)||value<0||value>100000000))problem='Enter a charge and discount between LKR 0 and LKR 1,000,000.';
  else if(estimatedTotal!==undefined&&estimatedTotal<0)problem='Discount cannot exceed the subtotal plus the additional charge.';
 }
 function toggle(id:string,checked:boolean){
  setEditorOpen(false);
  setSelected(previous=>checked?[...previous,id]:previous.filter(file=>file!==id));
  if(checked)setEditing(id);
 }
 function moveFile(id:string,offset:number){
  setSelected(previous=>{
   const from=previous.indexOf(id),to=from+offset;
   if(from<0||to<0||to>=previous.length)return previous;
   const next=[...previous];
   [next[from],next[to]]=[next[to],next[from]];
   return next;
  });
 }
 async function submit(action:'print'|'saveOrder'|'export'='print'){
  const exporting=action==='export';
  const pendingFiles=exporting?selected.filter(id=>!exports.includes(id)):remaining;
  if(submitting.current||!quote||problem||(action==='print'&&(printerProblem||!pendingFiles.length||!exporting&&sendingFiles.size))||(exporting&&!pendingFiles.length))return;
  submitting.current=true;
  setBusy(true);setNotice('');
  let meter:ReturnType<typeof pdfPrintProgress>|undefined;
  let unsubscribe:(()=>void)|undefined;
  let submitted=0;
  let processed=0;
  let sending='';
  const failures:{files:string[];reason:string}[]=[];
  try{
   if(action==='print')meter=pdfPrintProgress(pendingFiles.length,printer);
   const settings=Object.fromEntries(selected.map(id=>[id,batchPdfFileSchema.parse(settingsFor(printer,fileSettings[id]??defaults))]));
   let id=orderId;
   if(!id){
    const base=settingsFor(printer,defaults);
    id=await window.bloom.call('order',{customer:owner,files:selected,copies:base.copies,paper:base.paper,colour:base.colour,price:0,...adjustments,calculations,skipAutoMessages,printSettings:{...base,batchPdfFiles:settings}});
    setOrderId(id);
    if(!initialFile)workspace.set({job:id});
   }
   if(action==='saveOrder'){setNotice('Order '+id+' saved.');return}
   const groups:string[][]=[];
   let lastKey='',sidesInGroup=0,pixelsInGroup=0;
   for(const file of pendingFiles){
    const input=settingsFor(printer,settings[file]);
    const key=JSON.stringify(input);
    const canGroup=!exporting&&!(input.collate&&input.copies>1)&&input.orientation!=='auto'&&!isManualDuplex(input.duplex)&&input.ink!=='auto'&&input.ink!=='mixed';
    const output=canGroup&&infos[file]?plannedOutput(planDocument(input,infos[file])):[];
    const pixels=output.reduce((sum,side)=>sum+rasterPixels(side.width,side.height,input.renderDpi),0);
    // Leave room for the Windows spooler to process the rendered canvases.
    if(output.length&&key===lastKey&&groups.at(-1)!.length<maxPdfBatchFiles&&sidesInGroup+output.length<=200&&pixelsInGroup+pixels<=maxRasterPixels/2){
     groups.at(-1)!.push(file);sidesInGroup+=output.length;pixelsInGroup+=pixels;
    }else{
     groups.push([file]);sidesInGroup=output.length;pixelsInGroup=pixels;lastKey=output.length?key:'';
    }
   }
   for(let index=0;index<groups.length;index++){
    const group=groups[index];
    const [file]=group;
    sending=files.find(item=>item.id===file)?.name??file;
    const progress=group.length===1?String(processed+1):(processed+1)+'–'+(processed+group.length);
    const start=processed;
    meter?.preparing(start+1,sending,submitted);
    unsubscribe?.();
    if(meter&&group.length>1)unsubscribe=window.bloom.onPrintFile?.((order,current)=>{
     const offset=group.indexOf(current);
     if(order===id&&offset>=0)meter?.preparing(start+offset+1,files.find(item=>item.id===current)?.name??current,submitted);
    });
    processed+=group.length;
    setNotice((exporting?'Preparing PDF ':'Preparing and sending PDF ')+progress+' of '+pendingFiles.length+' · '+sending);
    const request={id,...settingsFor(printer,settings[file]),fileSelection:group};
    if(exporting){
     if(!await window.bloom.call('savePrintPdf',request)){
      setNotice(submitted+' PDFs saved. You can resume saving the remaining files.');
      return;
     }
     setExports(previous=>[...previous,file]);
    }else{
     try{
      await window.bloom.call('print',{...request,skipAutoMessages,fastStart:index===0});
      if(!virtualPrinter)localStorage.setItem('lastDocumentPrinter',printer);
     }catch(e){
      const reason=printError(e);
      if(reason.startsWith('Use Save as PDF for the Microsoft Print to PDF device.'))throw e;
      if(group.length>1&&reason.startsWith('Print group preparation failed: ')){
       groups.splice(index,1,...group.map(file=>[file]));
       index--;
       processed-=group.length;
       continue;
      }
      failures.push({files:group,reason});
      meter?.update(submitted,group.length,group.map(id=>files.find(item=>item.id===id)?.name??id).join(', ')+' - '+reason);
      continue;
     }
     setSubmissions(previous=>[...previous,...group]);
     if(onSubmitted)group.forEach(onSubmitted);
    }
    submitted+=group.length;
    meter?.update(submitted);
   }
   const summary=submitted+(exporting?' PDFs saved under order ':' PDFs sent to the print queue under order ')+id+'.';
   const result=[summary,...failures.map(({files:ids,reason})=>
    ids.map(file=>files.find(item=>item.id===file)?.name??file).join(', ')+' — '+reason
   )].join('\n');
   setNotice(result);
   if(!exporting)printResult(printer,submitted+' / '+pendingFiles.length+' PDFs queued\n'+result,failures.length>0);
  }catch(e){
   const reason=printError(e);
   if(reason.startsWith('Use Save as PDF for the Microsoft Print to PDF device.')){
    setPdfDrivers(previous=>previous.includes(printer)?previous:[...previous,printer]);
   }
   if(action==='print')printResult(printer,submitted+' PDFs submitted. '+sending+' '+reason,true);
   setNotice((submitted?submitted+(exporting?' PDFs saved. ':' PDFs submitted. '):'')+(sending?sending+' — ':'')+reason);
  }finally{
   unsubscribe?.();meter?.close();
   try{await refresh();setSubmissions([])}catch(e){error(e)}finally{submitting.current=false;setBusy(false)}
  }
 }
 function updateCurrent(changes:Partial<BatchPdfFile>){
  setFileSettings(previous=>({...previous,[current]:{...(previous[current]??defaults),...changes}}));
 }
 const outstanding=remaining.length;
 const canPrint=!!quote&&!problem&&!busy&&!editorOpen&&!printerProblem&&outstanding>0&&!sendingFiles.size;
 return <div className="studio-workspace batch-pdf-workspace">
  <Panel className="stack"><h2>1. Select PDFs</h2>
   {orderId&&!initialFile&&<Button className="secondary" disabled={busy} onClick={()=>{
    setOrderId('');setCharge(0);setDiscount(0);setSelected([]);setEditing('');setFileSettings({});setFileSearch('');setNotice('');setSubmissions([]);setExports([]);
    workspace.set({job:''});
   }}>New PDF batch</Button>}
   <label>Customer<select value={customer} disabled={busy||!!orderId||!!initialFile} onChange={e=>{setCustomer(e.target.value);setCharge(0);setDiscount(0);setSelected([]);setEditing('');setFileSettings({});setFileSearch('');setEditorOpen(false)}}>
    <option value="">Choose customer</option><option value="walk-in">Walk-in</option>{data.customers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
   </select></label>
   {!orderId&&customer&&<label>Find PDFs<input type="search" value={fileSearch} onChange={e=>setFileSearch(e.target.value)} placeholder="Search by filename"/></label>}
   {!orderId&&<div className="actions"><Button className="secondary" disabled={!customer||!files.length||files.length>maxOrderFiles||busy} onClick={()=>{setSelected(files.map(file=>file.id));setEditing(files[0].id);setFileSearch('');setEditorOpen(false)}}>Select all PDFs</Button><Button className="quiet" disabled={busy||!selected.length} onClick={()=>{setSelected([]);setEditorOpen(false)}}>Clear selection</Button></div>}
   {customer&&files.length>maxOrderFiles&&!orderId&&<small>Select up to {maxOrderFiles} PDFs for one bill.</small>}
   <small role="status">{selected.length} selected. {orderId?'Choose a filename to preview it.':'Tick PDFs to add them. Untick to remove them.'}</small>
   <div className="studio-files">{customer&&visibleFiles.map(file=><div className="check batch-pdf-file" key={file.id}>
    <input id={printerStatusId+file.id} type="checkbox" aria-label={'Include '+file.name} checked={selected.includes(file.id)} disabled={busy||!!orderId||selected.length>=maxOrderFiles&&!selected.includes(file.id)} onChange={e=>toggle(file.id,e.target.checked)}/>
    {selected.includes(file.id)?<Button className="quiet batch-pdf-file" aria-pressed={current===file.id} onClick={()=>{if(current!==file.id)setEditorOpen(false);setEditing(file.id)}}>{file.name}</Button>:<label htmlFor={printerStatusId+file.id}>{file.name}</label>}
    {!orderId&&selected.includes(file.id)&&selected.length>1&&<div className="batch-file-order">
     <Button className="quiet" disabled={busy||editorOpen||selected[0]===file.id} aria-label={'Move '+file.name+' earlier'} onClick={()=>moveFile(file.id,-1)}><ArrowUp size={13}/></Button>
     <Button className="quiet" disabled={busy||editorOpen||selected.at(-1)===file.id} aria-label={'Move '+file.name+' later'} onClick={()=>moveFile(file.id,1)}><ArrowDown size={13}/></Button>
    </div>}
   </div>)}</div>
   {customer&&!visibleFiles.length&&<small>{fileSearch?'No PDFs match the filename search.':'No ready PDFs for this customer.'}</small>}
  </Panel>
  <Panel className="stack live-sheet"><h2>Print preview</h2>
   {currentFile&&<strong className="batch-pdf-file">{currentFile.name}</strong>}
   {currentFile&&infos[current]&&<ImposedPreview id={current} input={{id:orderId||'preview',...settingsFor(printer,currentSettings)}}/>}
   {quote&&<div className="table-wrap"><table><thead><tr><th>PDF</th><th>Paper</th><th>Copies</th><th>Sheets</th><th>Amount</th></tr></thead><tbody>{quote.files.map(item=><tr key={item.id}><td className="batch-pdf-file">{files.find(file=>file.id===item.id)?.name}</td><td>{(fileSettings[item.id]??defaults).paper}</td><td>{(fileSettings[item.id]??defaults).copies}</td><td>{item.calculation.totalPhysicalSheets}</td><td>{money(item.calculation.finalTotal)}</td></tr>)}</tbody></table></div>}
  </Panel>
  <Panel className="stack batch-pdf-actions"><h2>2. Print settings</h2>
   {currentFile&&!editorOpen&&<div className="actions batch-layout-actions">
    <Button className="secondary" disabled={busy||!!orderId} aria-pressed={!!currentSettings.booklet} onClick={()=>{
     const paper=['A3','A4','A5','Custom'].includes(currentSettings.paper)?currentSettings.paper:'A4';
     updateCurrent({paper,booklet:true,nup:2,landscape:true,orientation:'landscape',duplex:'shortEdge',grid:undefined,poster:undefined,documentFrame:undefined,handoutNotes:false});
    }}><BookOpen size={15}/> Booklet</Button>
    {currentSettings.booklet&&<>
     <Button className="quiet" disabled={busy||!!orderId} onClick={()=>setBookletFile(bookletFile===current?'':current)}>{bookletFile===current?'Close booklet settings':'Booklet settings'}</Button>
     <Button className="quiet" disabled={busy||!!orderId} onClick={()=>{setBookletFile('');updateCurrent({booklet:false,nup:1,duplex:'simplex',landscape:false,orientation:'portrait'})}}>Normal layout</Button>
    </>}
   </div>}
   {currentFile&&currentSettings.booklet&&bookletFile===current&&!orderId&&!editorOpen&&<BookletWizard key={current} document={currentFile.name}
    settings={{id:'preview',...settingsFor(printer,currentSettings)}} onClose={()=>setBookletFile('')} apply={updateCurrent}/>}
   <div className={editorOpen?'stack batch-setting-controls editing':'stack batch-setting-controls'}>
   {currentFile?<><strong className="batch-pdf-file">{currentFile.name}</strong>
   {!editorOpen&&<>
    <fieldset className="form-grid" disabled={busy||!!orderId}>
     <label>Print type<select value={printProducts.find(product=>product.media===currentSettings.documentMedia&&product.paper===currentSettings.paper)?.label??''} onChange={e=>{
      const product=printProducts.find(item=>item.label===e.target.value);
      updateCurrent({documentMedia:product?.media,...(product&&{paper:product.paper,customPaper:undefined,colour:true,ink:'legacy' as const})});
     }}><option value="">Standard document</option>{printProducts.map(product=><option key={product.label}>{product.label}</option>)}</select></label>
     <label>Paper size<select aria-label="Paper size" value={currentSettings.paper} onChange={e=>updateCurrent({paper:e.target.value as BatchPdfFile['paper']})}>{paperNames.filter(paper=>paper!=='Custom'||currentSettings.customPaper).map(paper=><option key={paper}>{paper}</option>)}</select></label>
     <label>Copies<input type="number" min={1} max={100} value={currentSettings.copies} onChange={e=>updateCurrent({copies:Math.min(100,Math.max(1,Math.trunc(e.target.valueAsNumber||1)))})}/></label>
     <label>Ink<select value={currentSettings.ink&&currentSettings.ink!=='legacy'?currentSettings.ink:currentSettings.colour?'colour':'mono'} onChange={e=>{const ink=e.target.value as BatchPdfFile['ink'];updateCurrent({ink,colour:ink==='colour'})}}>
      <option value="mono">Black &amp; white</option><option value="colour">Colour</option><option value="grayscale">Grayscale</option><option value="mixed">Mixed</option><option value="auto">Automatic</option>
     </select></label>
     <label>Print sides<select aria-label="Print sides" value={currentSettings.duplex} disabled={currentSettings.poster?.enabled} onChange={e=>updateCurrent({duplex:e.target.value as BatchPdfFile['duplex']})}>
      <DuplexOptions allowOff={!currentSettings.booklet}/>
     </select></label>
     <label>Orientation<select aria-label="Orientation" value={currentSettings.orientation==='auto'?'auto':currentSettings.landscape?'landscape':'portrait'} disabled={currentSettings.booklet} onChange={e=>{
      const orientation=e.target.value as BatchPdfFile['orientation'];
      updateCurrent({orientation,landscape:orientation==='landscape'});
     }}><option value="portrait">Portrait</option><option value="landscape">Landscape</option><option value="auto" disabled={currentSettings.scaling==='printable'}>Auto</option></select></label>
     <label>Pages to print<input maxLength={2000} value={currentSettings.pageMode==='current'?String(currentSettings.currentPage??1):currentSettings.range} placeholder="All pages, or 1-3, 5" onChange={e=>updateCurrent({range:e.target.value,pageMode:e.target.value.trim()?'range':'all'})}/></label>
    </fieldset>
    <fieldset className="stack" disabled={busy||!!orderId}>
     <legend>Pages per side</legend>
     <PageLayoutChoices value={currentSettings.booklet||currentSettings.poster?.enabled||currentSettings.grid?0:currentSettings.nup??1} landscape={currentSettings.landscape} change={nup=>updateCurrent({nup,booklet:false,grid:undefined,poster:undefined,documentFrame:undefined,handoutNotes:false})}/>
     <small>Example: Choose 4 pages to print four PDF pages on each side of the sheet.</small>
    </fieldset>
   </>}
    <div className="actions">
     <Button className="secondary" disabled={busy||!!orderId} aria-expanded={editorOpen} onClick={()=>setEditorOpen(!editorOpen)}>{editorOpen?'Cancel advanced edits':'Advanced settings'}</Button>
     <Button className="quiet" disabled={selected.length<2||editorOpen} onClick={()=>setEditing(selected[(selected.indexOf(current)+1)%selected.length])}>Next PDF</Button>
    </div>
    {editorOpen&&<div className="batch-inline-editor">{renderEditor({id:current,settings:settingsFor(printer,currentSettings),apply:settings=>{
     setFileSettings(previous=>({...previous,[current]:batchPdfFileSchema.parse(settings)}));
     setPrinter(settings.printer);setEditorOpen(false);
     void window.bloom.call('pricingRules',null).then(setRules).catch(error);
    }})}</div>}
   </>:<small>Select a PDF to see its preview and settings.</small>}</div>
   <h2>3. Print and bill</h2>
   <fieldset disabled={busy||editorOpen}><label>Output printer<select aria-label="Output printer" value={printer} onChange={e=>setPrinter(e.target.value)}>
    {!printer&&<option value="">{printers.length?'Select a printer':'No Windows printer available'}</option>}
    {printers.map(item=><option key={item.name} value={item.name}>{item.displayName||item.name}{item.isDefault?' (default)':''}{isVirtualPrinter(item.name)||isVirtualPrinter(item.displayName)||pdfDrivers.includes(item.name)?' (virtual)':''}</option>)}
   </select></label></fieldset>
   <div className="actions">
   {(!preferred||virtualPrinter||pdfDestination)&&suggested&&suggested!==printer&&<Button className="secondary" disabled={busy||editorOpen} onClick={()=>setPrinter(suggested)}>Use {suggested}</Button>}
   {!paperPrinters.length&&<Button className="secondary" disabled={busy} onClick={()=>void window.bloom.call('openPrinterSettings',null).catch(error)}>Open Windows printer settings</Button>}
   <Button className="secondary" disabled={busy||refreshingPrinters} onClick={async()=>{
    setRefreshingPrinters(true);
    try{setPdfDrivers([]);await queryClient.invalidateQueries({queryKey:['printers']},{throwOnError:true})}catch(e){error(e)}finally{setRefreshingPrinters(false)}
   }}>{refreshingPrinters?'Refreshing printers…':'Refresh printers'}</Button>
   </div>
   {currentFile&&currentSettings.duplex!=='simplex'&&<DuplexTest settings={settingsFor(printer,currentSettings)} unavailable={busy||virtualPrinter||pdfDestination||!!printerProblem}/>}
   {printerProblem&&<small id={printerStatusId} role="status">{printerProblem}</small>}
   {!printerProblem&&pdfDestination&&<small id={printerStatusId}>Microsoft Print to PDF saves files. Select a physical printer for paper output.</small>}
   {!printerProblem&&virtualPrinter&&!pdfDestination&&<small id={printerStatusId}>This destination receives the prepared pages in order. Choose a physical printer for paper output.</small>}
   <PrintEstimate subtotal={quote?.finalTotal} total={savedOrder?.total??(problem?undefined:estimatedTotal)} label={orderId?'Order total':'Combined bill'}
    adjustments={savedOrder?.printSettings?.orderAdjustments} editable={!orderId?{charge,discount,setCharge,setDiscount,disabled:busy}:undefined}/>
   {notice&&<p role="status" style={{whiteSpace:'pre-line'}}>{notice}</p>}
   {!pdfDestination&&owner&&<SkipAutoMessages value={skipAutoMessages} change={setSkipAutoMessages} disabled={busy||editorOpen}/>}
   <PrinterPropertiesButton printer={printer} disabled={busy||editorOpen}/>
   <Button disabled={busy||editorOpen} data-blocked={!canPrint} aria-busy={busy} aria-describedby={printerProblem||pdfDestination||virtualPrinter?printerStatusId:undefined} onClick={()=>canPrint?void submit():explainPrintBlock(printer,printerProblem||problem||(!selected.length?'Select PDFs first.':sendingFiles.size?'A print submission is in progress.':unconfirmedFiles.size?'Check the unconfirmed submission in Print Queue before retrying.':!outstanding?'All selected PDFs have already been submitted.':'Waiting for page counts and prices.'))}><Printer size={17}/>{orderId&&remaining.length&&remaining.length<selected.length?'Print remaining PDFs':'Print Now'}</Button>
   {savedOrder&&<Button className="secondary" disabled={busy} onClick={()=>setBillOpen(true)}>View or send combined bill</Button>}
   {!orderId&&<Button className="quiet" disabled={!quote||!!problem||busy||editorOpen} onClick={()=>void submit('saveOrder')}>Save order for later</Button>}
   {orderId&&<small>Order {orderId} · {outstanding} PDFs remaining to send{!pdfDestination&&sendingFiles.size>0&&(' · '+sendingFiles.size+' in progress')}</small>}
   {!pdfDestination&&unconfirmedFiles.size>0&&<small>{unconfirmedFiles.size} PDFs need verification. Check the Windows print queue and the printer output. If nothing was queued or printed, close the Unconfirmed submission in Print Queue to make its PDFs available to send again.</small>}
   <details><summary>Export options</summary><Button className="quiet" disabled={!quote||!!problem||busy||editorOpen||selected.every(id=>exports.includes(id))} onClick={()=>void submit('export')}>Save prepared PDFs</Button></details>
   {problem&&<p role="alert">{problem}</p>}
   {!problem&&selected.length>0&&!ready&&<small role="status">PDFs checked {inspectedCount} of {selected.length}. Preparing print estimate…</small>}
  </Panel>
  {billOpen&&savedOrder&&renderBill(savedOrder.id,()=>setBillOpen(false))}
 </div>;
}
