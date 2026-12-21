import type { Candle } from './market-types.ts';

/** Optional exchange trade-flow fields. Never infer these from candle colour. */
export interface EnergyCandle extends Candle {
  takerBuyBase?: number;
  takerSellBase?: number;
}

export interface OpenInterestSample {
  time: number;
  openInterestUsd: number;
  timestampBasis: 'candle_open' | 'candle_close' | 'observation' | 'unknown';
}

export interface ShortTermEnergyInput {
  candles: EnergyCandle[];
  openInterest?: OpenInterestSample[];
  /** Maximum timestamp distance allowed when matching OI to a closed candle. */
  alignmentToleranceSeconds?: number;
}

export interface ShortTermEnergyResult {
  status: 'ready' | 'insufficient' | 'invalid';
  direction: 'up' | 'down' | 'mixed' | 'unknown';
  score: number | null;
  coveragePct: number;
  scoreMeaning: 'evidence_alignment_not_win_probability';
  sampleCount: number;
  latestCloseTime: number | null;
  priceChangePct: number | null;
  relativeVolume: number | null;
  takerImbalance: number | null;
  oiChangePct: number | null;
  oiAligned: boolean;
  evidence: string[];
  warnings: string[];
}

const finitePositive = (value: number) => Number.isFinite(value) && value > 0;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/**
 * Read-only short-term market-energy snapshot.
 * Uses completed candles only. OI is ignored unless its timestamp semantics
 * are explicit and both endpoints align to completed candle timestamps.
 */
export function analyzeShortTermEnergy(input: ShortTermEnergyInput): ShortTermEnergyResult {
  const warnings: string[] = [];
  const evidence: string[] = [];
  const candles = input.candles.filter((bar) => bar.closed === true).slice().sort((a, b) => a.time - b.time);
  const base = {
    scoreMeaning: 'evidence_alignment_not_win_probability' as const,
    sampleCount: candles.length,
    latestCloseTime: candles.at(-1)?.time ?? null,
    evidence,
    warnings,
  };
  if (candles.some((bar) => !Number.isFinite(bar.time) || !finitePositive(bar.close)
    || !Number.isFinite(bar.volume) || bar.volume < 0
    || !Number.isFinite(bar.high) || !Number.isFinite(bar.low)
    || bar.high < bar.low)) {
    return { ...base, status: 'invalid', direction: 'unknown', score: null, coveragePct: 0,
      priceChangePct: null, relativeVolume: null, takerImbalance: null,
      oiChangePct: null, oiAligned: false };
  }
  const scoringWindow = candles.slice(-25);
  if (scoringWindow.length >= 2) {
    const timeSteps = scoringWindow.slice(1).map((bar, index) => bar.time - scoringWindow[index].time);
    const sortedSteps = [...timeSteps].sort((a, b) => a - b);
    const expectedStep = sortedSteps[Math.floor(sortedSteps.length / 2)];
    if (!Number.isFinite(expectedStep) || expectedStep <= 0 || timeSteps.some(step => step !== expectedStep)) {
      warnings.push('已收盘K线存在重复时间戳或缺失周期；不计算短期能量，避免跨缺口比较。');
      return { ...base, status: 'invalid', direction: 'unknown', score: null, coveragePct: 0,
        priceChangePct: null, relativeVolume: null, takerImbalance: null,
        oiChangePct: null, oiAligned: false };
    }
  }
  if (candles.length < 25) {
    warnings.push('至少需要25根已收盘K线；未收盘K线不计入样本。');
    return { ...base, status: 'insufficient', direction: 'unknown', score: null, coveragePct: 0,
      priceChangePct: null, relativeVolume: null, takerImbalance: null,
      oiChangePct: null, oiAligned: false };
  }
  const latest = candles.at(-1)!;
  const previous = candles.at(-6)!;
  const priceChangePct = (latest.close / previous.close - 1) * 100;
  const recentVolume = candles.slice(-5).reduce((sum, bar) => sum + bar.volume, 0) / 5;
  const baselineBars = candles.slice(-25, -5);
  const baselineVolume = baselineBars.reduce((sum, bar) => sum + bar.volume, 0) / baselineBars.length;
  const relativeVolume = baselineVolume > 0 ? recentVolume / baselineVolume : null;
  if (relativeVolume === null) warnings.push('历史基准成交量为零，无法计算相对成交量。');
  else if (relativeVolume >= 1.5) evidence.push('最近5根平均成交量达到过去20根均值的1.5倍以上。');

  const flowBars = candles.slice(-5);
  const hasFlow = flowBars.every((bar) => Number.isFinite(bar.takerBuyBase)
    && Number.isFinite(bar.takerSellBase)
    && bar.takerBuyBase! >= 0 && bar.takerSellBase! >= 0);
  const buy = hasFlow ? flowBars.reduce((sum, bar) => sum + bar.takerBuyBase!, 0) : 0;
  const sell = hasFlow ? flowBars.reduce((sum, bar) => sum + bar.takerSellBase!, 0) : 0;
  const takerImbalance = hasFlow && buy + sell > 0 ? (buy - sell) / (buy + sell) : null;
  if (takerImbalance === null) warnings.push('缺少完整主动买卖成交量字段；未用K线涨跌颜色代替订单流。');
  else if (Math.abs(takerImbalance) >= 0.1) evidence.push(takerImbalance > 0 ? '主动买入成交量占优。' : '主动卖出成交量占优。');

  const oi = (input.openInterest ?? []).slice().sort((a, b) => a.time - b.time);
  const validOi = oi.length >= 2 && oi.every((point) =>
    point.timestampBasis !== 'unknown' && Number.isFinite(point.time)
    && finitePositive(point.openInterestUsd));
  const tolerance = Math.max(0, input.alignmentToleranceSeconds ?? 0);
  const intervalSeconds = latest.time - candles.at(-2)!.time;
  const startBarIndex = candles.length - 6;
  const sameBasis = validOi && oi.every((point) => point.timestampBasis === oi[0].timestampBasis);
  let oiStart: OpenInterestSample | undefined;
  let oiEnd: OpenInterestSample | undefined;

  if (sameBasis && oi[0].timestampBasis === 'observation' && intervalSeconds > 0) {
    const startBoundary = candles[startBarIndex + 1].time;
    const endBoundary = latest.time + intervalSeconds;
    const pickAtOrBefore = (boundary: number) => oi
      .filter((point) => point.timestampBasis === 'observation'
        && point.time <= boundary && boundary - point.time <= tolerance)
      .sort((a, b) => b.time - a.time)[0];
    oiStart = pickAtOrBefore(startBoundary);
    oiEnd = pickAtOrBefore(endBoundary);
  } else if (sameBasis && intervalSeconds > 0) {
    oiStart = oi[0];
    oiEnd = oi.at(-1);
  }

  const expectedOiTime = (sample: OpenInterestSample, barIndex: number) => {
    const bar = candles[barIndex];
    const closeTime = barIndex + 1 < candles.length
      ? candles[barIndex + 1].time
      : bar.time + intervalSeconds;
    return sample.timestampBasis === 'candle_open' ? bar.time : closeTime;
  };
  const oiAligned = Boolean(oiStart && oiEnd && oiStart !== oiEnd
    && oiStart.time < oiEnd.time && intervalSeconds > 0
    && (oiStart.timestampBasis === 'observation'
      ? oiEnd.timestampBasis === 'observation'
        && candles[startBarIndex + 1].time - oiStart.time <= tolerance
        && latest.time + intervalSeconds - oiEnd.time <= tolerance
      : Math.abs(oiStart.time - expectedOiTime(oiStart, startBarIndex)) <= tolerance
        && Math.abs(oiEnd.time - expectedOiTime(oiEnd, candles.length - 1)) <= tolerance));
  const oiChangePct = oiAligned && oiStart && oiEnd
    ? (oiEnd.openInterestUsd / oiStart.openInterestUsd - 1) * 100 : null;
  if (!oiAligned) warnings.push('OI样本不足、时间戳语义未知或未与K线时间对齐；不参与能量评分。');
  else if (Math.abs(oiChangePct!) >= 0.5) evidence.push(oiChangePct! > 0 ? '未平仓量增加，代表持仓参与增加，不代表净多增加。' : '未平仓量下降，可能伴随平仓或去杠杆。');

  const priceDirection = priceChangePct > 0.05 ? 'up' : priceChangePct < -0.05 ? 'down' : 'mixed';
  const flowDirection = takerImbalance === null ? null : takerImbalance > 0.03 ? 'up' : takerImbalance < -0.03 ? 'down' : 'mixed';
  const oiDirection = oiChangePct === null ? null : oiChangePct > 0.2 ? priceDirection : oiChangePct < -0.2 ? 'mixed' : null;
  const direction = priceDirection === 'mixed' ? 'mixed'
    : flowDirection && flowDirection !== 'mixed' && flowDirection !== priceDirection ? 'mixed'
    : priceDirection;
  const components: Array<{ value: number; weight: number }> = [
    { value: priceDirection === 'mixed' ? 0.5 : 1, weight: 35 },
  ];
  if (relativeVolume !== null) components.push({ value: clamp(relativeVolume / 1.5, 0, 1), weight: 20 });
  if (flowDirection !== null) components.push({ value: flowDirection === 'mixed' ? 0.5 : flowDirection === priceDirection ? 1 : 0, weight: 25 });
  if (oiDirection !== null) components.push({ value: oiDirection === priceDirection ? 1 : 0.5, weight: 20 });
  const score = Math.round(components.reduce((sum, part) => sum + part.value * part.weight, 0));
  const coveragePct = components.reduce((sum, part) => sum + part.weight, 0);
  if (direction === 'mixed') evidence.push('价格与主动成交方向不一致或价格处于横盘状态，方向确认不足。');
  return { ...base, status: 'ready', direction, score, priceChangePct, relativeVolume,
    takerImbalance, oiChangePct, oiAligned, coveragePct };
}
