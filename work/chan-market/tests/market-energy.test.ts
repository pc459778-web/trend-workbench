import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMarketEnergy } from '../lib/market-energy.ts';
import type { Candle } from '../lib/market-types.ts';

const interval=900, asOf=1_700_000_000;
const make=(direction:'up'|'down'|'flat'='up'):Candle[]=>Array.from({length:20},(_,i)=>{
  const close=direction==='up'?100+i:direction==='down'?200-i:100+(i%2)*.01;
  const open=direction==='up'?close-.8:direction==='down'?close+.8:close;
  return {time:asOf-20*interval+i*interval,open,high:Math.max(open,close)+.2,low:Math.min(open,close)-.2,close,volume:i>=17?160:100,closed:true};
});
const evaluate=(candles=make())=>evaluateMarketEnergy({candles,asOf,intervalSeconds:interval});

test('upward price pressure with expanding volume and efficient progress is supportive',()=>{
  const r=evaluate(); assert.equal(r.state,'supportive'); assert.equal(r.direction,'long');
  assert.ok((r.pressure??0)>0); assert.ok((r.volumeRatio??0)>1);
});
test('downward price pressure is classified as short energy',()=>{
  const r=evaluate(make('down')); assert.equal(r.state,'supportive'); assert.equal(r.direction,'short');
});
test('flat price with volume expansion is not treated as trend energy',()=>{
  const r=evaluate(make('flat')); assert.notEqual(r.state,'supportive');
});

test('strong volume pressure against the expected direction is opposing',()=>{
  const r=evaluateMarketEnergy({candles:make('down'),asOf,intervalSeconds:interval,expectedDirection:'long'});
  assert.equal(r.state,'opposing');
});
test('large volume with almost no net progress is exhaustion, not confirmation',()=>{
  const bars=make('flat');
  for(const bar of bars){bar.open=100;bar.close=100;bar.high=101;bar.low=99;bar.volume=bar.time>=asOf-3*interval?200:100;}
  const r=evaluate(bars); assert.equal(r.state,'exhaustion');
});


test('a high-volume close above the recent range is a volume breakout',()=>{
  const bars=make('up');
  bars[19].open=118.2; bars[19].close=120; bars[19].high=120.4; bars[19].low=118; bars[19].volume=180;
  const r=evaluateMarketEnergy({candles:bars,asOf,intervalSeconds:interval,expectedDirection:'long'});
  assert.equal(r.pattern,'volume_breakout');
  assert.ok((r.lastBarVolumeRatio??0)>=1.2);
});
test('a low-volume countertrend drift is classified as a pullback, not opposing energy',()=>{
  const bars=make('up');
  bars[17].close=118.5; bars[17].open=118.8; bars[17].high=119; bars[17].low=118.2; bars[17].volume=50;
  bars[18].close=118.1; bars[18].open=118.5; bars[18].high=118.7; bars[18].low=117.9; bars[18].volume=50;
  bars[19].close=115.8; bars[19].open=116.1; bars[19].high=116.3; bars[19].low=115.5; bars[19].volume=50;
  const r=evaluateMarketEnergy({candles:bars,asOf,intervalSeconds:interval,expectedDirection:'long'});
  assert.equal(r.pattern,'low_volume_pullback');
  assert.notEqual(r.state,'opposing');
});
test('a high-volume upper-wick rejection warns against a long trend',()=>{
  const bars=make('up');
  bars[19].open=118.5; bars[19].close=118.7; bars[19].high=122; bars[19].low=118.1; bars[19].volume=220;
  const r=evaluateMarketEnergy({candles:bars,asOf,intervalSeconds:interval,expectedDirection:'long'});
  assert.equal(r.pattern,'high_volume_rejection');\n  assert.equal(r.state,'opposing');
});

test('insufficient samples are unavailable',()=>{
  assert.equal(evaluate(make().slice(0,10)).state,'unavailable');
});
test('future, gapped and malformed candles fail closed',()=>{
  const future=make(); future[19].time=asOf+interval;
  assert.equal(evaluate(future).state,'unavailable');
  const gap=make(); gap[8].time+=interval;
  assert.equal(evaluate(gap).state,'unavailable');
});
test('an unfinished candle is excluded rather than used for energy confirmation',()=>{
  const bars=make(); bars[19].closed=false;
  const r=evaluate(bars); assert.equal(r.state,'unavailable');
});
test('stale energy data is unavailable',()=>{
  const bars=make(); assert.equal(evaluateMarketEnergy({candles:bars,asOf:asOf+interval*5,intervalSeconds:interval}).state,'unavailable');
});
