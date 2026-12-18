export function billMessage(shop:string,order:{id:string;total:number;paid:number},names?:string[],kind:'PDF'|'photo'|'file'='PDF'){
 const money=(amount:number)=>'LKR '+(amount/100).toLocaleString('en-LK',{minimumFractionDigits:2,maximumFractionDigits:2});
 let files='';
 if(names?.length){
  files=`\n${names.length} ${kind}${names.length===1?'':'s'}\n`;
  for(const [index,name] of names.entries()){
   if(files.length+name.length>2500){
    files+='… +'+(names.length-index)+' more\n';
    break;
   }
   files+=name.replace(/[\r\n]+/g,' ')+'\n';
  }
 }
 return `${shop} / Order ${order.id}${files}\n*Total ${money(order.total)}*`;
}
