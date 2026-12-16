import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySpotFlowRegime} from '../lib/spot-flow-regime.ts';
import type {SpotFlowDivergenceRow} from '../lib/spot-flow-divergence.ts';
const base=1_800_000_000;
function rows(prices:number[]):SpotFlowDivergenceRow[]{return prices.map((price,i)=>({symbol:'BTCUSDT',source:'Binance',asOf:base+i*5,
 flow:{buy:60,sell:40},book:{bid:50,ask:50},lastTrade:{time:base+i*5,price}}));}
test('classifies sustained directional movement from past-only snapshots as trend',()=>{
 const sample=rows(Array.from({length:157},(_,i)=>100+i*.01));
 assert.equal(classifySpotFlowRegime(sample,156),'trend_up');
 const down=rows(Array.from({length:157},(_,i)=>120-i*.01));
 assert.equal(classifySpotFlowRegime(down,156),'trend_down');
});
test('classifies low-efficiency oscillation as range',()=>{
 const sample=rows(Array.from({length:157},(_,i)=>100+(i%2)*.02));
 assert.equal(classifySpotFlowRegime(sample,156),'range');
});
test('classifies current range expansion against trailing one-minute baseline as high volatility',()=>{
 const prices=Array.from({length:157},(_,i)=>100+Math.sin(i)*.01);
 for(let i=145;i<157;i++)prices[i]=100+Math.sin(i)*.2;
 assert.equal(classifySpotFlowRegime(rows(prices),156),'high_volatility');
});
test('detects a volatility expansion after a perfectly flat baseline',()=>{
 const prices=Array.from({length:157},()=>100);
 for(let i=145;i<157;i++)prices[i]=100+(i%2)*.1;
 assert.equal(classifySpotFlowRegime(rows(prices),156),'high_volatility');
});
test('ignores snapshots after the candidate timestamp',()=>{
 const sample=rows(Array.from({length:157},(_,i)=>100+i*.01));
 const baseline=classifySpotFlowRegime(sample,156);
 const future=[...sample,...rows([500,1,900]).map((row,i)=>({...row,asOf:base+785+i*5,lastTrade:{time:base+785+i*5,price:row.lastTrade!.price}}))];
 assert.equal(classifySpotFlowRegime(future,156),baseline);
});
test('fails closed on null, missing or malformed historical trade samples',()=>{
 const full=rows(Array.from({length:157},(_,i)=>100+i*.01));
 const missing=[...full];missing[80]={...missing[80],lastTrade:null};
 assert.equal(classifySpotFlowRegime(missing,156),'unknown');
 const malformed=[...full];malformed[80]={...malformed[80],lastTrade:{time:base+400,price:0}};
 assert.equal(classifySpotFlowRegime(malformed,156),'unknown');
 const nullRow=[...full] as (SpotFlowDivergenceRow|null)[];
 nullRow[80]=null;
 assert.equal(classifySpotFlowRegime(nullRow as SpotFlowDivergenceRow[],156),'unknown');
});
test('returns unknown when history is insufficient or has gaps',()=>{
 const sample=rows(Array.from({length:30},(_,i)=>100+i*.01));
 assert.equal(classifySpotFlowRegime(sample,29),'unknown');
 const full=rows(Array.from({length:157},(_,i)=>100+i*.01));
 full[80].asOf+=20;
 assert.equal(classifySpotFlowRegime(full,156),'unknown');
});
