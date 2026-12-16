import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSpotOrderFlow} from '../lib/spot-order-flow.ts';
import type {BattleSnapshot} from '../lib/battle-tape.ts';

const now=1_800_000_000;
function snapshot(patch:Partial<BattleSnapshot>={}):BattleSnapshot {
  return {
    symbol:'BTCUSDT',currency:'USDT',source:'Binance',asOf:now,
    flow:{buy:650_000,sell:350_000,count:80,firstTime:now-58,lastTime:now-1,windowSeconds:60,limited:false,
      buckets:Array.from({length:6},(_,i)=>({start:now-60+i*10,buy:100,sell:50})),
      largest:{time:now-5,side:'buy',amount:50_000,price:100}},
    lastTrade:{id:'999',time:now-1,price:100.01},
    book:{bid:700_000,ask:300_000,bestBid:99.99,bestAsk:100.01,bids:20,asks:20,bandBps:25,limited:false,observedAt:now},
    ...patch
  };
}

test('actual taker buying and near-price bid depth alignment is bullish',()=>{
  const r=evaluateSpotOrderFlow(snapshot(),now);
  assert.equal(r.state,'aligned');assert.equal(r.direction,'long');assert.equal(r.sample,'complete');
  assert.equal(r.takerBuyShare,0.65);assert.equal(r.bidDepthShare,0.7);
});
test('actual taker selling and ask depth alignment is bearish',()=>{
  const s=snapshot({flow:{...snapshot().flow!,buy:300_000,sell:700_000,buckets:Array.from({length:6},(_,i)=>({start:now-60+i*10,buy:50,sell:100}))},book:{...snapshot().book!,bid:250_000,ask:750_000}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'aligned');assert.equal(r.direction,'short');
});
test('opposite taker and book pressure is divergence, not confirmation',()=>{
  const s=snapshot({book:{...snapshot().book!,bid:250_000,ask:750_000}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'divergent');assert.equal(r.direction,'neutral');
});
test('balanced evidence is weak rather than fabricated neutral confirmation',()=>{
  const s=snapshot({flow:{...snapshot().flow!,buy:500_000,sell:500_000},book:{...snapshot().book!,bid:500_000,ask:500_000}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'weak');assert.equal(r.direction,'neutral');
});


test('aggressive buying into ask-heavy depth with no price clearance is only a buyer-absorption candidate',()=>{
  const s=snapshot({book:{...snapshot().book!,bid:250_000,ask:750_000},
    lastTrade:{id:'1000',time:now-1,price:99.99}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'divergent');assert.equal(r.absorption,'buyer_absorption');
});
test('aggressive selling into bid-heavy depth with no downside clearance is only a seller-absorption candidate',()=>{
  const base=snapshot();
  const s=snapshot({flow:{...base.flow!,buy:300_000,sell:700_000,buckets:Array.from({length:6},(_,i)=>({start:now-60+i*10,buy:50,sell:100})),
      largest:{time:now-5,side:'sell',amount:50_000,price:100}},
    book:{...base.book!,bid:750_000,ask:250_000},
    lastTrade:{id:'1001',time:now-1,price:100.01}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'divergent');assert.equal(r.absorption,'seller_absorption');
});

test('a trade less than two seconds after the largest print cannot confirm absorption',()=>{
  const s=snapshot({book:{...snapshot().book!,bid:250_000,ask:750_000},
    lastTrade:{id:'1002',time:now-3,price:99.99},
    flow:{...snapshot().flow!,largest:{time:now-4,side:'buy',amount:50_000,price:100}}});
  assert.equal(evaluateSpotOrderFlow(s,now).absorption,'unavailable');
});
test('a fresh price that clears the large buy print is not buyer absorption',()=>{
  const s=snapshot({book:{...snapshot().book!,bid:250_000,ask:750_000},
    lastTrade:{id:'1003',time:now-1,price:100.02}});
  assert.equal(evaluateSpotOrderFlow(s,now).absorption,'none');
});
test('a stale later trade cannot be used as absorption evidence',()=>{
  const s=snapshot({book:{...snapshot().book!,bid:250_000,ask:750_000},
    lastTrade:{id:'1004',time:now-20,price:99.99}});
  assert.equal(evaluateSpotOrderFlow(s,now).absorption,'unavailable');
});
\ntest('absorption remains unavailable without a fresh later trade price',()=>{
  const s=snapshot({lastTrade:null});
  assert.equal(evaluateSpotOrderFlow(s,now).absorption,'unavailable');
});

test('a one-off aggressive burst without persistent bucket pressure is not aligned',()=>{
  const base=snapshot().flow!;
  const buckets=Array.from({length:6},(_,i)=>({start:now-60+i*10,buy:i===5?500:50,sell:i===5?10:50}));
  const s=snapshot({flow:{...base,buy:900_000,sell:100_000,buckets}});
  const r=evaluateSpotOrderFlow(s,now);
  assert.equal(r.state,'weak');assert.equal(r.direction,'neutral');assert.ok(r.directionalBuckets<4);
});

test('missing, partial, stale and future data are handled explicitly',()=>{
  assert.equal(evaluateSpotOrderFlow(undefined,now).state,'unavailable');
  const s=snapshot({book:null});
  assert.equal(evaluateSpotOrderFlow(s,now).state,'unavailable');
  assert.equal(evaluateSpotOrderFlow(snapshot({asOf:now-20}),now).state,'unavailable');
  const partial=evaluateSpotOrderFlow(snapshot({flow:{...snapshot().flow!,limited:true}}),now);
  assert.equal(partial.sample,'partial');assert.equal(partial.state,'weak');assert.equal(partial.direction,'neutral');
  assert.equal(evaluateSpotOrderFlow(snapshot({book:{...snapshot().book!,observedAt:now+20}}),now).state,'unavailable');
});
