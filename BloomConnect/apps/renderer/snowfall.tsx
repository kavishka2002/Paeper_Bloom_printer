import {memo,useEffect,useState} from 'react';
import {Snowflake,TreePine,Sparkles} from 'lucide-react';
import './snowfall.css';

const start=Date.parse('2026-12-18T00:00:00+05:30');
const end=Date.parse('2026-12-28T00:00:00+05:30');
const finish=Date.parse('2027-01-06T00:00:00+05:30');
export function holidayAt(time:number){
 if(time<start||time>=finish)return null;
 return time<end?'Happy Christmas':'Happy New Year';
}
function useHoliday(){
 const [holiday,setHoliday]=useState(()=>holidayAt(Date.now()));
 useEffect(()=>{
  let timer:number|undefined;
  function sync(){
   window.clearTimeout(timer);
   const now=Date.now();
   setHoliday(holidayAt(now));
   const next=now<start?start:now<end?end:finish;
   if(now<next)timer=window.setTimeout(sync,Math.min(next-now,2_147_483_647));
  }
  sync();
  document.addEventListener('visibilitychange',sync);
  return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',sync)};
 },[]);
 return holiday;
}

export function HolidayGreeting(){
 const holiday=useHoliday();
 if(!holiday)return null;
 const christmas=holiday==='Happy Christmas';
 const Icon=christmas?TreePine:Sparkles;
 return <div className="holiday-greeting">
  <div aria-hidden="true"><Icon size={23}/>{christmas?'2026':'2027'}</div>
  <strong>{holiday}</strong>
 </div>;
}

export const Snowfall=memo(function Snowfall(){
 if(useHoliday()!=='Happy Christmas')return null;
 return <div className="bloom-snow" aria-hidden="true">
  {Array.from({length:64},(_,i)=>{
   const near=i%7===0;
   const size=near?11+i%6:2+i%4;
   const duration=near?13+i%5:18+i%13;
   return <span key={i} style={{left:(i*61.803%100)+'%',width:size,height:size,opacity:near?.62:.24+(i%5)*.09,
    animationDuration:duration+'s',animationDelay:-(i*0.41421%1)*duration+'s'}}>
    {near?<Snowflake size={size} strokeWidth={1.6}/>:<i/>}
   </span>;
  })}
 </div>;
});
