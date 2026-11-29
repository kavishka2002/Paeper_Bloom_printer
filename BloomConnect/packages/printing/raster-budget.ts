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
