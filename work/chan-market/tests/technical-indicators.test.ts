import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateTechnicalIndicators} from '../lib/technical-indicators.ts';
import type {Candle} from '../lib/market-types.ts';
function bars(count=80,trend=0.2):Candle[]{return Array.from({length:count},(_,i)=>{const close=100+i*trend;return {time:1_800_000_000+i*300,open:close-.05,high:close+.2,low:close-.2,close,volume:100,closed:true};});}
test('calculates EMA 9/21/55, Bollinger, RSI and ATR from completed candles',()=>{
 const result=calculateTechnicalIndicators(bars());
 assert.equal(result.status,'ready');assert.ok(result.latest?.ema9);assert.ok(result.latest?.ema21);assert.ok(result.latest?.ema55);
 assert.ok(result.latest?.bollinger);assert.ok(result.latest?.rsi14!==null);assert.ok(result.latest?.atr14);
 assert.equal(result.trend,'bullish');assert.equal(result.latest?.relativeVolume,1);
});
test('excludes forming candles from calculations',()=>{
 const data=bars();data.push({...data.at(-1)!,time:data.at(-1)!.time+300,close:999,closed:false});
 const result=calculateTechnicalIndicators(data);assert.equal(result.latest?.time,1_800_000_000+79*300);
});
test('does not fabricate indicators when sample is too short',()=>{
 const result=calculateTechnicalIndicators(bars(54));assert.equal(result.status,'insufficient');assert.equal(result.latest,null);
});
test('rejects gaps and duplicate timestamps',()=>{
 const gap=bars();gap.splice(60,1);assert.equal(calculateTechnicalIndicators(gap).status,'invalid');
 const duplicate=bars();duplicate[79]={...duplicate[79],time:duplicate[78].time};assert.equal(calculateTechnicalIndicators(duplicate).status,'invalid');
});
test('rejects malformed candles',()=>{
 const data=bars();data[10]={...data[10],high:1};assert.equal(calculateTechnicalIndicators(data).status,'invalid');
});
test('reports zero-volume baseline as unknown instead of zero or a false contraction',()=>{
 const data=bars().map(b=>({...b,volume:0}));const result=calculateTechnicalIndicators(data);
 assert.equal(result.volumeState,'unknown');assert.equal(result.latest?.relativeVolume,null);
});

test('accepts historical candles when the optional closed flag is absent',()=>{
 const data=bars().map(({closed,...bar})=>bar as Candle);
 const result=calculateTechnicalIndicators(data);
 assert.equal(result.status,'ready');
 assert.equal(result.latest?.time,data.at(-1)?.time);
});
test('ignores malformed forming candles because they are not closed observations',()=>{
 const data=bars();data.push({...data.at(-1)!,time:data.at(-1)!.time+300,high:-1,closed:false});
 assert.equal(calculateTechnicalIndicators(data).status,'ready');
});
