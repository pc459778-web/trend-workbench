import type { Candle, MarketData } from './market-types.ts';
import type { SignalCandidate, SignalFamily } from './short-term-candidate-scan.ts';

export interface ShortTermReplayCosts { feeBps: number; slippageBps: number }
export type ShortTermReplayStatus =
  | 'filtered' | 'insufficient-window' | 'data-gap' | 'skipped-entry'
  | 'ambiguous-exit' | 'closed';
export interface ShortTermReplayOutcome {
  id: string;
  symbol: string;
  interval: '5m' | '15m';
  family: SignalFamily;
  side: 'long' | 'short';
  status: ShortTermReplayStatus;
  entryAt?: number;
  entryPrice?: number;
  exitAt?: number;
  exitPrice?: number;
  exitReason?: 'stop' | 'gap-stop' | 'target' | 'time';
  netReturnPct?: number;
  netR?: number;
  mfeR?: number;
  maeR?: number;
  barsObserved: number;
  reason: string;
}

const DEFAULT_COSTS: ShortTermReplayCosts = { feeBps: 5, slippageBps: 3 };
const positive = (n: number) => Number.isFinite(n) && n > 0;
const validBar = (b: Candle) => positive(b.time) && [b.open,b.high,b.low,b.close].every(positive)
  && Number.isFinite(b.volume) && b.volume >= 0
  && b.high >= Math.max(b.open,b.close,b.low) && b.low <= Math.min(b.open,b.close);

function validateCosts(costs: ShortTermReplayCosts) {
  if (![costs.feeBps,costs.slippageBps].every(n => Number.isFinite(n) && n >= 0 && n < 1000))
    throw new Error('Replay costs must be finite and between 0 and 1000 bps.');
}

/**
 * Offline 12-bar candidate replay. The candidate is frozen at the close of its
 * source candle; entry is only the immediately following candle open. No later
 * fill is substituted, dual-touch OHLC bars remain ambiguous, and every
 * completed result includes adverse fees and slippage.
 */
export function replayShortTermCandidate(
  candidate: SignalCandidate,
  data: MarketData,
  costs: ShortTermReplayCosts = DEFAULT_COSTS,
): ShortTermReplayOutcome {
  validateCosts(costs);
  const base = {
    id: candidate.id, symbol: candidate.symbol, interval: candidate.interval as '5m'|'15m',
    family: candidate.family, side: candidate.side, barsObserved: 0,
  };
  const result = (status: ShortTermReplayStatus, reason: string, extra: Partial<ShortTermReplayOutcome> = {}): ShortTermReplayOutcome =>
    ({ ...base, status, reason, ...extra });
  if (candidate.status !== 'watch') return result('filtered','候选在生成时已被过滤，不计入回放。');
  if (data.instrument.market !== 'crypto' || data.instrument.symbol !== candidate.symbol
    || data.interval !== candidate.interval || !['5m','15m'].includes(data.interval))
    throw new Error('Replay market, symbol, or interval does not match the frozen candidate.');
  const seconds = data.interval === '5m' ? 300 : 900;
  const capturedAt = Date.parse(data.asOf) / 1000;
  if (!Number.isFinite(capturedAt)) throw new Error('Replay requires a valid source capture timestamp.');
  const bars = data.candles.filter(b => b.closed === true).slice().sort((a,b)=>a.time-b.time);
  if (bars.some((b,i)=>!validBar(b)||(i>0&&b.time<=bars[i-1].time)))
    throw new Error('Replay history contains malformed or unordered closed candles.');
  const signalIndex = bars.findIndex(b=>b.time===candidate.asOf);
  if (signalIndex<0) throw new Error('Frozen candidate candle is absent from replay history.');
  const signal = bars[signalIndex]!;
  if (candidate.asOf + seconds > capturedAt)
    throw new Error('Candidate candle was not yet closed at the saved capture time.');
  if (![candidate.triggerPrice,candidate.invalidationPrice,candidate.targetPrice].every(positive)
    || (candidate.side==='long'
      ? !(candidate.invalidationPrice<candidate.triggerPrice&&candidate.triggerPrice<candidate.targetPrice)
      : !(candidate.invalidationPrice>candidate.triggerPrice&&candidate.triggerPrice>candidate.targetPrice)))
    throw new Error('Frozen candidate risk geometry is invalid.');
  const future = bars.slice(signalIndex+1,signalIndex+13);
  for(let i=0;i<future.length;i++) {
    const expected=signal.time+(i+1)*seconds;
    if(future[i].time!==expected)
      return result('data-gap','12根前瞻窗口存在缺失K线，无法可靠归因。',{barsObserved:i});
  }
  if (future.length !== 12 || future.some(b=>b.time+seconds>capturedAt))
    return result('insufficient-window','信号后不足12根已收盘K线；不纳入完成结果。',{barsObserved:future.length});
  const sign=candidate.side==='long'?1:-1;
  const slip=costs.slippageBps/10000,fee=costs.feeBps/10000;
  const rawEntry=future[0].open,entry=rawEntry*(1+sign*slip);
  if ((sign===1&&(entry<=candidate.invalidationPrice||entry>=candidate.targetPrice))
    ||(sign===-1&&(entry>=candidate.invalidationPrice||entry<=candidate.targetPrice)))
    return result('skipped-entry','下一根K线开盘已越过失效位或目标位，不追价、不替换入场。',{barsObserved:0});
  const risk=Math.abs(entry-candidate.invalidationPrice);
  if(!positive(risk)) return result('skipped-entry','入场价与失效价之间没有有效风险距离。');
  let mfe=0,mae=0;
  for(let i=0;i<future.length;i++) {
    const b=future[i];
    mfe=Math.max(mfe,sign===1?(b.high-entry)/risk:(entry-b.low)/risk);
    mae=Math.max(mae,sign===1?(entry-b.low)/risk:(b.high-entry)/risk);
    const stop=sign===1?b.low<=candidate.invalidationPrice:b.high>=candidate.invalidationPrice;
    const target=sign===1?b.high>=candidate.targetPrice:b.low<=candidate.targetPrice;
    if(!stop&&!target) continue;
    const gapStop=sign===1?b.open<=candidate.invalidationPrice:b.open>=candidate.invalidationPrice;
    const gapTarget=sign===1?b.open>=candidate.targetPrice:b.open<=candidate.targetPrice;
    if(stop&&target&&!gapStop&&!gapTarget)
      return result('ambiguous-exit','同一根K线同时触及止损和目标，OHLC无法确定先后；不计盈亏。',{
        entryAt:future[0].time,entryPrice:entry,barsObserved:i+1,mfeR:mfe,maeR:mae,
      });
    const reason=gapStop?'gap-stop':stop?'stop': 'target';
    const rawExit=gapStop?b.open:stop?candidate.invalidationPrice:candidate.targetPrice;
    const exit=rawExit*(1-sign*slip);
    const net=sign*(exit-entry)-(entry+exit)*fee;
    return result('closed','按首个可判定触发价退出，并扣除双边手续费及不利滑点。',{
      entryAt:future[0].time,entryPrice:entry,exitAt:b.time,exitPrice:exit,exitReason:reason,
      netReturnPct:net/entry*100,netR:net/risk,mfeR:mfe,maeR:mae,barsObserved:i+1,
    });
  }
  const last=future.at(-1)!;
  const exit=last.close*(1-sign*slip);
  const net=sign*(exit-entry)-(entry+exit)*fee;
  return result('closed','12根K线观察期结束，按最后一根收盘价计时退出并扣除成本。',{
    entryAt:future[0].time,entryPrice:entry,exitAt:last.time,exitPrice:exit,exitReason:'time',
    netReturnPct:net/entry*100,netR:net/risk,mfeR:mfe,maeR:mae,barsObserved:12,
  });
}


export interface ShortTermReplaySummary {
  total: number;
  completed: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRatePct: number | null;
  netReturnPct: number;
  averageNetR: number | null;
  averageWinR: number | null;
  averageLossR: number | null;
  profitFactor: number | null;
  maxDrawdownR: number;
  maxConsecutiveLosses: number;
  excluded: {
    filtered: number;
    insufficientWindow: number;
    dataGap: number;
    skippedEntry: number;
    ambiguousExit: number;
  };
}

/** Summarize only unambiguous, fully completed replay trades. */
export function summarizeShortTermReplays(outcomes: ShortTermReplayOutcome[]): ShortTermReplaySummary {
  const completed = outcomes
    .filter((item): item is ShortTermReplayOutcome & { netR: number; netReturnPct: number } =>
      item.status === 'closed' && Number.isFinite(item.netR) && Number.isFinite(item.netReturnPct))
    .map((item,index)=>({item,index}))
    .sort((a,b)=>(a.item.entryAt??a.item.exitAt??0)-(b.item.entryAt??b.item.exitAt??0)||a.index-b.index)
    .map(({item})=>item);
  const wins = completed.filter(item => item.netR > 1e-12);
  const losses = completed.filter(item => item.netR < -1e-12);
  const breakeven = completed.length - wins.length - losses.length;
  const grossWin = wins.reduce((sum,item)=>sum+item.netR,0);
  const grossLoss = -losses.reduce((sum,item)=>sum+item.netR,0);
  const average = (items: typeof completed) => items.length
    ? items.reduce((sum,item)=>sum+item.netR,0)/items.length : null;
  let equity=0,peak=0,maxDrawdown=0,streak=0,maxStreak=0;
  for(const item of completed) {
    equity+=item.netR;
    peak=Math.max(peak,equity);
    maxDrawdown=Math.max(maxDrawdown,peak-equity);
    if(item.netR < -1e-12) { streak++; maxStreak=Math.max(maxStreak,streak); }
    else if(item.netR > 1e-12) streak=0;
  }
  return {
    total:outcomes.length,completed:completed.length,wins:wins.length,losses:losses.length,breakeven,
    winRatePct:completed.length?wins.length/completed.length*100:null,
    netReturnPct:completed.reduce((sum,item)=>sum+item.netReturnPct,0),
    averageNetR:average(completed),averageWinR:average(wins),averageLossR:average(losses),
    profitFactor:grossLoss>0?grossWin/grossLoss:grossWin>0?null:null,
    maxDrawdownR:maxDrawdown,maxConsecutiveLosses:maxStreak,
    excluded:{
      filtered:outcomes.filter(x=>x.status==='filtered').length,
      insufficientWindow:outcomes.filter(x=>x.status==='insufficient-window').length,
      dataGap:outcomes.filter(x=>x.status==='data-gap').length,
      skippedEntry:outcomes.filter(x=>x.status==='skipped-entry').length,
      ambiguousExit:outcomes.filter(x=>x.status==='ambiguous-exit').length,
    },
  };
}


export interface ShortTermReplayGroup extends ShortTermReplaySummary {
  family: SignalFamily;
  symbol: string;
  interval: '5m' | '15m';
}

/** Group replay statistics by the actual frozen strategy family, symbol and timeframe. */
export function groupShortTermReplays(outcomes: ShortTermReplayOutcome[]): ShortTermReplayGroup[] {
  const groups = new Map<string, ShortTermReplayOutcome[]>();
  for (const outcome of outcomes) {
    const key = [outcome.family, outcome.symbol, outcome.interval].join('|');
    const bucket = groups.get(key) ?? [];
    bucket.push(outcome);
    groups.set(key, bucket);
  }
  return [...groups.entries()].map(([key, items]) => {
    const [family, symbol, interval] = key.split('|') as [SignalFamily, string, '5m'|'15m'];
    return { family, symbol, interval, ...summarizeShortTermReplays(items) };
  }).sort((a,b) => {
    const scoreA = a.averageNetR ?? Number.NEGATIVE_INFINITY;
    const scoreB = b.averageNetR ?? Number.NEGATIVE_INFINITY;
    return scoreB-scoreA || b.completed-a.completed || a.symbol.localeCompare(b.symbol);
  });
}
