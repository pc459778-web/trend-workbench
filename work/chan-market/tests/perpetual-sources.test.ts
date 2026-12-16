import test from 'node:test';
import assert from 'node:assert/strict';
import { getPerpetualSnapshot, PerpetualDataError } from '../lib/perpetual-sources.ts';

const now = Date.parse('2026-12-16T06:00:00Z');
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
const okx = (data: unknown[]) => ({ code: '0', data });

test('Binance snapshot validates symbol identity and computes linear USDT open-interest notional', async () => {
  const urls: string[] = [];
  const snapshot = await getPerpetualSnapshot('binance', 'BTC/USDT', async url => {
    urls.push(url);
    if (url.includes('premiumIndex')) return json({ symbol: 'BTCUSDT', markPrice: '101', indexPrice: '100', lastFundingRate: '0.0001', nextFundingTime: String(now + 8 * 3600000) });
    return json({ symbol: 'BTCUSDT', openInterest: '10' });
  }, () => now);
  assert.equal(snapshot.symbol, 'BTCUSDT');
  assert.equal(snapshot.markPrice, 101);
  assert.equal(snapshot.indexPrice, 100);
  assert.equal(snapshot.fundingRate, 0.0001);
  assert.equal(snapshot.openInterest, 10);
  assert.equal(snapshot.openInterestValue, 1010);
  assert.equal(snapshot.asOf, new Date(now).toISOString());
  assert.equal(urls.length, 2);
  assert.ok(urls.every(url => url.startsWith('https://fapi.binance.com/')));
});

test('OKX snapshot keeps contract count separate from coin-denominated open interest', async () => {
  const urls: string[] = [];
  const snapshot = await getPerpetualSnapshot('okx', 'BTCUSDT', async url => {
    urls.push(url);
    if (url.includes('funding-rate')) return json(okx([{ instId: 'BTC-USDT-SWAP', fundingRate: '-0.0002', nextFundingTime: String(now + 8 * 3600000) }]));
    if (url.includes('mark-price')) return json(okx([{ instId: 'BTC-USDT-SWAP', markPx: '101' }]));
    if (url.includes('index-tickers')) return json(okx([{ instId: 'BTC-USDT', idxPx: '100' }]));
    if (url.includes('open-interest')) return json(okx([{ instId: 'BTC-USDT-SWAP', oi: '500', oiCcy: '10' }]));
    return json(okx([{ instId: 'BTC-USDT-SWAP', last: '102' }]));
  }, () => now);
  assert.equal(snapshot.instrumentId, 'BTC-USDT-SWAP');
  assert.equal(snapshot.lastPrice, 102);
  assert.equal(snapshot.fundingRate, -0.0002);
  assert.equal(snapshot.openInterest, 500);
  assert.equal(snapshot.openInterestBase, 10);
  assert.equal(snapshot.openInterestValue, 1010);
  assert.equal(urls.length, 5);
});

test('unsupported quote currency and malformed symbols are rejected before network access', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return json({}); };
  await assert.rejects(getPerpetualSnapshot('binance', 'BTCUSD', fetcher), PerpetualDataError);
  await assert.rejects(getPerpetualSnapshot('okx', 'BTC-USDT-SWAP', fetcher), PerpetualDataError);
  assert.equal(calls, 0);
});

test('mismatched venue response and incomplete metrics are rejected as a whole', async () => {
  await assert.rejects(getPerpetualSnapshot('binance', 'BTCUSDT', async url =>
    url.includes('premiumIndex')
      ? json({ symbol: 'ETHUSDT', markPrice: '101', indexPrice: '100', lastFundingRate: '0.0001' })
      : json({ symbol: 'BTCUSDT', openInterest: '10' })), /代码与请求不一致/);
  await assert.rejects(getPerpetualSnapshot('binance', 'BTCUSDT', async url =>
    url.includes('premiumIndex')
      ? json({ symbol: 'BTCUSDT', markPrice: '0', indexPrice: '100', lastFundingRate: '0.0001' })
      : json({ symbol: 'BTCUSDT', openInterest: '10' })), /字段不完整/);
});
