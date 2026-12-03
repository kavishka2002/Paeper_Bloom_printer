import type {Message} from '../../packages/shared/contracts';

const systemKinds=new Set(['notification','notification_template','e2e_notification','gp2','protocol','revoked']);
export const visibleInboxMessage=(message:Message)=>!systemKinds.has(message.kind);
export const unreadInboxMessage=(message:Message)=>message.direction==='incoming'&&message.unread!==0&&visibleInboxMessage(message);

const dateLabel=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'long',day:'numeric'});
export function inboxDate(created:string,now:Date){
 const date=new Date(created);
 if(!Number.isFinite(date.getTime()))return '';
 const yesterday=new Date(now);
 yesterday.setDate(yesterday.getDate()-1);
 const day=date.toDateString();
 if(day===now.toDateString())return 'Today';
 if(day===yesterday.toDateString())return 'Yesterday';
 return dateLabel.format(date);
}

export function inboxMessageGroups(messages:Message[],isPhoto:(message:Message)=>boolean){
 const groups:Message[][]=[];
 const albums=new Map<string,Message[]>();
 const albumKey=(message:Message,id:string)=>JSON.stringify([
  new Date(message.created).toDateString(),message.direction,id.replace(/^(true|false)_[^_]+_/,'')
 ]);
 let previous:Message|undefined;
 for(const message of messages){
  const album=message.kind==='album'?message.id:message.album_id;
  const key=album?albumKey(message,album):undefined;
  const explicit=key?albums.get(key):undefined;
  const nearby=previous&&!album&&!previous.album_id&&isPhoto(message)&&
   (isPhoto(previous)||previous.kind==='album')&&previous.direction===message.direction&&
   new Date(previous.created).toDateString()===new Date(message.created).toDateString()&&
   Math.abs(Date.parse(message.created)-Date.parse(previous.created))<=10000;
  const group=explicit??(nearby?groups.at(-1):undefined);
  if(group)group.push(message);
  else{
   const next=[message];
   groups.push(next);
   if(key)albums.set(key,next);
  }
  previous=groups.at(-1)?.at(-1);
 }
 return groups;
}
