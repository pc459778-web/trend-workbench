import test from 'node:test';
import assert from 'node:assert/strict';
import {availableClosedCandles,marketSnapshotCutoff} from '../lib/market-data-cutoff.ts';
import type {Candle} from '../lib/market-types.ts';

const candle=(time:number,closed=true):Candle=>({time,open:100,high:101,low:99,close:100,volume:1,closed});

test('snapshot cutoff never advances beyond wall clock and rejects invalid timestamps',()=>{
  assert.equal(marketSnapshotCutoff('2026-01-01T00:00:10.000Z',Date.parse('2026-01-01T00:00:05.000Z')),Date.parse('2026-01-01T00:00:05.000Z')/1000);
  assert.equal(marketSnapshotCutoff('not-a-date',Date.now()),0);
});

test('closed crypto bars enter the shared market snapshot only after provider availability',()=>{
  const bars=[candle(1_000),candle(1_060),candle(1_120)];
  const context={market:'crypto' as const,interval:'1m' as const,source:'Binance'};
  assert.deepEqual(availableClosedCandles(bars,context,1_059).map(x=>x.time),[]);
  assert.deepEqual(availableClosedCandles(bars,context,1_060).map(x=>x.time),[1_000]);
  assert.deepEqual(availableClosedCandles(bars,context,1_120).map(x=>x.time),[1_000,1_060]);
});

test('forming bars are included only when their provider timestamp is observable',()=>{
  const bars=[candle(1_000,false),candle(1_060,false)];
  const context={market:'crypto' as const,interval:'1m' as const,source:'Binance'};
  assert.deepEqual(availableClosedCandles(bars,context,1_000).map(x=>x.time),[1_000]);
  assert.deepEqual(availableClosedCandles(bars,context,1_059).map(x=>x.time),[1_000]);
  assert.deepEqual(availableClosedCandles(bars,context,1_060).map(x=>x.time),[1_000,1_060]);
});
