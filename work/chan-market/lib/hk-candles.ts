import type {Candle, Interval} from './market-types';
import {equityCalendarCoverage, equityExchangeClock, equitySessionOn} from './equity-calendar.ts';
import {isHistoryTime} from './history-window.ts';
import {candleAvailableAt} from './timeframe-context.ts';

export type HkPeriod=Exclude<Interval,'1h'|'4h'>;
const minutes={'1m':1,'5m':5,'15m':15,'30m':30} as const;
export const hkCalendar=(interval:Interval)=>interval==='1d'||interval==='1w'||interval==='1M';

// All sources leave the adapter with start labels. For week/month use local
// midnight at the beginning of the period, including a holiday or Sunday.
export function hkPeriodStart(date:string,interval:HkPeriod){
  if(interval==='1M')date=date.slice(0,7)+'-01';
  const midnight=Date.parse(date+'T00:00:00+08:00')/1000;
  if(interval==='1w'){
    const weekday=new Date(date+'T00:00:00Z').getUTCDay();
    return midnight-((weekday+6)%7)*86400;
  }
  return midnight+(interval==='1d'?570*60:0);
}

export function hkRows(rows:Candle[], interval:HkPeriod, source:string, now:number, providerAhead=false):Candle[] {
  const sorted=new Map<number,Candle>();
  for(const row of rows){
    if(!isHistoryTime(row.time)||row.time>now||row.time%60!==0
      ||![row.open,row.high,row.low,row.close,row.volume].every(Number.isFinite)
      ||row.low<=0||row.volume<0||row.high<Math.max(row.open,row.close)||row.low>Math.min(row.open,row.close))continue;
    const {date,minute}=equityExchangeClock('hk',row.time);
    if(interval==='1d'){
      // Native daily bars carry a trading date. Before the local session
      // calendar begins, keep that verified source date; never synthesize
      // a session or infer an intraday bar for an uncovered date.
      if(minute!==570||(date>=equityCalendarCoverage('hk').start&&!equitySessionOn('hk',date).segments.length))continue;
    }else if(interval==='1w'||interval==='1M'){
      if(row.time!==hkPeriodStart(date,interval))continue;
    }else if(!equitySessionOn('hk',date).segments.some(s=>minute>=s.start&&minute<s.end&&(minute-s.start)%minutes[interval]===0))continue;
    const closed=candleAvailableAt(row,'hk',interval,source)<=now;
    if(!closed&&providerAhead)continue;
    sorted.set(row.time,{...row,closed});
  }
  return [...sorted.values()].sort((a,b)=>a.time-b.time);
}
