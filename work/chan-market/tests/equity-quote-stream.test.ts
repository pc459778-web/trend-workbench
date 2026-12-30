import assert from 'node:assert/strict';
import test from 'node:test';
import {readEquityPush} from '../lib/equity-quote-stream.ts';

// A regular-session SPY frame actually received on the public socket.
const spy=JSON.stringify({type:'pricing',message:'CgNTUFkVKXw4RBigscmkxmgqA1BDWDAUOAFF2VcvP0iAoJkKZQCkoECwAVDYAQT1AgCkoED9AtlXLz8='});
const spyTime=Date.parse('2026-12-01T15:46:26Z');

test('US push retains the ticker, price and exchange timestamp',()=>{
  const quote=readEquityPush('us','SPY',spy,spyTime+800);
  assert.equal(quote?.symbol,'SPY');
  assert.equal(quote?.price,737.94);
  assert.equal(quote?.time,spyTime/1000);
  assert.equal(quote?.quality,'observed');
  assert.equal(readEquityPush('us','AAPL',spy,spyTime),null);
  assert.equal(readEquityPush('us','SPY',spy,spyTime+61000),null);
  assert.equal(readEquityPush('us','SPY',spy,spyTime-4000),null);
});

function pricing(id:string,exchange:string,time:number,currency:string,hours=1) {
  const varint=(n:number)=>{const b=[];while(n>=128){b.push(128+n%128);n=Math.floor(n/128);}return [...b,n];};
  const string=(tag:number,s:string)=>[tag,s.length,...Buffer.from(s)];
  const price=Buffer.alloc(4);price.writeFloatLE(12.75);
  const message=Buffer.from([...string(10,id),21,...price,24,...varint(time*2),...string(34,currency),
    ...string(42,exchange),48,8,56,hours]).toString('base64');
  return JSON.stringify({type:'pricing',message});
}

test('Asia tick must match the local listing, currency and active session',()=>{
  const time=Date.parse('2026-12-01T02:02:00Z');
  for(const [market,symbol,id,exchange,currency,venue] of [
    ['cn','600519.SH','600519.SS','SHH','CNY','XSHG'],
    ['cn','000001.SZ','000001.SZ','SHZ','CNY','XSHE'],
    ['hk','00700.HK','0700.HK','HKG','HKD','XHKG'],
  ] as const){
    assert.equal(readEquityPush(market,symbol,pricing(id,exchange,time,currency),time)?.venue,venue);
    assert.equal(readEquityPush(market,symbol,pricing(id,'NMS',time,currency),time),null);
    assert.equal(readEquityPush(market,symbol,pricing(id,exchange,time,'USD'),time),null);
    assert.equal(readEquityPush(market,symbol,pricing(id,exchange,time,currency,2),time),null);
    const lunch=Date.parse('2026-12-01T04:15:00Z');
    assert.equal(readEquityPush(market,symbol,pricing(id,exchange,lunch,currency),lunch),null);
  }
});

test('unrelated messages, truncated packets, and unsupported symbols are ignored',()=>{
  for(const raw of [null,'','{}','x'.repeat(9000),JSON.stringify({type:'pricing',message:'CgNTUFkV'})]){
    assert.equal(readEquityPush('us','SPY',raw,spyTime),null);
  }
  assert.equal(readEquityPush('cn','920599.BJ',spy,spyTime),null);
});
