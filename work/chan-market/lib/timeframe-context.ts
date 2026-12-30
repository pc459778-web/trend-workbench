import {isAsiaFuture,isChicagoFuture,tradesContinuously} from './market-kinds.ts';
import {asianFutureAvailableAt} from './asian-futures-time.ts';
import type { Candle, Interval, Market, MarketData } from './market-types';
import {equityConfirmationDelay,equityExchangeClock,equityFourHourWindows,equityMonthLastSession,equitySessionOn,equityWeekLastSession,type EquityMarket} from './equity-calendar.ts';
import {commodityBarEnd,commodityClock,COMMODITY_DELAY_SECONDS} from './commodity-session.ts';

const seconds: Record<Exclude<Interval, '1M'>, number> = {
  '1m':60, '5m':300, '15m':900, '30m':1800, '1h':3600, '4h':14400, '1d':86400, '1w':604800,
};
export function exchangeClock(time:number,market:Exclude<Market,'crypto'>) {
  if(isChicagoFuture(market))return commodityClock(time);
  if(market==='perp'){const d=new Date(time*1000);return {date:d.toISOString().slice(0,10),minute:d.getUTCHours()*60+d.getUTCMinutes()};}
  return equityExchangeClock(market==='cnf'?'cn':market==='hkf'?'hk':market,time);
}
/** Exchange-local wall clock to epoch, including New York DST at the target date. */
function localEpoch(date:string,minute:number,market:EquityMarket):number {
  const wall=Date.parse(`${date}T00:00:00Z`)/1000+minute*60;
  if(market==='hk')return wall-8*3600;
  let guess=wall;
  for(let i=0;i<3;i++) {
    const c=exchangeClock(guess,market);
    const observed=Date.parse(`${c.date}T00:00:00Z`)/1000+c.minute*60;
    const delta=wall-observed;
    guess+=delta;
    if(!delta)break;
  }
  return guess;
}
export function higherInterval(market:Market,interval:Interval):Interval|null {
  const next:Record<Interval,Interval|null>={'1m':'5m','5m':'15m','15m':'1h','30m':'4h','1h':'4h','4h':'1d','1d':'1w','1w':'1M','1M':null};
  if(market==='hkf')return null; // Only the exchange's final daily report is available.
  // A-share 4H is already the entire trading day; never count 4H and 1D as two confirmations.
  if(market==='cn'&&interval==='1h')return '1d';
  if(market==='cn'&&interval==='4h')return '1w';
  return next[interval];
}

/** Earliest conservative availability, not a prediction of the next trade time.
 * The feeds use start-labelled crypto/Yahoo bars and end-labelled China/EM minute bars.
 * Use the published session close on shortened days. Outside calendar coverage
 * use the later nominal close as a conservative availability bound.
 */
export function candleAvailableAt(candle:Pick<Candle,'time'>,market:Market,interval:Interval,source=''):number {
  if(!Number.isFinite(candle.time))return Infinity;
  if(isAsiaFuture(market))return asianFutureAvailableAt(market,candle.time,interval);
  if(isChicagoFuture(market))return commodityBarEnd(candle.time,interval)+COMMODITY_DELAY_SECONDS;
  if(tradesContinuously(market)) {
    if(interval!=='1M')return candle.time+seconds[interval];
    const d=new Date(candle.time*1000);
    return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1)/1000;
  }
  const c=exchangeClock(candle.time,market),delay=equityConfirmationDelay(market);
  const day=new Date(`${c.date}T00:00:00Z`);
  if(interval==='1M') {
    if(market==='hk') {
      const last=equityMonthLastSession(market,c.date);
      if(last)return localEpoch(last.date,last.end,market)+equityConfirmationDelay(market,true);
    }
    day.setUTCMonth(day.getUTCMonth()+1,1);
    return localEpoch(day.toISOString().slice(0,10),0,market);
  }
  if(interval==='1w') {
    const last=equityWeekLastSession(market,c.date);
    if(last)return localEpoch(last.date,last.end,market)+equityConfirmationDelay(market,true);
    day.setUTCDate(day.getUTCDate()+(5-day.getUTCDay()+7)%7);
    return localEpoch(day.toISOString().slice(0,10),market==='cn'?900:960,market)+equityConfirmationDelay(market,true);
  }
  const session=equitySessionOn(market,c.date);
  const close=session.segments.at(-1)?.end??(market==='cn'?900:960);
  if(interval==='1d'){
    if(market==='hk'&&session.status==='closed')return Infinity;
    return localEpoch(c.date,close,market)+equityConfirmationDelay(market,true);
  }
  if(market==='hk') {
    let end:number|undefined;
    if(interval==='4h')end=equityFourHourWindows(market,c.date).find(w=>w.start===c.minute)?.end;
    else {
      const segment=session.segments.find(s=>c.minute>=s.start&&c.minute<s.end);
      if(segment)end=Math.min(segment.end,c.minute+seconds[interval]/60);
    }
    return end===undefined?Infinity:localEpoch(c.date,end,market)+equityConfirmationDelay(market,end===close);
  }
  if(interval==='4h')return localEpoch(c.date,market==='us'&&c.minute<810?Math.min(810,close):close,market)+delay;
  if(market==='cn'||/东方财富|Eastmoney|周期结束/i.test(source))return candle.time+delay;
  return Math.min(candle.time+seconds[interval],localEpoch(c.date,close,market))+delay;
}

/** Filter by what was available at the lower-timeframe close, never by today's closed flag alone. */
export function eligibleHigherCandles(data:MarketData,asOf:number):Candle[] {
  if(!Number.isFinite(asOf))return [];
  return data.candles.filter(c=>c.closed===true&&candleAvailableAt(c,data.instrument.market,data.interval,data.source)<=asOf);
}
