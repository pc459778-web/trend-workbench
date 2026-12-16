import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpotFlowArchive} from '../../local-workbench/spot-flow-archive.mjs';
import {evaluateSpotOrderFlow} from '../lib/spot-order-flow.ts';
import type {BattleSnapshot} from '../lib/battle-tape.ts';

const start=1_800_000_000;
function sample(asOf=start,source='Binance'){
  return {symbol:'BTCUSDT',source,asOf,
    flow:{buy:1200,sell:600,count:12,firstTime:asOf-55,lastTime:asOf-1,limited:false,
      buckets:Array.from({length:6},(_,i)=>({start:asOf-60+i*10,buy:200,sell:100})),
      largest:{time:asOf-2,side:'buy',amount:500,price:100}},
    book:{bid:700,ask:300,bestBid:99.99,bestAsk:100.01,bids:8,asks:7,bandBps:25,observedAt:asOf,limited:false},
    lastTrade:{id:'123',time:asOf-1,price:100.01}};
}

test('stores and replays bounded public spot snapshots for one venue and symbol',()=>{
  let now=start;
  const archive=createSpotFlowArchive({filename:':memory:',now:()=>now});
  try{
    assert.deepEqual(archive.append(sample()),{stored:true});
    now+=5;assert.deepEqual(archive.append(sample(now)),{stored:true});
    const result=archive.read({symbol:'BTCUSDT',source:'Binance',before:now+1,limit:20});
    assert.equal(result.reason,'ok');assert.equal(result.rows.length,2);
    assert.equal(result.rows[0].source,'Binance');assert.equal(result.rows[1].asOf,now);
    assert.equal(result.rows[1].flow!.windowSeconds,60);assert.equal(result.rows[1].flow!.largest.price,100);
    assert.equal(result.rows[1].book!.bandBps,25);assert.equal(result.rows[1].book!.bids,8);
    assert.equal(result.rows[1].lastTrade!.price,100.01);
    assert.equal(archive.read({symbol:'BTCUSDT',source:'OKX',before:now+1}).rows.length,0);
  }finally{archive.close();}
});

test('rejects stale, future, malformed and cross-time snapshot data',()=>{
  let now=start;const archive=createSpotFlowArchive({filename:':memory:',now:()=>now});
  try{
    assert.equal(archive.append(sample(now-21)).reason,'invalid_or_stale');
    assert.equal(archive.append(sample(now+2)).reason,'invalid_or_stale');
    const broken=sample();broken.flow.buckets[0].buy=-1;
    assert.equal(archive.append(broken).reason,'invalid_or_stale');
    const wrong=sample();wrong.book.observedAt=now-30;
    assert.equal(archive.append(wrong).reason,'invalid_or_stale');
    const wrongBucketTime=sample();wrongBucketTime.flow.buckets[2].start+=1;
    assert.equal(archive.append(wrongBucketTime).reason,'invalid_or_stale');
    const wrongBucketTotal=sample();wrongBucketTotal.flow.buckets[0].sell+=1;
    assert.equal(archive.append(wrongBucketTotal).reason,'invalid_or_stale');
    assert.throws(()=>createSpotFlowArchive({filename:':memory:',maxRows:0}),RangeError);
    assert.equal(archive.read({symbol:'BTCUSDT',source:'Binance',before:now+1,limit:501}).reason,'invalid_query');
  }finally{archive.close();}
});

test('prunes data older than seven days and enforces a hard row cap',()=>{
  let now=start;const archive=createSpotFlowArchive({filename:':memory:',now:()=>now,maxRows:2});
  try{
    archive.append(sample(now));
    now+=5;archive.append(sample(now));
    now+=5;archive.append(sample(now));
    assert.equal(archive.read({symbol:'BTCUSDT',source:'Binance',before:now+1,limit:10}).rows.length,2);
    now+=7*24*60*60+1;
    assert.equal(archive.read({symbol:'BTCUSDT',source:'Binance',before:now+1,limit:10}).rows.length,0);
  }finally{archive.close();}
});

test('archived snapshots replay through the same spot-flow evaluator without look-ahead',()=>{
  let now=start;const archive=createSpotFlowArchive({filename:':memory:',now:()=>now});
  try{
    const original=sample();
    assert.deepEqual(archive.append(original),{stored:true});
    const row=archive.read({symbol:'BTCUSDT',source:'Binance',before:start+1,limit:10}).rows[0];
    const replay={...row,currency:'USDT'} as BattleSnapshot;
    const result=evaluateSpotOrderFlow(replay,row.asOf);
    assert.equal(result.state,'aligned');
    assert.equal(result.direction,'long');
    assert.equal(result.asOf,row.asOf-1);
    assert.ok(result.asOf<=row.asOf);
    assert.equal(result.directionalBuckets,6);
    assert.equal(evaluateSpotOrderFlow(replay,row.asOf-2).state,'unavailable');
  }finally{archive.close();}
});
