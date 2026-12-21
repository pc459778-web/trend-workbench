import type { Analysis, Instrument, Interval, MarketData } from './market-types';
import { readMarketResponse } from './market-response.ts';
import type { MarketForecast } from './forecast-types';
import { analyze } from './chan.ts';
import { availableForecastCandles, buildForecast, marketSnapshotCutoff } from './forecast.ts';
import { getFeedHealth, type FeedHealth } from './feed-health.ts';
import { higherInterval } from './timeframe-context.ts';
import { deriveHigherFromPrimary } from './higher-from-primary.ts';
import { scanShortTermCandidates, type SignalCandidate } from './short-term-candidate-scan.ts';
import { analyzeShortTermEnergy, type EnergyCandle, type ShortTermEnergyResult } from './short-term-energy.ts';
import type { PerpetualMetrics } from './perpetual-metrics.ts';

export const MAX_WATCH_INSTRUMENTS=100;
export const MAX_DERIVATIVES_INSTRUMENTS=20;
export const WATCH_POLL_CONCURRENCY=4;
export const WATCH_POLL_MS=60000;
export interface WatchSnapshot {data:MarketData;analysis:Analysis;forecast:MarketForecast;health:FeedHealth;candidates?:SignalCandidate[];perpetual?:PerpetualMetrics;energy?:ShortTermEnergyResult}
export interface WatchRow {
  instrument:Instrument;interval:Interval;state:'waiting'|'loading'|'ready'|'error';
  health?:FeedHealth;price?:number;source?:string;checkedAtMs?:number;error?:string;
}
type Timer=ReturnType<typeof setTimeout>;
export interface WatchMonitorOptions {
  watchlist:Instrument[];interval:Interval;onSnapshot:(snapshot:WatchSnapshot)=>void;
  onStatus?:(row:WatchRow)=>void;
  fetcher?:(url:string,init:{signal:AbortSignal})=>Promise<Response>;
  now?:()=>number;pollMs?:number;perpetualVenue?:'binance'|'okx';
  setTimer?:(callback:()=>void,ms:number)=>Timer;clearTimer?:(timer:Timer)=>void;
}
export function selectWatchInstruments(watchlist:Instrument[]):Instrument[] {
  const seen=new Set<string>();
  return watchlist.filter(i=>{
    if(!i||!['crypto','us','cn','commodity'].includes(i.market)||typeof i.symbol!=='string'||!i.symbol)return false;
    const key=`${i.market}:${i.symbol}`;
    if(seen.has(key))return false;
    seen.add(key);return true;
  }).slice(0,MAX_WATCH_INSTRUMENTS);
}

/** Only the first 20 eligible USDT perpetuals receive the heavier derivatives API enrichment.
 * All selected instruments still receive candle monitoring and short-term candidate scans. */
export function selectDerivativeInstruments(instruments:Instrument[]):Instrument[] {
  return instruments.filter(instrument=>instrument.market==='crypto'&&instrument.symbol.endsWith('USDT'))
    .slice(0,MAX_DERIVATIVES_INSTRUMENTS);
}

/** Poll the derivatives-enriched tier first so priority symbols receive their
 * heavier evidence before candle-only symbols, without changing saved watchlist order. */
export function prioritizeWatchPolling(instruments:Instrument[]):Instrument[] {
  const enriched=new Set(selectDerivativeInstruments(instruments).map(instrument=>instrument.market+':'+instrument.symbol));
  return [...instruments.filter(instrument=>enriched.has(instrument.market+':'+instrument.symbol)),
    ...instruments.filter(instrument=>!enriched.has(instrument.market+':'+instrument.symbol))];
}
/** Window-owned polling. Two workers share one queue; never more than two fetches
 * run concurrently, and a new round starts at least 60s AFTER the last settles.
 * The consumer owns journal baselines/deduplication; this layer emits snapshots,
 * never old-plan trigger events or permission prompts. */
export function createWatchMonitor(options:WatchMonitorOptions) {
  const selectedInstruments=selectWatchInstruments(options.watchlist),instruments=prioritizeWatchPolling(selectedInstruments),interval=options.interval;
  const derivativesKeys=new Set(selectDerivativeInstruments(instruments).map(instrument=>instrument.market+':'+instrument.symbol));
  const fetcher=options.fetcher??((url,init)=>fetch(url,init)),now=options.now??Date.now;
  const perpetualVenue=options.perpetualVenue??'binance';
  const schedule=options.setTimer??setTimeout,cancel=options.clearTimer??clearTimeout;
  const pollMs=Math.max(WATCH_POLL_MS,Number.isFinite(options.pollMs)?options.pollMs!:WATCH_POLL_MS);
  const controllers=new Set<AbortController>(),timers=new Set<Timer>();
  const lastGood=new Map<string,{data:MarketData;at:number}>();
  let active=false,generation=0;
  const timer=(callback:()=>void,ms:number)=>{const handle=schedule(()=>{timers.delete(handle);callback();},ms);timers.add(handle);return handle;};
  const cancelTimer=(handle:Timer)=>{cancel(handle);timers.delete(handle);};
  const status=(row:WatchRow,epoch:number)=>{if(active&&epoch===generation)options.onStatus?.(row);};
  async function load(instrument:Instrument,epoch:number) {
    if(!active||epoch!==generation)return;
    const key=`${instrument.market}:${instrument.symbol}`,previous=lastGood.get(key);
    const controller=new AbortController();controllers.add(controller);
    const timeout=timer(()=>controller.abort(),20000);
    const loadingAt=now(),loadingHealth=getFeedHealth(previous?.data||null,{nowMs:loadingAt,lastSuccessAtMs:previous?.at});
    status({instrument,interval,state:'loading',health:loadingHealth,source:previous?.data.source,price:previous?.data.candles.at(-1)?.close,checkedAtMs:loadingAt},epoch);
    try {
      const response=await fetcher(`/api/candles?market=${instrument.market}&symbol=${encodeURIComponent(instrument.symbol)}&interval=${interval}&limit=800`,{signal:controller.signal});
      const data=await readMarketResponse(response,{market:instrument.market,symbol:instrument.symbol,interval},{empty:'没有可用K线',failed:'行情请求失败'});
      if(!active||epoch!==generation)return;
      if(controller.signal.aborted)throw new Error('行情请求超时');
      const context={market:instrument.market,symbol:instrument.symbol,interval,source:data.source,adjustment:data.adjustment};
      const at=now(),asOf=marketSnapshotCutoff(data.asOf,at);
      const snapshot={...data,candles:availableForecastCandles(data.candles,context,asOf)};
      if(!snapshot.candles.length)throw new Error('截至行情获取时间，没有可用K线');
      const health=getFeedHealth(snapshot,{nowMs:at,lastSuccessAtMs:at});
      // Match the main chart's history depth. A complete same-source parent can
      // be derived without a second request; short or incomplete coverage stays unavailable.
      const higher=higherInterval(instrument.market,interval);
      const derived=deriveHigherFromPrimary(snapshot);
      const analysis=analyze(snapshot.candles,{penMode:'new',skipCalibration:true,skipTradePlans:true,context:{...context,higher:derived?{interval:higher,status:'ready',data:derived}:{interval:higher,status:higher?'error':'none'}}});
      const forecast=buildForecast(snapshot.candles,analysis,{...context,asOf});
      let perpetual:PerpetualMetrics|undefined,energy:ShortTermEnergyResult|undefined;
      const shortCrypto=health.allowSignals&&instrument.market==='crypto'&&instrument.symbol.endsWith('USDT')&&(interval==='5m'||interval==='15m');
      if(shortCrypto&&derivativesKeys.has(key)){
        try{
          const response=await fetcher(`/api/perpetual-metrics?symbol=${encodeURIComponent(instrument.symbol)}&interval=${interval}&venue=${perpetualVenue}`,{signal:controller.signal});
          if(response.ok){
            const value=await response.json() as PerpetualMetrics;
            const metricsAgeMs=at-value.asOf;
            const maxMetricsAgeMs=(interval==='5m'?300:900)*2000;
            if(value.symbol===instrument.symbol&&value.venue===(perpetualVenue==='okx'?'OKX USDT-SWAP':'Binance USDⓈ-M')&&value.interval===interval
              &&['ready','partial','unavailable'].includes(value.status)
              &&Number.isFinite(value.asOf)&&metricsAgeMs>=-60000&&metricsAgeMs<=maxMetricsAgeMs
              &&Array.isArray(value.flow)&&Array.isArray(value.openInterest)){
              perpetual=value;
              const flowByTime=new Map(value.flow.map(sample=>[sample.time,sample]));
              const energyCandles:EnergyCandle[]=snapshot.candles.map(bar=>{
                const flow=flowByTime.get(bar.time);
                return flow?{...bar,takerBuyBase:flow.takerBuyBase,takerSellBase:flow.takerSellBase}:bar;
              });
              const closed=energyCandles.filter(bar=>bar.closed===true).sort((a,b)=>a.time-b.time);
              const seconds=interval==='5m'?300:900;
              const oiStart=closed.at(-6)?.time;
              const oiEnd=closed.at(-1)?.time;
              const expected=[oiStart===undefined?null:oiStart+seconds,oiEnd===undefined?null:oiEnd+seconds].filter((time):time is number=>time!==null);
              const alignedOi=expected.flatMap(time=>{
                const nearest=value.openInterest.filter(point=>Math.abs(point.time-time)<=30)
                  .sort((a,b)=>Math.abs(a.time-time)-Math.abs(b.time-time))[0];
                return nearest?[nearest]:[];
              }).filter((point,index,all)=>all.findIndex(item=>item.time===point.time)===index);
              const energyOi=perpetualVenue==='okx'?value.openInterest:alignedOi;
              energy=analyzeShortTermEnergy({candles:energyCandles,openInterest:energyOi,alignmentToleranceSeconds:perpetualVenue==='okx'?60:30});
            }
          }
        }catch(error){
          if(controller.signal.aborted)throw error;
          // A derivative feed failure reduces evidence coverage; spot candidates remain visibly incomplete.
        }
      }
      let candidateHigher: {interval:Interval;candles:MarketData['candles']}[] = derived
        ? [{interval:derived.interval,candles:derived.candles}]
        : [];
      if(shortCrypto){
        const nextHigher=derived?higherInterval(instrument.market,derived.interval):null;
        const desired=interval==='5m'?['15m','1h'] as const:['1h','4h'] as const;
        const missing=desired.filter(value=>!candidateHigher.some(feed=>feed.interval===value));
        const fetchIntervals=missing.filter(value=>!nextHigher||value===nextHigher);
        const extra=await Promise.all(fetchIntervals.map(async higherTf=>{
          try{
            const response=await fetcher(`/api/candles?market=crypto&symbol=${encodeURIComponent(instrument.symbol)}&interval=${higherTf}&limit=800`,{signal:controller.signal});
            const higherData=await readMarketResponse(response,{market:'crypto',symbol:instrument.symbol,interval:higherTf},{empty:'高周期K线不可用',failed:'高周期行情请求失败'});
            // Never mix venues or adjustment conventions across timeframe evidence.
            if(higherData.source!==snapshot.source||higherData.adjustment!==snapshot.adjustment)return null;
            const higherContext={market:'crypto' as const,symbol:instrument.symbol,interval:higherTf,source:higherData.source,adjustment:higherData.adjustment};
            const higherCutoff=marketSnapshotCutoff(higherData.asOf,at);
            const candles=availableForecastCandles(higherData.candles,higherContext,higherCutoff)
              .filter(bar=>bar.closed===true&&bar.time<=asOf);
            return candles.length?{interval:higherTf,candles}:null;
          }catch(error){
            if(controller.signal.aborted)throw error;
            return null;
          }
        }));
        candidateHigher=[...candidateHigher,...extra.filter((feed):feed is NonNullable<typeof feed>=>feed!==null)];
      }
      const candidates=shortCrypto
        ?scanShortTermCandidates({symbol:instrument.symbol,interval:interval as '5m'|'15m',candles:snapshot.candles,
          higher:candidateHigher,energy,fundingRate:perpetual?.fundingRate,derivativeVenue:perpetual?.venue})
        :undefined;
      if(!active||epoch!==generation||controller.signal.aborted)return;
      lastGood.set(key,{data:snapshot,at});
      status({instrument,interval,state:'ready',health,price:snapshot.candles.at(-1)?.close,source:snapshot.source,checkedAtMs:at},epoch);
      options.onSnapshot({data:snapshot,analysis,forecast,health,...(candidates?{candidates}:{}),...(perpetual?{perpetual}:{}),...(energy?{energy}:{})});
    }catch(error) {
      if(!active||epoch!==generation)return;
      const message=controller.signal.aborted?'行情请求超时':error instanceof Error?error.message:'行情请求失败';
      const at=now(),health=getFeedHealth(previous?.data||null,{nowMs:at,lastSuccessAtMs:previous?.at,error:message});
      status({instrument,interval,state:'error',health,source:previous?.data.source,price:previous?.data.candles.at(-1)?.close,checkedAtMs:at,error:message},epoch);
    }finally {cancelTimer(timeout);controllers.delete(controller);}
  }
  async function round(epoch:number) {
    let next=0;
    const worker=async()=>{while(active&&epoch===generation&&next<instruments.length){const item=instruments[next++];await load(item,epoch);}};
    await Promise.all(Array.from({length:Math.min(WATCH_POLL_CONCURRENCY,instruments.length)},()=>worker()));
    if(active&&epoch===generation)timer(()=>void round(epoch),pollMs);
  }
  return {
    start(){if(active||!instruments.length)return;active=true;const epoch=++generation;for(const instrument of instruments)status({instrument,interval,state:'waiting'},epoch);void round(epoch);},
    stop(){active=false;generation++;for(const timer of timers)cancel(timer);timers.clear();for(const controller of controllers)controller.abort();controllers.clear();lastGood.clear();},
  };
}
