import type { Candle } from './market-types.ts';
import { evaluateMarketRegime } from './market-regime.ts';
import { evaluateMarketEnergy, type EnergyPattern } from './market-energy.ts';

const MARKET_ENERGY_MIN_BARS = 20;

export const SHORT_TERM_TREND_DEFAULTS = Object.freeze({
  contextBars: 40,
  momentumBars: 26,
  triggerLookback: 3,
  emaFast: 9,
  emaSlow: 21,
  momentumLookback: 4,
  minVolumeRatio: 1.1,
});

export type ShortTermTrendResult = {
  version: 'mtf-momentum-v1';
  status: 'unavailable' | 'waiting' | 'conflict' | 'confirmed';
  direction: 'long' | 'short' | 'neutral';
  asOf: number;
  reason: string;
  context4h: 'long' | 'short' | 'neutral' | 'unavailable';
  context1h: 'long' | 'short' | 'neutral' | 'unavailable';
  momentum15m: 'long' | 'short' | 'neutral' | 'unavailable';
  trigger5m: 'long' | 'short' | 'neutral' | 'unavailable';
  volumeRatio15m: number | null;
  energy15m: 'supportive' | 'opposing' | 'weak' | 'exhaustion' | 'unavailable';
  energy5m: 'supportive' | 'opposing' | 'weak' | 'exhaustion' | 'unavailable';
  energyPattern15m: EnergyPattern;
  energyPattern5m: EnergyPattern;
  entryReference: number | null;
  invalidationReference: number | null;
};

function validBars(input: readonly Candle[], cutoff: number, intervalSeconds: number): Candle[] | null {
  if (!Array.isArray(input)) return null;
  const bars: Candle[] = [];
  for (const bar of input) {
    if (bar?.closed === false) continue;
    if (bar?.closed !== true) return null;
    if (!bar ||
      ![bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) ||
      !Number.isInteger(bar.time) || bar.time <= 0 || bar.time > cutoff ||
      bar.time + intervalSeconds > cutoff ||
      bar.time <= (bars.at(-1)?.time ?? 0) ||
      (bars.length > 0 && bar.time - bars.at(-1)!.time !== intervalSeconds) ||
      bar.volume < 0 || Math.min(bar.open, bar.high, bar.low, bar.close) <= 0 ||
      bar.high < Math.max(bar.open, bar.close) ||
      bar.low > Math.min(bar.open, bar.close) || bar.high < bar.low) return null;
    bars.push(bar);
  }
  const latest = bars.at(-1);
  if (!latest || cutoff - (latest.time + intervalSeconds) > intervalSeconds * 2) return null;
  return bars;
}

function ema(values: readonly number[], period: number): number | null {
  if (values.length < period) return null;
  let result = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) result += alpha * (values[i] - result);
  return Number.isFinite(result) ? result : null;
}

function unavailable(asOf: number, reason: string): ShortTermTrendResult {
  return {
    version: 'mtf-momentum-v1', status: 'unavailable', direction: 'neutral', asOf, reason,
    context4h: 'unavailable', context1h: 'unavailable', momentum15m: 'unavailable',
    trigger5m: 'unavailable', volumeRatio15m: null, energy15m: 'unavailable', energy5m: 'unavailable', energyPattern15m: 'unavailable', energyPattern5m: 'unavailable', entryReference: null,
    invalidationReference: null,
  };
}

/**
 * Read-only 4h/1h context + 15m momentum + 5m closed-bar breakout.
 * Inputs must be contiguous, start-labelled crypto candles of the stated
 * interval. Open candles are ignored; future, not-yet-closed, gapped or malformed
 * bars fail closed. No synthetic fill, order or probability is produced.
 */
export function evaluateShortTermTrend(input: {
  fourHour: readonly Candle[];
  oneHour: readonly Candle[];
  fifteenMinute: readonly Candle[];
  fiveMinute: readonly Candle[];
  asOf: number;
}): ShortTermTrendResult {
  const { asOf } = input;
  if (!Number.isFinite(asOf) || asOf <= 0) return unavailable(0, '分析截面无效。');
  const four = validBars(input.fourHour, asOf, 14_400);
  const one = validBars(input.oneHour, asOf, 3_600);
  const fifteen = validBars(input.fifteenMinute, asOf, 900);
  const five = validBars(input.fiveMinute, asOf, 300);
  if (!four || !one || !fifteen || !five) return unavailable(asOf, '存在未来、未收盘区间、乱序、缺口或无效K线；拒绝生成信号。');
  const needContext = SHORT_TERM_TREND_DEFAULTS.contextBars;
  const needMomentum = SHORT_TERM_TREND_DEFAULTS.momentumBars;
  if (four.length < needContext || one.length < needContext ||
      fifteen.length < needMomentum || five.length < MARKET_ENERGY_MIN_BARS) {
    return unavailable(asOf, '历史样本不足：4h/1h至少40根，15m至少26根，5m至少20根已收盘K线。');
  }

  const context4 = evaluateMarketRegime(four, { asOf });
  const context1 = evaluateMarketRegime(one, { asOf });
  const direction4 = context4.status === 'ready' && context4.state === 'trend' ? context4.direction : 'neutral';
  const direction1 = context1.status === 'ready' && context1.state === 'trend' ? context1.direction : 'neutral';
  const result: ShortTermTrendResult = {
    version: 'mtf-momentum-v1', status: 'waiting', direction: 'neutral', asOf,
    reason: '', context4h: direction4, context1h: direction1,
    momentum15m: 'neutral', trigger5m: 'neutral', volumeRatio15m: null, energy15m: 'unavailable', energy5m: 'unavailable', energyPattern15m: 'unavailable', energyPattern5m: 'unavailable',
    entryReference: null, invalidationReference: null,
  };
  if (context4.status !== 'ready' || context1.status !== 'ready') {
    result.status = 'unavailable';
    result.context4h = context4.status === 'ready' ? direction4 : 'unavailable';
    result.context1h = context1.status === 'ready' ? direction1 : 'unavailable';
    result.reason = '高周期ADX/DI预热样本不足，暂不判断。';
    return result;
  }
  if (direction4 === 'neutral' || direction1 === 'neutral') {
    result.reason = '4h或1h未形成明确趋势（震荡、过渡或高波动）；等待，不追单。';
    return result;
  }
  if (direction4 !== direction1) {
    result.status = 'conflict';
    result.reason = '4h与1h方向冲突；禁止升级为趋势确认。';
    return result;
  }

  const energy15 = evaluateMarketEnergy({ candles: fifteen, asOf, intervalSeconds: 900, expectedDirection: direction4 });
  result.energy15m = energy15.state;
  result.energyPattern15m = energy15.pattern;
  if (energy15.state !== 'supportive') {
    result.reason = `15m行情能量未支持${direction4 === 'long' ? '多' : '空'}头趋势：${energy15.reason}`;
    return result;
  }

  const closes = fifteen.map(bar => bar.close);
  const fast = ema(closes, SHORT_TERM_TREND_DEFAULTS.emaFast);
  const slow = ema(closes, SHORT_TERM_TREND_DEFAULTS.emaSlow);
  const latest = fifteen.at(-1)!;
  const prior = fifteen[fifteen.length - 1 - SHORT_TERM_TREND_DEFAULTS.momentumLookback];
  const averageVolume = fifteen.slice(-21, -1).reduce((sum, bar) => sum + bar.volume, 0) / 20;
  const volumeRatio = averageVolume > 0 ? latest.volume / averageVolume : null;
  result.volumeRatio15m = volumeRatio !== null && Number.isFinite(volumeRatio) ? volumeRatio : null;
  const momentumDirection = fast !== null && slow !== null && volumeRatio !== null &&
    volumeRatio >= SHORT_TERM_TREND_DEFAULTS.minVolumeRatio &&
    (direction4 === 'long'
      ? latest.close > fast && fast > slow && latest.close > prior.close
      : latest.close < fast && fast < slow && latest.close < prior.close)
    ? direction4 : 'neutral';
  result.momentum15m = momentumDirection;
  if (momentumDirection === 'neutral') {
    result.reason = '15m EMA结构、价格动量或成交量确认不足；等待下一根已收盘K线。';
    return result;
  }

  const previous = five.slice(-(SHORT_TERM_TREND_DEFAULTS.triggerLookback + 1), -1);
  const triggerBar = five.at(-1)!;
  const breakoutHigh = Math.max(...previous.map(bar => bar.high));
  const breakoutLow = Math.min(...previous.map(bar => bar.low));
  const triggerDirection = direction4 === 'long'
    ? triggerBar.close > breakoutHigh ? 'long' : 'neutral'
    : triggerBar.close < breakoutLow ? 'short' : 'neutral';
  result.trigger5m = triggerDirection;
  if (triggerDirection !== direction4) {
    result.reason = '15m动量已对齐，但5m尚未以收盘价突破最近3根K线区间；仅观察，不确认。';
    return result;
  }

  const energy5 = evaluateMarketEnergy({ candles: five, asOf, intervalSeconds: 300, expectedDirection: direction4 });
  result.energy5m = energy5.state;
  result.energyPattern5m = energy5.pattern;
  if (energy5.state !== 'supportive') {
    result.reason = `5m突破缺少同向行情能量确认：${energy5.reason}`;
    return result;
  }

  result.status = 'confirmed';
  result.direction = direction4;
  result.entryReference = triggerBar.close;
  result.invalidationReference = direction4 === 'long'
    ? Math.min(...fifteen.slice(-5).map(bar => bar.low))
    : Math.max(...fifteen.slice(-5).map(bar => bar.high));
  result.reason = '4h与1h趋势同向，15m动量与行情能量支持，5m收盘突破及能量确认。该结果是观察信号，不是胜率或下单指令。';
  return result;
}
