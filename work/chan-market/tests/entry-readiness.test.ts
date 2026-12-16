import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEntryReadiness } from '../lib/entry-readiness.ts';
import type { ForecastRecord } from '../lib/forecast-journal';

const base = {
  id:'record-1',key:'crypto|BTCUSDT|1h|Binance|raw',market:'crypto' as const,symbol:'BTCUSDT',interval:'1h' as const,
  source:'Binance',adjustment:'raw',createdAt:100,referencePrice:100,referenceTime:100,structureAsOf:100,
  outlook:{side:'long' as const,status:'ready' as const,kind:'pullback' as const,id:'long-1',zoneLow:99,zoneHigh:101,
    triggerPrice:100,invalidationPrice:98,targets:[{price:103},{price:105}],anchor:{price:100},basis:[],triggerRule:'touch-then-close-above' as const},
  lastBarTime:100,lastClose:100,barsObserved:0,status:'watching' as const,events:[],
} as unknown as ForecastRecord;

test('directional forecast alone never becomes an entry signal',()=>{
  assert.equal(evaluateEntryReadiness(undefined,100,true),'unconfirmed');
  assert.equal(evaluateEntryReadiness(base,100,true),'in-zone');
});
test('a watching setup waits for the completed-bar confirmation',()=>{
  assert.equal(evaluateEntryReadiness(base,98,true),'waiting');
  assert.equal(evaluateEntryReadiness(base,100,true),'in-zone');
  assert.equal(evaluateEntryReadiness(base,102,true),'missed');
});
test('only a journal-confirmed close while price remains inside the zone is ready',()=>{
  const confirmed={...base,status:'condition-met' as const};
  assert.equal(evaluateEntryReadiness(confirmed,100,true),'ready');
  assert.equal(evaluateEntryReadiness(confirmed,102,true),'left-zone');
});
test('stale data and terminal journal states always block entry',()=>{
  assert.equal(evaluateEntryReadiness(base,100,false),'paused');
  for(const status of ['invalidated','expired','missed','ambiguous','data-gap','target2'] as const)
    assert.notEqual(evaluateEntryReadiness({...base,status},100,true),'ready');
});
test('touching a take-profit after confirmation is not a fresh entry',()=>{
  const confirmed={...base,status:'condition-met' as const,events:[{id:'t1',type:'target1' as const,at:110,barTime:110,price:103}]};
  assert.equal(evaluateEntryReadiness(confirmed,100,true),'target-reached');
});
