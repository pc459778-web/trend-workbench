import test from 'node:test';
import assert from 'node:assert/strict';
import {createPerpClient} from '../lib/perp-data.ts';
import {normalizePerpSymbol,PERP_INSTRUMENTS,perpSource,searchEquityPerpetuals,searchPerpetuals} from '../lib/perp-catalog.ts';
import {decodeLiveCandles,getLiveTarget,subscribeLiveCandles} from '../lib/live-stream.ts';
import {acceptLiveCandle,liveCandleKey} from '../lib/live-candle.ts';

const start=Date.UTC(2026,10,25,14), now=start+30000, pair='BTCUSDT',symbol=pair+'-PERP';
const meta={symbol:pair,baseCoin:'BTC',quoteCoin:'USDT',settleCoin:'USDT',contractType:'LinearPerpetual',status:'Trading'};
const backupMeta={symbol:pair,pair,baseAsset:'BTC',quoteAsset:'USDT',marginAsset:'USDT',contractType:'PERPETUAL',status:'TRADING'};
const kline=(t:number)=>[String(t),'10','12','9','11','150','1600'];
const envelope=(list:unknown[],category='linear')=>Response.json({retCode:0,time:now,result:{category,symbol:pair,list}});

test('perpetual catalog keeps contract symbols distinct and supports asset and Chinese names',()=>{
  assert.deepEqual(PERP_INSTRUMENTS.slice(0,2).map(i=>i.id),['perp:BTCUSDT-PERP','perp:ETHUSDT-PERP']);
  for(const alias of ['btc','BTC/USDT','BTCUSDT-PERP'])assert.equal(normalizePerpSymbol(alias),symbol);
  assert.equal(normalizePerpSymbol('BTCUSD-PERP'),null);
  assert.deepEqual(searchPerpetuals('以太坊').map(i=>i.symbol),['ETHUSDT-PERP']);
});

test('equity perps preserve the KRX and ADR identities, compact symbols and company aliases',()=>{
  assert.match(searchEquityPerpetuals('SKHYNIXUSDT')[0].name,/韩股/);
  assert.match(searchEquityPerpetuals('SKHY/USDT')[0].name,/ADR.*美股/);
  assert.equal(searchEquityPerpetuals('英伟达')[0].symbol,'NVDAUSDT-PERP');
  assert.equal(searchEquityPerpetuals('BTC').length,0);
});

test('equity candles and history require the exact listed equity region and TradFi contract type',async()=>{
  const equityPair='SKHYNIXUSDT';
  for(const [type,region,valid] of [
    ['TRADIFI_PERPETUAL','KR_EQUITY',true],['PERPETUAL','COIN',false],['TRADIFI_PERPETUAL','EQUITY',false],
  ] as const){
    const client=createPerpClient(async input=>{
      const url=new URL(String(input));
      assert.equal(url.host,'fapi.binance.com');
      if(url.pathname.endsWith('/exchangeInfo'))return Response.json({symbols:[{...backupMeta,symbol:equityPair,pair:equityPair,
        baseAsset:'SKHYNIX',contractType:type,underlyingType:region}]});
      assert.equal(url.searchParams.get('symbol'),equityPair);
      const t=url.searchParams.has('endTime')?start-60000:start;
      return Response.json([[...kline(t).slice(0,6),t+59999]]);
    },()=>now);
    if(!valid){await assert.rejects(client.getPerpCandles(equityPair,'1m'));continue;}
    const data=await client.getPerpCandles(equityPair,'1m');
    assert.equal(data.source,perpSource('binance',equityPair));
    assert.equal(getLiveTarget(data)?.pair,equityPair);
    assert.equal((await client.getPerpHistory(equityPair,'1m',1,start/1000,data.source,data.adjustment))?.length,1);
    assert.equal(await client.getPerpHistory(equityPair,'1m',1,start/1000,perpSource('bybit',equityPair),data.adjustment),null);
  }
});

test('verified linear data sorts native trade bars, keeps base volume, and pages strictly on the active contract feed',async()=>{
  let metadataChecks=0,archiveCalls=0;
  const client=createPerpClient(async input=>{
    const url=new URL(String(input));
    assert.equal(url.hostname,'api.bybit.com');
    assert.equal(url.searchParams.get('category'),'linear');
    assert.equal(url.searchParams.get('symbol'),pair);
    if(url.pathname.endsWith('/instruments-info')){metadataChecks++;return envelope([meta]);}
    assert.equal(url.pathname,'/v5/market/kline');
    assert.equal(url.searchParams.get('interval'),'1');
    if(url.searchParams.has('end')){
      archiveCalls++;
      assert.equal(url.searchParams.get('end'),String(start-60000-1));
      return envelope([kline(start-60000),kline(start-120000)]);
    }
    return envelope([kline(start),kline(start-60000)]);
  },()=>now);
  const data=await client.getPerpCandles(symbol,'1m',2);
  assert.equal(data.source,perpSource('bybit',pair));
  assert.equal(data.instrument.market,'perp');
  assert.deepEqual(data.candles.map(c=>[c.time,c.volume,c.closed]),[[(start-60000)/1000,150,true],[start/1000,150,false]]);
  const before=data.candles[0].time;
  const page=await client.getPerpHistory(symbol,'1m',2,before,data.source,data.adjustment);
  assert.deepEqual(page?.map(c=>c.time),[(start-120000)/1000]);
  for(const source of ['Bybit 公共现货行情 · BTCUSDT',perpSource('bybit','ETHUSDT')]){
    assert.equal(await client.getPerpHistory(symbol,'1m',2,before,source,data.adjustment),null);
  }
  assert.equal(await client.getPerpHistory(symbol,'1m',2,before,data.source,'mark price'),null);
  assert.equal(metadataChecks,1);assert.equal(archiveCalls,1);
});

test('a spot, expiring or differently margined product cannot back the chart; fallback verifies a different perpetual venue',async()=>{
  for (const change of [{contractType:'LinearFutures'},{settleCoin:'USDC'},{baseCoin:'ETH'},{status:'Settled'}]){
    const client=createPerpClient(async input=>{
      const url=new URL(String(input));
      if(url.hostname==='api.bybit.com'){
        assert.ok(url.pathname.endsWith('/instruments-info'));
        return envelope([{...meta,...change}]);
      }
      if(url.pathname.endsWith('/exchangeInfo'))return Response.json({symbols:[backupMeta]});
      assert.equal(url.pathname,'/fapi/v1/klines');
      return Response.json([[...kline(start).slice(0,6),start+59999]]);
    },()=>now);
    const result=await client.getPerpCandles(symbol,'1m',1);
    assert.equal(result.source,perpSource('binance',pair));
    assert.equal(result.candles.length,1);
  }
});

test('malformed data and identity drift fail instead of being accepted as last trades',async()=>{
  for(const wrong of [envelope([kline(start)],'spot'),envelope([kline(start+1000)]),envelope([kline(start),kline(start)])]){
    const client=createPerpClient(async input=>{
      const url=new URL(String(input));
      if(url.hostname!=='api.bybit.com')return new Response(null,{status:503});
      return url.pathname.endsWith('/instruments-info')?envelope([meta]):wrong;
    },()=>now);
    await assert.rejects(client.getPerpCandles(symbol,'1m'));
  }
});

test('socket address, venue, and display overlay are bound to the REST product, independently from the same spot symbol',async()=>{
  const client=createPerpClient(async input=>String(input).includes('instruments-info')?envelope([meta]):envelope([kline(start)]),()=>now);
  const data=await client.getPerpCandles(symbol,'1m',1);
  const target=getLiveTarget(data)!;
  assert.equal(target.product,'linear-perpetual');
  assert.equal(getLiveTarget({...data,source:'Bybit 公共现货行情 · BTCUSDT'}),null);
  const addresses:string[]=[];
  for(const item of [target,{...target,provider:'binance' as const}]){
    const stop=subscribeLiveCandles(item,{onCandle(){},onStatus(){}},url=>{
      addresses.push(url);return {close(){}} as WebSocket;
    });
    stop();
  }
  assert.deepEqual(addresses,['wss://stream.bybit.com/v5/public/linear','wss://fstream.binance.com/market/ws/btcusdt@kline_1m']);
  const message={type:'snapshot',topic:'kline.1.BTCUSDT',ts:now,data:[{interval:'1',start,open:'10',low:'9',high:'12',close:'11.5',volume:'151',confirm:false}]};
  const [event]=decodeLiveCandles(target,message,now);
  const update={key:liveCandleKey(data),...event};
  assert.equal(acceptLiveCandle(data,null,update,now),true);
  assert.equal(acceptLiveCandle({...data,instrument:{...data.instrument,id:'crypto:'+pair,market:'crypto',symbol:pair}},null,update,now),false);
});
