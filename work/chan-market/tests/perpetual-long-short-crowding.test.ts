import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateLongShortCrowding} from '../lib/perpetual-long-short-crowding.ts';
import type {LongShortPoint} from '../lib/perpetual-long-short-feed.ts';
const now=1_800_000_000;
function rows(values:number[],overrides:Partial<LongShortPoint>={}):LongShortPoint[]{
 return values.map((ratio,i)=>({venue:'Binance',instrumentId:'BTCUSDT',periodTime:now-(values.length-1-i)*300,timestampBasis:'period_end',series:'global-accounts',ratio,longShare:ratio/(1+ratio),shortShare:1/(1+ratio),shareBasis:'derived_from_ratio',...overrides}));
}
const options={venue:'Binance' as const,instrumentId:'BTCUSDT',series:'global-accounts' as const,expectedIntervalSeconds:300,latestAgeSeconds:60,stale:false,asOf:now};
test('requires a full same-series sample before calculating crowding percentile',()=>{
 const result=evaluateLongShortCrowding(rows(Array.from({length:99},(_,i)=>1+i/100)),options);
 assert.equal(result.state,'insufficient');assert.equal(result.percentile,null);
});
test('flags an unusually high ratio against its own history, not a fixed ratio threshold',()=>{
 const result=evaluateLongShortCrowding(rows([...Array.from({length:99},(_,i)=>1+i/100),5]),options);
 assert.equal(result.state,'crowded_long');assert.equal(result.percentile,100);assert.equal(result.sampleCount,100);
});
test('flags an unusually low ratio against its own history',()=>{
 const result=evaluateLongShortCrowding(rows([...Array.from({length:99},(_,i)=>1.5+i/100),0.2]),options);
 assert.equal(result.state,'crowded_short');assert.equal(result.percentile,0);
});
test('fails closed for stale, mixed, future, unordered and gapped history',()=>{
 assert.equal(evaluateLongShortCrowding(rows(Array(100).fill(1)),{...options,stale:true}).state,'unavailable');
 const mixed=rows(Array(100).fill(1));mixed[40]={...mixed[40],venue:'OKX'};
 assert.equal(evaluateLongShortCrowding(mixed,options).state,'unavailable');
 const future=rows(Array(100).fill(1));future[99]={...future[99],periodTime:now+1};
 assert.equal(evaluateLongShortCrowding(future,options).state,'unavailable');
 const gap=rows(Array(100).fill(1));gap[50]={...gap[50],periodTime:gap[49].periodTime+901};
 assert.equal(evaluateLongShortCrowding(gap,options).state,'unavailable');
});
test('reports recent ratio direction separately from crowding state',()=>{
 const values=Array.from({length:100},(_,i)=>1+i*0.002);
 const result=evaluateLongShortCrowding(rows(values),options);
 assert.equal(result.trend,'rising');assert.equal(result.state,'crowded_long');
});
