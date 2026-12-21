import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRiskGate } from '../lib/ai/risk-gate.ts';

function candles(lastClose=100) {
  return Array.from({length:40},(_,i)=>({
    low:98+(i%3)*0.1,
    high:104+(i%4)*0.1,
    close:101+(i%3)*0.1,
  })).map((c,i)=>i===39
    ?{low:lastClose-1,high:lastClose+1,close:lastClose}
    :c);
}

function exactRrCandles(rr:number) {
  const support=99;
  const resistance=101;
  const atr=2;
  const stop=support-atr*0.1;
  const entry=(resistance+rr*stop)/(1+rr);

  return Array.from({length:40},(_,i)=>({
    low:support,
    high:resistance,
    close:i===39?entry:100,
  }));
}

test('independent gate passes at exactly 2R',()=>{
  const result=evaluateRiskGate('LONG',exactRrCandles(2));
  assert.equal(result.status,'PASS');
  assert.equal(result.direction,'LONG');
  assert.ok(Math.abs((result.riskReward??0)-2)<0.001);
});

test('independent gate rejects 1.99R',()=>{
  const result=evaluateRiskGate('LONG',exactRrCandles(1.99));
  assert.equal(result.status,'BLOCKED');
  assert.ok((result.riskReward??0)<2);
});

test('caller cannot lower the mandatory 2R floor',()=>{
  const result=evaluateRiskGate('LONG',exactRrCandles(1.99),1.5);
  assert.equal(result.status,'BLOCKED');
});

test('independent gate vetoes poor reward/risk',()=>{
  const result=evaluateRiskGate('SHORT',candles(100));
  assert.equal(result.status,'BLOCKED');
  assert.equal(result.direction,'NEUTRAL');
});

test('neutral consensus is never converted into a directional view',()=>{
  const result=evaluateRiskGate('NEUTRAL',candles());
  assert.equal(result.status,'NOT_APPLICABLE');
  assert.equal(result.direction,'NEUTRAL');
});

test('insufficient or malformed candles fail closed',()=>{
  assert.equal(evaluateRiskGate('LONG',candles().slice(0,20)).status,'BLOCKED');
  const invalid=candles();
  invalid[10]={low:110,high:100,close:105};
  assert.equal(evaluateRiskGate('LONG',invalid).status,'BLOCKED');
});

test('invalid risk parameters fail closed',()=>{
  assert.equal(evaluateRiskGate('LONG',candles(),Number.NaN).status,'BLOCKED');
  assert.equal(evaluateRiskGate('LONG',candles(),2,0).status,'BLOCKED');
});
