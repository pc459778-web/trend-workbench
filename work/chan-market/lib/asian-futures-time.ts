import type {Interval} from './market-types';
import type {AsianFuturesMarket} from './asian-futures-catalog';
import {equitySessionOn} from './equity-calendar.ts';

const day=86400,offset=8*3600;
const clockDate=(time:number)=>new Date((time+offset)*1000).toISOString().slice(0,10);
const midnight=(date:string)=>Date.parse(date+'T00:00:00+08:00')/1000;
const cal=(market:AsianFuturesMarket,date:string)=>equitySessionOn(market==='cnf'?'cn':'hk',date);
const shift=(date:string,n:number)=>clockDate(midnight(date)+n*day);
const localMinute=(time:number)=>Math.floor(((time+offset)%day)/60);
export const ASIAN_FUTURE_DELAY=900;
// Local trading minutes counted from midnight of the preceding trading day.
// SHFE and INE gold, silver and crude oil trade until 02:30.
function nightEndMinute(market:AsianFuturesMarket,symbol:string):number {
  if(market==='hkf')return 27*60;
  if(symbol==='AU0'||symbol==='AG0'||symbol==='SC0')return 26*60+30;
  return symbol==='CU0'?25*60:23*60;
}

function nearbyOpen(market:AsianFuturesMarket,date:string,step:number):string|undefined {
  for(let i=0;i<20;i++){
    const state=cal(market,date).status;
    if(state==='open')return date;
    if(state==='unknown')return;
    date=shift(date,step);
  }
}
function nightStart(market:AsianFuturesMarket,symbol:string,date:string):number|null {
  if(symbol==='IF0'||cal(market,date).status!=='open')return null;
  const prev=nearbyOpen(market,shift(date,-1),-1);
  if(!prev)return null;
  // Night trading is suspended on the eve of an extended mainland holiday.
  // A normal Friday night belongs to Monday's trading day.
  const gap=(midnight(date)-midnight(prev))/day;
  if(market==='cnf'&&gap!==1&&!(gap===3&&new Date(prev).getUTCDay()===5))return null;
  if(market==='hkf'&&cal(market,prev).segments.at(-1)!.end<=720)return null;
  return midnight(prev)+(market==='hkf'?17:21)*3600;
}
function windows(market:AsianFuturesMarket,symbol:string,date:string):[number,number][] {
  const session=cal(market,date);
  if(session.status!=='open')return [];
  const start=midnight(date),half=market==='hkf'&&session.segments.at(-1)!.end<=720;
  const regular=market==='hkf'?(half?[[555,750]]:[[555,720],[780,990]])
    :symbol==='IF0'?[[570,690],[780,900]]:[[540,615],[630,690],[810,900]];
  const ranges:[number,number][]=regular.map(([a,b])=>[start+a*60,start+b*60]);
  const night=nightStart(market,symbol,date);
  if(night!==null)ranges.unshift([night,midnight(clockDate(night))+nightEndMinute(market,symbol)*60]);
  return ranges;
}
export {windows as asianFutureSessionWindows};

/** A bucket consumes at most 16 traded quarter hours starting with the
 * trade date's night session. Calendar gaps between sessions contribute zero. */
export function asianFutureFourHourSlots(market:AsianFuturesMarket,symbol:string,date:string){
  const slots:{start:number;end:number;children:number[]}[]=[];
  for(const [start,end] of windows(market,symbol,date)){
    for(let t=start+900;t<=end;t+=900){
      const last=slots.at(-1);
      if(!last||last.children.length===16)slots.push({start:t-900,end:t,children:[t]});
      else{last.end=t;last.children.push(t);}
    }
  }
  return slots;
}
export function asianFutureTradeDate(market:AsianFuturesMarket,symbol:string,time:number):string {
  const date=clockDate(time),m=localMinute(time),hasNight=symbol!=='IF0';
  if(hasNight&&(m>=(market==='hkf'?1020:1260)||m<nightEndMinute(market,symbol)-1440)){
    const evening=m>=1020?date:shift(date,-1);
    const next=nearbyOpen(market,shift(evening,1),1);
    if(next&&nightStart(market,symbol,next)!==null&&clockDate(nightStart(market,symbol,next)!)===evening)return next;
  }
  return date;
}
export function asianFutureSessionOpen(market:AsianFuturesMarket,symbol:string,time:number):boolean|null {
  if(!Number.isFinite(time))return null;
  const date=asianFutureTradeDate(market,symbol,time);
  if(cal(market,date).status==='unknown')return null;
  return windows(market,symbol,date).some(([a,b])=>time>=a&&time<b);
}
const spanMinutes={'1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'4h':240};
export function asianFuturePeriodDate(date:string,interval:Interval):string {
  if(interval==='1M')return date.slice(0,7)+'-01';
  if(interval==='1w')return shift(date,-((new Date(date).getUTCDay()+6)%7));
  return date;
}
export function asianFutureAvailableAt(market:AsianFuturesMarket,time:number,interval:Interval):number {
  if(!Number.isFinite(time))return Infinity;
  if(interval in spanMinutes)return time+ASIAN_FUTURE_DELAY; // provider uses end labels
  let date=clockDate(time);
  if(interval==='1M'){
    const last=new Date(date+'T12:00:00Z');
    last.setUTCMonth(last.getUTCMonth()+1,0);
    date=last.toISOString().slice(0,10);
  }else if(interval==='1w')date=shift(asianFuturePeriodDate(date,interval),4);
  if(interval!=='1d')date=nearbyOpen(market,date,-1)??date;
  // The HKEX Final report supplies the settlement, not an intraday last trade.
  // In replay withhold it until the following calendar morning.
  if(market==='hkf')return midnight(date)+day+8*3600;
  return midnight(date)+(date<'2016-01-01'?915:900)*60+ASIAN_FUTURE_DELAY;
}
export function asianFutureBarStart(market:AsianFuturesMarket,symbol:string,time:number,interval:Interval):number {
  if(!Number.isFinite(time))return NaN;
  if(!(interval in spanMinutes)){
    const first=nearbyOpen(market,asianFuturePeriodDate(clockDate(time),interval),1);
    return first?windows(market,symbol,first)[0]?.[0]??NaN:NaN;
  }
  const date=asianFutureTradeDate(market,symbol,time-1);
  if(interval==='4h')return asianFutureFourHourSlots(market,symbol,date).find(slot=>slot.end===time)?.start??NaN;
  const ranges=windows(market,symbol,date);
  // Sina carries unfinished night bars into the day session. For example,
  // Shanghai gold's 02:00–02:30 and 09:00–09:30 trades share one hourly bar.
  let tradedMinutes=0;
  const span=spanMinutes[interval as keyof typeof spanMinutes];
  for(const [start,end] of ranges){
    if(market==='hkf'&&clockDate(start)===date&&localMinute(start)===555)tradedMinutes=0;
    if(time>start&&time<=end){
      const elapsed=tradedMinutes+(time-start)/60;
      if(!Number.isInteger(elapsed))return NaN;
      if(elapsed%span!==0&&time!==ranges.at(-1)?.[1]&&!(market==='hkf'&&start===ranges[0][0]&&clockDate(start)!==date&&time===end))return NaN;
      let needed=((elapsed-1)%span+1)*60;
      for(let i=ranges.findIndex(w=>w[0]===start);i>=0;i--){
        const [a,b]=ranges[i],stop=Math.min(b,time);
        if(needed<=stop-a)return stop-needed;
        needed-=stop-a;
      }
      return NaN;
    }
    tradedMinutes+=(end-start)/60;
  }
  return NaN;
}
