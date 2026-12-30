import {isChicagoFuture,isAsiaFuture,tradesContinuously} from './market-kinds.ts';
import {equityExchangeClock, equityFourHourWindows, equitySessionOn} from './equity-calendar.ts';
import {commodityBarEnd, commodityPeriodStart, commoditySessionStart, commodityTradeDate,consecutiveCommodityBars} from './commodity-session.ts';
import {ASIAN_FUTURES_INSTRUMENTS} from './asian-futures-catalog.ts';
import {asianFutureQuoteBounds} from './asian-futures-quote-time.ts';
import {consecutiveAsianFutureBars} from './asian-futures-continuity.ts';
import {matchesFutureContract} from './future-contract.ts';
import {breakoutBarContinuity} from './breakout-vwap.ts';
import type {Candle, Interval, MarketData} from './market-types';

export type QuoteMarket = 'cn' | 'us' | 'hk' | 'commodity' | 'usf'|'cnf'|'hkf';
export type QuoteOhlcv = Pick<Candle, 'open'|'high'|'low'|'close'|'volume'>;
export type QuoteQuality = 'observed' | 'realtime';
export interface SourceQuote {
  market: QuoteMarket;
  symbol: string;
  currency: string;
  time: number;
  price: number;
  venue: string;
  provider?: string;
  quality?: QuoteQuality;
  contract?: string;
  sessionBar?: QuoteOhlcv;
  bar?: QuoteOhlcv & {interval:Interval;start:number;end:number;provider?:string;priceBasis?:string;observedAt?:number};
}
export interface QuoteOverlay {
  price: number;
  time: number;
  venue: string;
  quality: QuoteQuality;
  contract?: string;
  /** Native source bar displayed separately when its market coverage differs from the history. */
  nativeCandle?: Candle;
  /** Time the adapter sampled an independently verified native bar. It is not a last-trade time. */
  nativeObservedAt?: number;
  /** Identity of the actual OHLCV feed (which can differ from the last-price provider). */
  nativeFeed?: string;
  /** Only this verified bar may be passed to the historical chart's liveBar input. */
  candle?: Candle;
}

const maxAgeSeconds = 60;
const minuteSpans = {'1m':1,'5m':5,'15m':15,'30m':30,'1h':60,'4h':240} as const;
const day = 86400;
const finite = (value:unknown):value is number=>typeof value==='number' && Number.isFinite(value);
const record = (value:unknown):value is Record<string,unknown>=>value!==null && typeof value==='object' && !Array.isArray(value);
const calendar = (period:Interval):period is '1d'|'1w'|'1M' => period==='1d'||period==='1w'||period==='1M';
const dateAt = (utcDay:number)=>new Date(utcDay*1000).toISOString().slice(0,10);

function exchangeEpoch(market:'cn'|'us'|'hk', date:string, minute:number) {
  // Noon UTC can be before US market open, but already has the correct local
  // DST offset on every regular trading date in both markets.
  const utcNoon = Date.parse(date+'T12:00:00Z')/1000;
  return utcNoon + 60*(minute-equityExchangeClock(market,utcNoon).minute);
}

function equityCalendarBounds(market:'cn'|'us'|'hk', period:'1w'|'1M', date:string) {
  let first = Date.parse(date+'T00:00:00Z')/1000;
  let last:number;
  if(period==='1w'){
    first -= day*((new Date(first*1000).getUTCDay()+6)%7);
    last = first+4*day;
  }else{
    const month = new Date(first*1000);
    first = Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),1)/1000;
    last = Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)/1000;
  }
  let start:number|undefined, end:number|undefined;
  for(let i=first;i<=last;i+=day){
    const tradingDate=dateAt(i), session=equitySessionOn(market,tradingDate);
    if(session.status==='unknown')return null;
    if(session.status==='open'){
      start??=exchangeEpoch(market,tradingDate,session.segments[0].start);
      end=exchangeEpoch(market,tradingDate,session.segments[session.segments.length-1].end);
    }
  }
  return start!==undefined&&end!==undefined?{start,end}:null;
}

/** Bounds of the active regular-session bar, in Unix seconds, [start, end).
 * Each price must still come from the provider; a schedule alone supplies no data. */
export function quotePeriodBounds(market:QuoteMarket, interval:Interval, time:number,symbol?:string):{start:number;end:number;stamp?:number}|null {
  if(!Number.isSafeInteger(time)||time<=0||time>253402300799)return null;
  if(isAsiaFuture(market))return symbol?asianFutureQuoteBounds(market,symbol,interval,time):null;
  if(market!=='cn'&&market!=='us'&&market!=='hk'&&!isChicagoFuture(market))return null;
  if(!calendar(interval)&&!Object.hasOwn(minuteSpans,interval))return null;
  if(isChicagoFuture(market)){
    const sessionStart=commoditySessionStart(time);
    if(sessionStart===null)return null;
    const start=calendar(interval)?commodityPeriodStart(commodityTradeDate(time),interval):
      sessionStart+Math.floor((time-sessionStart)/(60*minuteSpans[interval]))*60*minuteSpans[interval];
    return {start,end:commodityBarEnd(start,interval)};
  }
  const {date,minute}=equityExchangeClock(market,time);
  const session=equitySessionOn(market,date),segments=session.segments;
  const segment=segments.find(s=>minute>=s.start&&minute<s.end);
  if(!segment)return null;
  if(interval==='1w'||interval==='1M')return equityCalendarBounds(market,interval,date);
  let from:number, to:number;
  if(interval==='1d'){
    from=segments[0].start;to=segments[segments.length-1].end;
  }else if(interval==='4h'){
    const window=equityFourHourWindows(market,date).find(w=>minute>=w.start&&minute<w.end);
    if(!window)return null;
    from=window.start;to=window.end;
  }else{
    const span=minuteSpans[interval];
    from=segment.start+Math.floor((minute-segment.start)/span)*span;
    to=Math.min(segment.end,from+span);
  }
  const midnight=time-(time%60)-minute*60;
  return {start:midnight+from*60,end:midnight+to*60};
}

function ohlcv(fields:unknown, price:number|undefined, signed:boolean): QuoteOhlcv|null {
  if(!record(fields))return null;
  const {open,high,low,close,volume}=fields;
  if(!finite(open)||!finite(high)||!finite(low)||!finite(close)||!finite(volume)||volume<=0
    ||(!signed&&low<=0)||high<Math.max(open,close)||low>Math.min(open,close)||price!==undefined&&close!==price)return null;
  return {open,high,low,close,volume};
}

const chinaVenues:Record<string,string> = {SH:'XSHG',SZ:'XSHE',BJ:'BJSE'};
function correctListing(market:QuoteMarket,symbol:string,q:Record<string,unknown>) {
  if(isAsiaFuture(market))return ASIAN_FUTURES_INSTRUMENTS.some(i=>i.market===market&&i.symbol===symbol&&i.exchange===q.venue)
    &&(market!=='cnf'||q.provider==='sina-futures'&&q.contract===undefined);
  if(market==='cn')return /^\d{6}\.(SH|SZ|BJ)$/.test(symbol)&&chinaVenues[symbol.split('.')[1]]===q.venue;
  if(market==='hk')return /^\d{5}\.HK$/.test(symbol)&&q.venue==='XHKG';
  if(market==='us')return true;
  return q.venue===(market==='usf'?'CME':symbol==='CL=F'?'NYMEX':'COMEX')&&typeof q.contract==='string'&&matchesFutureContract(symbol,q.contract);
}

function independentSample(market:QuoteMarket,interval:Interval,input:Record<string,unknown>,bar:Record<string,unknown>) {
  if(calendar(interval)||bar.provider!==input.provider)return false;
  if(market==='cnf')return input.provider==='sina-futures'&&bar.priceBasis==='sina-continuous-native';
  return isChicagoFuture(market)&&input.provider==='barchart'&&input.quality==='realtime'&&bar.priceBasis==='barchart-contract-native';
}

function compatibleFeed(data:MarketData, q:Record<string,unknown>, bar:Record<string,unknown>|null) {
  const {market,contract}=data.instrument;
  const vendor=bar?.provider??q.provider;
  const raw=/不复权|来源原始OHLC/.test(data.adjustment);
  if(market==='cnf')return data.source==='新浪期货 · 内地连续合约'&&data.adjustment==='来源连续合约 OHLC；换月衔接口径未核验'
    &&vendor==='sina-futures'&&bar?.priceBasis==='sina-continuous-native';
  if(market==='hkf')return false; // Final settlement is a different price basis than intraday trades.
  if(market==='us'){
    // Only the same raw regular-session vendor feed. An IEX-only feed has a
    // different open, high, low and volume than a consolidated chart.
    return vendor==='yahoo'&&data.source.startsWith('Yahoo Finance 网页行情 · ')&&raw&&!calendar(data.interval)&&!!bar;
  }
  if(isChicagoFuture(market)){
    // Calendar series can span futures rolls; their alias does not establish
    // the delivery month of every trade included in the weekly/monthly bar.
    const exchangeBar=vendor==='barchart'&&q.provider===vendor&&q.quality==='realtime'&&!!bar;
    return (vendor==='yahoo'||exchangeBar)&&data.source.startsWith('Yahoo Finance 期货行情 · ')&&raw
      &&!!contract&&q.contract===contract&&data.interval!=='1w'&&data.interval!=='1M';
  }
  if(!/^(东方财富 |腾讯证券 |新浪财经 )/.test(data.source))return false;
  if(vendor!=='eastmoney'&&vendor!=='tencent'&&vendor!=='sina')return false;
  const sameVendor=(vendor==='eastmoney'&&data.source.startsWith('东方财富 '))||
    (vendor==='tencent'&&data.source.startsWith('腾讯证券 '))||(vendor==='sina'&&data.source.startsWith('新浪财经 '));
  if(!raw)return sameVendor&&vendor==='tencent'&&bar?.priceBasis==='tencent-minute-native'
    &&data.adjustment.startsWith('来源分钟OHLC（复权口径未独立核验）');
  return sameVendor||data.interval==='1d'||data.interval==='4h';
}

function continuesCumulativeBar(previous:QuoteOhlcv,next:QuoteOhlcv) {
  if(next.open!==previous.open||next.high<previous.high||next.low>previous.low||next.volume<previous.volume)return false;
  return next.volume>previous.volume||(next.high===previous.high&&next.low===previous.low&&next.close===previous.close);
}

function chartCandle(data:MarketData,native:Candle,end:number,sourceStamp?:number):Candle|undefined {
  const {interval}=data, market=data.instrument.market, last=data.candles.at(-1);
  if(!last||tradesContinuously(market))return;
  const endStamped=market==='cn'&&!calendar(interval)&&interval!=='4h';
  let stamp=sourceStamp??(endStamped?end:native.time);
  // Some equity calendar feeds label a period by its last trading day.
  if(market==='cn'&&calendar(interval)&&last.time>=native.time&&last.time<end)stamp=last.time;
  if(last.time!==stamp){
    if(last.closed!==true||last.time>=stamp)return;
    if(isAsiaFuture(market)||isChicagoFuture(market)){
      const consecutive=isAsiaFuture(market)?consecutiveAsianFutureBars(market,data.instrument.symbol,interval,last.time,stamp):consecutiveCommodityBars(last.time,stamp,interval);
      return consecutive?{...native,time:stamp}:undefined;
    }
    // An adjacent, authoritative intraday bar can be appended. Otherwise the
    // independent native bar remains visible while REST fills the history gap.
    if(calendar(interval)&&!(market==='cn'&&interval==='1d'))return;
    const lastBounds=quotePeriodBounds(market,interval,last.time-(endStamped?1:0));
    if(!lastBounds||last.time!==(endStamped?lastBounds.end:lastBounds.start))return;
    if(lastBounds.end!==native.time){
      // Use the same exchange calendar and feed stamp convention as closed-bar analysis.
      if(!breakoutBarContinuity(market,interval,data.source)(last,{...native,time:stamp}))return;
    }
  }else{
    if(last.closed!==false||!continuesCumulativeBar(last,native))return;
  }
  return {...native,time:stamp};
}

export function selectQuoteOverlay(data:MarketData, input:unknown, nowMs=Date.now()):QuoteOverlay|null {
  const {market,symbol,currency,id}=data.instrument;
  if(tradesContinuously(market)||market==='hkf'||id!==market+':'+symbol||!record(input)||input.market!==market||input.symbol!==symbol||input.currency!==currency)return null;
  const {time,price,venue,contract}=input;
  const signed=market==='commodity'&&symbol==='CL=F';
  if(!finite(price)||(!signed&&price<=0)||!finite(time)||!Number.isSafeInteger(time)||!finite(nowMs)
    ||time>nowMs/1000+2||nowMs/1000-time>maxAgeSeconds||typeof venue!=='string'||!venue.trim()||!correctListing(market,symbol,input))return null;
  const bounds=quotePeriodBounds(market,data.interval,time,symbol);
  const current=quotePeriodBounds(market,data.interval,Math.floor(nowMs/1000),symbol);
  if(!bounds||!current||isChicagoFuture(market)&&(!data.instrument.contract||data.instrument.contract!==contract))return null;
  const quality=market!=='cnf'&&input.quality==='realtime'?'realtime':'observed';
  const result:QuoteOverlay={price,time,venue,quality,...(typeof contract==='string'&&{contract})};
  if(market==='hk')return {...result,quality:'observed'};
  const {bar,sessionBar}=input;
  let nativeBounds=bounds;
  let sampledAt:number|undefined;
  if(record(bar)&&bar.observedAt!==undefined){
    const sampled=bar.observedAt;
    if(!independentSample(market,data.interval,input,bar)||!finite(sampled)||!Number.isSafeInteger(sampled)
      ||sampled>nowMs/1000+2||nowMs/1000-sampled>maxAgeSeconds)return result;
    const sampledBounds=quotePeriodBounds(market,data.interval,sampled,symbol);
    if(!sampledBounds)return result;
    nativeBounds=sampledBounds;
    sampledAt=sampled;
  }
  if(current.start!==nativeBounds.start||current.end!==nativeBounds.end)return result;
  let sourceBar:Record<string,unknown>|null=null;
  let native:QuoteOhlcv|null=null;
  if(record(bar)&&bar.interval===data.interval&&bar.start===nativeBounds.start&&bar.end===nativeBounds.end
    &&(market!=='cnf'||bar.provider==='sina-futures'&&bar.priceBasis==='sina-continuous-native')){
    native=ohlcv(bar,sampledAt===undefined?price:undefined,signed);
    if(native)sourceBar=bar;
  }
  if(!native&&market!=='cnf'&&(data.interval==='1d'||market==='cn'&&data.interval==='4h'))native=ohlcv(sessionBar,price,signed);
  if(native&&(isAsiaFuture(market)||isChicagoFuture(market))&&!Number.isSafeInteger(native.volume))return result;
  if(native){
    result.nativeCandle={...native,time:nativeBounds.start,closed:false};
    if(sourceBar&&sampledAt!==undefined)result.nativeObservedAt=sampledAt;
    result.nativeFeed=JSON.stringify([venue,contract,sourceBar?.provider??input.provider,sourceBar?.priceBasis]);
    if(compatibleFeed(data,input,sourceBar)){
      const verified=chartCandle(data,result.nativeCandle,nativeBounds.end,nativeBounds.stamp);
      if(verified)result.candle=verified;
    }
  }
  return result;
}

interface BarReceipt {
  bar:Candle;
  feed:string;
  input:unknown;
  receivedAt:number;
  observedAt:number;
}

/** Scoped to one subscription. Keep the last cumulative observation even if an intervening poll only reports a price. */
export interface QuoteSequence {
  quote:unknown;
  watermark:number;
  nativeByFeed:Record<string,BarReceipt>;
  chart?:BarReceipt;
  pending?:BarReceipt;
}

export function advanceQuoteSequence(data:MarketData, previous:QuoteSequence|null, input:unknown, nowMs:number) {
  let next=selectQuoteOverlay(data,input,nowMs);
  const {market,symbol,contract}=data.instrument;
  if(!next&&isChicagoFuture(market)&&contract&&record(input)&&input.market===market&&input.symbol===symbol&&input.currency===data.instrument.currency
    &&input.contract!==contract&&correctListing(market,symbol,input)&&finite(input.time)&&Math.abs(input.time-nowMs/1000)<=maxAgeSeconds)
    return {sequence:null,reconcile:true};
  if(previous&&next&&next.time<previous.watermark){
    if(next.nativeObservedAt===undefined||!record(input)||!record(previous.quote)||input.provider!==previous.quote.provider)
      return {sequence:previous,reconcile:false};
    // A newer K-line response can arrive with an older price snapshot.
    input={...previous.quote,bar:input.bar};
    next=selectQuoteOverlay(data,input,nowMs);
  }
  if(!next)return {sequence:previous,reconcile:false};
  const native=next.nativeCandle,feed=next.nativeFeed;
  if(!native||!feed){
    // A price alone cannot establish a new trade order for a tie or verify an OHLCV correction.
    if(previous&&next.time===previous.watermark)return {sequence:previous,reconcile:false};
    const bounds=isAsiaFuture(market)||isChicagoFuture(market)?quotePeriodBounds(market,data.interval,next.time,symbol):null;
    const last=data.candles.at(-1);
    return {sequence:{nativeByFeed:{},...previous,quote:input,watermark:next.time},reconcile:!!bounds&&(!last||(bounds.stamp??bounds.start)>last.time)};
  }
  const observedAt=next.nativeObservedAt??next.time;
  const lastNative=previous?.nativeByFeed[feed];
  const priceOnly=record(input)?{...input,bar:undefined,sessionBar:undefined}:input;
  if(previous&&lastNative&&(lastNative.bar.time>native.time||lastNative.bar.time===native.time&&lastNative.observedAt>observedAt)){
    return {sequence:next.time>previous.watermark?{...previous,quote:priceOnly,watermark:next.time}:previous,reconcile:false};
  }
  const receipt:BarReceipt={bar:native,feed,input,receivedAt:nowMs,observedAt};
  const regresses=(prior?:BarReceipt)=>prior?.bar.time===native.time&&!continuesCumulativeBar(prior.bar,native);
  if(previous&&(regresses(previous.nativeByFeed[feed])||next.candle&&regresses(previous.chart))){
    const pending=previous.pending;
    // The quote endpoint coalesces requests for three seconds. Require an independent same-feed read.
    // Price-only polls, another provider, a replayed older event or a changing correction cannot confirm it.
    const confirmed=pending&&pending.feed===feed&&pending.bar.time===native.time&&nowMs-pending.receivedAt>3000
      &&continuesCumulativeBar(pending.bar,native);
    if(!confirmed){
      // Keep the original confirmation window on duplicate reads emitted by the server cache.
      const samePending=pending&&pending.feed===feed&&continuesCumulativeBar(pending.bar,native);
      const latest=next.nativeObservedAt!==undefined&&next.time>previous.watermark?priceOnly:previous.quote;
      return {sequence:{...previous,quote:latest,watermark:next.time,pending:samePending?pending:receipt},reconcile:!samePending};
    }
  }
  const futures=isAsiaFuture(market)||isChicagoFuture(market);
  const bounds=futures?quotePeriodBounds(market,data.interval,observedAt,symbol):null;
  const last=data.candles.at(-1),stamp=bounds?.stamp??native.time;
  const missingHistory=futures&&!next.candle&&(!last||stamp>last.time||
    stamp===last.time&&last.closed===false&&record(input)&&compatibleFeed(data,input,record(input.bar)?input.bar:null));
  return {sequence:{watermark:next.time,quote:input,nativeByFeed:{...previous?.nativeByFeed,[feed]:receipt},
    chart:next.candle?receipt:previous?.chart},reconcile:missingHistory};
}

export function displayQuoteSequence(data:MarketData, sequence:QuoteSequence|null, nowMs:number) {
  const quote=sequence?selectQuoteOverlay(data,sequence.quote,nowMs):null;
  let chartQuote=quote;
  let candle=quote?.candle;
  if(quote&&!candle&&sequence?.chart&&sequence.chart.input!==sequence.quote){
    // Keep the last compatible chart bar separate from an independent venue's quote or a price-only update.
    chartQuote=selectQuoteOverlay(data,sequence.chart.input,nowMs);
    candle=chartQuote?.candle;
  }
  const {market,symbol}=data.instrument;
  let detachedCandle:Candle|undefined;
  let detachedAt:number|undefined;
  let candleObservedAt=candle?chartQuote?.nativeObservedAt:undefined;
  if(quote&&!candle&&(isChicagoFuture(market)||isAsiaFuture(market))){
    let independent=quote;
    if(!independent.nativeCandle&&sequence&&record(sequence.quote)){
      const provider=sequence.quote.provider;
      const lastReceipt=Object.values(sequence.nativeByFeed).filter(r=>record(r.input)&&r.input.provider===provider)
        .sort((a,b)=>b.receivedAt-a.receivedAt)[0];
      independent=selectQuoteOverlay(data,lastReceipt?.input,nowMs)??quote;
    }
    if(independent.nativeCandle){
      const bounds=quotePeriodBounds(market,data.interval,independent.nativeObservedAt??independent.time,symbol);
      const last=data.candles.at(-1),stamp=bounds?.stamp??independent.nativeCandle.time;
      if(!last||last.time<stamp||last.time===stamp&&last.closed===false){
        detachedCandle={...independent.nativeCandle,time:stamp};
        candleObservedAt=independent.nativeObservedAt;
        detachedAt=candleObservedAt===undefined?independent.time:undefined;
      }
    }
  }
  return {quote,candle,detachedCandle,detachedAt,candleObservedAt};
}
