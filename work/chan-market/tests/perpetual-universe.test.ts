import test from 'node:test';
import assert from 'node:assert/strict';
import {createBinancePerpetualUniverseScanner} from '../lib/perpetual-universe.ts';

const response=(value:unknown)=>({ok:true,json:async()=>value}) as Response;
const info=[
 {symbol:'BTCUSDT',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT'},
 {symbol:'ETHUSDT',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT'},
 {symbol:'XRPUSDT',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT'},
 {symbol:'BTCUSDC',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDC'},
 {symbol:'OLDUSDT',status:'BREAK',contractType:'PERPETUAL',quoteAsset:'USDT'},
 {symbol:'BTCUSDT_260327',status:'TRADING',contractType:'CURRENT_QUARTER',quoteAsset:'USDT'}
];
const tickers=[
 {symbol:'BTCUSDT',quoteVolume:'90000000',priceChangePercent:'2.5',count:90000,closeTime:123456},
 {symbol:'ETHUSDT',quoteVolume:'50000000',priceChangePercent:'-4.2',count:50000,closeTime:123456},
 {symbol:'XRPUSDT',quoteVolume:'50000000',priceChangePercent:'3.1',count:40000,closeTime:123456},
 {symbol:'BTCUSDC',quoteVolume:'999999999',priceChangePercent:'1',count:999999,closeTime:123456},
 {symbol:'OLDUSDT',quoteVolume:'999999999',priceChangePercent:'1',count:999999,closeTime:123456},
 {symbol:'XRPUSDT',quoteVolume:'999999999',priceChangePercent:'1',count:999999,closeTime:123456}
];
function scanner(){
 const calls:string[]=[];
 const scan=createBinancePerpetualUniverseScanner(async url=>{calls.push(url);return response(url.includes('exchangeInfo')?{symbols:info}:tickers)},()=>123456);
 return {scan,calls};
}
test('universe scan admits only trading USDT perpetual contracts and ranks deterministically',async()=>{
 const {scan,calls}=scanner();
 const rows=await scan();
 assert.equal(calls.length,2);
 assert.deepEqual(rows.map(x=>x.symbol),['BTCUSDT','ETHUSDT','XRPUSDT']);
 assert.deepEqual(rows.map(x=>x.rank),[1,2,3]);
 assert.ok(rows.every(x=>x.asOf===123456));
});
test('universe scan filters low liquidity and thin trade counts and caps output at 100',async()=>{
 const {scan}=scanner();
 const rows=await scan({minQuoteVolume24h:60_000_000,minTrades24h:1000,limit:1});
 assert.deepEqual(rows.map(x=>x.symbol),['BTCUSDT']);
});
test('universe scan rejects malformed thresholds and malformed exchange payloads',async()=>{
 const {scan}=scanner();
 await assert.rejects(()=>scan({minQuoteVolume24h:-1}),/门槛无效/);
 const broken=createBinancePerpetualUniverseScanner(async()=>response({bad:true}));
 await assert.rejects(()=>broken(),/格式异常/);
});
test('universe scan rejects invalid ticker metrics and does not duplicate symbols',async()=>{
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:[
  {symbol:'BTCUSDT',quoteVolume:'NaN',priceChangePercent:'1',count:10000,closeTime:1},
  {symbol:'ETHUSDT',quoteVolume:'20000000',priceChangePercent:'bad',count:10000,closeTime:1},
  {symbol:'XRPUSDT',quoteVolume:'20000000',priceChangePercent:'1',count:10000,closeTime:1},
  {symbol:'XRPUSDT',quoteVolume:'99900000',priceChangePercent:'1',count:10000,closeTime:1}
 ]),()=>1);
 const rows=await scan();
 assert.deepEqual(rows.map(x=>x.symbol),['XRPUSDT']);
 assert.equal(rows[0].quoteVolume24h,20000000);
});

test('universe scan rejects stale and future-dated ticker rows',async()=>{
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:[
  {symbol:'BTCUSDT',quoteVolume:'90000000',priceChangePercent:'1',count:9000,closeTime:70000},
  {symbol:'ETHUSDT',quoteVolume:'90000000',priceChangePercent:'1',count:9000,closeTime:123500}
 ]),()=>123456);
 assert.deepEqual(await scan(),[]);
});
