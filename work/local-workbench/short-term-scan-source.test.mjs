import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('./server.mjs', import.meta.url), 'utf8');
const start = source.indexOf("if(url.pathname==='/api/short-term-scan'&&req.method==='POST')");
const end = source.indexOf("if(url.pathname==='/api/short-term-signals')", start);
assert.ok(start >= 0 && end > start, 'short-term scan route must remain present');
const route = source.slice(start, end);

test('short-term scan uses linear perpetual candles for every timeframe', () => {
  assert.match(route, /getCandles\('perp',symbol,interval,220\)/);
  assert.match(route, /getCandles\('perp',symbol,'1h',120\)/);
  assert.match(route, /getCandles\('perp',symbol,'4h',120\)/);
  assert.doesNotMatch(route, /getCandles\('crypto'/, 'spot candles must never enter the derivatives signal scan');
  assert.match(route, /market:'perp'/);
  assert.match(route, /derivativeVenue:marketData\.instrument\.exchange/);
  assert.match(route, /oneHour\.source!==marketData\.source\|\|fourHour\.source!==marketData\.source/);
});

test('short-term scan fails closed while taker flow or time-aligned OI is unavailable', () => {
  assert.match(route, /openInterest:\[\]/, 'do not synthesize OI samples');
  assert.match(route, /energy\.takerImbalance!==null&&energy\.oiAligned/);
  assert.match(route, /computedStatus==='filtered'\|\|computedStatus==='expired'\?computedStatus:energyComplete\?computedStatus:'observe'/);
  assert.match(route, /v3-perp-short-term-scan/);
});
