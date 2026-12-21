import test from 'node:test';
import assert from 'node:assert/strict';
import {createBinancePerpetualUniverseScanner,createOkxPerpetualUniverseScanner,createCachedPerpetualUniverseScanner} from '../lib/perpetual-universe.ts';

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
 {symbol:'XRPUSDT',quoteVolume:'999999999',priceChangePercent:'1',count:999999,closeTime:1}
];
const books=[
 {symbol:'BTCUSDT',bidPrice:'99.99',bidQty:'2',askPrice:'100.01',askQty:'3',time:123456},
 {symbol:'ETHUSDT',bidPrice:'99.99',bidQty:'2',askPrice:'100.01',askQty:'3',time:123456},
 {symbol:'XRPUSDT',bidPrice:'99.99',bidQty:'2',askPrice:'100.01',askQty:'3',time:123456}
];
function scanner(){
 const calls:string[]=[];
 const scan=createBinancePerpetualUniverseScanner(async url=>{calls.push(url);return response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:tickers)},()=>123456);
 return {scan,calls};
}
test('universe scan admits only trading USDT perpetual contracts and ranks deterministically',async()=>{
 const {scan,calls}=scanner();
 const rows=await scan();
 assert.equal(calls.length,3);
 assert.deepEqual(rows.map(x=>x.symbol),['BTCUSDT','ETHUSDT','XRPUSDT']);
 assert.deepEqual(rows.map(x=>x.rank),[1,2,3]);
 assert.ok(rows.every(x=>x.asOf===123456));
 assert.equal(rows[0].bidNotionalUsdt,199.98);
 assert.ok(Math.abs(rows[0].askNotionalUsdt-300.03)<1e-9);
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
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books.map(row=>({...row,time:1})):[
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
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:[
  {symbol:'BTCUSDT',quoteVolume:'90000000',priceChangePercent:'1',count:9000,closeTime:1},
  {symbol:'ETHUSDT',quoteVolume:'90000000',priceChangePercent:'1',count:9000,closeTime:200000}
 ]),()=>123456);
 assert.deepEqual(await scan(),[]);
});

test('universe scan rejects wide, crossed and stale best bid/ask quotes',async()=>{
 const badBooks=[
  {symbol:'BTCUSDT',bidPrice:'99',bidQty:'2',askPrice:'101',askQty:'3',time:123456},
  {symbol:'ETHUSDT',bidPrice:'101',bidQty:'2',askPrice:'100',askQty:'3',time:123456},
  {symbol:'XRPUSDT',bidPrice:'99.99',bidQty:'2',askPrice:'100.01',askQty:'3',time:1}
 ];
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?badBooks:tickers),()=>123456);
 assert.deepEqual(await scan(),[]);
});
test('universe scan rejects missing or non-positive top-of-book quantities',async()=>{
 const badBooks=books.map(row=>({...row,bidQty:'0'}));
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?badBooks:tickers),()=>123456);
 assert.deepEqual(await scan(),[]);
});
test('universe scan rejects invalid maximum spread threshold',async()=>{
 const {scan}=scanner();
 await assert.rejects(()=>scan({maxSpreadBps:0}),/门槛无效/);
});




const okxInstruments=[
  {instId:'BTC-USDT-SWAP',state:'live',settleCcy:'USDT',ctType:'linear',ctVal:'0.01',ctValCcy:'BTC',ctMult:'1'},
  {instId:'ETH-USDT-SWAP',state:'live',settleCcy:'USDT',ctType:'linear',ctVal:'0.1',ctValCcy:'ETH',ctMult:'1'},
  {instId:'BAD-USDT-SWAP',state:'live',settleCcy:'USDC',ctType:'linear',ctVal:'1',ctValCcy:'BAD',ctMult:'1'},
  {instId:'OLD-USDT-SWAP',state:'suspend',settleCcy:'USDT',ctType:'linear',ctVal:'1',ctValCcy:'OLD',ctMult:'1'}
];
const okxTickers=[
  {instId:'BTC-USDT-SWAP',last:'100000',open24h:'95000',volCcy24h:'1000',bidPx:'99990',bidSz:'10',askPx:'100010',askSz:'20',ts:'123456'},
  {instId:'ETH-USDT-SWAP',last:'3000',open24h:'3000',volCcy24h:'10000',bidPx:'2999',bidSz:'10',askPx:'3001',askSz:'10',ts:'123456'},
  {instId:'BAD-USDT-SWAP',last:'1',open24h:'1',volCcy24h:'999999999',bidPx:'1',bidSz:'1',askPx:'1.01',askSz:'1',ts:'123456'},
  {instId:'OLD-USDT-SWAP',last:'1',open24h:'1',volCcy24h:'999999999',bidPx:'1',bidSz:'1',askPx:'1.01',askSz:'1',ts:'123456'}
];
function okxScanner(tickers=okxTickers,instruments=okxInstruments,clock=123456){
  const calls:string[]=[];
  const scan=createOkxPerpetualUniverseScanner(async url=>{
    calls.push(url);
    return response({code:'0',data:url.includes('/public/instruments')?instruments:tickers});
  },()=>clock);
  return {scan,calls};
}

test('OKX US scanner admits only live linear USDT swaps and converts volume and contract depth',async()=>{
  const {scan,calls}=okxScanner();
  const rows=await scan();
  assert.equal(calls.length,2);
  assert.ok(calls.every(url=>url.startsWith('https://us.okx.com/api/v5/')));
  assert.deepEqual(rows.map(row=>row.symbol),['BTCUSDT','ETHUSDT']);
  assert.equal(rows[0].quoteVolume24h,100_000_000);
  assert.equal(rows[0].tradeCount24h,null);
  assert.equal(rows[0].bidNotionalUsdt,9_999);
  assert.equal(rows[0].askNotionalUsdt,20_002);
  assert.ok(rows[0].warnings.some(value=>value.includes('成交笔数')));
});

test('OKX scanner applies turnover, spread and price-change thresholds without inventing trade counts',async()=>{
  const {scan}=okxScanner();
  const rows=await scan({minQuoteVolume24h:100_000_000,maxSpreadBps:3});
  assert.deepEqual(rows.map(row=>row.symbol),['BTCUSDT']);
  assert.equal(rows[0].tradeCount24h,null);
});

test('OKX scanner rejects stale quotes and malformed API envelopes',async()=>{
  const stale=okxScanner(okxTickers.map(row=>({...row,ts:'1'})));
  assert.deepEqual(await stale.scan(),[]);
  const broken=createOkxPerpetualUniverseScanner(async()=>response({code:'500',data:[]}),()=>123456);
  await assert.rejects(()=>broken(),/格式异常/);
});

test('cached universe scan reuses a fresh result for identical thresholds',async()=>{
 let calls=0,clock=1000;
 const base=createBinancePerpetualUniverseScanner(async url=>{calls++;return response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:tickers)},()=>clock);
 const scan=createCachedPerpetualUniverseScanner(base,15_000,()=>clock);
 const first=await scan(),second=await scan();
 assert.equal(calls,3);
 assert.deepEqual(second,first);
});
test('cached universe scan expires after its short TTL and separates threshold keys',async()=>{
 let calls=0,clock=1000;
 const base=createBinancePerpetualUniverseScanner(async url=>{calls++;return response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:tickers)},()=>clock);
 const scan=createCachedPerpetualUniverseScanner(base,15_000,()=>clock);
 await scan();await scan({minQuoteVolume24h:20_000_000});
 assert.equal(calls,6);
 clock+=15_001;await scan();
 assert.equal(calls,9);
});
test('cached universe scan coalesces concurrent requests and does not cache failures',async()=>{
 let calls=0,fail=true;
 const base=createBinancePerpetualUniverseScanner(async url=>{
  calls++;
  if(fail)throw new Error('temporary upstream failure');
  return response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:tickers);
 },()=>123456);
 const scan=createCachedPerpetualUniverseScanner(base);
 await assert.rejects(()=>scan(),/temporary upstream failure/);
 fail=false;
 const [a,b]=await Promise.all([scan(),scan()]);
 assert.equal(calls,6);
 assert.deepEqual(a,b);
});
test('cached universe scanner rejects invalid cache TTL',()=>{
 assert.throws(()=>createCachedPerpetualUniverseScanner(undefined,0),/缓存时长无效/);
});

test('universe scan skips invalid duplicate ticker rows and keeps the first valid row',async()=>{
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:[
  {symbol:'XRPUSDT',quoteVolume:'NaN',priceChangePercent:'1',count:10000,closeTime:123456},
  {symbol:'XRPUSDT',quoteVolume:'25000000',priceChangePercent:'2',count:12000,closeTime:123456},
  {symbol:'XRPUSDT',quoteVolume:'99000000',priceChangePercent:'3',count:15000,closeTime:123456}
 ]),()=>123456);
 const rows=await scan();
 assert.equal(rows.length,1);
 assert.equal(rows[0].symbol,'XRPUSDT');
 assert.equal(rows[0].quoteVolume24h,25000000);
});

test('universe scan excludes extreme 24-hour price dislocations by default',async()=>{
 const scan=createBinancePerpetualUniverseScanner(async url=>response(url.includes('exchangeInfo')?{symbols:info}:url.includes('bookTicker')?books:[
  {symbol:'BTCUSDT',quoteVolume:'90000000',priceChangePercent:'65',count:90000,closeTime:123456},
  {symbol:'ETHUSDT',quoteVolume:'50000000',priceChangePercent:'-4.2',count:50000,closeTime:123456},
  {symbol:'XRPUSDT',quoteVolume:'50000000',priceChangePercent:'3.1',count:40000,closeTime:123456}
 ]),()=>123456);
 const rows=await scan();
 assert.deepEqual(rows.map(row=>row.symbol),['ETHUSDT','XRPUSDT']);
 const permissive=await scan({maxAbsPriceChangePct24h:80});
 assert.equal(permissive[0].symbol,'BTCUSDT');
});


test('OKX scanner preserves exact instrument IDs and scans beyond 100 eligible contracts',async()=>{
  const instruments=Array.from({length:101},(_,i)=>{
    const base=`ASSET${String(i).padStart(3,'0')}`;
    return {
      instId:`${base}-USDT-SWAP`,
      state:'live',
      settleCcy:'USDT',
      ctType:'linear',
      ctVal:'1',
      ctValCcy:base,
      ctMult:'1'
    };
  });
  const tickers=instruments.map(row=>({
    instId:row.instId,
    last:'100',
    open24h:'100',
    volCcy24h:'200000',
    bidPx:'99.99',
    bidSz:'10',
    askPx:'100.01',
    askSz:'10',
    ts:'123456'
  }));
  const {scan}=okxScanner(tickers,instruments);
    assert.equal((await scan()).length,100);
  const rows=await scan({limit:200});
  assert.equal(rows.length,101);
  assert.equal(rows[0].instId,'ASSET000-USDT-SWAP');
  assert.equal(rows[0].settleCcy,'USDT');
  assert.equal(rows[0].contractType,'linear');
  assert.equal(new Set(rows.map(row=>row.instId)).size,101);
});
