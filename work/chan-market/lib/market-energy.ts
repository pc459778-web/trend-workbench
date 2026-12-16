import type { Candle } from './market-types.ts';

export type EnergyDirection = 'long' | 'short' | 'neutral';
export type EnergyState = 'supportive' | 'opposing' | 'weak' | 'exhaustion' | 'unavailable';
export type EnergyPattern = 'volume_breakout' | 'low_volume_pullback' | 'high_volume_rejection' | 'exhaustion' | 'none' | 'unavailable';

export type MarketEnergyResult = {
  version: 'candle-energy-v1';
  state: EnergyState;
  direction: EnergyDirection;
  asOf: number;
  pressure: number | null;
  volumeRatio: number | null;
  efficiency: number | null;
  lastBarVolumeRatio: number | null;
  pattern: EnergyPattern;
  patternReason: string;
  reason: string;
};

/** Prototype thresholds; must be calibrated by out-of-sample replay per market. */
export const MARKET_ENERGY_DEFAULTS = Object.freeze({
  lookback: 20,
  recentVolumeBars: 3,
  minPressure: 0.12,
  minVolumeRatio: 1.05,
  minEfficiency: 0.25,
  exhaustionVolumeRatio: 1.5,
  exhaustionEfficiency: 0.15,
  breakoutVolumeRatio: 1.2,
  pullbackVolumeRatio: 0.85,
  rejectionVolumeRatio: 1.3,
  patternLookback: 5,
});

function unavailable(asOf: number, reason: string): MarketEnergyResult {
  return { version: 'candle-energy-v1', state: 'unavailable', direction: 'neutral',
    asOf, pressure: null, volumeRatio: null, efficiency: null, lastBarVolumeRatio: null, pattern: 'unavailable', patternReason: reason, reason };
}

/**
 * OHLCV-only energy estimate, not actual order-flow delta.
 * pressure: volume-weighted candle body/range signed by direction.
 * volumeRatio: mean volume of latest 3 bars / mean volume of prior 17.
 * efficiency: net displacement / total absolute close-to-close path.
 * Requires contiguous, fully closed, fresh candles at a common asOf.
 */
export function evaluateMarketEnergy(input: {
  candles: readonly Candle[];
  asOf: number;
  intervalSeconds: number;
  expectedDirection?: 'long' | 'short';
}): MarketEnergyResult {
  const { candles, asOf, intervalSeconds, expectedDirection } = input;
  const required = MARKET_ENERGY_DEFAULTS.lookback;
  if (!Number.isFinite(asOf) || asOf <= 0 || !Number.isInteger(intervalSeconds) || intervalSeconds <= 0 ||
      !Array.isArray(candles) || candles.length < required) {
    return unavailable(Number.isFinite(asOf) ? asOf : 0, '能量分析样本不足或分析参数无效。');
  }
  const bars: Candle[] = [];
  for (const bar of candles) {
    if (bar?.closed === false) continue;
    if (bar?.closed !== true) return unavailable(asOf, 'K线收盘状态未知；能量判断拒绝输出。');
    if (!bar || ![bar.time,bar.open,bar.high,bar.low,bar.close,bar.volume].every(Number.isFinite) ||
      !Number.isInteger(bar.time) || bar.time <= 0 || bar.time + intervalSeconds > asOf ||
      bar.time <= (bars.at(-1)?.time ?? 0) ||
      (bars.length > 0 && bar.time - bars.at(-1)!.time !== intervalSeconds) ||
      bar.volume < 0 || Math.min(bar.open,bar.high,bar.low,bar.close) <= 0 ||
      bar.high < Math.max(bar.open,bar.close) || bar.low > Math.min(bar.open,bar.close) || bar.high < bar.low) {
      return unavailable(asOf, 'K线存在未来数据、缺口、乱序或无效值；能量判断拒绝输出。');
    }
    bars.push(bar);
  }
  if (bars.length < required) return unavailable(asOf, '排除未收盘K线后，已收盘样本不足20根。');
  const latest = bars.at(-1)!;
  if (asOf - (latest.time + intervalSeconds) > intervalSeconds * 2) {
    return unavailable(asOf, '行情能量数据已过期。');
  }
  const window = bars.slice(-required);
  let weightedPressure = 0, totalVolume = 0;
  for (const bar of window) {
    const range = Math.max(bar.high - bar.low, bar.close * 1e-8);
    weightedPressure += ((bar.close - bar.open) / range) * bar.volume;
    totalVolume += bar.volume;
  }
  if (totalVolume <= 0) return unavailable(asOf, '成交量为零，无法估计能量。');
  const pressure = weightedPressure / totalVolume;
  const recent = window.slice(-MARKET_ENERGY_DEFAULTS.recentVolumeBars);
  const baseline = window.slice(0, -MARKET_ENERGY_DEFAULTS.recentVolumeBars);
  const recentMean = recent.reduce((sum,b)=>sum+b.volume,0)/recent.length;
  const baselineMean = baseline.reduce((sum,b)=>sum+b.volume,0)/baseline.length;
  const volumeRatio = baselineMean > 0 ? recentMean / baselineMean : null;
  if (volumeRatio === null || !Number.isFinite(volumeRatio)) return unavailable(asOf, '基准成交量为零，无法比较能量变化。');
  let path = 0;
  for(let i=1;i<window.length;i++) path += Math.abs(window[i].close-window[i-1].close);
  const efficiency = path > 0 ? Math.abs(latest.close-window[0].close)/path : 0;
  const lastBarVolumeRatio = baselineMean > 0 ? latest.volume / baselineMean : null;
  if (lastBarVolumeRatio === null || !Number.isFinite(lastBarVolumeRatio)) return unavailable(asOf, '基准成交量无效，无法识别单根K线能量。');
  const priorBars = window.slice(-(MARKET_ENERGY_DEFAULTS.patternLookback + 1), -1);
  const priorHigh = Math.max(...priorBars.map(bar => bar.high));
  const priorLow = Math.min(...priorBars.map(bar => bar.low));
  const latestRange = Math.max(latest.high - latest.low, latest.close * 1e-8);
  const upperWick = latest.high - Math.max(latest.open, latest.close);
  const lowerWick = Math.min(latest.open, latest.close) - latest.low;
  const recentMove = latest.close - window[window.length - 4].close;
  let pattern: EnergyPattern = 'none';
  let patternReason = '未发现明确的能量形态。';
  const expected = expectedDirection ?? (pressure >= MARKET_ENERGY_DEFAULTS.minPressure ? 'long'
    : pressure <= -MARKET_ENERGY_DEFAULTS.minPressure ? 'short' : undefined);
  if (volumeRatio >= MARKET_ENERGY_DEFAULTS.exhaustionVolumeRatio &&
      efficiency <= MARKET_ENERGY_DEFAULTS.exhaustionEfficiency) {
    pattern = 'exhaustion';
    patternReason = '成交量显著放大但整体推进效率低，警惕能量衰竭。';
  } else if (expected && lastBarVolumeRatio >= MARKET_ENERGY_DEFAULTS.rejectionVolumeRatio &&
      ((expected === 'long' && upperWick / latestRange >= 0.55 && (latest.close - latest.low) / latestRange <= 0.6) ||
       (expected === 'short' && lowerWick / latestRange >= 0.55 && (latest.high - latest.close) / latestRange <= 0.6))) {
    pattern = 'high_volume_rejection';
    patternReason = expected === 'long' ? '高成交量伴随明显上影线，买方推进遭遇抛压。' : '高成交量伴随明显下影线，卖方推进遭遇承接。';
  } else if (expected && lastBarVolumeRatio >= MARKET_ENERGY_DEFAULTS.breakoutVolumeRatio &&
      ((expected === 'long' && latest.close > priorHigh) || (expected === 'short' && latest.close < priorLow))) {
    pattern = 'volume_breakout';
    patternReason = '收盘价突破最近5根K线区间，且突破K线成交量明显高于基准。';
  } else if (expected && volumeRatio <= MARKET_ENERGY_DEFAULTS.pullbackVolumeRatio &&
      ((expected === 'long' && recentMove < 0) || (expected === 'short' && recentMove > 0))) {
    pattern = 'low_volume_pullback';
    patternReason = '价格出现逆势回撤，但近期成交量收缩，暂未见强烈反向能量。';
  }
  const direction: EnergyDirection = pressure >= MARKET_ENERGY_DEFAULTS.minPressure ? 'long'
    : pressure <= -MARKET_ENERGY_DEFAULTS.minPressure ? 'short' : 'neutral';
  let state: EnergyState = 'weak';
  let reason = '量价推动方向不清晰，暂不把价格波动视为有效趋势能量。';
  if (volumeRatio >= MARKET_ENERGY_DEFAULTS.exhaustionVolumeRatio &&
      efficiency <= MARKET_ENERGY_DEFAULTS.exhaustionEfficiency) {
    state = 'exhaustion';
    reason = '成交量显著放大但价格推进效率很低，存在放量滞涨/滞跌或能量衰竭风险。';
  } else if (pattern === 'high_volume_rejection') {
    state = 'opposing';
    reason = patternReason;
  } else if (expectedDirection && direction !== 'neutral' && direction !== expectedDirection &&
      volumeRatio >= MARKET_ENERGY_DEFAULTS.minVolumeRatio) {
    state = 'opposing';
    reason = '成交量放大，但K线主动压力方向与预期趋势相反。';
  } else if (direction !== 'neutral' && (!expectedDirection || direction === expectedDirection) &&
      volumeRatio >= MARKET_ENERGY_DEFAULTS.minVolumeRatio &&
      efficiency >= MARKET_ENERGY_DEFAULTS.minEfficiency) {
    state = 'supportive';
    reason = direction === 'long' ? '主动上行K线压力、成交量与价格推进效率相互支持。'
      : '主动下行K线压力、成交量与价格推进效率相互支持。';
  }
  return { version:'candle-energy-v1',state,direction,asOf,pressure,volumeRatio,efficiency,lastBarVolumeRatio,pattern,patternReason,reason };
}
