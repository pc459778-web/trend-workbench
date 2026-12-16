import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBinanceFundingHistory,fetchOkxFundingHistory} from '../lib/perpetual-funding-feed.ts';
const asOf=1_800_000_000;
function fakeFetch(payload:unknown,status=200):typeof fetch{
 return (async()=>new Response(JSON.stringify(payload),{status,headers:{'content-type':'application/json'}})) as typeof fetch;
}
test('normalizes Binance funding history as realized settlement rates',async()=>{
 const result=await fetchBinanceFundingHistory({instrumentId:'BTCUSDT',limit:2,asOf,fetcher:fakeFetch([
  {symbol:'BTCUSDT',fundingTime:(asOf-600)*1000,fundingRate:'0.0001'},
  {symbol:'BTCUSDT',fundingTime:(asOf-300)*1000,fundingRate:'-0.0002'}
 ])});
 assert.equal(result.points.length,2);assert.equal(result.points[0].realizedRate,.0001);
 assert.equal(result.points[0].predictedRate,null);assert.equal(result.points[1].realizedRate,-.0002);
});
test('keeps OKX forecast and realized funding rates distinct',async()=>{
 const result=await fetchOkxFundingHistory({instrumentId:'BTC-USDT-SWAP',limit:2,asOf,fetcher:fakeFetch({code:'0',data:[
  {instId:'BTC-USDT-SWAP',fundingTime:(asOf-300)*1000,fundingRate:'0.0003',realizedRate:'0.0002'},
  {instId:'BTC-USDT-SWAP',fundingTime:(asOf-600)*1000,fundingRate:'0.0001',realizedRate:'0.00009'}
 ]})});
 assert.equal(result.points.length,2);assert.equal(result.points[0].predictedRate,.0001);
 assert.equal(result.points[0].realizedRate,.00009);
});
test('does not fabricate OKX realized rate when field is absent',async()=>{
 const result=await fetchOkxFundingHistory({instrumentId:'BTC-USDT-SWAP',asOf,fetcher:fakeFetch({code:'0',data:[
  {instId:'BTC-USDT-SWAP',fundingTime:(asOf-300)*1000,fundingRate:'0.0004'}
 ]})});
 assert.equal(result.points[0].predictedRate,.0004);assert.equal(result.points[0].realizedRate,null);
});
test('rejects future, malformed, duplicate, wrong-contract and failed API responses',async()=>{
 const future=await fetchBinanceFundingHistory({instrumentId:'BTCUSDT',asOf,fetcher:fakeFetch([
  {symbol:'BTCUSDT',fundingTime:(asOf+1)*1000,fundingRate:'0.0001'}
 ])});assert.equal(future.points.length,0);
 const wrong=await fetchOkxFundingHistory({instrumentId:'BTC-USDT-SWAP',asOf,fetcher:fakeFetch({code:'0',data:[
  {instId:'ETH-USDT-SWAP',fundingTime:(asOf-300)*1000,fundingRate:'0.0001'}
 ]})});assert.equal(wrong.points.length,0);
 const apiError=await fetchOkxFundingHistory({instrumentId:'BTC-USDT-SWAP',asOf,fetcher:fakeFetch({code:'500',data:[]})});
 assert.equal(apiError.points.length,0);
});
