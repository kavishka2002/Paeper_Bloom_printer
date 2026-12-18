const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {unzipSync}=require('fflate');
async function prepare(){
 fs.mkdirSync('dist/ocr',{recursive:true});
 for(const lang of ['eng','sin']){
  fs.copyFileSync('node_modules/@tesseract.js-data/'+lang+'/4.0.0_best_int/'+lang+'.traineddata.gz','dist/ocr/'+lang+'.traineddata.gz');
 }
 if(process.platform!=='win32')return;
 const file='.local/qpdf.zip';
 const digest='ca71e0cf021ba87613d791ac4c5ce735c10b6e21aee3ed1dae40a87f48cb7e30';
 const valid=data=>createHash('sha256').update(data).digest('hex')===digest;
 let bytes=fs.existsSync(file)?fs.readFileSync(file):null;
 if(!bytes||!valid(bytes)){
  const response=await fetch('https://github.com/qpdf/qpdf/releases/download/v12.4.3/qpdf-12.4.3-msvc64.zip',{signal:AbortSignal.timeout(180000)});
  if(!response.ok)throw Error('qpdf download failed '+response.status);
  bytes=Buffer.from(await response.arrayBuffer());
  if(!valid(bytes))throw Error('qpdf checksum mismatch');
  fs.mkdirSync('.local',{recursive:true});
  fs.writeFileSync(file,bytes);
 }
 fs.mkdirSync('dist/qpdf',{recursive:true});
 fs.copyFileSync('node_modules/tesseract.js/LICENSE.md','dist/qpdf/Apache-2.0.txt');
 const files=unzipSync(bytes,{filter:f=>/\/bin\/(qpdf\.exe|[^/]+\.dll)$|\/license\.rst\.txt$/i.test(f.name)});
 for(const [name,data] of Object.entries(files))fs.writeFileSync('dist/qpdf/'+name.split('/').pop(),data);
}
prepare().catch(error=>{console.error(error);process.exitCode=1});
