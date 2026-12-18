import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import {checkPositions,ticketText,type TicketSettings} from './ticket-layout';

export async function ticketPdf(image:Uint8Array,s:TicketSettings){
 const doc=await PDFDocument.create();
 const art=image[0]===137?await doc.embedPng(image):await doc.embedJpg(image);
 const font=await doc.embedFont(StandardFonts.CourierBold);
 const l=checkPositions(s,art.height/art.width),unit=72/25.4;
 const component=(i:number)=>parseInt(s.colour.slice(i,i+2),16)/255;
 const color=rgb(component(1),component(3),component(5));
 for(let pageIndex=0;pageIndex<l.pages;pageIndex++){
  const page=doc.addPage([l.pageWidth*unit,l.pageHeight*unit]);
  for(let slot=0;slot<l.perSheet;slot++){
   const offset=pageIndex*l.perSheet+slot;
   if(offset>=l.count)break;
   const x=(l.left+slot%l.cols*(l.width+l.gap))*unit;
   const y=(l.pageHeight-l.top-Math.floor(slot/l.cols)*(l.height+l.gap)-l.height)*unit;
   const width=l.width*unit,height=l.height*unit;
   page.drawImage(art,{x,y,width,height});
   const label=ticketText(s,Number(s.start)+Math.floor(offset/l.copies));
   for(const point of s.positions){
    page.drawText(label,{x:x+point.x*width-font.widthOfTextAtSize(label,s.size)/2,
     y:y+(1-point.y)*height-s.size*.3,font,size:s.size,color});
   }
  }
 }
 return {name:'Tickets-'+s.start+'-'+s.end,format:'pdf' as const,bytes:await doc.save()};
}
