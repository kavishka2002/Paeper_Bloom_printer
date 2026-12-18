export type TicketSettings={
 start:string;end:string;digits:number;prefix:string;suffix:string;
 width:number;size:number;colour:string;sheet:'a4'|'two'|'three'|'single';copies?:number;
 positions:{x:number;y:number}[];
};
export function ticketText(s:TicketSettings,n:number){
 return s.prefix+String(n).padStart(s.digits,'0')+s.suffix;
}
export function ticketLayout(s:TicketSettings,ratio:number){
 if(!/^\d{1,9}$/.test(s.start)||!/^\d{1,9}$/.test(s.end)||+s.end<+s.start)throw Error('Enter a start and end number in ascending order (up to 9 digits).');
 const copies=s.copies??1;
 if(![1,2,3].includes(copies))throw Error('Choose 1, 2 or 3 copies per number.');
 const count=(+s.end-Number(s.start)+1)*copies;
 if(count>10000)throw Error('Choose up to 10,000 tickets per batch.');
 if(!Number.isInteger(s.digits)||s.digits<1||s.digits>9||!/^[\x20-\x7e]*$/.test(s.prefix+s.suffix))throw Error('Use 1 to 9 digits and English letters, numbers or symbols for the prefix and suffix.');
 if(!(s.width>=15&&s.width<=420&&ratio>0&&s.size>=5&&s.size<=96))throw Error('Use a width of 15 to 420 mm and a font size of 5 to 96 pt.');
 const a4=s.sheet!=='single',gap=3;
 const fixed=s.sheet==='two'?2:s.sheet==='three'?3:0;
 let width=s.width,cols=a4?Math.floor(193/(width+gap)):1,rows=a4?Math.floor(280/(width*ratio+gap)):1;
 if(fixed){
  // Choose the larger of a vertical stack and a horizontal row without stretching.
  const stacked=Math.min(190,(280/fixed-gap)/ratio);
  const across=Math.min(193/fixed-gap,277/ratio);
  width=Math.max(stacked,across);
  cols=across>stacked?fixed:1;
  rows=fixed/cols;
 }
 const height=width*ratio;
 if(cols<1||rows<1||height>594)throw Error('Reduce ticket width to fit the artwork on the page.');
 const perSheet=rows*cols,pages=Math.ceil(count/perSheet);
 if(pages>1000)throw Error('Choose a smaller range or fit more tickets per sheet (maximum 1,000 pages).');
 const pageWidth=a4?210:width,pageHeight=a4?297:height;
 return {count,copies,width,height,cols,rows,perSheet,pages,pageWidth,pageHeight,gap,
  left:(pageWidth-cols*width-(cols-1)*gap)/2,top:(pageHeight-rows*height-(rows-1)*gap)/2};
}
export function checkPositions(s:TicketSettings,ratio:number){
 const l=ticketLayout(s,ratio);
 const halfWidth=ticketText(s,+s.end).length*s.size*.3*25.4/72/l.width;
 const halfHeight=s.size*.5*25.4/72/l.height;
 if(!s.positions.length||s.positions.some(p=>p.x<halfWidth||p.x>1-halfWidth||p.y<halfHeight||p.y>1-halfHeight))
  throw Error('The number crosses a ticket edge. Move it inward or reduce the font size.');
 return l;
}
