import type {Candle,Interval,MarketData} from './market-types';
import {ASIAN_FUTURES_INSTRUMENTS,asianFutureIntervals,normalizeAsianFuture,type AsianFuturesMarket} from './asian-futures-catalog.ts';
import {asianFutureAvailableAt,asianFutureBarStart,asianFutureFourHourSlots,asianFuturePeriodDate,asianFutureTradeDate} from './asian-futures-time.ts';
import {equitySessionOn} from './equity-calendar.ts';
import {HistoryBoundary} from './history-window.ts';
import {hkexHsiDaily} from './hkex-hsi-daily.ts';
import {asianFutureQuoteBounds} from './asian-futures-quote-time.ts';

const hkSource='香港交易所 · HSI 近月最终日报';
const cnSource='新浪期货 · 内地连续合约';
const hkAdjustment='近月合约；以港交所每日结算价为收盘栏，换月不复权';
const cnAdjustment='来源连续合约 OHLC；换月衔接口径未核验';
export {cnSource as cnFutureSource, cnAdjustment as cnFutureAdjustment};
const nativePeriods:Partial<Record<Interval,number>>={'1m':1,'5m':5,'15m':15,'30m':30,'1h':60};
type Archive={before:number;source:string;adjustment:string};
type SinaRow={d?:unknown;o?:unknown;h?:unknown;l?:unknown;c?:unknown;v?:unknown};
const dateOf=(time:number)=>new Date((time+28800)*1000).toISOString().slice(0,10);
function dailyTime(date:string){return Date.parse(date+'T00:00:00+08:00')/1000;}
function parseSinaRows(payload:unknown,interval:Interval,symbol:string,now:number){
  if(!Array.isArray(payload))throw new Error('内地期货源没有返回 K 线。');
  const rows=new Map<number,Candle>();
  const daily=interval==='1d';
  const openStamp=asianFutureQuoteBounds('cnf',symbol,interval,now)?.stamp;
  for(const item of payload){
    if(!item||typeof item!=='object')continue;
    const r=item as SinaRow;
    if(typeof r.d!=='string'||!(daily?/^\d{4}-\d{2}-\d{2}$/:/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/).test(r.d))continue;
    const time=daily?dailyTime(r.d):Date.parse(r.d.replace(' ','T')+'+08:00')/1000;
    if(!Number.isSafeInteger(time)||time<=0||(time>now&&time!==openStamp)||dateOf(time)!==r.d.slice(0,10))continue;
    const values=[r.o,r.h,r.l,r.c,r.v];
    if(values.some(v=>!(typeof v==='number'||typeof v==='string'&&v.trim())))continue;
    const [open,high,low,close,volume]=values.map(Number);
    if(![open,high,low,close,volume].every(Number.isFinite)||low<=0||volume<0||low>Math.min(open,close)||high<Math.max(open,close))continue;
    if(daily){
      if(equitySessionOn('cn',r.d).status!=='open')continue;
    }else if(!Number.isFinite(asianFutureBarStart('cnf',symbol,time,interval)))continue;
    rows.set(time,{time,open,high,low,close,volume,closed:asianFutureAvailableAt('cnf',time,interval)<=now});
  }
  return [...rows.values()].sort((a,b)=>a.time-b.time);
}
// Require each expected day through the last supplied observation. This
// prevents a provider gap or truncated first month becoming a complete bar.
function calendarBars(bars:Candle[],interval:'1w'|'1M',now:number){
  const periods=new Map<string,Candle[]>();
  for(const b of bars){
    const key=asianFuturePeriodDate(dateOf(b.time),interval);
    if(!periods.has(key))periods.set(key,[]);
    periods.get(key)!.push(b);
  }
  const output:Candle[]=[];
  for(const [date,group] of periods){
    const time=dailyTime(date),closed=asianFutureAvailableAt('cnf',time,interval)<=now;
    const limit=interval==='1w'?time+7*86400:Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7)),1)/1000-28800;
    const through=closed?limit:group.at(-1)!.time+86400;
    const seen=new Set(group.map(b=>b.time));
    let complete=true;
    for(let t=time;t<through;t+=86400){
      const state=equitySessionOn('cn',dateOf(t)).status;
      if(state==='unknown'||state==='open'&&!seen.has(t)){complete=false;break;}
    }
    if(!complete)continue;
    output.push({time,open:group[0].open,high:Math.max(...group.map(b=>b.high)),low:Math.min(...group.map(b=>b.low)),
      close:group.at(-1)!.close,volume:group.reduce((sum,b)=>sum+b.volume,0),closed:closed&&group.every(b=>b.closed)});
  }
  return output;
}

export async function readSinaFutureBars(symbol:string,interval:Interval,now:number,fetcher:typeof fetch,tail?:number){
  const minutes=nativePeriods[interval];
  const method=minutes?'getFewMinLine':'getDailyKLine';
  const url=new URL('https://stock2.finance.sina.com.cn/futures/api/json.php/InnerFuturesNewService.'+method);
  url.searchParams.set('symbol',symbol);
  if(minutes)url.searchParams.set('type',String(minutes));
  const response=await fetcher(url.toString(),{headers:{Accept:'application/json','User-Agent':'Mozilla/5.0',Referer:'https://finance.sina.com.cn/'},signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('内地期货行情暂时不可用。');
  const body:unknown=await response.json();
  return parseSinaRows(tail&&Array.isArray(body)?body.slice(-tail):body,minutes?interval:'1d',symbol,now);
}

async function mainland(symbol:string,interval:Interval,now:number,fetcher:typeof fetch){
  const rows=await readSinaFutureBars(symbol,interval==='4h'?'15m':interval,now,fetcher);
  if(interval==='4h'){
    const byTime=new Map(rows.map(b=>[b.time,b]));
    const dates=new Set(rows.map(b=>asianFutureTradeDate('cnf',symbol,b.time-1)));
    const activeQuarter=asianFutureQuoteBounds('cnf',symbol,'15m',now);
    const activeSlot=asianFutureQuoteBounds('cnf',symbol,'4h',now);
    const candles:Candle[]=[];
    for(const date of dates){
      for(const slot of asianFutureFourHourSlots('cnf',symbol,date)){
        const children=activeQuarter&&activeSlot?.end===slot.end?slot.children.filter(t=>t<=activeQuarter.end):slot.children;
        const bars=children.flatMap(t=>byTime.get(t)??[]);
        if(!bars.length||bars.length!==children.length)continue;
        candles.push({time:slot.end,open:bars[0].open,high:Math.max(...bars.map(b=>b.high)),
          low:Math.min(...bars.map(b=>b.low)),close:bars.at(-1)!.close,volume:bars.reduce((n,b)=>n+b.volume,0),closed:children.length===slot.children.length&&bars.every(b=>b.closed)});
      }
    }
    return candles;
  }
  return interval==='1w'||interval==='1M'?calendarBars(rows,interval,now):rows;
}
export async function getAsianFutureCandles(market:AsianFuturesMarket,symbol:string,interval:Interval,limit=800,archive?:Archive,fetcher:typeof fetch=fetch,nowMs=Date.now()):Promise<MarketData>{
  const canonical=normalizeAsianFuture(market,symbol);
  const instrument=ASIAN_FUTURES_INSTRUMENTS.find(i=>i.market===market&&i.symbol===canonical);
  const availableIntervals=asianFutureIntervals(market);
  if(!instrument||!availableIntervals.includes(interval))throw new Error('此期货合约不提供该周期。');
  const hongKong=market==='hkf',source=hongKong?hkSource:cnSource,adjustment=hongKong?hkAdjustment:cnAdjustment;
  if(archive&&(archive.source!==source||archive.adjustment!==adjustment))throw new HistoryBoundary('unsupported');
  const now=Math.floor(nowMs/1000),count=Math.max(1,Math.min(1000,Math.trunc(limit)||800));
  const reports=hongKong?await hkexHsiDaily(count,archive?.before,now,fetcher):null;
  const all=reports?.candles??await mainland(instrument.symbol,interval,now,fetcher);
  if(!all.length)throw new Error('未取得可核对的期货K线。');
  const candles=(archive?all.filter(b=>b.time<archive.before&&b.closed):all).slice(-count);
  if(!candles.length&&archive)throw new HistoryBoundary('unsupported');
  return {instrument,interval,source,adjustment,candles,availableIntervals,asOf:new Date(nowMs).toISOString(),
    delayNotice:hongKong?'港交所最终日报 · 盘后更新 · 收盘栏为每日结算价':'公开期货行情可能延迟 · 北京时间 · 收盘确认预留15分钟',
    warnings:[hongKong?'近月期货按港交所终报取日夜两段的成交量和高低价。收盘栏使用每日结算价，次日早上8点起计入已确认历史。':'主连随来源换月，换月可能出现跳空。分时K线标签为周期结束时间，夜盘归属下一交易日。',
      ...(interval==='4h'?['按交易日从夜盘起累计4个交易小时，休市时间不计入；仅在同源15分钟子线齐备时显示，尾段单列。',
        `当前15分钟源覆盖${all.filter(bar=>bar.closed).length}根完整4小时区间，分时历史受来源窗口限制。`]:[]),
      ...(reports?.missingReports?[`本次有${reports.missingReports}个交易日缺少可核对的期货终报，已跳过。`]:[])]};
}
