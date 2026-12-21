import type { DebateHardGates } from '../multi-model-debate.ts';

export interface DebateGateInput {
  asOf: number;
  now?: number;
  interval: '5m'|'15m'|'1h'|'4h';
  closedCandleCount: number;
  latestClosedCandleTime: number|null;
  energy: { status: string; score: number; coveragePct: number; oiAligned: boolean }|null;
  higherTimeframes: Array<{ interval:string; direction:'up'|'down'|'mixed'|null; fresh:boolean }>;
  candidate: { side:'long'|'short'; riskReward:number; status:string; invalidated?:boolean }|null;
  marketRegime: { status:'ready'|'insufficient'; state:'trend'|'range'|'transition'|'volatile'; direction:'long'|'short'|'neutral' };
  entry: { triggerConfirmed:boolean; currentPrice:number; zoneLow:number; zoneHigh:number }|null;
}

/**
 * Converts independently measured local strategy facts into debate hard gates.
 * Missing/ambiguous inputs fail closed. LLM output is never accepted here.
 */
export function buildDebateHardGates(input: DebateGateInput): DebateHardGates {
  const now = input.now ?? Date.now();
  const intervalMs = ({'5m':300_000,'15m':900_000,'1h':3_600_000,'4h':14_400_000} as const)[input.interval];
  const age = input.latestClosedCandleTime === null ? Infinity : now - input.latestClosedCandleTime;
  const dataFresh = Number.isFinite(input.asOf) && input.asOf > 0 && now >= input.asOf - 2_000
    && now - input.asOf <= intervalMs * 2;
  const dataComplete = Number.isInteger(input.closedCandleCount) && input.closedCandleCount >= 35
    && Number.isFinite(age) && age >= 0 && age <= intervalMs * 2;
  const entry = input.entry;
  const priceInsideEntryZone = Boolean(entry && Number.isFinite(entry.currentPrice)
    && Number.isFinite(entry.zoneLow) && Number.isFinite(entry.zoneHigh)
    && entry.zoneLow > 0 && entry.zoneLow <= entry.zoneHigh
    && entry.currentPrice >= entry.zoneLow && entry.currentPrice <= entry.zoneHigh);
  // The server must never depend on a browser-local legacy forecast journal.
  const closedCandleTrigger = Boolean(entry?.triggerConfirmed === true);
  const higher = input.higherTimeframes;
  const candidate = input.candidate;
  const higherTimeframesAligned = Boolean(candidate && higher.length >= 2
    && higher.every(item => item.fresh && item.direction === (candidate.side === 'long' ? 'up' : 'down')));
  const energyConfirmed = Boolean(input.energy && input.energy.status === 'ready'
    && Number.isFinite(input.energy.score) && input.energy.score >= 65
    && Number.isFinite(input.energy.coveragePct) && input.energy.coveragePct >= 80
    && input.energy.oiAligned === true);
  const riskRewardAtLeastMinimum = Boolean(candidate && Number.isFinite(candidate.riskReward) && candidate.riskReward >= 1.5);
  const noInvalidation = Boolean(candidate && candidate.status !== 'filtered' && candidate.invalidated !== true);
  const marketRegimeConfirmed = Boolean(candidate && input.marketRegime.status === 'ready'
    && input.marketRegime.state === 'trend' && input.marketRegime.direction === candidate.side);
  return {dataFresh,dataComplete,closedCandleTrigger,priceInsideEntryZone,higherTimeframesAligned,energyConfirmed,riskRewardAtLeastMinimum,noInvalidation,marketRegimeConfirmed};
}
