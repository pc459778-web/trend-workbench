import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBinanceOpenInterestHistory,fetchOkxOpenInterestHistory} from '../lib/perpetual-open-interest-feed.ts';
const asOf=1_800_000_000;
function fakeFetch(payload:unknown,status=200):typeof fetch{
 return (async()=>new Response(JSON.stringify(payload),{status,headers:{'content-type':'application/json'}})) as typeof fetch;
}
test('normalizes Binance OI USD values and millisecond period-end timestamps',async()=>{
 const result=await fetchBinanceOpenInterestHistory({instrumentId:'BTCUSDT',period:'5m',limit:2,asOf,
  fetcher:fakeFetch([
   {symbol:'BTCUSDT',timestamp:(asOf-600)*1000,sumOpenInterest:'10',sumOpenInterestValue:'1000000'},
   {symbol:'BTCUSDT',timestamp:(asOf-300)*1000,sumOpenInterest:'11',sumOpenInterestValue:'1100000'}
  ])});
 assert.equal(result.points.length,2);assert.equal(result.points[0].periodTime,asOf-600);assert.equal(result.points[0].timestampBasis,'candle_close');
 assert.equal(result.points[1].oiUsd,1100000);assert.equal(result.limited,true);
});
test('normalizes OKX fourth tuple field as USD, not coin-denominated OI',async()=>{
 const result=await fetchOkxOpenInterestHistory({instrumentId:'BTC-USDT-SWAP',period:'5m',limit:2,asOf,
  fetcher:fakeFetch({code:'0',data:[
   [(asOf-300)*1000,'1000','0.1','10000'],
   [(asOf-600)*1000,'900','0.09','9000']
  ]})});
 assert.equal(result.points.length,2);assert.equal(result.points[0].oiUsd,9000);
 assert.equal(result.points[1].oiUsd,10000);assert.equal(result.points[0].periodTime,asOf-600);assert.equal(result.points[0].timestampBasis,'unknown');
});
test('rejects invalid, future and duplicate exchange records',async()=>{
 const binance=await fetchBinanceOpenInterestHistory({instrumentId:'BTCUSDT',period:'5m',asOf,
  fetcher:fakeFetch([{symbol:'BTCUSDT',timestamp:(asOf+1)*1000,sumOpenInterest:'10',sumOpenInterestValue:'1000'}])});
 assert.equal(binance.points.length,0);assert.ok(binance.warnings.length);
 const okx=await fetchOkxOpenInterestHistory({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,
  fetcher:fakeFetch({code:'0',data:[[(asOf-300)*1000,'100','0.1','10000'],[(asOf-300)*1000,'100','0.1','10000']]})});
 assert.equal(okx.points.length,0);
});
test('fails closed on HTTP errors, malformed payloads and unsafe query limits',async()=>{
 const http=await fetchBinanceOpenInterestHistory({instrumentId:'BTCUSDT',period:'5m',asOf,fetcher:fakeFetch({},429)});
 assert.equal(http.points.length,0);
 const malformed=await fetchOkxOpenInterestHistory({instrumentId:'BTC-USDT-SWAP',period:'5m',asOf,fetcher:fakeFetch({code:'500',data:[]})});
 assert.equal(malformed.points.length,0);
 const limit=await fetchOkxOpenInterestHistory({instrumentId:'BTC-USDT-SWAP',period:'5m',limit:101,asOf,fetcher:fakeFetch({code:'0',data:[]})});
 assert.equal(limit.points.length,0);assert.match(limit.warnings[0],/参数无效/);
});

test('reports missing Binance OI periods instead of treating sparse samples as continuous',async()=>{
 const result=await fetchBinanceOpenInterestHistory({instrumentId:'BTCUSDT',period:'5m',limit:3,asOf,
  fetcher:fakeFetch([
   {symbol:'BTCUSDT',timestamp:(asOf-900)*1000,sumOpenInterest:'10',sumOpenInterestValue:'1000000'},
   {symbol:'BTCUSDT',timestamp:(asOf-600)*1000,sumOpenInterest:'11',sumOpenInterestValue:'1100000'},
   {symbol:'BTCUSDT',timestamp:(asOf-300)*1000,sumOpenInterest:'12',sumOpenInterestValue:'1200000'}
  ])});
 assert.equal(result.gapCount,0);assert.equal(result.missingSlots,0);assert.equal(result.coveragePct,100);
 const sparse=await fetchBinanceOpenInterestHistory({instrumentId:'BTCUSDT',period:'5m',limit:3,asOf,
  fetcher:fakeFetch([
   {symbol:'BTCUSDT',timestamp:(asOf-1200)*1000,sumOpenInterest:'10',sumOpenInterestValue:'1000000'},
   {symbol:'BTCUSDT',timestamp:(asOf-600)*1000,sumOpenInterest:'11',sumOpenInterestValue:'1100000'},
   {symbol:'BTCUSDT',timestamp:(asOf-300)*1000,sumOpenInterest:'12',sumOpenInterestValue:'1200000'}
  ])});
 assert.equal(sparse.gapCount,1);assert.equal(sparse.missingSlots,1);assert.ok(Math.abs((sparse.coveragePct??0)-66.6667)<0.001);
});

test('accepts the official uppercase OKX hourly period identifiers',async()=>{
 const result=await fetchOkxOpenInterestHistory({instrumentId:'BTC-USDT-SWAP',period:'1H',limit:2,asOf,
  fetcher:fakeFetch({code:'0',data:[
   [(asOf-7200)*1000,'1000','0.1','10000'],
   [(asOf-3600)*1000,'1100','0.11','11000']
  ]})});
 assert.equal(result.points.length,2);assert.equal(result.expectedIntervalSeconds,3600);
});
