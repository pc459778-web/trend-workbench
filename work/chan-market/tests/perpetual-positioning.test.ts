import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateOpenInterestPriceContext,type OpenInterestPoint} from '../lib/perpetual-positioning.ts';
import type {Candle} from '../lib/market-types.ts';
const base=1_800_000_000;
function fixture(price:number[],oi:number[]):{candles:Candle[];points:OpenInterestPoint[]}{
 const candles=price.map((close,i)=>({time:base+(i+1)*300,open:close,high:close+1,low:close-1,close,volume:100,closed:true}));
 const points=oi.map((value,i)=>({venue:'Binance' as const,instrumentId:'BTCUSDT',periodTime:base+(i+1)*300+299,timestampBasis:'candle_close' as const,oiUsd:value}));
 return {candles,points};
}
const opts={venue:'Binance' as const,instrumentId:'BTCUSDT',asOf:base+2100,intervalSeconds:300,lookbackBars:6};
test('reports price rise with OI expansion without claiming directional long positioning',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 const result=evaluateOpenInterestPriceContext(candles,points,opts);
 assert.equal(result.state,'price_up_oi_up');assert.match(result.reason,/不代表净多头占优/);
});
test('reports price rise with falling OI as a separate deleveraging context',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1060,1050,1040,1030,1020,1000]);
 assert.equal(evaluateOpenInterestPriceContext(candles,points,opts).state,'price_up_oi_down');
});
test('distinguishes price decline with OI expansion and deleveraging quadrants',()=>{
 const growing=fixture([106,105,104,103,102,100],[1000,1010,1020,1030,1040,1060]);
 assert.equal(evaluateOpenInterestPriceContext(growing.candles,growing.points,opts).state,'price_down_oi_up');
 const falling=fixture([106,105,104,103,102,100],[1060,1050,1040,1030,1020,1000]);
 assert.equal(evaluateOpenInterestPriceContext(falling.candles,falling.points,opts).state,'price_down_oi_down');
});
test('rejects mixed venue, mixed instrument and missing OI periods',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 assert.equal(evaluateOpenInterestPriceContext(candles,[...points,{...points[5],venue:'OKX'}],opts).state,'unavailable');
 assert.equal(evaluateOpenInterestPriceContext(candles,[...points.slice(0,5),{...points[5],instrumentId:'ETHUSDT'}],opts).state,'unavailable');
 assert.equal(evaluateOpenInterestPriceContext(candles,points.slice(1),opts).state,'unavailable');
});
test('aligns explicitly verified candle-open OI timestamps to candle opens',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 const openPoints=points.map(point=>({...point,periodTime:point.periodTime-299,timestampBasis:'candle_open' as const}));
 assert.equal(evaluateOpenInterestPriceContext(candles,openPoints,opts).state,'price_up_oi_up');
});
test('refuses OI alignment when exchange timestamp semantics are not verified',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 const unknown=points.map(point=>({...point,timestampBasis:'unknown' as const}));
 assert.equal(evaluateOpenInterestPriceContext(candles,unknown,opts).state,'unavailable');
});
test('rejects candle cadence gaps instead of treating sparse bars as contiguous',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 const gap=[...candles];gap[3]={...gap[3],time:gap[3].time+300};
 assert.equal(evaluateOpenInterestPriceContext(gap,points,opts).state,'unavailable');
});
test('rejects open candles, future OI, duplicate timestamps and invalid units',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 const open=[...candles];open[5]={...open[5],closed:false};
 const openResult=evaluateOpenInterestPriceContext(open,points,opts);
 assert.equal(openResult.state,'price_up_oi_up');assert.equal(openResult.samples,5);
 const future=[...points];future[5]={...future[5],periodTime:opts.asOf+1};
 assert.equal(evaluateOpenInterestPriceContext(candles,future,opts).state,'unavailable');
 const invalid=[...points];invalid[5]={...invalid[5],oiUsd:0};
 assert.equal(evaluateOpenInterestPriceContext(candles,invalid,opts).state,'unavailable');
});

test('rejects candles that are marked closed but have not reached their close time',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 assert.equal(evaluateOpenInterestPriceContext(candles,points,{...opts,asOf:base+2000}).state,'unavailable');
});
test('rejects stale closed-candle windows even when OI timestamps match',()=>{
 const {candles,points}=fixture([100,101,102,103,104,106],[1000,1010,1020,1030,1040,1060]);
 assert.equal(evaluateOpenInterestPriceContext(candles,points,{...opts,asOf:base+2701}).state,'unavailable');
});
