const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildSync}=require('esbuild');
const code=buildSync({stdin:{contents:"export * from './packages/printing/ticket-pdf';export * from './packages/printing/ticket-layout';",resolveDir:process.cwd()},platform:'node',bundle:true,packages:'external',write:false}).outputFiles[0].text;
const mod={exports:{}};
new Function('module','exports','require',code)(mod,mod.exports,require);
const {ticketPdf,ticketText,checkPositions}=mod.exports;
const settings={start:'7',end:'19',digits:4,prefix:'A-',suffix:'/26',size:12,colour:'#000000',sheet:'a4',width:90,positions:[{x:.25,y:.5},{x:.75,y:.5}]};
test('ticket range, repeated numbers, edge validation and single-page layout',()=>{
 assert.equal(ticketText(settings,7),'A-0007/26');
 assert.equal(checkPositions(settings,.5).perSheet,10);
 assert.equal(checkPositions({...settings,sheet:'single'},.5).pages,13);
 assert.throws(()=>checkPositions({...settings,start:'21'},.5),/ascending/);
 assert.throws(()=>checkPositions({...settings,positions:[{x:0,y:0}]},.5),/edge/);
 assert.equal(checkPositions({...settings,start:'0',end:'0'},.5).count,1);
});
test('ticket PDF has two matching numbers per artwork and no extra tickets on the final sheet',async()=>{
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const image=await require('sharp')({create:{width:600,height:300,channels:3,background:'white'}}).png().toBuffer();
 const result=await ticketPdf(image,settings);
 const doc=await getDocument({data:result.bytes,useSystemFonts:true}).promise;
 try{
  assert.equal(doc.numPages,2);
  for(let i=0;i<2;i++){
   const page=await doc.getPage(i+1);
   const content=await page.getTextContent();
   const labels=content.items.map(item=>item.str?.trim()).filter(Boolean);
   const expected=Array.from({length:i?3:10},(_,n)=>ticketText(settings,7+i*10+n));
   assert.deepEqual(labels,expected.flatMap(n=>[n,n]));
  }
 }finally{await doc.destroy()}
});

test('100 ticket numbers fit on 50 or 34 A4 pages with correct final numbers',async()=>{
 const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
 const image=await require('sharp')({create:{width:600,height:300,channels:3,background:'white'}}).png().toBuffer();
 for(const [sheet,copies,perSheet] of [['two',1,2],['three',1,3],['three',3,3],['two',2,2]]){
  const s={...settings,start:'1',end:'100',sheet,copies,positions:[{x:.5,y:.5}]};
  const l=checkPositions(s,.5);
  assert.equal(l.perSheet,perSheet);
  assert.equal(l.width*.5,l.height);
  const result=await ticketPdf(image,s);
  const doc=await getDocument({data:result.bytes,useSystemFonts:true}).promise;
  try{
   assert.equal(doc.numPages,Math.ceil(100*copies/perSheet));
   const labels=[];
   for(let n=1;n<=doc.numPages;n++){
    const page=await doc.getPage(n),content=await page.getTextContent();
    assert.equal(Math.round(page.view[2]*25.4/72),210);
    assert.equal(Math.round(page.view[3]*25.4/72),297);
    const numbers=content.items.map(item=>item.str?.trim()).filter(Boolean);
    assert.equal(numbers.length,Math.min(perSheet,100*copies-labels.length));
    labels.push(...numbers);
   }
   assert.deepEqual(labels,Array.from({length:100*copies},(_,i)=>ticketText(s,1+Math.floor(i/copies))));
  }finally{await doc.destroy()}
 }
});
