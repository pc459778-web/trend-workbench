import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSpotFlowForwardOutcomes} from '../lib/spot-flow-forward-outcomes.ts';
import type {SpotFlowDivergenceCandidate,SpotFlowDivergenceRow} from '../lib/spot-flow-divergence.ts';
const base=1_800_000_000;
function makeRows(prices:number[]):SpotFlowDivergenceRow[]{
 return prices.map((price,i)=>({symbol:'BTCUSDT',source:'Binance',asOf:base+i*5,
  flow:{buy:60,sell:40},book:{bid:40,ask:60},lastTrade:{time:base+i*5,price}}));
}
const candidate:SpotFlowDivergenceCandidate={asOf:base,direction:'bullish',priceChangePct:0,
 takerBuyShare:.6,bidDepthShare:.4,price:100,reason:'test'};
test('measures only later sampled prices and reports raw directional return and excursions',()=>{
 const prices=Array.from({length:73},(_,i)=>100+i*.01);
 const result=evaluateSpotFlowForwardOutcomes(makeRows(prices),[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360,minSamplesForSummary:1});
 assert.equal(result.state,'ready');assert.equal(result.events,1);
 assert.equal(result.horizons[0].eligible,1);assert.ok(result.horizons[0].meanReturnPct!>0);
 assert.equal(result.horizons[0].pending,0);
 assert.ok(result.horizons[0].meanMfePct!>0);assert.equal(result.horizons[0].meanMaePct,0);
});
test('groups forward outcomes by regime assigned at candidate time',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 const trendCandidate={...candidate,regime:'trend_up' as const};
 const result=evaluateSpotFlowForwardOutcomes(rows,[trendCandidate],{symbol:'BTCUSDT',source:'Binance',now:base+360,minSamplesForSummary:1});
 const trend=result.horizons[0].regimeBreakdown.find(group=>group.regime==='trend_up');
 assert.equal(trend?.eligible,1);assert.ok(trend?.meanReturnPct!>0);
});
test('applies explicit round-trip fees, spread and slippage; otherwise net remains unavailable',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 const noCosts=evaluateSpotFlowForwardOutcomes(rows,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360});
 assert.equal(noCosts.horizons[0].meanNetReturnPct,null);
 const withCosts=evaluateSpotFlowForwardOutcomes(rows,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360,minSamplesForSummary:1,
  costs:{feeBpsPerSide:4,spreadBps:2,slippageBpsPerSide:1}});
 assert.equal(withCosts.horizons[0].roundTripCostBps,12);
 assert.ok(withCosts.horizons[0].meanNetReturnPct!<withCosts.horizons[0].meanReturnPct!);
 assert.equal(evaluateSpotFlowForwardOutcomes(rows,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360,
  costs:{feeBpsPerSide:-1,spreadBps:0,slippageBpsPerSide:0}}).state,'unavailable');
});
test('uses directional sign consistently for bearish candidates',()=>{
 const prices=Array.from({length:73},(_,i)=>100-i*.01);
 const rows=makeRows(prices);
 const bearish={...candidate,direction:'bearish' as const};
 const result=evaluateSpotFlowForwardOutcomes(rows,[bearish],{symbol:'BTCUSDT',source:'Binance',now:base+360,minSamplesForSummary:1});
 assert.ok(result.horizons[0].meanReturnPct!>0);
 assert.equal(result.horizons[0].meanMaePct,0);
});
test('deduplicates same-direction candidates even when an opposite candidate intervenes',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 const repeated=[
  candidate,
  {...candidate,asOf:base+5,price:100.01,direction:'bearish' as const},
  {...candidate,asOf:base+10,price:100.02}
 ];
 const result=evaluateSpotFlowForwardOutcomes(rows,repeated,{symbol:'BTCUSDT',source:'Binance',now:base+360});
 assert.equal(result.events,2);
});
test('withholds averages until the configured independent-event threshold is met',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 const result=evaluateSpotFlowForwardOutcomes(rows,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360});
 assert.equal(result.minimumSampleCount,30);
 assert.equal(result.horizons[0].eligible,1);
 assert.equal(result.horizons[0].meanReturnPct,null);
 assert.equal(result.horizons[0].meanMfePct,null);
});
test('leaves incomplete horizons pending instead of using earlier prices',()=>{
 const result=evaluateSpotFlowForwardOutcomes(makeRows([100,100.1,100.2,100.3]),[candidate],
 {symbol:'BTCUSDT',source:'Binance',now:base+15});
 assert.equal(result.horizons[0].eligible,0);assert.equal(result.horizons[0].pending,1);
});
test('deduplicates same-direction candidates inside overlapping rolling windows',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 const repeated=[candidate,{...candidate,asOf:base+5,price:100.01},{...candidate,asOf:base+10,price:100.02}];
 const result=evaluateSpotFlowForwardOutcomes(rows,repeated,{symbol:'BTCUSDT',source:'Binance',now:base+360});
 assert.equal(result.events,1);
});
test('rejects mixed venues, future prices, invalid trade timestamps and gaps',()=>{
 const rows=makeRows(Array.from({length:73},(_,i)=>100+i*.01));
 assert.equal(evaluateSpotFlowForwardOutcomes([{...rows[0],source:'OKX'},...rows.slice(1)],[candidate],
 {symbol:'BTCUSDT',source:'Binance',now:base+360}).state,'unavailable');
 assert.equal(evaluateSpotFlowForwardOutcomes(rows,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base-1}).state,'unavailable');
 const futureTrade=rows.map(r=>({...r,lastTrade:{...r.lastTrade!,time:r.asOf+10}}));
 assert.equal(evaluateSpotFlowForwardOutcomes(futureTrade,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+360}).state,'unavailable');
 const gap=rows.map((r,i)=>i>=20?{...r,asOf:r.asOf+30}:r);
 assert.equal(evaluateSpotFlowForwardOutcomes(gap,[candidate],{symbol:'BTCUSDT',source:'Binance',now:base+390}).state,'unavailable');
});
