import {asianFutureBarStart,asianFutureSessionWindows,asianFutureTradeDate} from './asian-futures-time.ts';
import {equitySessionOn} from './equity-calendar.ts';
import type {AsianFuturesMarket} from './asian-futures-catalog';
import type {Interval} from './market-types';

const day=86400;
const localDate=(time:number)=>new Date((time+8*3600)*1000).toISOString().slice(0,10);
const dateKey=(ms:number)=>new Date(ms).toISOString().slice(0,10);

export function consecutiveAsianFutureBars(market:AsianFuturesMarket,symbol:string,period:Interval,previous:number,next:number):boolean {
  if(!symbol||!Number.isFinite(previous)||!Number.isFinite(next)||previous>=next)return false;
  const calendar=market==='cnf'?'cn':'hk';
  if(period==='1M'||period==='1w'||period==='1d'){
    const a=Date.parse(localDate(previous)),b=Date.parse(localDate(next));
    if(period==='1M'){
      const month=new Date(a);month.setUTCMonth(month.getUTCMonth()+1,1);
      return month.getTime()===b;
    }
    if(period==='1w')return b-a===7*day*1000;
    if(a>=b||b-a>30*day*1000)return false;
    for(let date=a+day*1000;date<b;date+=day*1000){
      if(equitySessionOn(calendar,dateKey(date)).status!=='closed')return false;
    }
    return true;
  }
  const start=asianFutureBarStart(market,symbol,next,period);
  if(start===previous)return true;
  if(!Number.isFinite(start)||start<previous||start-previous>30*day)return false;
  const first=Date.parse(asianFutureTradeDate(market,symbol,previous-1));
  const last=Date.parse(asianFutureTradeDate(market,symbol,next-1));
  for(let date=first;date<=last;date+=day*1000){
    const key=dateKey(date);
    if(equitySessionOn(calendar,key).status==='unknown')return false;
    if(asianFutureSessionWindows(market,symbol,key).some(([a,b])=>a<start&&b>previous))return false;
  }
  return true;
}
