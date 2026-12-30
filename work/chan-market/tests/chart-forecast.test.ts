import test from 'node:test';
import assert from 'node:assert/strict';
import { entryView, withLiveReference } from '../lib/chart-forecast.ts';
import type { ForecastLevel, MarketForecast } from '../lib/forecast-types';
import type { Candle } from '../lib/market-types';

const time=Date.UTC(2026,11,15)/1000;
const closed:Candle={time:time-3600,open:44000,high:44200,low:43900,close:44100,volume:42,closed:true};
const forming:Candle={time,open:44100,high:44200,low:44000,close:44117.03,volume:13,closed:false};
const tick:Candle={...forming,close:44109.46,volume:14};

test('a live update replaces only a matching forming tail without changing the original snapshot',()=>{
  const bars=[closed,forming],before=structuredClone(bars);
  assert.deepEqual(withLiveReference(bars,tick),[closed,tick]);
  assert.deepEqual(bars,before);
});

test('a new forming bar can extend a closed tail without inventing a missing close',()=>{
  const bars=[closed];
  assert.deepEqual(withLiveReference(bars,tick),[closed,tick]);
  assert.deepEqual(bars,[closed]);
  assert.deepEqual(withLiveReference([closed,forming],{...tick,time:time+3600}),[closed,forming]);
});

test('stale, final and malformed updates cannot replace chart history',()=>{
  const bars=[closed,forming],before=structuredClone(bars);
  for(const bar of [undefined,{...tick,time:closed.time},{...tick,closed:true},
    {...tick,high:44105},{...tick,low:44105},{...tick,close:NaN},{...tick,open:Infinity},
    {...tick,low:0},{...tick,volume:-1},{...tick,time:NaN}]) {
    assert.deepEqual(withLiveReference(bars,bar),before);
  }
  assert.deepEqual(withLiveReference([closed],{...tick,time:closed.time}),[closed]);
});

const level=(price:number):ForecastLevel=>({price,source:'atr-reference',estimated:true,time:null,index:null,confirmedAt:null});
const forecast:MarketForecast={
  context:{market:'crypto',symbol:'BTCUSDT',interval:'1h',source:'Binance',adjustment:'raw'},
  status:'ready',mode:'structure',direction:'short',reasonCodes:['bias-short'],noticeCodes:[],
  referencePrice:forming.close,referenceTime:time,referenceClosed:false,lastClosedPrice:closed.close,
  lastClosedTime:closed.time,structureAsOf:time,asOf:time,atr:529.6,buffer:529.6,
  support:level(43587.43),resistance:level(44500),
  short:{side:'short',status:'ready',kind:'breakdown',id:'short',basis:[],triggerRule:'close-below',
    zoneLow:43402.07,zoneHigh:43534.47,triggerPrice:43534.47,invalidationPrice:43825.75,
    anchor:level(43587.43),targets:[level(42800),level(42200)]},
  long:{side:'long',status:'ready',kind:'breakout',id:'long',basis:[],triggerRule:'close-above',
    zoneLow:44552.96,zoneHigh:44685.36,triggerPrice:44552.96,invalidationPrice:44261.68,
    anchor:level(44500),targets:[level(45300),level(45800)]},
};

test('BTC 1h needs a 1.30% decline from 44,109.46 to reach the short entry zone',()=>{
  const view=entryView(forecast,null,tick.close);
  assert.ok(view);
  assert.equal(view.position,'above');
  assert.deepEqual(view.plan,forecast.short);
  assert.equal(view.alternative,false);
  assert.ok(Math.abs(view.distance-(43534.47/44109.46-1)*100)<1e-10);
  assert.equal(view.distance.toFixed(2),'-1.30');
});

test('switching the displayed side uses its own boundary without changing the structural direction',()=>{
  const view=entryView(forecast,'long',tick.close);
  assert.ok(view);
  assert.equal(view.position,'below');
  assert.deepEqual(view.plan,forecast.long);
  assert.equal(view.alternative,true);
  assert.ok(Math.abs(view.distance-(44552.96/44109.46-1)*100)<1e-10);
  assert.equal(forecast.direction,'short');
  assert.deepEqual(entryView(forecast,'short',tick.close),entryView(forecast,null,tick.close));
});

test('distance tracks the nearest boundary on either side and is zero throughout the closed interval',()=>{
  for(const price of [43402.07,43500,43534.47]){
    const view=entryView(forecast,'short',price);
    assert.equal(view?.position,'inside');
    assert.equal(view?.distance,0);
  }
  const below=entryView(forecast,'short',43000);
  assert.ok(below);
  assert.equal(below.position,'below');
  assert.ok(Math.abs(below.distance-(43402.07/43000-1)*100)<1e-10);
});

test('a rebound measures distance to its near edge even when confirmation is deeper inside',()=>{
  assert.ok(forecast.short.status==='ready');
  const view=entryView({...forecast,short:{
    ...forecast.short,kind:'rebound',triggerRule:'touch-then-close-below',
    triggerPrice:43468.27,anchor:level(43468.27),
  }},null,43000);
  assert.ok(view);
  assert.ok(Math.abs(view.distance-(43402.07/43000-1)*100)<1e-10);
  assert.equal(view.plan.triggerPrice,43468.27);
});

test('missing or invalid quotes and neutral forecasts never imply an actionable distance',()=>{
  for(const price of [undefined,NaN,Infinity,0,-1])assert.equal(entryView(forecast,null,price),null);
  for(const value of [null,undefined,{...forecast,direction:'neutral' as const},{...forecast,status:'insufficient' as const}]) {
    assert.equal(entryView(value,null,tick.close),null);
    assert.equal(entryView(value,'short',tick.close),null);
  }
});
