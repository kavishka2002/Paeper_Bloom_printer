import {paperDimensions,type Paper} from './paper';

export const maxRasterPixels=120_000_000;
const minimumDpi=72;

export function rasterPixels(width:number,height:number,dpi:number){
 return Math.round(width*dpi/25.4)*Math.round(height*dpi/25.4);
}

export function defaultDocumentDpi(paper:Paper,custom?:{widthMm:number;heightMm:number}){
 if(paper==='Custom'&&!custom)return 150;
 const [width,height]=paperDimensions(paper,custom);
 return width*height*(300/25.4)**2<=20_000_000?300:150;
}

export function printBatchEnd(dimensions:readonly (readonly [number,number])[],offset:number,dpi:number,paired:boolean,sideLimit=200){
 const group=paired?2:1;
 let end=offset,pixels=0;
 while(end<dimensions.length&&end-offset+group<=sideLimit){
  const next=Math.min(end+group,dimensions.length);
  let groupPixels=0;
  for(let index=end;index<next;index++)groupPixels+=rasterPixels(...dimensions[index],dpi);
  if(end>offset&&pixels+groupPixels>maxRasterPixels)break;
  pixels+=groupPixels;end=next;
 }
 return end;
}

export function printSubmissionBatchEnd(dimensions:readonly (readonly [number,number])[],offset:number,dpi:number,paired:boolean,fastStart=false){
 const end=printBatchEnd(dimensions,offset,dpi,paired);
 // Send one complete sheet first when the rest of the document can follow in another job.
 return offset===0&&(fastStart||end<dimensions.length)
  ?printBatchEnd(dimensions,0,dpi,paired,paired?2:1)
  :end;
}

export function fitRasterDpi(dimensions:readonly (readonly [number,number])[],requestedDpi:number){
 const pixelsAt=(dpi:number)=>dimensions.reduce((pixels,[width,height])=>
  pixels+rasterPixels(width,height,dpi),0);
 if(pixelsAt(requestedDpi)<=maxRasterPixels)return requestedDpi;
 if(pixelsAt(minimumDpi)>maxRasterPixels)throw new Error('This job is too large to prepare at 72 DPI. Print it in smaller page ranges.');
 let low=minimumDpi,high=requestedDpi;
 while(high-low>1){
  const midpoint=Math.floor((low+high)/2);
  if(pixelsAt(midpoint)<=maxRasterPixels)low=midpoint;
  else high=midpoint;
 }
 return low;
}
