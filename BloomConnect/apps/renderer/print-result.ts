export function printResult(printer:string,detail:string,failed=false,blocked=false){
 const dialog=document.createElement('dialog');
 dialog.className='print-result'+(failed?' failed':'');
 dialog.setAttribute('role',failed?'alertdialog':'dialog');
 const heading=document.createElement('h2');
 heading.textContent=blocked?'Cannot print yet':failed?'Print failed':'Print submitted successfully';
 dialog.setAttribute('aria-label',heading.textContent);
 const device=document.createElement('strong');
 device.textContent=printer||'No printer selected';
 const message=document.createElement('p');
 message.textContent=detail;
 const close=document.createElement('button');
 close.textContent='OK';
 close.onclick=()=>dialog.close();
 dialog.onclose=()=>dialog.remove();
 dialog.append(heading,device,message,close);
 document.body.append(dialog);
 dialog.showModal();
}

export function explainPrintBlock(printer:string,reason:string){
 printResult(printer,reason,true,true);
}

export function pdfPrintProgress(total:number,printer:string){
 const panel=document.createElement('section');
 panel.className='pdf-print-progress';
 panel.popover='manual';
 panel.setAttribute('role','status');
 const title=document.createElement('strong'),line=document.createElement('div');
 const bar=document.createElement('progress'),errors=document.createElement('div');
 bar.max=total;bar.value=0;bar.setAttribute('aria-label','PDF print progress');
 errors.setAttribute('role','alert');
 title.textContent='Preparing '+total+' PDFs for '+printer;
 panel.append(title,bar,line,errors);
 (document.querySelector('dialog:modal')??document.body).append(panel);
 panel.showPopover();
 let failed=0;
 return {
  preparing(index:number,name:string,sent:number){
   title.textContent='Preparing PDF '+index+' of '+total+' · '+sent+' queued';
   line.textContent=name;
   bar.value=index-0.5;
  },
  update(sent:number,count=0,issue=''){
   failed+=count;
   bar.value=sent+failed;
   title.textContent=sent+' of '+total+' PDFs queued'+(failed?' · '+failed+' failed':'');
   line.textContent=printer;
   if(issue){
    const row=document.createElement('div');
    row.textContent=issue;errors.prepend(row);
   }
  },
  close(){panel.remove()}
 };
}
