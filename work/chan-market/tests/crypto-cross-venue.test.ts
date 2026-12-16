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

test('does not count unknown venue names or duplicate venue observations as independent exchanges', () => {
  const fake = { ...base[2], venue: 'binance-proxy' };
  assert.equal(checkCrossVenueClose([base[0], base[1], fake]).status, 'insufficient');
  assert.equal(checkCrossVenueClose([base[0], base[1], { ...base[2], venue: 'OKX' }, { ...base[2], venue: 'okx', close: 100020 }]).status, 'insufficient');
});

test('does not silently accept duplicate venues alongside three or more rows', () => {
  const duplicate = { ...base[2], venue: 'okx', close: 100020 };
  const result = checkCrossVenueClose([...base, duplicate]);
  assert.equal(result.status, 'insufficient');
  assert.match(result.reason, /重复交易所/);
});

test('rejects malformed observation collections and non-finite median arithmetic', () => {
  assert.equal(checkCrossVenueClose(null as unknown as typeof base).status, 'insufficient');
  assert.equal(checkCrossVenueClose([...base, { ...base[2], close: Number.NaN }]).status, 'insufficient', 'one malformed row must invalidate the whole consensus set');
  const huge = [
    { ...base[0], close: Number.MAX_VALUE },
    { ...base[1], close: Number.MAX_VALUE },
    { ...base[2], close: Number.MAX_VALUE },
    { ...base[2], venue: 'kraken', close: Number.MAX_VALUE },
  ];
  assert.equal(checkCrossVenueClose(huge).status, 'insufficient');
});


test('accepts the exact 0.5 percent deviation boundary and rejects any excess', () => {
  const boundary = checkCrossVenueClose([
    { ...base[0], close: 100 },
    { ...base[1], close: 100 },
    { ...base[2], close: 100.5 },
  ]);
  assert.equal(boundary.status, 'aligned');
  assert.equal(boundary.maxDeviationPct, 0.5);
  const excess = checkCrossVenueClose([
    { ...base[0], close: 100 },
    { ...base[1], close: 100 },
    { ...base[2], close: 100.5001 },
  ]);
  assert.equal(excess.status, 'divergent');
  assert.ok((excess.maxDeviationPct ?? 0) > 0.5);
});

test('venue identity matching is case-insensitive but market identity remains exact', () => {
  const result = checkCrossVenueClose([
    { ...base[0], venue: 'BINANCE' },
    { ...base[1], venue: 'OKX' },
    { ...base[2], venue: 'BITGET' },
  ]);
  assert.equal(result.status, 'aligned');
  assert.equal(checkCrossVenueClose([
    base[0], base[1], { ...base[2], quote: 'usdt' },
  ]).status, 'insufficient');
});
