import {maxOrderFiles} from '../../packages/printing/limits';
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Ticket,Image as PhotoIcon,Maximize2,Download,QrCode,MessageCircle,ContactRound,UserRound,Check,CheckCheck,Send,RefreshCw,Search,FileText,Plus,Printer,ScanLine,ShoppingBag,Users,Wallet} from 'lucide-react';
import {DetailDrawer,StatCard,Tabs} from './design';
import type {Attachment,Customer} from '../../packages/shared/contracts';
import {useData,Panel,Button,Badge,Table,Empty,match,money,name,stamp,orderStatusLabels} from './context';
import {useWorkspace} from './state';
import {DocumentPreview,DocumentThumbnail,documentPageCount} from './pdf';
import {ScannerDialog} from './scanner';
import {inboxDate,inboxMessageGroups,unreadInboxMessage,visibleInboxMessage} from './inbox-messages';
const noCount=()=>{};
const formatBytes=(bytes:number)=>bytes>=1024**3?`${(bytes/1024**3).toFixed(2)} GB`:bytes>=1024**2?`${(bytes/1024**2).toFixed(1)} MB`:`${Math.ceil(bytes/1024)} KB`;
function ContactAvatar({customer,account}:{customer:Customer;account?:string}){
 const ref=useRef<HTMLSpanElement>(null),[visible,setVisible]=useState(false);
 useEffect(()=>{
  if(!account||!ref.current)return;
  const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting));
  observer.observe(ref.current);
  return ()=>observer.disconnect();
 },[account]);
 const {data:photo}=useQuery({queryKey:['webAvatar',account,customer.id],enabled:!!account&&visible,
  queryFn:()=>window.bloom.call('webAvatar',{id:customer.id}),staleTime:300000,gcTime:300000,retry:false});
 const initials=customer.name.trim().split(/\s+/).filter(word=>/^\p{L}/u.test(word)).slice(0,2).map(word=>word[0]).join('');
 return <span ref={ref} className="avatar" aria-hidden="true">{photo?<img src={photo} alt=""/>:initials||<UserRound size={21}/>}</span>
}
const chatLabels:Record<string,string>={ptt:'Voice message',image:'Photo',video:'Video',audio:'Audio',document:'Document',sticker:'Sticker',call_log:'Call',album:'Photo album',groups_v4_invite:'Group invitation'};
function Delivery({status}:{status:string}){
 const Icon=status==='read'||status==='delivered'?CheckCheck:Check;
 return ['sent','delivered','read','accepted'].includes(status)?<span className="delivery" data-status={status} aria-label={status} title={status}><Icon size={16}/></span>:status==='history'?null:<span>{status}</span>
}
export function InboxView(){
 const {data,run,refresh,error}=useData(),state=useWorkspace(),[unread,setUnread]=useState(false),[query,setQuery]=useState(''),[draft,setDraft]=useState('');
 const selectedCustomer=data.customers.find(c=>c.id===state.customer);
 const accountScoped=data.connection.mode==='web'||['Connected','API reachable'].includes(data.connection.status);
 const webConnected=data.connection.mode==='web'&&data.connection.status==='Connected';
 const account=webConnected?data.connection.phone||'web':undefined;
 const selectedInInbox=selectedCustomer&&(!accountScoped||data.messages.some(message=>message.customer_id===selectedCustomer.id&&visibleInboxMessage(message)))?selectedCustomer:undefined;
 const latestCustomer=!selectedInInbox?data.messages.findLast(visibleInboxMessage)?.customer_id:undefined;
 const active=selectedInInbox??data.customers.find(customer=>customer.id===latestCustomer);
 const [showLink,setShowLink]=useState(false);
 const canStartLink=['Disconnected','Connection Failed','QR Expired'].includes(data.connection.status);
 function linkDevice(){
  setShowLink(true);
  if(canStartLink)void run('webConnect',null);
 }
 useEffect(()=>{if(webConnected)setShowLink(false)},[webConnected]);
 const [syncingChat,setSyncingChat]=useState('');
 const [chatSync,setChatSync]=useState<{id:string;text:string}>();
 const [selectedFiles,setSelectedFiles]=useState<string[]>([]);
 const [previewFileId,setPreviewFileId]=useState('');
 const [previewError,setPreviewError]=useState<{id:string;message:string}>();
 const previewDownloadError=previewError?.id===previewFileId?previewError.message:'';
 const filePreview=data.attachments.find(file=>file.id===previewFileId);
 const [detailsCustomer,setDetailsCustomer]=useState('');
 const [sending,setSending]=useState(false);
 const [convertingOffice,setConvertingOffice]=useState('');
 async function printOffice(file:Attachment){
  if(convertingOffice)return;
  setConvertingOffice(file.id);
  try{
   const id=await window.bloom.call('convertDocument',{id:file.id,mode:'pages',includeHidden:false});
   await refresh();
   setPreviewFileId('');setDetailsCustomer('');state.set({pdfPrintAttachment:id,pdfBatchDraft:[]});
  }catch(e){error(e)}finally{setConvertingOffice('')}
 }
 const customerFiles=active?data.attachments.filter(file=>file.customer_id===active.id):[];
 const promoted=useRef(new Set<string>());
 useEffect(()=>{promoted.current.clear()},[account,active?.id]);
 useEffect(()=>{
  if(!webConnected||!active)return;
  const printable=new Set(data.messages.filter(m=>m.customer_id===active.id&&m.direction==='incoming'&&(m.kind==='image'||m.kind==='document')).map(m=>m.id));
  // Limit promotion to the most recent files, including the other members of a photo album.
  for(const file of customerFiles.filter(f=>f.message_id&&printable.has(f.message_id)).slice(0,12)){
   if(!['Pending','Failed'].includes(file.status)||promoted.current.has(file.id))continue;
   promoted.current.add(file.id);
   void window.bloom.call('retryMedia',{id:file.id,visible:true}).catch(()=>{});
  }
 },[webConnected,active?.id,data.attachments,data.messages]);
 const picked=customerFiles.filter(file=>selectedFiles.includes(file.id)&&file.status==='Ready');
 const selectedPdfs=picked.filter(file=>file.mime==='application/pdf');
 const selectedPhotos=picked.filter(file=>file.mime.startsWith('image/'));
 const incomingIds=new Set(data.messages.filter(message=>message.customer_id===active?.id&&message.direction==='incoming').map(message=>message.id));
 const customerOrders=new Map(data.jobs.filter(order=>order.customer_id===active?.id).map(order=>[order.id,order]));
 const submittedPdfs=new Set<string>();
 for(const entry of data.queue){
  const order=customerOrders.get(entry.job_id);
  if(!order||!['Printing','Submitted','Unconfirmed','Completed'].includes(entry.status))continue;
  try{
   const ids:unknown=JSON.parse(entry.settings??'null')?.fileSelection;
   for(const id of Array.isArray(ids)?ids:order.files)submittedPdfs.add(id);
  }catch{for(const id of order.files)submittedPdfs.add(id)}
 }
 const latestPdfs=customerFiles.filter(file=>file.status==='Ready'&&file.mime==='application/pdf'&&file.message_id&&incomingIds.has(file.message_id)&&!submittedPdfs.has(file.id));
 const latestPdfBatch=latestPdfs.slice(0,maxOrderFiles).reverse();
 function toggleFile(id:string,checked:boolean){
  setSelectedFiles(items=>checked?(items.includes(id)?items:[...items,id]):items.filter(item=>item!==id));
 }
 function openPrintFiles(files:Attachment[],batch=false){
  if(!active||!files.length)return;
  const limit=files[0].mime==='application/pdf'?maxOrderFiles:40;
  if(files.length>limit){error(new Error('Select up to '+limit+' files for one order.'));return}
  const ids=files.map(file=>file.id);
  setDetailsCustomer('');
  if(files[0].mime==='application/pdf')state.set({pdfPrintAttachment:ids[0],pdfBatchDraft:batch||ids.length>1?ids:[]});
  else state.set({view:'Print Studio',job:'',customer:active.id,photoStudio:true,photoDraft:ids,lightenPhotoDraft:false});
 }
 function numberTickets(file:Attachment){
  setPreviewFileId('');
  state.set({view:'PDF Studio',ticketArtwork:file.id,pdfPrintAttachment:'',pdfBatchDraft:[]});
 }
 function showFile(file:Attachment){
  if(['Ready','Needs conversion','Downloaded','Pending','Downloading','Failed','Cancelled','Available to download'].includes(file.status)){
   setDetailsCustomer('');setPreviewError(undefined);setPreviewFileId(file.id);
   if(['Failed','Cancelled','Available to download','Pending'].includes(file.status))void window.bloom.call('retryMedia',{id:file.id})
    .then(()=>refresh()).catch(e=>setPreviewError({id:file.id,message:e instanceof Error?e.message:String(e)}));
  }
  else state.set({attachment:file.id,view:'Documents'});
 }
 const messagesByCustomer=useMemo(()=>{
  const grouped=new Map<string,typeof data.messages>();
  for(const message of data.messages)if(visibleInboxMessage(message)){
   const list=grouped.get(message.customer_id)??[];
   list.push(message);grouped.set(message.customer_id,list);
  }
  return grouped;
 },[data.messages]);
 const filesByMessage=useMemo(()=>{
  const grouped=new Map<string,Attachment[]>();
  for(const file of data.attachments)if(file.message_id){
   const files=grouped.get(file.message_id)??[];
   files.push(file);
   grouped.set(file.message_id,files);
  }
  return grouped;
 },[data.attachments]);
 async function loadChatDocuments(id:string){
  if(syncingChat)return;
  setSyncingChat(id);setChatSync(undefined);
  try{
   const result=await window.bloom.call('webChatSync',{id});
   await refresh();
   const text=result.messages+' messages and '+result.documents+' attachments returned by WhatsApp.';
   setChatSync({id,text:text+(result.partial?' WhatsApp could only return history already loaded in this session.':'')});
  }catch(e){error(e)}finally{setSyncingChat('')}
 }
 const matchingChats=data.customers.map(c=>{
  const list=messagesByCustomer.get(c.id)??[];
  return {c,list,count:list.filter(unreadInboxMessage).length};
 }).filter(({c,list,count})=>list.length>0&&match(query,c.name,c.phone))
  .sort((a,b)=>(b.list.at(-1)?.created??b.c.last).localeCompare(a.list.at(-1)?.created??a.c.last));
 const unreadChats=matchingChats.filter(item=>item.count>0);
 const conversations=unread?unreadChats:matchingChats;
 const messages=messagesByCustomer.get(active?.id??'')??[];
 const groups=useMemo(()=>inboxMessageGroups(messages,message=>message.kind==='image'||
  !!filesByMessage.get(message.id)?.some(file=>file.mime.startsWith('image/'))),[messages,filesByMessage]);
 const now=new Date();
 const history=useRef<HTMLDivElement>(null), followNewest=useRef(true), openedCustomer=useRef<string|undefined>(undefined);
 const newest=messages.at(-1)?.id;
 const firstUnread=messages.find(unreadInboxMessage)?.id;
 const [unreadAnchor,setUnreadAnchor]=useState<{customer:string;message:string}|null>(null);
 const firstUnreadMarker=useRef<HTMLDivElement>(null);
 const selectedChat=active?.id===state.customer?active?.id:undefined;
 const unreadInChat=messages.filter(unreadInboxMessage);
 const unreadKey=unreadInChat.map(message=>message.id).join('|');
 useEffect(()=>{
  if(!selectedChat||!unreadKey)return;
  const mark=()=>{if(document.hasFocus()&&!document.hidden)void run('read',{id:selectedChat})};
  mark();window.addEventListener('focus',mark);
  return ()=>window.removeEventListener('focus',mark);
 },[selectedChat,unreadKey]);
 useLayoutEffect(()=>{
  if(openedCustomer.current!==selectedChat){
   openedCustomer.current=selectedChat;
   followNewest.current=true;
   if(selectedChat&&firstUnread){
    setUnreadAnchor({customer:selectedChat,message:firstUnread});
    const area=history.current;
    const marker=firstUnreadMarker.current;
    if(area&&marker){
     area.scrollTop+=marker.getBoundingClientRect().top-area.getBoundingClientRect().top;
     followNewest.current=area.scrollHeight-area.scrollTop-area.clientHeight<60;
    }
    return;
   }
   setUnreadAnchor(null);
  }
  if(history.current&&followNewest.current)history.current.scrollTop=history.current.scrollHeight;
 },[active?.id,newest,selectedChat]);
 const connected=webConnected||data.connection.status==="API reachable";
 return <div className="stack whatsapp-inbox" data-connected={connected}>
 {!connected&&<div className="connection inbox-connection">
  <div role="status"><strong>WhatsApp · {data.connection.status}</strong>{data.connection.detail&&<small>{data.connection.detail}</small>}</div>
  {(data.connection.mode==='web'||data.connection.status==='Disconnected')&&data.connection.status!=='Logging Out'&&<Button onClick={linkDevice}><QrCode size={16}/>{data.connection.qr?'Show QR code':canStartLink?'Link with QR':'View connection'}</Button>}
  <Button className="secondary" onClick={()=>state.set({view:'Automation Engine'})}>Connection settings</Button>
 </div>}
 {showLink&&!connected&&<DetailDrawer title="Link WhatsApp" onClose={()=>setShowLink(false)}>
  <div className="stack">
   <p role="status">{data.connection.status}</p>
   {data.connection.qr?<><img className="whatsapp-qr" src={data.connection.qr} alt="WhatsApp Web linking QR code" width={400} height={400}/><p>On your phone, open WhatsApp, choose Linked devices, then Link a device.</p></>:<p>{data.connection.detail||'Checking your saved session?'}</p>}
   {canStartLink&&<Button onClick={linkDevice}>Request a fresh QR code</Button>}
  </div>
 </DetailDrawer>}
 <div className="inbox-layout panel">
 <aside className="conversation-list"><div className="padded stack">
  <div className="inbox-heading"><h2><MessageCircle size={20}/> Chats</h2>
   {webConnected&&<Button className="secondary" disabled={data.connection.sync?.startsWith("Syncing")} onClick={()=>void run("webSync",null)} title={data.connection.sync||'Sync recent chats'}><RefreshCw size={14}/> Sync recent chats</Button>}
  </div>
  {webConnected&&data.connection.sync&&!(messagesByCustomer.size&&data.connection.sync.startsWith('No direct chats'))&&<small role="status">{data.connection.sync}</small>}
  <div className="inbox-search"><Search size={15}/><input type="search" aria-label="Find a conversation" placeholder="Search name or number" value={query} onChange={e=>setQuery(e.target.value)}/></div>
  <div className="chat-filters" role="group" aria-label="Filter conversations">
   <button type="button" aria-pressed={!unread} onClick={()=>setUnread(false)}>All chats</button>
   <button type="button" aria-pressed={unread} onClick={()=>setUnread(true)}>Unread <span>{unreadChats.length}</span></button>
  </div>
 </div>
 {conversations.map(({c,list,count})=><button key={c.id} aria-current={active?.id===c.id} data-unread={count>0} className={'conversation '+(active?.id===c.id?'selected':'')} onClick={()=>{state.set({customer:c.id});setDraft('');setSelectedFiles([]);setPreviewFileId('')}}><ContactAvatar customer={c} account={account}/>
 <span className="chat-summary"><strong>{c.name||c.phone}</strong>
 <small>{list.at(-1)?.direction==='outgoing'&&<Delivery status={list.at(-1)!.status}/>}{list.at(-1)?.body||chatLabels[list.at(-1)!.kind]||list.at(-1)?.kind}</small></span>
 <span className="chat-meta"><time title={stamp(list.at(-1)!.created)}>{inboxDate(list.at(-1)!.created,now)==='Today'?new Date(list.at(-1)!.created).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}):new Date(list.at(-1)!.created).toLocaleDateString(undefined,{day:'numeric',month:'short'})}</time>{count>0&&<i className="unread unread-count" aria-label={count+" unread"}>{count}</i>}</span></button>)}
 {!conversations.length&&(unread?<Empty title="No unread chats"/>:<Empty title="No conversations found"><p>Search for a customer by name or number, or sync recent chats after connecting.</p></Empty>)}</aside>
 <section className="chat">{active?<><div className="chat-title"><ContactAvatar customer={active} account={account}/><div><strong>{active.name||active.phone}</strong>{active.name!==active.phone&&<p>{active.phone}</p>}</div><div className="actions chat-title-actions">
 <label className="check quick-pdf-toggle" title="Open print preview for new PDFs"><input type="checkbox" checked={state.autoPdfPrint} onChange={event=>{const enabled=event.target.checked;localStorage.setItem('autoPdfPrint',enabled?'on':'off');state.set({autoPdfPrint:enabled})}} aria-label="Open print preview for new PDFs"/> Auto-preview PDFs</label>
 <Button disabled={!latestPdfBatch.length} onClick={()=>openPrintFiles(latestPdfBatch,true)} title={latestPdfBatch.length?'Open the latest received PDFs in print preview':'No received PDFs ready to print'}><Printer size={15}/> Print latest PDFs{latestPdfBatch.length>0&&' ('+latestPdfBatch.length+')'}</Button>
 {webConnected&&<Button className="secondary" disabled={!!syncingChat} onClick={()=>void loadChatDocuments(active.id)} title="Load available messages and files from this chat"><RefreshCw size={15}/>{syncingChat===active.id?'Syncing?':'Sync chat'}</Button>}
 <Button className="secondary" onClick={()=>setDetailsCustomer(active.id)}><ContactRound size={15}/> Customer details</Button>
 </div></div>
 {chatSync?.id===active.id&&<div className="actions" role="status"><small>{chatSync.text}</small><Button className="quiet" onClick={()=>setChatSync(undefined)}>Dismiss</Button></div>}
 <div ref={history} className="chat-history" onScroll={e=>{const area=e.currentTarget;followNewest.current=area.scrollHeight-area.scrollTop-area.clientHeight<60}}>{groups.map((group,index)=>{
 const first=group[0];
 const day=inboxDate(first.created,now);
 const previousDay=index>0?inboxDate(groups[index-1][0].created,now):undefined;
 const unreadId=unreadAnchor?.customer===active.id?unreadAnchor.message:firstUnread;
 const showUnread=!!firstUnread&&group.some(message=>message.id===unreadId);
 const photoGroup=group.flatMap(message=>(filesByMessage.get(message.id)??[]).filter(file=>
  file.mime.startsWith('image/')||(!file.mime&&message.kind==='image')));
 const isAlbum=group.some(message=>message.kind==='album'||message.album_id);
 const albumReady=photoGroup.every(file=>file.status==='Ready');
 return <Fragment key={first.id}>
 {day&&day!==previousDay&&<div className="chat-date"><time dateTime={first.created}>{day}</time></div>}
 {showUnread&&<div className="chat-unread-divider" ref={firstUnreadMarker}>Unread messages</div>}
 <div className={'bubble '+first.direction} data-unread={group.some(unreadInboxMessage)}>
  {isAlbum&&photoGroup.length===0&&<div className="stack">
  <span>Album photos unavailable</span>
  {webConnected&&<Button className="secondary" disabled={!!syncingChat} onClick={()=>void loadChatDocuments(active.id)}>{syncingChat?'Syncing chat...':'Sync chat attachments'}</Button>}
 </div>}
 {photoGroup.length>1&&<div className="stack chat-album-print">
  <Button className="secondary" disabled={!albumReady||photoGroup.length>40} onClick={()=>openPrintFiles(photoGroup)}><Printer size={14}/> {isAlbum?'Print album':'Review nearby photos'} ({photoGroup.length} photos)</Button>
  {(!albumReady||photoGroup.length>40)&&<small>{photoGroup.length>40?'Select up to 40 photos for one order.':'Download these photos to print them together.'}</small>}
 </div>}
 <div className={photoGroup.length>1?'chat-photo-grid':undefined}>
 {group.filter(message=>message.kind!=='album').map(m=>{
 const attachments=filesByMessage.get(m.id)??[];
 return <div className="chat-message-content" key={m.id}>
 {m.body||(!attachments.length?chatLabels[m.kind]||m.kind:'')}
 {attachments.map(a=><div className="chat-message-file" key={a.id}>
 {a.status==='Ready'&&(a.mime==='application/pdf'||a.mime.startsWith('image/'))?
 <button type="button" className="chat-asset" data-pdf={a.mime==='application/pdf'} aria-label={'Preview '+a.name} onClick={()=>showFile(a)}>
  <span className="asset-stage"><DocumentThumbnail id={a.id} detail/>
   <span className="asset-type">{a.mime==='application/pdf'?<><FileText size={14}/> PDF</>:<><PhotoIcon size={14}/> Photo</>}</span>
   <span className="asset-expand"><Maximize2 size={15}/></span>
  </span>
  <span className="asset-caption"><strong title={a.name}>{a.name}</strong><small>{formatBytes(a.bytes)}</small></span>
 </button>:<button className="file-link" onClick={()=>showFile(a)}><FileText size={16}/>{a.name} &middot; {a.status}</button>}
 {['Downloaded','Ready','Needs conversion'].includes(a.status)&&<Button className="quiet" onClick={()=>void run('saveAttachment',{id:a.id},'File saved')}><Download size={14}/> Save as</Button>}
 {['Failed','Cancelled','Available to download'].includes(a.status)&&<Button className="secondary" onClick={()=>showFile(a)}>{a.status==='Available to download'?'Download':'Retry download'}</Button>}
 {a.status==='Pending'&&<Button className="secondary" onClick={()=>showFile(a)}>Download now</Button>}
 {a.status==='Failed'&&a.download?.error&&<small role="alert">{a.download.error}</small>}
 {a.status==='Downloading'&&<small role="status">{a.download?.bytes?formatBytes(a.download.bytes):'Preparing download...'}{a.download?.total?' / '+formatBytes(a.download.total):''}</small>}
 {a.status==='Needs conversion'&&/\.(docx?|pptx?)$/i.test(a.name)&&<div className="actions"><Button className="secondary" disabled={!!convertingOffice} onClick={()=>void printOffice(a)}><Printer size={14}/> {convertingOffice===a.id?'Preparing print…':/\.pptx?$/i.test(a.name)?'Print PowerPoint':'Convert & print'}</Button></div>}
 {a.status==='Ready'&&a.mime==='application/pdf'&&<div className="actions">
 <label className="check chat-pdf-pick"><input type="checkbox" aria-label={'Select '+a.name+' from chat'} checked={selectedFiles.includes(a.id)} onChange={e=>toggleFile(a.id,e.target.checked)}/> Include in print batch</label>
 <Button className="quiet" onClick={()=>openPrintFiles([a])}><Printer size={14}/> Print PDF</Button>
 <Button className="quiet" onClick={()=>numberTickets(a)}><Ticket size={14}/> Ticket Numbering</Button>
 </div>}{a.status==='Ready'&&a.mime.startsWith('image/')&&<>
 <div className="actions">
 <label className="check chat-pdf-pick"><input type="checkbox" aria-label={'Select '+a.name+' from chat'} checked={selectedFiles.includes(a.id)} onChange={e=>toggleFile(a.id,e.target.checked)}/> Include photo in print</label>
 <Button className="quiet" onClick={()=>openPrintFiles([a])}><Printer size={14}/> Print photo</Button>
 <Button className="quiet" onClick={()=>numberTickets(a)}><Ticket size={14}/> Ticket Numbering</Button>
 <Button className="quiet" onClick={()=>state.set({view:'Documents',attachment:a.id,scannerAttachment:a.id})}><ScanLine size={14}/> Auto Scan &amp; Clean</Button>
 </div></>}
 </div>)}<small className="message-stamp">{new Date(m.created).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}{m.direction==='outgoing'?<Delivery status={m.status}/>:m.unread!==0?<span>New</span>:null}</small></div>})}
 </div>
 </div></Fragment>})}</div>
 {(selectedPdfs.length>0||selectedPhotos.length>0)&&<div className="actions chat-pdf-toolbar">
  {selectedPdfs.length>0&&<Button disabled={selectedPdfs.length>maxOrderFiles} onClick={()=>openPrintFiles(selectedPdfs,true)}>Review selected PDFs ({selectedPdfs.length})</Button>}
  {selectedPhotos.length>0&&<Button disabled={selectedPhotos.length>40} onClick={()=>openPrintFiles(selectedPhotos)}>Review selected photos ({selectedPhotos.length})</Button>}
  {picked.length>0&&<Button className="quiet" onClick={()=>setSelectedFiles([])}>Clear selection</Button>}
  {(selectedPdfs.length>maxOrderFiles||selectedPhotos.length>40)&&<small role="status">Choose up to {maxOrderFiles} PDFs or 40 photos per order.</small>}
 </div>}
 <form className="composer" onSubmit={async e=>{e.preventDefault();if(sending||!draft.trim())return;setSending(true);try{if(await run('reply',{id:active.id,text:draft},'Reply submitted to WhatsApp')&&useWorkspace.getState().customer===active.id)setDraft('')}finally{setSending(false)}}}><input aria-label="Reply" placeholder="Write a reply" value={draft} maxLength={4096} onChange={e=>setDraft(e.target.value)}/><Button type="submit" disabled={sending||!draft.trim()||!['API reachable','Connected'].includes(data.connection.status)}><Send size={15}/> Send</Button></form></>:<Empty title="Select a conversation"/>}</section></div>
 {active&&detailsCustomer===active.id&&<DetailDrawer title="Customer details" onClose={()=>setDetailsCustomer('')}><div className="stack chat-customer-details"><strong>{active.name}</strong><p>{active.phone||'Phone unavailable'}</p>{active.tag&&<Badge>{active.tag}</Badge>}<p>{money(data.jobs.filter(j=>j.customer_id===active.id&&j.status!=='Cancelled').reduce((n,j)=>n+j.total-j.paid,0))} outstanding</p><Button className="secondary" onClick={()=>state.set({view:'Customers',customer:active.id})}>View customer</Button><Button onClick={()=>state.set({view:'Print Studio',job:'',customer:active.id,photoStudio:true})}>Print customer photos</Button><h3>Chat documents</h3>{webConnected&&<Button className="secondary" disabled={!!syncingChat} onClick={()=>void loadChatDocuments(active.id)}>{syncingChat===active.id?"Loading documents…":"Load chat documents"}</Button>}{chatSync?.id===active.id&&<p className="subtle" role="status">{chatSync.text}</p>}{picked.length>0&&<div className="actions">
 {selectedPdfs.length>0&&<><Button className="secondary" onClick={()=>openPrintFiles(selectedPdfs,true)}>Add to order</Button></>}
 {selectedPhotos.length>0&&<Button onClick={()=>openPrintFiles(selectedPhotos)}>Print photos ({selectedPhotos.length})</Button>}
 <Button className="quiet" onClick={()=>setSelectedFiles([])}>Clear selection</Button>
 </div>}
 <div className="chat-document-list">{customerFiles.map(file=><div key={file.id} className="stack chat-document">
  <label className="check"><input type="checkbox" aria-label={'Select '+file.name} disabled={file.status!=='Ready'} checked={selectedFiles.includes(file.id)} onChange={e=>toggleFile(file.id,e.target.checked)}/><span>{file.name}</span></label>
  <small>{file.status}{file.bytes?' / '+Math.ceil(file.bytes/1024)+' KB':''}</small>
  <div className="actions">
   <Button className="quiet" onClick={()=>showFile(file)}>{file.status==='Ready'?'Preview':file.status==='Failed'?'Retry download':file.status==='Available to download'?'Download':'Open file'}</Button>
   {['Ready','Needs conversion','Downloaded'].includes(file.status)&&<Button className="quiet" onClick={()=>void run('saveAttachment',{id:file.id},'File saved')}>Download</Button>}
   {file.status==='Ready'&&(file.mime==='application/pdf'||file.mime.startsWith('image/'))&&<Button className="quiet" onClick={()=>openPrintFiles([file])}>Print</Button>}
  </div>
 </div>)}</div>
 <h3>Previous orders</h3>{data.jobs.filter(j=>j.customer_id===active.id).map(j=><button className="file-link" key={j.id} onClick={()=>state.set({job:j.id,view:'Orders'})}>{j.id} · {orderStatusLabels[j.status]}</button>)}{data.jobs.some(j=>j.customer_id===active.id)&&<Button className="secondary" onClick={()=>state.set({view:'Print Studio',job:data.jobs.find(j=>j.customer_id===active.id)!.id})}>Quick print</Button>}<h3>Recent payments</h3>{data.payments.filter(payment=>data.jobs.some(job=>job.id===payment.job_id&&job.customer_id===active.id)).slice(0,4).map(payment=><small key={payment.id}>{money(payment.amount)} · {payment.method}</small>)}</div></DetailDrawer>}
 {filePreview&&<DetailDrawer title={filePreview.name} presentation="wide" onClose={()=>setPreviewFileId('')}>
  {filePreview.bytes>0&&<small>{formatBytes(filePreview.bytes)}</small>}
  {filePreview.status==='Ready'?<div className="stack attachment-viewer"><DocumentPreview key={filePreview.id} id={filePreview.id}/>
   <div className="actions">
    {(filePreview.mime==='application/pdf'||filePreview.mime.startsWith('image/'))&&<Button onClick={()=>{setPreviewFileId('');openPrintFiles([filePreview])}}>Print</Button>}
    {(filePreview.mime==='application/pdf'||filePreview.mime.startsWith('image/'))&&<Button className="secondary" onClick={()=>numberTickets(filePreview)}><Ticket size={16}/> Ticket Numbering</Button>}
    <Button className="secondary" onClick={()=>void run('saveAttachment',{id:filePreview.id},'File saved')}>Download</Button>
   </div>
  </div>:['Downloaded','Needs conversion'].includes(filePreview.status)?<div className="stack">
   {filePreview.status==='Downloaded'?<p>This file is available to save. No print preview is available for this format.</p>:<>
    {/\.(docx?|pptx?|xlsx?|txt)$/i.test(filePreview.name)&&<Button disabled={!!convertingOffice} onClick={()=>void printOffice(filePreview)}><Printer size={14}/>{convertingOffice?'Preparing print preview...':'Convert & print'}</Button>}
    <Button className="secondary" onClick={()=>{setPreviewFileId('');state.set({attachment:filePreview.id,view:'Documents'})}}>Open in Documents</Button>
   </>}
   <Button className="secondary" onClick={()=>void run('saveAttachment',{id:filePreview.id},'File saved')}>Save original</Button>
  </div>:previewDownloadError||['Failed','Cancelled'].includes(filePreview.status)?<div className="stack"><p role="alert">{previewDownloadError||filePreview.download?.error||(filePreview.status==='Cancelled'?'Download cancelled.':'Could not download this attachment.')}</p><Button onClick={()=>showFile(filePreview)}>Retry download</Button></div>:<div className="stack"><p role="status">{filePreview.status==='Downloading'?'Downloading':'Waiting to download'} {formatBytes(filePreview.download?.bytes??0)}{filePreview.download?.total?' / '+formatBytes(filePreview.download.total):''}</p>
   {filePreview.download?.total?<progress aria-label="Attachment download" max={filePreview.download.total} value={filePreview.download.bytes}/>:<progress aria-label="Attachment download"/>}
   <Button onClick={()=>void run('cancelMedia',{id:filePreview.id})}>Cancel download</Button></div>}
 </DetailDrawer>}
 </div>
}
export function Customers(){
 const {data,run}=useData(),state=useWorkspace(),[edit,setEdit]=useState(false),[profile,setProfile]=useState(!!state.customer),[tag,setTag]=useState(''),[form,setForm]=useState({name:'',phone:'',notes:'',tag:''});
 const [query,setQuery]=useState('');
 const active=data.customers.find(c=>c.id===state.customer);
 const jobs=data.jobs.filter(j=>j.customer_id===active?.id);
 function start(c?:Customer){setProfile(true);state.set({customer:c?.id??''});setForm({name:c?.name??'',phone:c?.phone??'',tag:c?.tag??'',notes:c?.notes??''});setEdit(true)}
 const customers=data.customers.filter(c=>match(state.search,c.name,c.phone,c.tag)&&match(query,c.name,c.phone)&&(!tag||c.tag===tag));
 return <div className="stack"><div className="summary-grid"><StatCard label="Customers" value={data.customers.length} icon={Users}/><StatCard label="Customer orders" value={data.jobs.filter(order=>!!order.customer_id).length} icon={ShoppingBag} tone="cyan"/><StatCard label="Outstanding balances" value={money(data.jobs.filter(order=>order.customer_id&&order.status!=="Cancelled").reduce((sum,order)=>sum+order.total-order.paid,0))} icon={Wallet} tone="amber"/></div><Panel><div className="panel-head"><h2>Customer directory</h2><Button onClick={()=>start()}><Plus size={16}/> Add customer</Button></div><div className="filter-bar"><input aria-label="Find customer" placeholder="Search name or phone" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Customer tag" value={tag} onChange={e=>setTag(e.target.value)}><option value="">All tags</option>{[...new Set(data.customers.map(c=>c.tag).filter(Boolean))].map(value=><option key={value}>{value}</option>)}</select></div><Table headers={['Name','Phone','Orders','Outstanding','Last contact']}>{customers.map(c=><tr key={c.id}><td><button className="text-button" onClick={()=>{setEdit(false);setProfile(true);state.set({customer:c.id})}}><span className="avatar">{c.name[0]}</span>{c.name}</button></td><td>{c.phone||'—'}</td><td>{data.jobs.filter(j=>j.customer_id===c.id).length}</td><td>{money(data.jobs.filter(j=>j.customer_id===c.id&&j.status!=='Cancelled').reduce((sum,j)=>sum+j.total-j.paid,0))}</td><td>{stamp(c.last)}</td></tr>)}</Table>{!customers.length&&<Empty title="No matching customers"/>}</Panel>
 {profile&&<DetailDrawer title={edit?(active?"Edit customer":"New customer"):"Customer profile"} onClose={()=>{setEdit(false);setProfile(false)}}>{edit?<form className="stack" onSubmit={async e=>{e.preventDefault();if(await run('customer',{id:active?.id,...form},'Customer saved'))setEdit(false)}}><h2>{active?'Edit customer':'New customer'}</h2>{(['name','phone','tag','notes'] as const).map(k=><label key={k}>{k[0].toUpperCase()+k.slice(1)}{k==='notes'?<textarea value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/>:<input required={k==='name'} value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/>}</label>)}<div className="actions"><Button type="submit">Save customer</Button><Button className="secondary" onClick={()=>setEdit(false)}>Cancel</Button></div></form>:active?<div className="stack"><h2>{active.name}</h2><p>{active.phone||'Phone unavailable'}</p><p>First contact {stamp(active.created)}</p>{active.tag&&<Badge>{active.tag}</Badge>}<p>{money(jobs.reduce((n,j)=>n+j.paid,0))} paid · {money(jobs.filter(j=>j.status!=='Cancelled').reduce((n,j)=>n+j.total-j.paid,0))} outstanding</p>{active.notes&&<p>{active.notes}</p>}<div className="actions"><Button onClick={()=>start(active)}>Edit profile</Button><Button className="secondary" onClick={()=>state.set({view:'WhatsApp'})}>Conversation</Button></div><h3>Documents</h3>{data.attachments.filter(a=>a.customer_id===active.id).map(a=><button key={a.id} className="file-link" onClick={()=>state.set({view:'Documents',attachment:a.id})}>{a.name}</button>)}<h3>Print order history</h3>{jobs.map(j=><button className="file-link" key={j.id} onClick={()=>state.set({job:j.id,view:'Print Studio'})}>{j.id} · {j.status}</button>)}</div>:<Empty title="Select a customer"/>}</DetailDrawer>}</div>
}
export function Documents(){
 const {data,run,error,refresh}=useData(),state=useWorkspace(),[customer,setCustomer]=useState(''),[type,setType]=useState(''),[date,setDate]=useState(''),[selected,setSelected]=useState<string[]>([]),[creating,setCreating]=useState(false),[mode,setMode]=useState('Grid'),[byCustomer,setByCustomer]=useState(''),[page,setPage]=useState(0);
 const active=data.attachments.find(a=>a.id===state.attachment);
 const activeCustomer=data.customers.find(c=>c.id===active?.customer_id);
 const scope=active?active.customer_id??'walk-in':byCustomer;
 const owner=scope==='walk-in'?null:scope;
 const [scannerIds,setScannerIds]=useState<string[]>([]);
 function openScanner(ids:string[]){
  const images=ids.map(id=>data.attachments.find(file=>file.id===id));
  if(!images.length||images.length>40||images.some(file=>!file||file.status!=='Ready'||!file.mime.startsWith('image/')||file.customer_id!==images[0]?.customer_id)){
   error(new Error('Select up to 40 ready photos belonging to one customer.'));return;
  }
  setScannerIds(ids);
 }
 useEffect(()=>{
  if(state.scannerAttachment){
   openScanner([state.scannerAttachment]);
   state.set({scannerAttachment:''});
  }
 },[state.scannerAttachment]);

 const [conversionMode,setConversionMode]=useState<'pages'|'notes'|'outline'>('pages');
 const [includeHidden,setIncludeHidden]=useState(false),[converting,setConverting]=useState(false);
 const presentation=!!active&&/\.pptx?$/i.test(active.name);
 async function convert(print=false){
  if(!active||converting)return;
  setConverting(true);
  try{
   const id=await window.bloom.call('convertDocument',{id:active.id,mode:presentation?conversionMode:'pages',includeHidden:presentation&&includeHidden});
   await refresh();state.set({attachment:id,...(print?{pdfPrintAttachment:id,pdfBatchDraft:[]}:{})});
  }catch(e){error(e)}finally{setConverting(false)}
 }

 const files=data.attachments.filter(a=>match(state.search,a.name,name(data,a.customer_id))&&(!scope||a.customer_id===owner)&&(!type||a.mime.startsWith(type))&&(!date||new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Colombo'}).format(new Date(a.created))===date));
 const activeIndex=files.findIndex(file=>file.id===active?.id);
 useEffect(()=>{
  if(scope)setSelected(ids=>ids.filter(id=>data.attachments.some(file=>file.id===id&&file.customer_id===owner)));
 },[scope]);
 useEffect(()=>{
  if(activeIndex>=0)setPage(Math.floor(activeIndex/12));
 },[activeIndex]);
 function filterCustomer(value:string){
  setByCustomer(value);
  setPage(0);
  if(value!==scope)setSelected([]);
  if(active&&(!value||(active.customer_id??'walk-in')!==value))state.set({attachment:''});
 }
 const selectedArePhotos=selected.length>0&&selected.every(id=>data.attachments.find(file=>file.id===id)?.mime.startsWith('image/'));
 const selectPhotos=()=>{
  const first=data.attachments.find(file=>file.id===selected[0])??active;
  const ready=files.filter(file=>file.status==='Ready'&&file.mime.startsWith('image/'));
  const matching=first?ready.filter(file=>file.customer_id===first.customer_id):ready;
  if(matching.some(file=>file.customer_id!==matching[0]?.customer_id)){error(new Error('Filter by customer or select a photo first.'));return}
  if(matching.length>40){error(new Error('Select at most 40 photos in one order.'));return}
  setSelected(matching.map(file=>file.id));
 };
 const lastPage=Math.max(0,Math.ceil(files.length/12)-1), currentPage=Math.min(page,lastPage);
 const toggle=(id:string)=>{
  const item=data.attachments.find(item=>item.id===id),first=data.attachments.find(item=>selected.includes(item.id));
  if(!item)return;
  if(!selected.includes(id)&&first&&first.customer_id!==item.customer_id){error(new Error('Select files belonging to one customer. Clear the selection to change customers.'));return}
  if(!scope&&!selected.includes(id))filterCustomer(item.customer_id??'walk-in');
  setSelected(items=>items.includes(id)?items.filter(value=>value!==id):[...items,id]);
 };
 const selectAll=()=>{
  const ready=files.filter(item=>item.status==='Ready');
  if(ready.some(item=>item.customer_id!==ready[0]?.customer_id)){error(new Error('Filter the library to one customer before selecting all files.'));return}
  const limit=ready.every(item=>item.mime==='application/pdf')?maxOrderFiles:40;
  if(ready.length>limit){error(new Error('Select at most '+limit+' files in one order.'));return}
  setSelected(ready.map(item=>item.id));
 };
 async function create(ids:string[]){
  if(creating)return;
  setCreating(true);
  try{
    const entries=ids.map(id=>data.attachments.find(a=>a.id===id));
    if(!entries.length||entries.some(item=>!item||item.status!=='Ready'||item.customer_id!==entries[0]!.customer_id))throw new Error('Select ready files belonging to the same customer.');
    if(entries.every(item=>item!.mime.startsWith('image/'))){
      if(ids.length>40)throw new Error('Select at most 40 photos in one order.');
      setSelected([]);
      state.set({view:'Print Studio',job:'',customer:entries[0]!.customer_id??'walk-in',photoStudio:true,photoDraft:ids});
      return;
    }
    if(entries.every(item=>item!.mime==='application/pdf')){
      if(ids.length>maxOrderFiles)throw new Error('Select up to '+maxOrderFiles+' PDFs in one order.');
      setSelected([]);
      state.set({pdfPrintAttachment:ids[0],pdfBatchDraft:ids});
      return;
    }
    const calculations=[];
    for(const item of entries){
      const image=item!.mime.startsWith('image/');
      const documentPages=await documentPageCount(item!.id);
      calculations.push({id:item!.id,settings:{documentPages,copies:1 as const,paper:'A4' as const,pricing:{basis:image?'sheet' as const:'page' as const,mono:image?data.settings!.photo:data.settings!.mono,colour:data.settings!.colour}}});
    }
    const job=await window.bloom.call('order',{customer:entries[0]!.customer_id,files:ids,copies:1,paper:'A4',colour:false,price:0,discount:0,charge:0,calculations});
    await refresh();setSelected([]);state.set({view:'Print Studio',job});
  }catch(e){error(e)}finally{setCreating(false)}
 }
 return <div className="split"><Panel><div className="panel-head"><div><h2>Document library</h2><p>{files.length} matching files</p></div><Button onClick={()=>void run('import',{customer:customer||null})}><Plus size={16}/> Import files</Button></div><Tabs label="Document view" values={["Grid","List"]} value={mode} onChange={setMode}/><div className="actions filters"><select aria-label="Filter by customer" value={scope} onChange={e=>filterCustomer(e.target.value)}><option value="">All customers</option><option value="walk-in">Walk-in</option>{data.customers.map(c=><option value={c.id} key={c.id}>{c.name}{c.phone?' · '+c.phone:""}</option>)}</select><select aria-label="Import for customer" value={customer} onChange={e=>setCustomer(e.target.value)}><option value="">Import for walk-in</option>{data.customers.map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select><select aria-label="Type filter" value={type} onChange={e=>setType(e.target.value)}><option value="">All file types</option><option value="application/pdf">PDF</option><option value="image/">Images</option></select><input aria-label="Date filter" type="date" value={date} onChange={e=>setDate(e.target.value)}/><Button className="secondary" onClick={selectAll}>Select all ready</Button><Button className="secondary" onClick={selectPhotos}>Select matching photos</Button>{selected.length>0&&<Button className="quiet" onClick={()=>setSelected([])}>Clear selection</Button>}{selected.length>0&&<Button disabled={creating} onClick={()=>void create(selected)}>{selectedArePhotos?'Print selected photos':'Batch order'} ({selected.length})</Button>}{selectedArePhotos&&<Button className="secondary" onClick={()=>openScanner(selected)}><ScanLine size={15}/> Scan selected photos</Button>}</div>
  {mode==='Grid'?<div className="document-grid">{files.slice(currentPage*12,currentPage*12+12).map(file=><article className="document-card" key={file.id} data-selected={file.id===active?.id}>
 <button type="button" className="file-art" aria-label={'Preview '+file.name} onClick={()=>state.set({attachment:file.id})}><FileText size={24}/>{file.status==='Ready'&&<DocumentThumbnail id={file.id}/>}</button><button className="text-button" onClick={()=>state.set({attachment:file.id})}>{file.name}</button>
 <small>{name(data,file.customer_id)} · {stamp(file.created)}</small><div className="actions"><Badge>{file.status}</Badge><label className="check"><input type="checkbox" aria-label={'Select '+file.name} checked={selected.includes(file.id)} disabled={file.status!=='Ready'} onChange={()=>toggle(file.id)}/></label></div></article>)}</div>:<Table headers={['','File','Customer','Status']}>{files.map(a=><tr key={a.id}><td><input type="checkbox" aria-label={'Select '+a.name} checked={selected.includes(a.id)} disabled={a.status!=='Ready'} onChange={()=>toggle(a.id)}/></td><td><button className="text-button" onClick={()=>state.set({attachment:a.id})}>{a.name}</button><small>{stamp(a.created)}</small></td><td>{name(data,a.customer_id)}</td><td><Badge>{a.status}</Badge></td></tr>)}</Table>}{mode==="Grid"&&lastPage>0&&<div className="actions library-pager"><Button className="secondary" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous</Button><small>{currentPage+1} / {lastPage+1}</small><Button className="secondary" disabled={currentPage===lastPage} onClick={()=>setPage(currentPage+1)}>Next</Button></div>}{!files.length&&<Empty title="No matching files"><p>Import a document or image, or receive one through WhatsApp.</p></Empty>}</Panel>
 <Panel>{active?<div className="stack"><h2>{active.name}</h2><p>{name(data,active.customer_id)} · {active.bytes?Math.ceil(active.bytes/1024)+' KB':active.status}</p>{files.length>0&&<div className="stack">
 <label>Document in this customer library<select value={activeIndex<0?'':active.id} onChange={e=>state.set({attachment:e.target.value})}>
 {activeIndex<0&&<option value="" disabled>Choose a matching document</option>}
 {files.map((file,index)=><option key={file.id} value={file.id}>{index+1}. {file.name} ({stamp(file.created)})</option>)}
 </select></label>
 <div className="actions">
  <Button className="secondary" disabled={activeIndex<=0} onClick={()=>state.set({attachment:files[activeIndex-1].id})}>Previous document</Button>
  <Button className="secondary" disabled={activeIndex<0||activeIndex>=files.length-1} onClick={()=>state.set({attachment:files[activeIndex+1].id})}>Next document</Button>
 </div>
 </div>}{active.status==='Ready'?<><DocumentPreview key={active.id} id={active.id} onCount={noCount}/><div className="actions">{active.mime==='application/pdf'?<Button onClick={()=>state.set({pdfPrintAttachment:active.id})}><Printer size={16}/> Print PDF</Button>:<Button disabled={creating} onClick={()=>void create([active.id])}>Create print order</Button>}{active.mime.startsWith('image/')&&<>
 <Button className="secondary" onClick={()=>state.set({view:'Print Studio',job:'',customer:active.customer_id??'walk-in',photoStudio:true,photoDraft:[active.id],lightenPhotoDraft:true})}>Lighten &amp; print</Button>
 <Button className="secondary" onClick={()=>openScanner([active.id])}><ScanLine size={16}/> Auto Scan &amp; Clean</Button>
 </>}</div></>:active.status==='Downloaded'?<Button onClick={()=>void run('saveAttachment',{id:active.id},'File saved')}>Save original</Button>:active.status==='Needs conversion'?<>
 {presentation&&<><label>PowerPoint output<select value={conversionMode} onChange={e=>setConversionMode(e.target.value as typeof conversionMode)}><option value="pages">Full-page slides (use for handouts)</option><option value="notes">Speaker notes pages</option><option value="outline">Outline</option></select></label><label className="check"><input type="checkbox" checked={includeHidden} onChange={e=>setIncludeHidden(e.target.checked)}/> Include hidden slides</label></>}
 <p>{active.mime.startsWith('image/')?'Conversion creates a separate PNG.':'Conversion creates a separate PDF using installed Office or LibreOffice for supported files. Check the preview before printing.'}</p><Button disabled={converting} onClick={()=>void convert()}>{converting?'Converting...':active.mime.startsWith('image/')?'Convert to PNG':'Convert to PDF'}</Button>{!active.mime.startsWith('image/')&&<Button className="secondary" disabled={converting} onClick={()=>void convert(true)}><Printer size={16}/> Convert &amp; print</Button>}
 </>:['Failed','Cancelled','Available to download'].includes(active.status)&&active.message_id?<Button onClick={()=>void run('retryMedia',{id:active.id})}>{active.status==='Failed'?'Retry download':'Download and preview'}</Button>:null}</div>:<Empty title="Select a file to preview"/>}</Panel>{scannerIds.length>0&&<ScannerDialog ids={scannerIds} onClose={()=>setScannerIds([])}/>}</div>
}
