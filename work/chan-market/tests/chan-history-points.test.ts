import assert from 'node:assert/strict';
import {syntheticDaily} from './synthetic-daily.ts';
import test from 'node:test';
import {analyze,historicalCalibration,historicalPointCandidates} from '../lib/chan.ts';
import {translateAnalysis} from '../lib/analysis-i18n.ts';
import type {Candle,StructureLine} from '../lib/market-types.ts';

const prices=[110,80,100,85,98,70,79,63,76,56,66,60];
function fixture(points=prices,mirror=false){
  const chart=points.map((v,i)=>({price:mirror?200-v:v,index:i*5,time:1700000000+i*300}));
  const segments:StructureLine[]=chart.slice(1).map((to,i)=>({from:chart[i],to,
    direction:to.price>chart[i].price?'up':'down',confirmed:true,confirmedAt:to.index+3}));
  const histogram=Array.from({length:chart.at(-1)!.index+4},(_,index)=>{
    const i=Math.max(0,Math.min(segments.length-1,Math.ceil(index/5)-1));
    return {index,hist:(segments[i].direction==='up'?1:-1)*(i===4?10:1)};
  });
  return {segments,histogram};
}
const tradePoints=(...args:Parameters<typeof historicalPointCandidates>)=>historicalPointCandidates(...args).filter(s=>/^(first|second)-/.test(s.type));

test('limiting descriptive frequencies preserves full-history structure and counts only valid closed bars',()=>{
  const raw=syntheticDaily();
  const bars=raw.filter(bar=>bar.closed!==false),last=bars.at(-1)!;
  const plusLive=[...bars,{...last,time:last.time+86400,closed:false}];
  const result=analyze(plusLive,{skipTradePlans:true,calibrationLimit:160});
  const full=analyze(plusLive,{skipTradePlans:true,skipCalibration:true});
  assert.deepEqual(result.strokes,full.strokes);assert.deepEqual(result.segments,full.segments);
  assert.deepEqual(result.signals,full.signals);assert.deepEqual(result.bias,full.bias);
  const stats=historicalCalibration(bars.slice(-160)).calibration;
  const {windowBars,method,...numbers}=result.calibration;
  assert.equal(windowBars,160);assert.ok(method.includes('160'));
  assert.deepEqual({...numbers,method:stats.method},stats);
  assert.ok(translateAnalysis(result,'en').calibration.method.includes('160 valid closed bars'));
  assert.equal(analyze(plusLive.slice(-80),{calibrationLimit:160,skipTradePlans:true}).calibration.windowBars,79);
});

test('the same bars before 1970 retain all structural points and their confirmation indices',()=>{
  const raw=syntheticDaily(1600);
  const delta=100*365*86400,opts={skipCalibration:true,skipTradePlans:true};
  const original=analyze(raw,opts),shifted=analyze(raw.map(bar=>({...bar,time:bar.time-delta})),opts);
  assert.ok(original.signals.length>0);
  assert.deepEqual(shifted.signals,original.signals.map(signal=>({...signal,time:signal.time-delta})));
  assert.deepEqual(shifted.bias,original.bias);
});

test('first and second candidates are symmetric and appear only after the closing bar that establishes each turn',()=>{
  for(const mirror of [false,true]){
    const {segments,histogram}=fixture(prices,mirror),side=mirror?'sell':'buy';
    const full=tradePoints(segments,histogram);
    assert.deepEqual(full.map(s=>[s.type,s.index,s.confirmedAt,s.confirmed]),[
      ['first-'+side+'-candidate',45,48,false],['second-'+side+'-candidate',55,58,false]]);
    for(let last=0;last<histogram.length;last++){
      const prefix=histogram.slice(0,last+1);
      assert.deepEqual(tradePoints(segments,prefix),full.filter(s=>s.confirmedAt!<=last));
      assert.deepEqual(tradePoints(segments.filter(l=>l.confirmedAt<=last),prefix),tradePoints(segments,prefix));
    }
  }
});

test('range weakening, a developing leg and an entry with the same momentum cannot create a first point',()=>{
  const {segments,histogram}=fixture();
  const range=historicalPointCandidates(segments.slice(4),histogram);
  assert.ok(range.some(s=>s.type==='range-divergence-candidate'));
  assert.ok(!range.some(s=>s.type.startsWith('first-')));
  assert.deepEqual(tradePoints(segments.map((s,i)=>i===8?{...s,confirmed:false}:s),histogram),[]);
  assert.deepEqual(tradePoints(segments,histogram.map(b=>({...b,hist:Math.sign(b.hist)}))),[]);
  assert.deepEqual(tradePoints(segments,histogram.filter(b=>b.index!==22)),[]);
});

test('a failed first retest cannot be replaced by any later higher low or lower high',()=>{
  for(const mirror of [false,true]){
    for(const failed of [56,54]){
      const points=[...prices.slice(0,-1),failed,70,62];
      const {segments,histogram}=fixture(points,mirror);
      assert.deepEqual(tradePoints(segments,histogram).map(s=>s.type),['first-'+(mirror?'sell':'buy')+'-candidate']);
    }
  }
});

test('extending the next forming pen or its right-hand merged bar cannot postpone an observed earlier pen',()=>{
  const prices=[10,11,12,13,14,13,12,11,10,9,10,11,12,13,14,15,14,14.5,15,16,17,16,15,14,13];
  const bars=prices.map((v,i)=>({time:1700000000+i*60,open:v,close:v,high:v+.2,low:v-.2,volume:100,closed:true}));
  const included={...bars[16],time:bars[16].time+30,high:14.1,low:13.9};
  bars.splice(17,0,included);
  const check=(n:number)=>analyze(bars.slice(0,n),{skipCalibration:true,skipTradePlans:true});
  assert.equal(check(16).strokes[0].confirmed,false);
  for(const n of [17,18,bars.length]){
    const pen=check(n).strokes[0];
    assert.deepEqual([pen.from.index,pen.to.index,pen.confirmed,pen.confirmedAt],[4,9,true,16]);
  }
});
