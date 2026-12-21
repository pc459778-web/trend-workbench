import { getOkxPerpetualFlow, getOkxPerpetualTradeSnapshot, type OkxPerpetualTradeSnapshot } from './okx-perpetual-trades.ts';
import type { OpenInterestSample } from './short-term-energy.ts';
import { compareOkxTradeAge, oldestOkxTrade, createOkxHistoryBackfill, type JobInput, type OkxBackfillTrade } from './okx-history-backfill.ts';

type HistoryBackfillProvider = (input: JobInput) => Promise<{
  complete: boolean;
  latestFresh: boolean;
    latestTradeIds: string[];
trades: OkxBackfillTrade[];
  pagesCursor: string | undefined;
  error: string | undefined;
}>;

let okxHistoryBackfill: ReturnType<typeof createOkxHistoryBackfill> | undefined;

export function configureOkxPerpetualHistoryCache(cacheDir: string) {
  okxHistoryBackfill = createOkxHistoryBackfill({ cacheDir });
}

export interface PerpetualFlowSample {
  time:number;
  takerBuyBase:number;
  takerSellBase:number;
}
export interface PerpetualMetrics {
  symbol:string;
  venue:'Binance USDⓈ-M'|'OKX USDT-SWAP';
  interval:'5m'|'15m';
  status:'ready'|'partial'|'unavailable';
  asOf:number;
  flow:PerpetualFlowSample[];
  openInterest:OpenInterestSample[];
  fundingRate:number|null;
  nextFundingTime:number|null;
  /** Fresh exchange reference price for live entry-zone checks; never inferred from a candle close. */
  referencePrice?:number|null;
  referencePriceAsOf?:number|null;
  warnings:string[];
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
const number=(value:unknown)=>typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
const valid=(value:number)=>Number.isFinite(value)&&value>=0;

/**
 * Public, read-only Binance USDⓈ-M perpetual metrics.
 * Kline taker volume timestamps are candle opens; OI statistics timestamps
 * are documented as period ends. Those distinct semantics are preserved.
 */
export function createPerpetualMetricsReader(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now){
  return async function getPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics>{
    const symbol=(params.get('symbol')??'').trim().toUpperCase();
    const interval=params.get('interval');
    if(!/^[A-Z0-9]{2,26}USDT$/.test(symbol)||!(interval==='5m'||interval==='15m'))
      throw new RangeError('合约行情只支持有效的USDT永续交易对及5m/15m周期。');
    const warnings:string[]=[];
    const request=async(url:string)=>{
      const response=await fetcher(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('HTTP '+response.status);
      return response.json() as Promise<unknown>;
    };
    const base='https://fapi.binance.com';
    const [klines,oi,premium]=await Promise.allSettled([
      request(base+'/fapi/v1/klines?'+new URLSearchParams({symbol,interval,limit:'30'})),
      request(base+'/futures/data/openInterestHist?'+new URLSearchParams({symbol,period:interval,limit:'30'})),
      request(base+'/fapi/v1/premiumIndex?'+new URLSearchParams({symbol})),
    ]);
    const flow:PerpetualFlowSample[]=[];
    if(klines.status==='fulfilled'&&Array.isArray(klines.value)){
      for(const row of klines.value){
        if(!Array.isArray(row)||row.length<12)continue;
        const time=number(row[0]),volume=number(row[5]),buy=number(row[9]),closeTime=number(row[6]);
        if(!Number.isFinite(time)||!valid(volume)||!valid(buy)||buy>volume||!Number.isFinite(closeTime)||closeTime>=now()-2000)continue;
        flow.push({time:time/1000,takerBuyBase:buy,takerSellBase:volume-buy});
      }
      if(!flow.length)warnings.push('合约K线未返回可用的已收盘主动买卖成交量。');
    }else warnings.push('Binance合约K线主动买卖成交量暂不可用。');

    const openInterest:OpenInterestSample[]=[];
    if(oi.status==='fulfilled'&&Array.isArray(oi.value)){
      for(const row of oi.value){
        if(!row||typeof row!=='object')continue;
        const r=row as Record<string,unknown>,time=number(r.timestamp),value=number(r.sumOpenInterestValue);
        if(r.symbol!==symbol||!Number.isFinite(time)||!Number.isFinite(value)||value<=0)continue;
        openInterest.push({time:time/1000,openInterestUsd:value,timestampBasis:'candle_close'});
      }
      openInterest.sort((a,b)=>a.time-b.time);
      if(openInterest.length<2)warnings.push('合约OI历史样本不足，OI不参与评分。');
    }else warnings.push('Binance合约OI历史暂不可用。');

    const stepSeconds=interval==='5m'?300:900,nowSeconds=now()/1000;
    const uniqueFlow=new Map<number,PerpetualFlowSample>();
    for(const sample of flow){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueFlow.set(sample.time,sample);
    }
    flow.splice(0,flow.length,...[...uniqueFlow.values()].sort((a,b)=>a.time-b.time));
    const uniqueOi=new Map<number,OpenInterestSample>();
    for(const sample of openInterest){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueOi.set(sample.time,sample);
    }
    openInterest.splice(0,openInterest.length,...[...uniqueOi.values()].sort((a,b)=>a.time-b.time));
    const latestFlow=flow.at(-1),latestOi=openInterest.at(-1);
    if(latestFlow&&nowSeconds-(latestFlow.time+stepSeconds)>stepSeconds*2){
      flow.splice(0);warnings.push('Binance主动成交量样本已过期，已剔除，不参与能量评分。');
    }
    if(latestOi&&nowSeconds-latestOi.time>stepSeconds*2){
      openInterest.splice(0);warnings.push('Binance OI样本已过期，已剔除，不参与能量评分。');
    }

    let fundingRate:number|null=null,nextFundingTime:number|null=null,referencePrice:number|null=null,referencePriceAsOf:number|null=null;
    if(premium.status==='fulfilled'&&premium.value&&typeof premium.value==='object'){
      const r=premium.value as Record<string,unknown>,rate=number(r.lastFundingRate),next=number(r.nextFundingTime),price=number(r.markPrice),time=number(r.time);
      if(r.symbol===symbol&&Number.isFinite(rate)&&Number.isFinite(next)){
        fundingRate=rate;nextFundingTime=next;
      }else warnings.push('合约资金费率响应缺少匹配的交易对或有效字段。');
      if(r.symbol===symbol&&Number.isFinite(price)&&price>0&&Number.isFinite(time)&&time>0&&time<=now()+2000&&now()-time<=30000){referencePrice=price;referencePriceAsOf=time;}
      else warnings.push('Binance合约标记价格缺失或已过期；不用于入场区间确认。');
    }else warnings.push('Binance合约资金费率暂不可用。');

    const asOf=now();
    const ready=flow.length>0&&openInterest.length>=2&&fundingRate!==null;
    return {symbol,venue:'Binance USDⓈ-M',interval,status:ready?'ready':flow.length||openInterest.length||fundingRate!==null?'partial':'unavailable',
      asOf,flow,openInterest,fundingRate,nextFundingTime,...(referencePrice!==null?{referencePrice,referencePriceAsOf}:{}),warnings};
  };
}
export const getBinancePerpetualMetrics=createPerpetualMetricsReader();

type OkxEnvelope<T>={code?:string;msg?:string;data?:T[]};
function okxNumber(value:unknown):number {
  return typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
}
function okxInstrument(symbol:string):string {
  const base=symbol.slice(0,-4);
  return base+'-USDT-SWAP';
}

/**
 * Public, read-only OKX USDT-SWAP metrics.
 * The Rubik contract statistics endpoints provide period-based taker volume
 * and OI history. Rows are only accepted on exact timestamp matches to confirmed
 * candle opens. OKX documents ts as a millisecond timestamp but does not specify
 * its candle-boundary semantics, so OI timestamps remain unknown and are never
 * shifted to candle close or used in energy scoring until live validation.
 */

type LiveFlowProvider = (
  instId: string,
  interval: '5m' | '15m',
  ctVal: number,
  ctMult: number,
  bars: number[]
) => PerpetualFlowSample[];

type LiveTradeSnapshotProvider = (
  instId: string, ctVal: number, ctMult: number
) => OkxPerpetualTradeSnapshot | undefined;

export function createOkxPerpetualMetricsReader(
  fetcher: Fetcher = (url, init) => fetch(url, init),
  now: () => number = Date.now,
  liveFlowProvider?: LiveFlowProvider,
  liveTradeSnapshotProvider?: LiveTradeSnapshotProvider,
  historyBackfillProvider?: HistoryBackfillProvider
) {
  return async function getOkxPerpetualMetrics(
    params: URLSearchParams
  ): Promise<PerpetualMetrics> {
    const symbol = (params.get('symbol') ?? '').trim().toUpperCase();
    const interval = params.get('interval');
    if (!/^[A-Z0-9]{2,26}USDT$/.test(symbol) ||
        !(interval === '5m' || interval === '15m')) {
      throw new RangeError('OKX合约行情只支持有效的USDT永续交易对及5m/15m周期。');
    }

    const instId = symbol.slice(0, -4) + '-USDT-SWAP';
    const warnings: string[] = [];
    const stepMs = interval === '5m' ? 300000 : 900000;
    const stepSeconds = stepMs / 1000;
    const nowMs = now();

    type Envelope<T> = { code?: string; msg?: string; data?: T[] };
    const request = async <T>(path: string, timeoutMs = 7000): Promise<T[]> => {
      const response = await fetcher('https://us.okx.com' + path, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1, Math.min(7000, Math.floor(timeoutMs)))),
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const payload = await response.json() as Envelope<T>;
      if (payload.code !== '0' || !Array.isArray(payload.data)) {
        throw new Error('OKX ' + (payload.code ?? 'invalid') + ' ' +
          (payload.msg ?? 'invalid response'));
      }
      return payload.data;
    };

    const [candlesResult, instrumentResult, fundingResult, tickerResult] =
      await Promise.allSettled([
        request<string[]>('/api/v5/market/candles?' +
          new URLSearchParams({ instId, bar: interval, limit: '100' })),
        request<Record<string, unknown>>('/api/v5/public/instruments?' +
          new URLSearchParams({ instType: 'SWAP', instId })),
        request<Record<string, unknown>>('/api/v5/public/funding-rate?' +
          new URLSearchParams({ instId })),
        request<Record<string, unknown>>('/api/v5/market/ticker?' +
          new URLSearchParams({ instId }))
      ]);

    const confirmed = new Map<number, string[]>();
    if (candlesResult.status === 'fulfilled') {
      for (const row of candlesResult.value) {
        if (!Array.isArray(row) || row.length < 9 || row[8] !== '1') continue;
        const time = Number(row[0]);
        if (Number.isFinite(time) && time > 0 &&
            time % stepMs === 0 && time + stepMs <= nowMs) {
          confirmed.set(time, row);
        }
      }
    } else {
      warnings.push('OKX合约K线暂不可用。');
    }

    const bars = [...confirmed.keys()].sort((a, b) => a - b).slice(-5);
    if (bars.length < 5) {
      warnings.push('OKX已收盘且连续可用的K线不足5根，订单流不完整。');
    }

    let ctVal = NaN;
    let ctMult = NaN;
    let instrumentValid = false;

    if (instrumentResult.status === 'fulfilled') {
      const meta = instrumentResult.value.find(row => row.instId === instId);
      ctVal = Number(meta?.ctVal);
      ctMult = Number(meta?.ctMult);
      const baseCcy = instId.split('-')[0];
      instrumentValid = Boolean(meta &&
        meta.state === 'live' &&
        meta.settleCcy === 'USDT' &&
        meta.ctType === 'linear' &&
        meta.ctValCcy === baseCcy &&
        Number.isFinite(ctVal) && ctVal > 0 &&
        Number.isFinite(ctMult) && ctMult > 0);
    }

    if (!instrumentValid) {
      let detail: string;
      if (instrumentResult.status === 'rejected') {
        const reason = instrumentResult.reason;
        detail = '合约规格请求失败：' +
          (reason instanceof Error ? reason.message : String(reason));
      } else {
        const meta = instrumentResult.value.find(row => row.instId === instId);
        if (!meta) {
          detail = '接口成功，但未找到合约 ' + instId;
        } else {
          const failed: string[] = [];
          if (meta.state !== 'live') failed.push('state=' + String(meta.state));
          if (meta.settleCcy !== 'USDT') failed.push('settleCcy=' + String(meta.settleCcy));
          if (meta.ctType !== 'linear') failed.push('ctType=' + String(meta.ctType));
          if (meta.ctValCcy !== instId.split('-')[0]) {
            failed.push('ctValCcy=' + String(meta.ctValCcy));
          }
          if (!Number.isFinite(Number(meta.ctVal)) || Number(meta.ctVal) <= 0) {
            failed.push('ctVal=' + String(meta.ctVal));
          }
          if (!Number.isFinite(Number(meta.ctMult)) || Number(meta.ctMult) <= 0) {
            failed.push('ctMult=' + String(meta.ctMult));
          }
          detail = '字段校验失败：' + (failed.join(', ') || '未知原因');
        }
      }
      warnings.push('OKX合约规格诊断：' + detail);
      warnings.push('OKX合约规格缺失或不符合线性USDT基础币计价规则，未计算主动成交量。');
    }

    type Trade = {
      tradeId: string;
      px: string;
      sz: string;
      side: string;
      ts: string;
    };

    const trades = new Map<string, {
      time: number; baseSize: number; side: 'buy' | 'sell'
    }>();
    let historyComplete = false;
    let flow: PerpetualFlowSample[] = [];
    const liveTradeSnapshot = liveTradeSnapshotProvider && instrumentValid
      ? liveTradeSnapshotProvider(instId, ctVal, ctMult)
      : undefined;
    if (liveFlowProvider && instrumentValid) {
      flow = liveFlowProvider(instId, interval, ctVal, ctMult, bars);
      if (flow.length !== 5) flow = [];
    }

    if (historyBackfillProvider && bars.length === 5 && instrumentValid) {
      const backfill = await historyBackfillProvider({
        identity: {
          instId, interval, ctVal, ctMult,
          boundary: bars[0],
          subscriptionStartedAt: liveTradeSnapshot?.subscribedAt ?? 0
        },
        fetchPage: async (after, timeoutMs) => {
          const query = new URLSearchParams({ instId, limit: '100', type: '1' });
          if (after) query.set('after', after);
          const page = await request<Trade>(
            '/api/v5/market/history-trades?' + query,
            timeoutMs
          );
          const mapped: OkxBackfillTrade[] = page.map(trade => {
            const time = Number(trade.ts);
            const px = Number(trade.px);
            const sz = Number(trade.sz);
            const baseSize = sz * ctVal * ctMult;
            if (!trade.tradeId || !Number.isFinite(time) || time <= 0 ||
                !Number.isFinite(px) || px <= 0 ||
                !Number.isFinite(sz) || sz <= 0 ||
                !Number.isFinite(baseSize) || baseSize <= 0 ||
                (trade.side !== 'buy' && trade.side !== 'sell')) {
              throw new Error('OKX历史成交包含无效记录');
            }
            return {
              tradeId: trade.tradeId,
              time,
              baseSize,
              side: trade.side as 'buy' | 'sell'
            };
          });
          const oldest = oldestOkxTrade(mapped);
          return {
            trades: mapped,
            oldestId: oldest?.tradeId ?? '',
            oldestTime: oldest?.time ?? NaN,
            count: page.length
          };
        }
      });
      historyComplete = backfill.complete && backfill.latestFresh;
      if (historyComplete && liveTradeSnapshot) {
      const latestIds = new Set(backfill.latestTradeIds);
      const liveTrades = liveTradeSnapshot.trades;
      if (latestIds.size === 0 || liveTrades.length === 0 ||
          !liveTrades.some(trade => latestIds.has(trade.tradeId))) {
        historyComplete = false;
        warnings.push('OKX最新历史页与实时成交快照没有ID交集，订单流完整性无法确认。');
      }
    }
    if (historyComplete) {
        for (const trade of backfill.trades) {
          trades.set(trade.tradeId, {
            time: trade.time,
            baseSize: trade.baseSize,
            side: trade.side
          });
        }
      } else {
        warnings.push(backfill.error
          ? 'OKX后台历史成交补齐或最新刷新失败：' + backfill.error
          : backfill.complete
            ? 'OKX最新成交缓存尚未刷新，订单流暂不可用。'
            : 'OKX后台历史成交仍在补齐，订单流暂不可用。');
      }
    }

    if (!historyBackfillProvider && bars.length === 5 && instrumentValid &&
        (!liveFlowProvider || flow.length !== 5)) {
      let after: string | undefined;
      let reachedBoundary = false;
      // 历史必须覆盖最早目标K线；实时快照只负责补充订阅后的成交。
    const historyBoundary = bars[0];
      const historyDeadline = now() + 12_000;

      const seenCursors = new Set<string>();
      for (let pageNo = 0; pageNo < 100; pageNo++) {
                const remainingMs = historyDeadline - now();
        if (remainingMs <= 0) {
          warnings.push('OKX历史成交分页达到12秒总时间预算，订单流不完整。');
          break;
        }
const query = new URLSearchParams({
          instId, limit: '100', type: '1'
        });
        if (after) query.set('after', after);

        let page: Trade[];
        try {
          page = await request<Trade>(
            '/api/v5/market/history-trades?' + query,
            remainingMs
          );
        } catch {
          warnings.push(now() >= historyDeadline
            ? 'OKX历史成交分页达到12秒总时间预算，订单流不完整。'
            : 'OKX历史成交分页读取失败，订单流不完整。');
          break;
        }

        if (!page.length) {
          warnings.push('OKX历史成交分页提前结束，无法证明完整覆盖K线区间。');
          break;
        }

        let oldestTime = Infinity;
        let oldestId: string | undefined;
        let pageValid = true;

        for (const trade of page) {
          const time = Number(trade.ts);
          const px = Number(trade.px);
          const sz = Number(trade.sz);
          if (!trade.tradeId || !Number.isFinite(time) ||
              time <= 0 ||
              !Number.isFinite(px) || px <= 0 ||
              !Number.isFinite(sz) || sz <= 0 ||
              (trade.side !== 'buy' && trade.side !== 'sell')) {
            pageValid = false;
            continue;
          }

          if (time < oldestTime || (time === oldestTime && oldestId !== undefined &&
              compareOkxTradeAge(
                { time, tradeId: trade.tradeId },
                { time: oldestTime, tradeId: oldestId }
              ) < 0)) {
              oldestTime = time;
              oldestId = trade.tradeId;
            }

          const baseSize = sz * ctVal * ctMult;
          if (!Number.isFinite(baseSize) || baseSize <= 0) {
            pageValid = false;
            continue;
          }

          trades.set(trade.tradeId, {
            time, baseSize, side: trade.side
          });
        }

        if (!pageValid) {
          warnings.push('OKX历史成交包含无效记录，订单流完整性无法确认。');
          break;
        }

        if (oldestTime <= historyBoundary) {
          reachedBoundary = true;
          historyComplete = true;
          break;
        }

        if (!oldestId || seenCursors.has(oldestId) || page.length < 100) {
          warnings.push('OKX历史成交未覆盖最早目标K线，订单流不完整。');
          break;
        }

        seenCursors.add(oldestId);
      after = oldestId;
      }

      if (!reachedBoundary && !warnings.some(x =>
          x.includes('历史成交'))) {
        warnings.push('OKX历史成交达到分页上限，订单流不完整。');
      }
    }

    if (historyBackfillProvider && historyComplete && !liveTradeSnapshot) {
      historyComplete = false;
      warnings.push('OKX实时成交快照不可用，订单流完整性无法确认。');
    }

    let finalLiveTradeSnapshot = liveTradeSnapshot;
    if (historyComplete && liveTradeSnapshot &&
        liveTradeSnapshot.subscribedAt <= bars[4] + stepMs) {
      finalLiveTradeSnapshot = liveTradeSnapshotProvider
        ? liveTradeSnapshotProvider(instId, ctVal, ctMult)
        : undefined;
      if (!finalLiveTradeSnapshot ||
          finalLiveTradeSnapshot.subscribedAt !== liveTradeSnapshot.subscribedAt) {
        historyComplete = false;
        warnings.push('OKX实时成交采集在历史分页期间中断或重新订阅，订单流完整性无法确认。');
      }
    }
    if (historyComplete && finalLiveTradeSnapshot &&
        liveTradeSnapshot &&
        finalLiveTradeSnapshot.subscribedAt === liveTradeSnapshot.subscribedAt) {
      for (const trade of finalLiveTradeSnapshot.trades) {
        if (trade.time >= liveTradeSnapshot.subscribedAt) {
          trades.set(trade.tradeId, {
            time: trade.time,
            baseSize: trade.baseSize,
            side: trade.side
          });
        }
      }
    }

    if (flow.length !== 5 && historyComplete && bars.length === 5 && instrumentValid) {
      flow = [];
      for (const barTime of bars) {
        let buy = 0;
        let sell = 0;
        for (const trade of trades.values()) {
          if (trade.time < barTime || trade.time >= barTime + stepMs) continue;
          if (trade.side === 'buy') buy += trade.baseSize;
          else sell += trade.baseSize;
        }
        flow.push({
          time: barTime / 1000,
          takerBuyBase: buy,
          takerSellBase: sell
        });
      }
    }
    if (flow.length !== 5 && bars.length === 5 && instrumentValid) {
      warnings.push(liveFlowProvider
        ? 'OKX实时成交覆盖不足，历史成交也未能完整补齐5根已收盘K线，订单流暂不可用。'
        : 'OKX主动买卖量没有完整覆盖5根已收盘K线，已全部舍弃。');
    }

    // OKX当前公开OI快照不是历史K线序列，不得伪装成历史样本。
    const openInterest: OpenInterestSample[] = [];


    let fundingRate: number | null = null;
    let nextFundingTime: number | null = null;
    if (fundingResult.status === 'fulfilled') {
      const row = fundingResult.value.find(item => item.instId === instId);
      const rate = row ? Number(row.settFundingRate) : NaN;
      const next = row ? Number(row.nextFundingTime) : NaN;
      if (row && Number.isFinite(rate) && Number.isFinite(next) &&
          next > nowMs) {
        fundingRate = rate;
        nextFundingTime = next;
      } else {
        warnings.push('OKX未返回匹配交易对的有效settFundingRate。');
      }
    } else {
      warnings.push('OKX合约资金费率暂不可用。');
    }

    const tickerNowMs = now();
    let referencePrice: number | null = null;
    let referencePriceAsOf: number | null = null;
    if (tickerResult.status === 'fulfilled') {
      const row = tickerResult.value.find(item => item.instId === instId);
      const price = row ? Number(row.last) : NaN;
      const time = row ? Number(row.ts) : NaN;
      if (row && Number.isFinite(price) && price > 0 &&
          Number.isFinite(time) && time > 0 &&
          time <= tickerNowMs + 2000 && tickerNowMs - time <= 30000) {
        referencePrice = price;
        referencePriceAsOf = time;
      } else {
        warnings.push('OKX最新成交价缺失或已过期，不用于入场区间确认。');
      }
    } else {
      warnings.push('OKX最新成交价暂不可用，不用于入场区间确认。');
    }

    const asOf = now();
    const status = flow.length === 5 || fundingRate !== null ||
      referencePrice !== null ? 'partial' : 'unavailable';

    return {
      symbol,
      venue: 'OKX USDT-SWAP',
      interval,
      status,
      asOf,
      flow,
      openInterest,
      fundingRate,
      nextFundingTime,
      ...(referencePrice !== null ? { referencePrice, referencePriceAsOf } : {}),
      warnings
    };
  };
}

export const getOkxPerpetualMetrics = createOkxPerpetualMetricsReader(
  undefined,
  Date.now,
  getOkxPerpetualFlow,
  getOkxPerpetualTradeSnapshot,
  async input => {
    if (!okxHistoryBackfill) throw new Error('OKX历史缓存目录尚未配置');
    return okxHistoryBackfill.get(input);
  }
);
export async function getPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics> {
  const venue=(params.get('venue')??'binance').trim().toLowerCase();
  if(venue==='okx')return getOkxPerpetualMetrics(params);
  if(venue!=='binance')throw new RangeError('合约行情交易所仅支持binance或okx。');
  return getBinancePerpetualMetrics(params);
}
