import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSpotFlowDivergence,type SpotFlowDivergenceRow} from '../lib/spot-flow-divergence.ts';
const base=1_800_000_000;
function rows(values:{price:number;buy:number;sell:number;bid:number;ask:number}[]):SpotFlowDivergenceRow[]{
 return values.map((v,i)=>({symbol:'BTCUSDT',source:'Binance',asOf:base+i*5,
  flow:{buy:v.buy,sell:v.sell},book:{bid:v.bid,ask:v.ask},lastTrade:{time:base+i*5,price:v.price}}));
}
const options={symbol:'BTCUSDT',source:'Binance' as const,now:base+20};
test('detects bullish flow strengthening without price progress against visible ask depth',()=>{
 const result=evaluateSpotFlowDivergence(rows([
  {price:100,buy:50,sell:50,bid:40,ask:60},{price:100.01,buy:58,sell:42,bid:40,ask:60},
  {price:100.02,buy:65,sell:35,bid:40,ask:60}
 ]),options);
 assert.equal(result.state,'ready');assert.equal(result.bullishCandidates,2);assert.equal(result.latest?.direction,'bullish');
});
test('detects bearish flow strengthening without price decline against visible bid depth',()=>{
 const result=evaluateSpotFlowDivergence(rows([
  {price:100,buy:50,sell:50,bid:60,ask:40},{price:99.99,buy:42,sell:58,bid:60,ask:40},
  {price:99.98,buy:35,sell:65,bid:60,ask:40}
 ]),options);
 assert.equal(result.bearishCandidates,2);assert.equal(result.latest?.direction,'bearish');
});
test('does not call aligned price and flow a divergence',()=>{
 const result=evaluateSpotFlowDivergence(rows([
  {price:100,buy:50,sell:50,bid:50,ask:50},{price:101,buy:60,sell:40,bid:60,ask:40},
  {price:102,buy:70,sell:30,bid:60,ask:40}
 ]),options);
 assert.equal(result.bullishCandidates,0);assert.equal(result.bearishCandidates,0);
});
test('requires three complete snapshots and rejects gaps, mixed venues and future rows',()=>{
 const sample=rows([{price:100,buy:50,sell:50,bid:50,ask:50},{price:100,buy:60,sell:40,bid:40,ask:60}]);
 assert.equal(evaluateSpotFlowDivergence(sample,options).state,'insufficient');
 assert.equal(evaluateSpotFlowDivergence([...sample,{...sample[1],asOf:base+30}],options).state,'unavailable');
 assert.equal(evaluateSpotFlowDivergence([{...sample[0]},{...sample[1],source:'OKX'}, {...sample[1],asOf:base+10}],options).state,'unavailable');
 assert.equal(evaluateSpotFlowDivergence([...sample,{...sample[1],asOf:base+10}],{...options,now:base+9}).state,'unavailable');
});
test('rejects limited samples and non-monotonic trade times',()=>{
 const sample=rows([{price:100,buy:50,sell:50,bid:50,ask:50},{price:100,buy:60,sell:40,bid:40,ask:60},{price:100,buy:65,sell:35,bid:40,ask:60}]);
 sample[1].flow!.limited=true;
 assert.equal(evaluateSpotFlowDivergence(sample,options).state,'unavailable');
 sample[1].flow!.limited=false;sample[2].lastTrade!.time=sample[1].lastTrade!.time-1;
 assert.equal(evaluateSpotFlowDivergence(sample,options).state,'unavailable');
});
