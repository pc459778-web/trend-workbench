import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCrossVenueClose } from '../lib/crypto-cross-venue.ts';

const base = [
  { venue: 'binance', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', candleTime: 1_700_000_000, close: 100_000 },
  { venue: 'okx', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', candleTime: 1_700_000_000, close: 100_100 },
  { venue: 'bybit', symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', candleTime: 1_700_000_000, close: 99_950 },
];

test('accepts three independent venues with aligned same-candle closes', () => {
  const result = checkCrossVenueClose(base);
  assert.equal(result.status, 'aligned');
  assert.equal(result.venueCount, 3);
  assert.ok((result.maxDeviationPct ?? Infinity) < 0.5);
});

test('fails closed when fewer than three independent venues are available', () => {
  assert.equal(checkCrossVenueClose(base.slice(0, 2)).status, 'insufficient');
  assert.equal(checkCrossVenueClose([base[0], { ...base[0], venue: 'binance' }, base[1]]).status, 'insufficient');
});

test('rejects mismatched candle timestamps, symbols, base or quote identities', () => {
  for (const patch of [
    { candleTime: base[0].candleTime + 3600 },
    { symbol: 'BTCUSD' },
    { base: 'XBT' },
    { quote: 'USD' },
  ]) {
    const result = checkCrossVenueClose([base[0], base[1], { ...base[2], ...patch }]);
    assert.equal(result.status, 'insufficient');
  }
});

test('flags an exchange outlier rather than silently selecting the majority price', () => {
  const result = checkCrossVenueClose([base[0], base[1], { ...base[2], close: 102_000 }]);
  assert.equal(result.status, 'divergent');
  assert.ok((result.maxDeviationPct ?? 0) > 0.5);
});

test('rejects invalid prices, timestamps and unsafe thresholds', () => {
  assert.equal(checkCrossVenueClose([base[0], base[1], { ...base[2], close: 0 }]).status, 'insufficient');
  assert.equal(checkCrossVenueClose(base, 0).status, 'insufficient');
  assert.equal(checkCrossVenueClose(base, 5.1).status, 'insufficient');
});
