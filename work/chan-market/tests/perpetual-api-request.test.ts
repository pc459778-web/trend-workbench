import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePerpetualApiRequest} from '../lib/perpetual-api-request.ts';
test('accepts venue-specific OI request limits and period labels',()=>{
 const binance=parsePerpetualApiRequest('/api/perpetual/open-interest',new URLSearchParams({venue:'Binance',instrumentId:'BTCUSDT',period:'1h',limit:'500'}));
 assert.equal(binance.request?.kind,'open-interest');
 const okx=parsePerpetualApiRequest('/api/perpetual/open-interest',new URLSearchParams({venue:'OKX',instrumentId:'BTC-USDT-SWAP',period:'1H',limit:'100'}));
 assert.equal(okx.request?.kind,'open-interest');
});
test('accepts historical funding query with exchange-specific caps',()=>{
 assert.equal(parsePerpetualApiRequest('/api/perpetual/funding-history',new URLSearchParams({venue:'Binance',instrumentId:'BTCUSDT',limit:'1000'})).request?.kind,'funding-history');
 assert.equal(parsePerpetualApiRequest('/api/perpetual/funding-history',new URLSearchParams({venue:'OKX',instrumentId:'BTC-USDT-SWAP',limit:'400'})).request?.kind,'funding-history');
});
test('rejects wrong venue, instrument, period, and unsafe limits before network access',()=>{
 const cases:Record<string,string>[]=[
  {venue:'Binance',instrumentId:'BTC-USDT-SWAP'},
  {venue:'OKX',instrumentId:'BTCUSDT'},
  {venue:'other',instrumentId:'BTCUSDT'},
  {venue:'Binance',instrumentId:'BTCUSDT',period:'2m'},
  {venue:'OKX',instrumentId:'BTC-USDT-SWAP',limit:'101'},
  {venue:'Binance',instrumentId:'BTCUSDT',limit:'1'}
 ];
 for(const params of cases){
  const result=parsePerpetualApiRequest('/api/perpetual/open-interest',new URLSearchParams(params));
  assert.equal(result.request,null);assert.equal(result.error?.status,400);
 }
});
test('rejects unknown route',()=>{
 const result=parsePerpetualApiRequest('/api/perpetual/nope',new URLSearchParams());
 assert.equal(result.request,null);assert.equal(result.error?.status,404);
});

test('accepts public long-short ratio routes with exchange-specific series permissions',()=>{
 const binance=parsePerpetualApiRequest('/api/perpetual/long-short-ratio',new URLSearchParams({venue:'Binance',instrumentId:'BTCUSDT',period:'5m',limit:'100'}));
 assert.equal(binance.request?.kind,'long-short-ratio');
 const okx=parsePerpetualApiRequest('/api/perpetual/long-short-ratio',new URLSearchParams({venue:'OKX',instrumentId:'BTC-USDT-SWAP',period:'1H',series:'top-positions',limit:'100'}));
 assert.equal(okx.request?.kind,'long-short-ratio');
 const privateTop=parsePerpetualApiRequest('/api/perpetual/long-short-ratio',new URLSearchParams({venue:'Binance',instrumentId:'BTCUSDT',series:'top-accounts'}));
 assert.equal(privateTop.request,null);assert.equal(privateTop.error?.status,403);
});
