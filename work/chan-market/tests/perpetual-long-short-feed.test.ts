import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBinanceGlobalLongShortRatio,fetchOkxLongShortRatio} from '../lib/perpetual-long-short-feed.ts';
const asOf=1_800_000_000;
function fakeFetch(payload:unknown,status=200):typeof fetch{return (async()=>new Response(JSON.stringify(payload),{status,headers:{'content-type':'application/json'}})) as typeof fetch;}
test('normalizes Binance public global account ratios and reported account shares',async()=>{
 const result=await fetchBinanceGlobalLongShortRatio({instrumentId:'BTCUSDT',period:'5m',limit:2,asOf,fetcher:fakeFetch([
  {symbol:'BTCUSDT',timestamp:(asOf-600)*1000,longShortRatio:'1.5',longAccount:'0.6',shortAccount:'0.4'},
  {symbol:'BTCUSDT',timestamp:(asOf-300)*1000,longShortRatio:'1.2',longAccount:'0.545',shortAccount:'0.455'}
 ])});
 assert.equal(result.points.length,2);assert.equal(result.points[0].ratio,1.5);assert.equal(result.points[0].longShare,.6);
 assert.equal(result.points[0].shareBasis,'exchange_reported');assert.equal(result.points[0].timestampBasis,'period_end');
});
test('normalizes OKX all-account and top-trader ratios without fabricating raw shares',async()=>{
 for(const series of ['global-accounts','top-accounts','top-positions'] as const){
  const result=await fetchOkxLongShortRatio({instrumentId:'BTC-USDT-SWAP',period:'5m',series,limit:2,asOf,fetcher:fakeFetch({code:'0',data:[
   [(asOf-600)*1000,'1.5'],[(asOf-300)*1000,'0.5']
  ]})});
  assert.equal(result.points.length,2);assert.equal(result.points[0].ratio,1.5);
  assert.equal(result.points[0].longShare,.6);assert.equal(result.points[0].shortShare,.4);
  assert.equal(result.points[0].shareBasis,'derived_from_ratio');assert.equal(result.points[0].timestampBasis,'unknown');
 }
});
test('rejects future, duplicate, invalid ratio, malformed and wrong contract data',async()=>{
 const future=await fetchBinanceGlobalLongShortRatio({instrumentId:'BTCUSDT',period:'5m',asOf,fetcher:fakeFetch([
  {symbol:'BTCUSDT',timestamp:(asOf+1)*1000,longShortRatio:'1',longAccount:'0.5',shortAccount:'0.5'}
 ])});assert.equal(future.points.length,0);
 const badShares=await fetchBinanceGlobalLongShortRatio({instrumentId:'BTCUSDT',period:'5m',asOf,fetcher:fakeFetch([
  {symbol:'BTCUSDT',timestamp:(asOf-300)*1000,longShortRatio:'1',longAccount:'0.8',shortAccount:'0.5'}
 ])});assert.equal(badShares.points.length,0);
 const wrong=await fetchOkxLongShortRatio({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,fetcher:fakeFetch({code:'0',data:[[(asOf-300)*1000,'0']]})});
 assert.equal(wrong.points.length,0);
 const duplicate=await fetchOkxLongShortRatio({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,fetcher:fakeFetch({code:'0',data:[[(asOf-300)*1000,'1'],[(asOf-300)*1000,'2']]})});
 assert.equal(duplicate.points.length,0);
});
test('detects gaps in public ratio history',async()=>{
 const result=await fetchOkxLongShortRatio({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,fetcher:fakeFetch({code:'0',data:[
  [(asOf-900)*1000,'1'],[(asOf-300)*1000,'2']
 ]})});
 assert.equal(result.gapCount,1);assert.equal(result.missingSlots,1);
});

test('marks ratios stale when the latest observation exceeds two source periods',async()=>{
 const staleBinance=await fetchBinanceGlobalLongShortRatio({instrumentId:'BTCUSDT',period:'5m',asOf,fetcher:fakeFetch([{symbol:'BTCUSDT',timestamp:(asOf-1201)*1000,longShortRatio:'1',longAccount:'0.5',shortAccount:'0.5'}])});
 assert.equal(staleBinance.stale,true);assert.ok((staleBinance.latestAgeSeconds??0)>600);assert.ok(staleBinance.warnings.some(x=>x.includes('过期')));
 const freshOkx=await fetchOkxLongShortRatio({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,fetcher:fakeFetch({code:'0',data:[[(asOf-300)*1000,'1']]})});
 assert.equal(freshOkx.stale,false);assert.equal(freshOkx.latestAgeSeconds,300);
});
