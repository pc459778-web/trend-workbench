import test from 'node:test';
import assert from 'node:assert/strict';
import type {MarketData} from '../lib/market-types.ts';
import {advanceQuoteSequence, type SourceQuote} from '../lib/quote-overlay.ts';
import {displayTransportQuote, quotePollDelay} from '../lib/quote-transport.ts';

const stamp = Date.parse('2026-12-01T10:32:04-05:00') / 1000;
const start = stamp - 124;
const data: MarketData = {
  instrument: {market:'us', symbol:'SPY', currency:'USD', id:'us:SPY', name:'SPY', exchange:'NYSEArca'},
  interval:'15m', source:'Yahoo Finance 网页行情 · query1.finance.yahoo.com', adjustment:'不复权',
  candles:[{time:start, open:100, low:99, high:100, close:99, volume:1, closed:false}],
  warnings:[], delayNotice:'', availableIntervals:['15m'], asOf:'',
};
const poll: SourceQuote = {market:'us', symbol:'SPY', venue:'Yahoo Finance', provider:'yahoo', currency:'USD',
  time: stamp, price:102, bar:{interval:'15m', start, end:start+900, open:100, low:99, high:102, close:102, volume:4}};
const sequence = advanceQuoteSequence(data, null, poll, stamp*1000).sequence;
const tick: SourceQuote = {...poll, time:stamp+1, price:104, bar:undefined};
const now = (stamp+2)*1000;

test('a fresh stock trade takes over the price while the independent OHLCV keeps its own close and volume', () => {
  const view = displayTransportQuote(data, sequence, 'quote', tick, true, now);
  assert.equal(view.transport, 'stream');
  assert.equal(view.provider, 'yahoo');
  assert.equal(view.quote?.price, 104);
  assert.equal(view.candle?.close, 102);
  assert.equal(view.candle?.volume, 4);
  assert.equal(data.candles[0].close, 99);
});

test('late data, HTTP failures and socket reconnects do not rewind the currently displayed trade', () => {
  const older = {...tick, time:stamp-1};
  assert.equal(displayTransportQuote(data, sequence, 'quote', older, true, now).quote?.price, 102);
  assert.equal(displayTransportQuote(data, sequence, 'unavailable', older, true, now).quote, null);
  const retry = displayTransportQuote(data, sequence, 'unavailable', tick, false, now);
  assert.equal(retry.transport, 'last');
  assert.equal(retry.quote?.price, 104);
  const caughtUp = advanceQuoteSequence(data, sequence, {...poll, price:105, bar:undefined, time:tick.time}, now).sequence;
  const fallback = displayTransportQuote(data, caughtUp, 'quote', tick, false, now);
  assert.equal(fallback.transport, 'poll');
  assert.equal(fallback.quote?.price, 105);
});

test('closed, stale, and wrong-symbol trades cannot advertise active push', () => {
  assert.equal(displayTransportQuote(data, null,'unavailable',{...tick,symbol:'AAPL'},true,now).transport, undefined);
  assert.equal(displayTransportQuote(data, sequence,'quote',tick,true,now+61000).status, 'stale');
  assert.equal(displayTransportQuote(data, null,'closed',tick,true,Date.parse('2026-12-01T16:00:00-05:00')).quote, null);
});

test('active stock polling counts elapsed network time, closed sessions wake just after the next minute', () => {
  assert.equal(quotePollDelay('quote',true,500,1500),2000);
  assert.equal(quotePollDelay('quote',true,500,6500),500);
  assert.equal(quotePollDelay('closed',true,59600,59900),200);
  assert.equal(quotePollDelay('quote',false,500,1500),5000);
  assert.ok(quotePollDelay('unavailable',true,500,1500)>3000);
});
