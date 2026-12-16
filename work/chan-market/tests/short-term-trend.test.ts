import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateShortTermTrend } from '../lib/short-term-trend.ts';
import type { Candle } from '../lib/market-types.ts';

const start = 1_700_000_000;
const series = (count:number, interval:number, direction:'up'|'down'|'flat'='up', firstTime=start):Candle[] =>
  Array.from({length:count},(_,i)=>{
    const close = direction==='up' ? 100+i*.5 : direction==='down' ? 200-i*.5 : 100+(i%2)*.02;
    return {time:firstTime+i*interval,open:close-.1,high:close+.2,low:close-.2,close,volume:direction==='flat'?100: i===count-1?150:100,closed:true};
  });
const input = (direction:'up'|'down'='up') => {
  const asOf=start+60*14400;
  return {
    fourHour:series(50,14400,direction,asOf-50*14400),
    oneHour:series(50,3600,direction,asOf-50*3600),
    fifteenMinute:series(40,900,direction,asOf-40*900),
    fiveMinute:series(20,300,direction,asOf-20*300),
    asOf,
  };
};

test('insufficient history is unavailable, not neutral or a trade signal',()=>{
  const data=input(); data.fourHour=data.fourHour.slice(0,20);
  const result=evaluateShortTermTrend(data);
  assert.equal(result.status,'unavailable'); assert.equal(result.direction,'neutral');
});

test('an unfinished 5m candle is ignored and cannot itself confirm a breakout',()=>{
  const data=input();
  const prior=data.fiveMinute.at(-2)!;
  prior.open=103.4; prior.close=103.5; prior.high=104.1; prior.low=103.3;
  const live=data.fiveMinute.at(-1)!;
  live.open=125; live.close=130; live.high=131; live.low=124; live.closed=false;
  const result=evaluateShortTermTrend(data);
  assert.equal(result.trigger5m,'neutral');
  assert.notEqual(result.status,'confirmed');
});

test('future and out-of-order bars fail closed',()=>{
  const future=input(); future.oneHour.at(-1)!.time=future.asOf+3600;
  assert.equal(evaluateShortTermTrend(future).status,'unavailable');
  const disorder=input(); disorder.fifteenMinute.at(-1)!.time=disorder.fifteenMinute[0].time;
  assert.equal(evaluateShortTermTrend(disorder).status,'unavailable');
});

test('higher timeframe conflict blocks a signal',()=>{
  const data=input('up'); data.oneHour=series(50,3600,'down',data.asOf-50*3600);
  const result=evaluateShortTermTrend(data);
  assert.equal(result.status,'conflict'); assert.equal(result.direction,'neutral');
});

test('flat higher timeframe regime waits instead of inventing direction',()=>{
  const data=input(); data.fourHour=series(50,14400,'flat',data.asOf-50*14400); data.oneHour=series(50,3600,'flat',data.asOf-50*3600);
  const result=evaluateShortTermTrend(data);
  assert.equal(result.status,'waiting'); assert.equal(result.direction,'neutral');
});

test('15m momentum cannot pass without volume confirmation',()=>{
  const data=input();
  for(const bar of data.fifteenMinute) bar.volume=100;
  const result=evaluateShortTermTrend(data);
  assert.equal(result.momentum15m,'neutral'); assert.equal(result.status,'waiting');
});

test('a missing 5m candle fails closed instead of measuring across a gap',()=>{
  const data=input(); data.fiveMinute[5].time += 300;
  assert.equal(evaluateShortTermTrend(data).status,'unavailable');
});

test('5m breakout is confirmed only after a closed candle closes beyond the prior range',()=>{
  const data=input();
  const last=data.fiveMinute.at(-1)!;
  last.open=125; last.close=130; last.high=131; last.low=124;
  const result=evaluateShortTermTrend(data);
  assert.equal(result.status,'confirmed'); assert.equal(result.direction,'long');
  assert.equal(result.entryReference,130);
  assert.equal(result.invalidationReference,Math.min(...data.fifteenMinute.slice(-5).map(b=>b.low)));
});

test('an open 5m breakout is ignored while the last closed candle remains non-breaking',()=>{
  const data=input();
  const prior=data.fiveMinute.at(-2)!;
  prior.open=103.4; prior.close=103.5; prior.high=104.1; prior.low=103.3;
  const live=data.fiveMinute.at(-1)!;
  live.open=125; live.close=130; live.high=131; live.low=124; live.closed=false;
  const result=evaluateShortTermTrend(data);
  assert.equal(result.trigger5m,'neutral');
  assert.notEqual(result.status,'confirmed');
});
