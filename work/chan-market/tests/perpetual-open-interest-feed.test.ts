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
 assert.equal(result.points[1].oiUsd,1100000);assert.equal(result.limited,false);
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
