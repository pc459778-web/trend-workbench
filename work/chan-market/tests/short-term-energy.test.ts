import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeShortTermEnergy, type EnergyCandle } from '../lib/short-term-energy.ts';

function series(options: { flow?: boolean; closed?: boolean } = {}): EnergyCandle[] {
  return Array.from({ length: 25 }, (_, i) => {
    const close = 100 + i * 0.5;
    return {
      time: 1_800_000_000 + i * 300,
      open: close - 0.2,
      high: close + 0.3,
      low: close - 0.3,
      close,
      volume: i >= 19 ? 20 : 10,
      closed: options.closed === false && i === 23 ? false : true,
      ...(options.flow ? { takerBuyBase: 7, takerSellBase: 3 } : {}),
    };
  });
}

test('uses closed candles only and reports aligned price, volume and taker-flow evidence', () => {
  const candles = series({ flow: true });
  const result = analyzeShortTermEnergy({
    candles,
    openInterest: [
      { time: candles[20].time, openInterestUsd: 1_000_000, timestampBasis: 'candle_close' },
      { time: candles[24].time + 300, openInterestUsd: 1_020_000, timestampBasis: 'candle_close' },
    ],
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.sampleCount, 25);
  assert.equal(result.direction, 'up');
  assert.equal(result.oiAligned, true);
  assert.ok(result.takerImbalance! > 0);
  assert.ok(result.relativeVolume! > 1);
  assert.ok(result.score! >= 0 && result.score! <= 100);
  assert.equal(result.scoreMeaning, 'evidence_alignment_not_win_probability');
  assert.equal(result.coveragePct, 100);
});

test('uses exactly the previous 20 candles as the relative-volume baseline', () => {
  const candles = Array.from({ length: 40 }, (_, i) => {
    const close = 100 + i * 0.2;
    return {
      time: 1_800_000_000 + i * 300,
      open: close - 0.1,
      high: close + 0.2,
      low: close - 0.2,
      close,
      volume: i < 15 ? 1_000 : i >= 35 ? 20 : 10,
      closed: true,
      takerBuyBase: 7,
      takerSellBase: 3,
    };
  });
  const result = analyzeShortTermEnergy({ candles });
  assert.equal(result.status, 'ready');
  assert.equal(result.relativeVolume, 2);
});

test('observation OI uses the latest samples at or before each boundary, never future samples', () => {
  const candles = series({ flow: true });
  const start = candles[20].time;
  const end = candles[24].time + 300;
  const result = analyzeShortTermEnergy({
    candles,
    alignmentToleranceSeconds: 60,
    openInterest: [
      { time: start - 30, openInterestUsd: 1_000_000, timestampBasis: 'observation' },
      { time: start + 10, openInterestUsd: 9_000_000, timestampBasis: 'observation' },
      { time: end - 30, openInterestUsd: 1_020_000, timestampBasis: 'observation' },
      { time: end + 10, openInterestUsd: 9_000_000, timestampBasis: 'observation' },
    ],
  });
  assert.equal(result.oiAligned, true);
  assert.ok(Math.abs(result.oiChangePct! - 2) < 1e-9);
});

test('observation OI rejects future-only boundary samples', () => {
  const candles = series({ flow: true });
  const start = candles[20].time;
  const end = candles[24].time + 300;
  const result = analyzeShortTermEnergy({
    candles,
    alignmentToleranceSeconds: 60,
    openInterest: [
      { time: start + 1, openInterestUsd: 1_000_000, timestampBasis: 'observation' },
      { time: end + 1, openInterestUsd: 1_020_000, timestampBasis: 'observation' },
    ],
  });
  assert.equal(result.oiAligned, false);
  assert.equal(result.oiChangePct, null);
});

test('unknown OI timestamps are excluded instead of being silently matched', () => {
  const candles = series({ flow: true });
  const result = analyzeShortTermEnergy({
    candles,
    openInterest: [
      { time: candles[18].time, openInterestUsd: 1_000_000, timestampBasis: 'unknown' },
      { time: candles[23].time, openInterestUsd: 1_050_000, timestampBasis: 'unknown' },
    ],
  });
  assert.equal(result.oiAligned, false);
  assert.equal(result.oiChangePct, null);
  assert.ok(result.warnings.some((warning) => warning.includes('OI样本不足')));
});

test('does not fabricate order flow from candle direction and warns when fields are missing', () => {
  const result = analyzeShortTermEnergy({ candles: series() });
  assert.equal(result.status, 'ready');
  assert.equal(result.takerImbalance, null);
  assert.ok(result.warnings.some((warning) => warning.includes('未用K线涨跌颜色代替订单流')));
  assert.equal(result.coveragePct, 55);
  assert.ok(result.score! <= result.coveragePct, 'missing OI and flow must not be normalized into a full score');
});

test('rejects insufficient, malformed and forming-only samples', () => {
  assert.equal(analyzeShortTermEnergy({ candles: series().slice(0, 21) }).status, 'insufficient');
  assert.equal(analyzeShortTermEnergy({ candles: series({ closed: false }) }).sampleCount, 24);
  const malformed = series();
  malformed[10] = { ...malformed[10], close: Number.NaN };
  assert.equal(analyzeShortTermEnergy({ candles: malformed }).status, 'invalid');
});

test('rejects short-term energy across a missing candle interval', () => {
  const candles = series({ flow: true }).filter((_, index) => index !== 12);
  const result = analyzeShortTermEnergy({ candles });
  assert.equal(result.status, 'invalid');
  assert.equal(result.score, null);
  assert.equal(result.coveragePct, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('缺失周期')));
});

test('rejects duplicate candle timestamps in the energy sample', () => {
  const candles = series({ flow: true });
  candles[24] = { ...candles[24], time: candles[23].time };
  const result = analyzeShortTermEnergy({ candles });
  assert.equal(result.status, 'invalid');
  assert.equal(result.score, null);
});

test('price and taker-flow disagreement yields mixed direction', () => {
  const candles = series({ flow: true }).map((bar, index) => index >= 19
    ? { ...bar, takerBuyBase: 2, takerSellBase: 8 } : bar);
  const result = analyzeShortTermEnergy({ candles });
  assert.equal(result.direction, 'mixed');
});


test('explicit but time-misaligned OI is excluded from the score', () => {
  const candles = series({ flow: true });
  const result = analyzeShortTermEnergy({
    candles,
    openInterest: [
      { time: candles[18].time, openInterestUsd: 1_000_000, timestampBasis: 'candle_close' },
      { time: candles[24].time + 60, openInterestUsd: 1_050_000, timestampBasis: 'candle_close' },
    ],
  });
  assert.equal(result.oiAligned, false);
  assert.equal(result.oiChangePct, null);
  assert.equal(result.coveragePct, 80);
});


test('candle-open OI timestamps align to bar opens', () => {
  const candles = series({ flow: true });
  const result = analyzeShortTermEnergy({
    candles,
    openInterest: [
      { time: candles[19].time, openInterestUsd: 1_000_000, timestampBasis: 'candle_open' },
      { time: candles[24].time, openInterestUsd: 1_020_000, timestampBasis: 'candle_open' },
    ],
  });
  assert.equal(result.oiAligned, true);
  assert.ok(Math.abs((result.oiChangePct ?? 0) - 2) < 1e-9);
});

test('accepts exchange OI period-end samples only inside explicit timestamp tolerance',()=>{
  const candles=series({flow:true});
  const result=analyzeShortTermEnergy({
    candles,
    alignmentToleranceSeconds:30,
    openInterest:[
      {time:candles[20].time+20,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:candles[24].time+300-25,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
  });
  assert.equal(result.oiAligned,true);
  const outside=analyzeShortTermEnergy({
    candles,
    alignmentToleranceSeconds:30,
    openInterest:[
      {time:candles[20].time+31,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:candles[24].time+300-25,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
  });
  assert.equal(outside.oiAligned,false);
});
