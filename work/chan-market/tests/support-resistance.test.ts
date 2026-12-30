import test from 'node:test';
import assert from 'node:assert/strict';
import {detectSupportResistance} from '../lib/support-resistance.ts';
import type {Candle} from '../lib/market-types.ts';

function levelBars():Candle[]{
  return Array.from({length:60},(_,i)=>{
    let high=101,low=99;
    if([10,20,30,40].includes(i))low=95;
    if([15,25,35,45].includes(i))high=105;
    return {time:1_800_000_000+i*300,open:100,high,low,close:100,volume:100,closed:true};
  });
}

test('detects repeated confirmed swing lows and highs as support and resistance zones',()=>{
  const result=detectSupportResistance(levelBars());
  assert.ok(result);
  assert.ok(result.support);
  assert.ok(result.resistance);
  assert.equal(result.support.touches,4);
  assert.equal(result.resistance.touches,4);
  assert.equal(result.support.midpoint,95);
  assert.equal(result.resistance.midpoint,105);
  assert.ok(result.support.high<100);
  assert.ok(result.resistance.low>100);
});

test('does not use unclosed candles to create support or resistance',()=>{
  const data=levelBars();
  data[40]={...data[40],closed:false};
  const result=detectSupportResistance(data);
  assert.ok(result);
  assert.equal(result.support?.touches,3);
});

test('returns unavailable rather than inventing levels with insufficient history',()=>{
  assert.equal(detectSupportResistance(levelBars().slice(0,20)),null);
});

test('does not report support or resistance on a one-way series without confirmed repeated pivots',()=>{
  const data=Array.from({length:60},(_,i)=>({time:1_800_000_000+i*300,open:100+i,high:101+i,low:99+i,close:100+i,volume:100,closed:true}));
  const result=detectSupportResistance(data);
  assert.ok(result);
  assert.equal(result.support,null);
  assert.equal(result.resistance,null);
});
