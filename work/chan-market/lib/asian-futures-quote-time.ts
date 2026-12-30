import {asianFutureFourHourSlots,asianFuturePeriodDate,asianFutureSessionWindows,asianFutureTradeDate} from './asian-futures-time.ts';
import {equitySessionOn} from './equity-calendar.ts';
import type {AsianFuturesMarket} from './asian-futures-catalog';
import type {Interval} from './market-types';

const widths={'1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600};
const day=86400;
const midnight=(date:string)=>Date.parse(date+'T00:00:00+08:00')/1000;
const dateAt=(stamp:number)=>new Date((stamp+8*3600)*1000).toISOString().slice(0,10);

/** Actual trade time determines the period. stamp follows the history feed's
 * end label for intraday bars and trade-date label for calendar bars. */
export function asianFutureQuoteBounds(market:AsianFuturesMarket,symbol:string,interval:Interval,time:number){
  if(!Number.isSafeInteger(time)||time<=0||time>253402000000)return null;
  const date=asianFutureTradeDate(market,symbol,time),sessions=asianFutureSessionWindows(market,symbol,date);
  const current=sessions.find(([start,end])=>time>=start&&time<end);
  if(!current)return null;
  if(interval==='1d')return {start:sessions[0][0],end:sessions.at(-1)![1],stamp:midnight(date)};
  if(interval==='1w'||interval==='1M'){
    const first=midnight(asianFuturePeriodDate(date,interval));
    const next=interval==='1w'?first+7*day:midnight(dateAt(first+32*day).slice(0,7)+'-01');
    let start:number|undefined,end:number|undefined;
    for(let at=first;at<next;at+=day){
      const label=dateAt(at),state=equitySessionOn(market==='cnf'?'cn':'hk',label).status;
      if(state==='unknown')return null;
      if(state!=='open')continue;
      const hours=asianFutureSessionWindows(market,symbol,label);
      start??=hours[0][0];
      end=hours.at(-1)![1];
    }
    return start!==undefined&&end!==undefined?{start,end,stamp:first}:null;
  }
  if(interval==='4h'){
    const slot=asianFutureFourHourSlots(market,symbol,date).find(s=>time>=s.start&&time<s.end);
    return slot?{start:slot.start,end:slot.end,stamp:slot.end}:null;
  }
  const width=widths[interval];
  // For mainland futures Sina counts traded minutes through all recesses,
  // including the half-hour left after 02:00 for gold, silver and crude.
  const regular=current[0]>=midnight(date);
  const group=market==='cnf'?sessions:sessions.filter(([a])=>(a>=midnight(date))===regular);
  let elapsed=time-current[0];
  for(const [a,b] of group){if(a===current[0])break;elapsed+=b-a;}
  let from=Math.floor(elapsed/width)*width,to=from+width,start:number|undefined;
  for(const [a,b] of group){
    const span=b-a;
    if(start===undefined&&from<span)start=a+from;
    if(to<=span)return {start:start!,end:a+to,stamp:a+to};
    from-=span;to-=span;
  }
  const end=group.at(-1)![1];
  return start===undefined?null:{start,end,stamp:end};
}
