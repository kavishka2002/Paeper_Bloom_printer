import {StudioWhatsAppPicker} from './studio-whatsapp-picker';
import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,FolderOpen,Printer,Save,Ticket} from 'lucide-react';
import {checkPositions,ticketText,type TicketSettings} from '../../packages/printing/ticket-layout';
import type {StudioOutput} from '../../packages/printing/studio-pages';
import {Button,Panel,useData} from './context';
import {openPdf} from './pdf';
import {useWorkspace} from './state';
import './tickets.css';

const defaults:TicketSettings={start:'1',end:'100',digits:3,prefix:'',suffix:'',width:90,size:14,colour:'#111827',sheet:'three',copies:1,positions:[{x:.75,y:.5}]};
async function readArt(file:File,pageNumber=1){
 let pages=1;
 if(file.size>100*1024**2)throw Error('Choose artwork under 100 MB.');
 const canvas=document.createElement('canvas');
 const ctx=canvas.getContext('2d')!;
 if(/\.(pdf|docx)$/i.test(file.name)){
  const input=new Uint8Array(await file.arrayBuffer());
  const bytes=/\.docx$/i.test(file.name)?await window.bloom.call('convertStudioWord',{bytes:input}):input;
  const task=openPdf(bytes);
  try{
   const doc=await task.promise;
   if(await doc.getPermissions())throw Error('Unlock an authorized copy in Protect PDF first.');
   pages=doc.numPages;
   const page=await doc.getPage(pageNumber),box=page.getViewport({scale:1});
   const viewport=page.getViewport({scale:Math.min(300/72,4000/Math.max(box.width,box.height))});
   canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
   await page.render({canvas,viewport}).promise;
  }finally{await task.destroy()}
 }else{
  if(!/\.(png|jpe?g|webp)$/i.test(file.name))throw Error('Choose a PNG, JPEG, WebP, PDF or DOCX file.');
  const image=await createImageBitmap(file);
  try{
   if(image.width*image.height>40000000)throw Error('Choose a photo under 40 megapixels.');
   canvas.width=image.width;canvas.height=image.height;
   ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0);
  }finally{image.close()}
 }
 const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Cannot read artwork.')),'image/png'));
 const bytes=new Uint8Array(await blob.arrayBuffer());
 return {bytes,url:URL.createObjectURL(blob),pages,pageNumber,file,name:file.name,ratio:canvas.height/canvas.width};
}

function SheetPreview({output,pages}:{output:StudioOutput;pages:number}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const [number,go]=useState(1),[error,setError]=useState('');
 const documentTask=useRef<ReturnType<typeof openPdf>>(undefined);
 useEffect(()=>{
  const task=openPdf(output.bytes.slice());
  documentTask.current=task;
  return ()=>{void task.destroy()};
 },[output]);
 useEffect(()=>{
  let active=true;
  const task=documentTask.current!;
  setError('');
  void (async()=>{
   const pdf=await task.promise;
   const page=await pdf.getPage(number);
   if(!active)return;
   const box=page.getViewport({scale:1});
   const viewport=page.getViewport({scale:1200/Math.max(box.width,box.height)});
   const target=canvas.current!;
   target.width=Math.ceil(viewport.width);target.height=Math.ceil(viewport.height);
   await page.render({canvas:target,viewport}).promise;
  })().catch(e=>{if(active)setError(String(e))});
  return ()=>{active=false};
 },[output,number]);
 return <Panel className="stack">
  <div className="panel-head"><h3>Sheet {number} of {pages}</h3>
   {pages>1&&<div className="actions">
    <Button className="quiet" disabled={number===1} onClick={()=>go(1)}>First</Button>
    <Button className="secondary" disabled={number===1} onClick={()=>go(number-1)}>Previous</Button>
    <input aria-label="Sheet number" type="number" min={1} max={pages} style={{width:80}} key={number} defaultValue={number} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}} onBlur={e=>{const n=Math.max(1,Math.min(pages,Math.round(+e.target.value)));e.target.value=String(n);go(n)}}/>
    <Button className="secondary" disabled={number===pages} onClick={()=>go(number+1)}>Next</Button>
    <Button className="quiet" disabled={number===pages} onClick={()=>go(pages)}>Last</Button>
   </div>}
  </div>
  {error&&<p role="alert">{error}</p>}
  <canvas key={number} ref={canvas} aria-label="Numbered sheet preview" style={{maxWidth:'100%',maxHeight:'70vh',margin:'auto',display:'block'}}/>
 </Panel>;
}

export function TicketNumbering({back}:{back:()=>void}){
 const [art,setArt]=useState<Awaited<ReturnType<typeof readArt>>>();
 const [s,set]=useState(defaults),[selected,select]=useState(0),[last,setLast]=useState(false);
 const [output,setOutput]=useState<StudioOutput>(),[busy,setBusy]=useState(''),[error,setError]=useState(''),[status,setStatus]=useState('');
 const input=useRef<HTMLInputElement>(null),worker=useRef<Worker>(undefined);
 const {refresh,data}=useData(),workspace=useWorkspace();
 const [picker,showPicker]=useState(false),[chat,setChat]=useState(workspace.customer);
 const [fileType,setFileType]=useState<'photo'|'pdf'>('photo');
 const [incoming]=useState(workspace.ticketArtwork);
 const preview=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(!incoming)return;
  workspace.set({ticketArtwork:''});
  void openChatArtwork(incoming);
 },[]);
 async function openChatArtwork(id:string){
  let opened=false;
  await run('Opening WhatsApp artwork...',async()=>{
   const original=data.attachments.find(item=>item.id===id);
   if(original?.mime==='application/pdf'){
    const source=await window.bloom.call('fileReference',{id});
    if(source.bytes>100*1024**2)throw Error('Choose a PDF under 100 MB.');
    const response=await fetch(source.url);
    if(!response.ok)throw Error('Could not read this PDF. Download it in WhatsApp Inbox and try again.');
    const name=original.name.replace(/\.pdf$/i,'')+'.pdf';
    applyArt(await readArt(new File([await response.blob()],name,{type:'application/pdf'})));
    setFileType('pdf');opened=true;return;
   }
   const photo=await window.bloom.call('preview',{id,compatibleImage:true});
   const name=(original?.name||'WhatsApp image').replace(/\.[^.]+$/,'')+'.png';
   const next=await readArt(new File([new Uint8Array(photo.bytes)],name,{type:photo.mime}));
   setFileType('photo');applyArt(next);opened=true;
  });
  return opened;
 }
 function applyArt(next:Awaited<ReturnType<typeof readArt>>){
  setArt(next);setLast(false);
  change({width:Math.max(15,Math.min(90,Math.floor(277/next.ratio)))});
 }
 useEffect(()=>()=>{if(art)URL.revokeObjectURL(art.url)},[art]);
 useEffect(()=>()=>worker.current?.terminate(),[]);
 function change(patch:Partial<TicketSettings>){
  set({...s,...patch});setOutput(undefined);setError('');setStatus('');
 }
 async function run(label:string,work:()=>Promise<void>){
  if(busy)return;
  setBusy(label);setError('');setStatus('');
  try{await work()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy('')}
 }
 function load(file?:File){
  if(!file)return;
  void run('Opening artwork...',async()=>{
   const next=await readArt(file);
   applyArt(next);
  });
 }
 let layout:ReturnType<typeof checkPositions>|undefined,problem='';
 try{if(art)layout=checkPositions(s,art.ratio)}catch(e){problem=(e as Error).message}
 const text=ticketText(s,Number(last?s.end:s.start));
 const point=s.positions[selected];
 function move(x:number,y:number){
  change({positions:s.positions.map((p,i)=>i===selected?{x,y}:p)});
 }
 async function prepare(){
  if(output)return output;
  if(!art||!layout)throw Error('Check the ticket settings first.');
   const task=new Worker(new URL('./pdf-workspace-worker.ts',import.meta.url),{type:'module'});
   worker.current=task;
   try{
    const result=await new Promise<StudioOutput>((resolve,reject)=>{
     task.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.result);
     task.onerror=()=>reject(Error('Could not prepare tickets. Try a smaller image or range.'));
     task.postMessage({operation:'tickets',args:[art.bytes,s]});
    });
    setOutput(result);return result;
   }finally{task.terminate();worker.current=undefined}
 }
 const outputActions=<>
    <Button className="secondary" disabled={!layout||!!busy} onClick={()=>void run('Saving...',async()=>{
     const output=await prepare();
     if(await window.bloom.call('saveStudioDocument',{...output,bytes:new Uint8Array(output.bytes)}))setStatus('Numbered PDF saved.');
    })}><Save size={16}/> Save As</Button>
    <Button className="secondary" disabled={!layout||!!busy} onClick={()=>void run('Opening print preview...',async()=>{
     const output=await prepare();
     const id=await window.bloom.call('importStudioPrint',{name:output.name,bytes:new Uint8Array(output.bytes)});
     await refresh();workspace.set({pdfPrintAttachment:id,pdfBatchDraft:[]});
    })}><Printer size={16}/> Print</Button>
 </>;
 return <section className="pdf-workspace stack ticket-tool" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();load(e.dataTransfer.files[0])}}>
  <input ref={input} hidden type="file" accept=".pdf,.docx,.png,.jpg,.jpeg,.webp" onChange={e=>{load(e.target.files?.[0]);e.target.value=''}}/>
  {picker&&<StudioWhatsAppPicker fileType={fileType} setScanType={setFileType} single chat={chat} setChat={setChat} busy={!!busy} failure={error} onClose={()=>showPicker(false)}
   accept={f=>f.status==='Ready'&&(fileType==='pdf'?f.mime==='application/pdf':f.mime.startsWith('image/'))} onOpen={files=>openChatArtwork(files[0].id)}/>}
  <Panel className="studio-pdf-toolbar">
   <div className="actions"><Button disabled={!!busy} className="quiet" onClick={back}><ArrowLeft size={16}/> Tools</Button><h2>Ticket Numbering</h2></div>
   <div className="actions">
    <Button className="secondary" disabled={!!busy} onClick={()=>input.current?.click()}><FolderOpen size={16}/> Open artwork</Button>
    <Button className="secondary" disabled={!!busy} onClick={()=>{setError('');showPicker(true)}}>Open from WhatsApp</Button>
    <Button disabled={!layout||!!busy} onClick={()=>void run('Preparing preview...',async()=>{
     await prepare();requestAnimationFrame(()=>preview.current?.scrollIntoView({block:'start'}));
    })}>Preview</Button>
    {outputActions}
   </div>
  </Panel>
  {(busy||status)&&<p role="status">{busy||status}</p>}
  {(error||problem)&&<p role="alert">{error||problem}</p>}
  {!art?<Panel className="studio-pdf-drop"><Ticket size={34}/><strong>Drop your ticket artwork here</strong>
   <span>JPG, PNG, WebP, PDF or Word DOCX</span>
   <Button disabled={!!busy} onClick={()=>input.current?.click()}>Browse files</Button></Panel>:
  <div className="ticket-layout">
   <Panel className="stack">
    <div className="panel-head"><strong>{art.name}</strong><Button className="quiet" onClick={()=>setLast(!last)}>{last?'Show first':'Show last'}</Button></div>
    {art.pages>1&&<label>Artwork page
     <select aria-label="Artwork page" value={art.pageNumber} disabled={!!busy} onChange={e=>{
      const page=Number(e.target.value);
      void run('Opening page '+page+'...',async()=>{
       const next=await readArt(art.file,page);setArt(next);setOutput(undefined);
      });
     }}>{Array.from({length:art.pages},(_,i)=><option key={i} value={i+1}>Page {i+1} of {art.pages}</option>)}</select>
     <small>Only the selected page will be repeated and numbered.</small>
    </label>}
    <small>Click the artwork to move number {selected+1}. The dashed outline will not print.</small>
    <svg className="ticket-art" role="img" aria-label="Ticket artwork" viewBox={'0 0 1000 '+1000*art.ratio} style={{aspectRatio:String(1/art.ratio),maxWidth:60/art.ratio+'vh'}}
     onClick={e=>{if(busy)return;const b=e.currentTarget.getBoundingClientRect();move((e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height)}}>
     <image href={art.url} width="1000" height={1000*art.ratio}/>
     {s.positions.map((p,i)=>{
      const size=1000*s.size*25.4/72/(layout?.width??Math.max(15,s.width)),width=text.length*.6*size;
      return <g key={i} transform={'translate('+p.x*1000+' '+p.y*art.ratio*1000+')'}>
       {i===selected&&<rect x={-width/2-5} y={-size/2} width={width+10} height={size} fill="none" stroke="#0ea5e9" strokeDasharray="7 4" strokeWidth={2}/>}
       <text textAnchor="middle" fontFamily="Courier New,monospace" fontWeight="bold" fontSize={size} fill={s.colour} y={size*.3} xmlSpace="preserve">{text}</text>
      </g>;
     })}
    </svg>
    <div className="actions">{s.positions.map((_,i)=><Button key={i} className={selected===i?'':'secondary'} onClick={()=>select(i)}>Position {i+1}</Button>)}
     <Button className="secondary" disabled={!!busy||s.positions.length>=6} onClick={()=>{select(s.positions.length);change({positions:[...s.positions,{x:s.positions.length%2?.25:.75,y:[.5,.5,.25,.25,.75,.75][s.positions.length]}]})}}>+ Repeat number</Button>
     {s.positions.length>1&&<Button className="quiet" disabled={!!busy} onClick={()=>{select(0);change({positions:s.positions.filter((_,i)=>i!==selected)})}}>Remove position</Button>}
    </div>
    <div className="ticket-fields">{(['x','y'] as const).map(k=><label key={k}>{k==='x'?'Horizontal':'Vertical'} {Math.round(point[k]*1000)/10}%
     <input type="range" min="0" max="1000" disabled={!!busy} value={Math.round(point[k]*1000)} onChange={e=>{const v=+e.target.value/1000;move(k==='x'?v:point.x,k==='y'?v:point.y)}}/></label>)}</div>
   </Panel>
   <Panel className="stack">
    <h3>Number sequence</h3>
    <fieldset disabled={!!busy} className="ticket-fields">
     {(['start','end'] as const).map(k=><label key={k}>{k==='start'?'Start':'End'}<input inputMode="numeric" maxLength={9} value={s[k]} onChange={e=>{
      const v=e.target.value;if(/^\d*$/.test(v))change({[k]:v,...(k==='start'&&v.startsWith('0')?{digits:v.length}:{})});
     }}/></label>)}
     <label>Prefix<input maxLength={24} placeholder="TKT-" value={s.prefix} onChange={e=>change({prefix:e.target.value})}/></label>
     <label>Suffix<input maxLength={24} placeholder="/26" value={s.suffix} onChange={e=>change({suffix:e.target.value})}/></label>
     <label>Digits<select value={s.digits} onChange={e=>change({digits:+e.target.value})}>{Array.from({length:9},(_,i)=><option key={i} value={i+1}>{'1'.padStart(i+1,'0')}</option>)}</select></label>
     <label>Colour<input type="color" value={s.colour} onChange={e=>change({colour:e.target.value})}/></label>
     <label>Size (pt)<input type="number" min="5" max="96" value={s.size||''} onChange={e=>change({size:+e.target.value})}/></label>
     <label>Copies per number<select value={s.copies} onChange={e=>change({copies:+e.target.value})}>{[1,2,3].map(n=><option key={n}>{n}</option>)}</select></label>
     {(s.sheet==='a4'||s.sheet==='single')&&<label>Width (mm)<input type="number" min="15" max="420" value={s.width||''} onChange={e=>change({width:+e.target.value})}/></label>}
     <label style={{gridColumn:'1/-1'}}>Page layout<select value={s.sheet} onChange={e=>change({sheet:e.target.value as TicketSettings['sheet']})}><option value="two">2 tickets per A4</option><option value="three">3 tickets per A4</option><option value="a4">Fit tickets on A4 by width</option><option value="single">One ticket per page</option></select></label>
    </fieldset>
    {layout&&<div className="ticket-summary"><strong>{ticketText(s,+s.start)} &rarr; {ticketText(s,+s.end)}</strong>
     <div>{layout.count} tickets &middot; {layout.pages} pages</div>
     <small>{+layout.width.toFixed(1)} &times; {layout.height.toFixed(1)} mm &middot; {layout.cols} across, {layout.rows} down</small></div>}
    <small>Use 100% scale when printing to keep the ticket size.</small>
   </Panel>
  </div>}
  <div ref={preview} className="stack">{output&&layout&&<>
   <div className="actions"><strong>{layout.count} tickets</strong>{outputActions}<span role="status">{busy||status}</span></div>
   <SheetPreview output={output} pages={layout.pages}/>
  </>}</div>
 </section>;
}
