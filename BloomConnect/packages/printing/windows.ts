import {isVirtualPrinter,isFileOutputPrinter} from './capabilities';
import type {Printer} from '../shared/contracts';
import {execFile,spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';
import type {PrintSettings} from './settings';
import {paperDimensions} from './paper';
export const capabilitiesSchema=z.object({name:z.string(),driver:z.string(),model:z.string(),port:z.string(),offline:z.boolean(),status:z.number(),error:z.number(),duplex:z.boolean(),colour:z.boolean(),maximumCopies:z.number(),papers:z.array(z.object({id:z.number(),name:z.string(),widthMm:z.number(),heightMm:z.number()})),trays:z.array(z.object({id:z.number(),name:z.string()})),resolutions:z.array(z.object({x:z.number(),y:z.number()})),printable:z.object({left:z.number(),right:z.number(),top:z.number(),bottom:z.number()}),borderless:z.boolean(),source:z.string(),queriedAt:z.string()});
export type PrinterCapabilities=z.infer<typeof capabilitiesSchema>;
export async function windowsBridge(script:string,action:'capabilities'|'submit',request:unknown){
  if(process.platform!=='win32')throw new Error('Windows printer APIs are only available on Windows.');
  const folder=await mkdtemp(join(tmpdir(),'bloom-driver-'));
  try{
    const input=join(folder,'request.json');
    // PowerShell needs a real filesystem path when Electron is packaged in app.asar.
    const scriptPath=join(folder,'printer.ps1');
    await writeFile(scriptPath,await readFile(script));
    await writeFile(input,JSON.stringify(request),'utf8');
    const timeout=action==='submit'?120000:60000;
    const output=await new Promise<string>((resolve,reject)=>{
      execFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',scriptPath,'-Action',action,'-InputFile',input],
        {windowsHide:true,timeout,maxBuffer:4*1024*1024,encoding:'utf8'},(error,stdout,stderr)=>{
          if(!error){resolve(stdout);return}
          const operation=action==='capabilities'?'read printer capabilities':'submit the print job';
          const detail=stderr.trim()||stdout.trim();
          if(error.killed){
            reject(new Error(action==='capabilities'
              ?'Windows did not return printer capabilities within 60 seconds. Check the printer connection and retry.'
              :'Windows did not confirm print submission within 120 seconds. Check the Windows print queue before trying again.'));
          }else{
            reject(new Error(detail.slice(0,1500)||'Windows could not '+operation+' (PowerShell '+(error.code??error.signal??'error')+').'));
          }
        });
    });
    return JSON.parse(output.replace(/^\uFEFF/,''));
  }finally{await rm(folder,{recursive:true,force:true})}
}
// Driver capability reads can be slow on office MFPs. Reuse a healthy result
// across the time it takes to select and arrange photos; error/offline results
// are discarded below and queried again immediately.
const capabilityReuseMs=5*60_000;
const capabilityQueries=new Map<string,{result:Promise<PrinterCapabilities>;completedAt?:number}>();
export function queryCapabilities(script:string,printer:string,s?:PrintSettings,reuseRecent=false){
  const dimensions=s?paperDimensions(s.paper,s.customPaper):undefined;
  const request={printer,widthMm:dimensions?.[0],heightMm:dimensions?.[1],landscape:s?.landscape??false,allowCustom:false};
  const key=JSON.stringify([script,request]);
  const previous=capabilityQueries.get(key);
  if(previous&&(previous.completedAt===undefined||
    (reuseRecent&&performance.now()-previous.completedAt<capabilityReuseMs)))return previous.result;

  const entry:{result:Promise<PrinterCapabilities>;completedAt?:number}={
    result:windowsBridge(script,'capabilities',request).then(output=>capabilitiesSchema.parse(output))
  };
  capabilityQueries.delete(key);
  capabilityQueries.set(key,entry);
  if(capabilityQueries.size>32){
    for(const oldest of capabilityQueries.keys()){capabilityQueries.delete(oldest);break}
  }
  const discard=()=>{if(capabilityQueries.get(key)===entry)capabilityQueries.delete(key)};
  void entry.result.then(capabilities=>{
    if(capabilities.offline||capabilities.status===7||capabilities.error>2)discard();
    else entry.completedAt=performance.now();
  },discard);
  return entry.result;
}
export {validatePrinter} from './capabilities';
export function openPrinterDialog(printer:string,kind:'preferences'|'properties'){
  if(process.platform!=='win32')throw new Error('Native printer dialogs require Windows.');
  // No shell interpolation: the printer name is a single process argument.
  return new Promise<void>((resolve,reject)=>{const child=spawn('rundll32.exe',['printui.dll,PrintUIEntry',kind==='preferences'?'/e':'/p','/n',printer],{windowsHide:false,stdio:'ignore'});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('Windows could not open this printer dialog.')))});
}

export async function installedPrinters(enumerate:()=>Promise<{name:string;displayName:string;isDefault?:boolean;status?:number}[]>):Promise<Printer[]>{
 let devices:Printer[];
 try{devices=(await enumerate()).map(p=>({...p,isDefault:p.isDefault??false}))}catch(e){if(process.platform!=='win32')throw e;devices=[]}
 if(process.platform!=='win32')return devices;
 // Electron can omit non-default or temporarily-offline Windows queues. Merge
 // the full spooler list so every installed physical printer can be selected.
 const command='[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Printer -ErrorAction Stop | Select-Object Name,Default,DriverName,PortName,WorkOffline)';
 const output=await new Promise<string>(resolve=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
  {windowsHide:true,timeout:5000,encoding:'utf8'},(error,stdout)=>resolve(error?'':stdout)));
 if(!output)return devices;
 try{
  const queues=z.array(z.object({Name:z.string(),Default:z.boolean(),DriverName:z.string(),PortName:z.string(),WorkOffline:z.boolean()})).parse(JSON.parse(output));
  for(const q of queues){
   const existing=devices.find(p=>p.name.toLowerCase()===q.Name.toLowerCase());
   if(existing){existing.isDefault=q.Default;continue}
   if(isVirtualPrinter(q.Name)||isVirtualPrinter(q.DriverName)||isFileOutputPrinter(q.PortName))continue;
   devices.push({name:q.Name,displayName:q.Name,isDefault:q.Default,status:q.WorkOffline?7:undefined});
  }
 }catch{ /* Keep the original Windows list if the secondary query is unavailable. */ }
 return devices;
}
