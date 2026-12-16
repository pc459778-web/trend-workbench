import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateOiRatioRelation} from '../lib/perpetual-oi-ratio-relation.ts';
import type {OpenInterestPoint} from '../lib/perpetual-positioning.ts';
import type {LongShortPoint} from '../lib/perpetual-long-short-feed.ts';
const now=1_800_000_000,period=300;
function fixture(oiValues:number[],ratioValues:number[],overrides:{venue?:'Binance'|'OKX';basis?:'period_end'|'unknown';oiBasis?:'candle_close'|'unknown'}={}){
 const venue=overrides.venue??'Binance',instrumentId='BTCUSDT';
 const oi:OpenInterestPoint[]=oiValues.map((oiUsd,i)=>({venue,instrumentId,periodTime:now-(oiValues.length-1-i)*period,timestampBasis:overrides.oiBasis??'candle_close',oiUsd}));
 const ratios:LongShortPoint[]=ratioValues.map((ratio,i)=>({venue,instrumentId,periodTime:now-(ratioValues.length-1-i)*period,timestampBasis:overrides.basis??'period_end',series:'global-accounts',ratio,longShare:null,shortShare:null,shareBasis:'unavailable'}));
 return {oi,ratios};
}
const options={venue:'Binance' as const,instrumentId:'BTCUSDT',series:'global-accounts' as const,asOf:now,expectedIntervalSeconds:period,latestRatioAgeSeconds:0,ratioStale:false};
test('reports OI expansion with rising global account ratio as descriptive context only',()=>{
 const {oi,ratios}=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 const result=evaluateOiRatioRelation(oi,ratios,options);
 assert.equal(result.state,'oi_expanding_ratio_rising');assert.match(result.reason,/不能据此判断净多头资金/);
});
test('distinguishes OI expansion while account ratio falls',()=>{
 const {oi,ratios}=fixture([100,101,102,103,104,106],[1.06,1.05,1.04,1.03,1.02,1]);
 assert.equal(evaluateOiRatioRelation(oi,ratios,options).state,'oi_expanding_ratio_falling');
});
test('distinguishes contracting OI with rising or falling ratio',()=>{
 const rising=fixture([106,105,104,103,102,100],[1,1.01,1.02,1.03,1.04,1.06]);
 assert.equal(evaluateOiRatioRelation(rising.oi,rising.ratios,options).state,'oi_contracting_ratio_rising');
 const falling=fixture([106,105,104,103,102,100],[1.06,1.05,1.04,1.03,1.02,1]);
 assert.equal(evaluateOiRatioRelation(falling.oi,falling.ratios,options).state,'oi_contracting_ratio_falling');
});
test('refuses OKX timestamp basis and stale ratio feeds',()=>{
 const okx=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06],{venue:'OKX',basis:'unknown',oiBasis:'unknown'});
 assert.equal(evaluateOiRatioRelation(okx.oi,okx.ratios,{...options,venue:'OKX'}).state,'unavailable');
 const binance=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 assert.equal(evaluateOiRatioRelation(binance.oi,binance.ratios,{...options,ratioStale:true}).state,'unavailable');
});
test('rejects missing, mismatched, mixed and future timestamps',()=>{
 const f=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 assert.equal(evaluateOiRatioRelation(f.oi.slice(1),f.ratios,options).state,'unavailable');
 const mismatch=f.ratios.map((p,i)=>i===5?{...p,periodTime:p.periodTime+1}:p);
 assert.equal(evaluateOiRatioRelation(f.oi,mismatch,options).state,'unavailable');
 const mixed=[...f.oi,{...f.oi[5],venue:'OKX' as const}];
 assert.equal(evaluateOiRatioRelation(mixed,f.ratios,options).state,'unavailable');
 const future=f.ratios.map((p,i)=>i===5?{...p,periodTime:now+1}:p);
 assert.equal(evaluateOiRatioRelation(f.oi,future,options).state,'unavailable');
});
test('rejects gaps and insufficient sample windows',()=>{
 const f=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 const gap=f.oi.map((p,i)=>i===3?{...p,periodTime:p.periodTime+period}:p);
 assert.equal(evaluateOiRatioRelation(gap,f.ratios,options).state,'unavailable');
 assert.equal(evaluateOiRatioRelation(f.oi.slice(2),f.ratios.slice(2),options).state,'unavailable');
});
test('reports flat account ratio alongside expanding OI without inventing direction',()=>{
 const f=fixture([100,101,102,103,104,106],[1,1,1,1,1,1]);
 assert.equal(evaluateOiRatioRelation(f.oi,f.ratios,options).state,'oi_expanding_ratio_flat');
});

test('rejects invalid age and non-integer analysis cutoffs',()=>{
 const f=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 assert.equal(evaluateOiRatioRelation(f.oi,f.ratios,{...options,latestRatioAgeSeconds:-1}).state,'unavailable');
 assert.equal(evaluateOiRatioRelation(f.oi,f.ratios,{...options,asOf:now+0.5}).state,'unavailable');
});
test('rejects a mixed timestamp basis even when timestamps match',()=>{
 const f=fixture([100,101,102,103,104,106],[1,1.01,1.02,1.03,1.04,1.06]);
 const mixed=f.oi.map((p,i)=>i===4?{...p,timestampBasis:'unknown' as const}:p);
 assert.equal(evaluateOiRatioRelation(mixed,f.ratios,options).state,'unavailable');
});
