import test from 'node:test';
import assert from 'node:assert/strict';
import { createCryptoClient, CryptoDataError, aggregateCryptoMonths } from '../lib/crypto-sources.ts';
import type { Candle } from '../lib/market-types';

const now=()=>Date.UTC(2026,10,13,6,0,30);
const reply=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
function okxDirectory(){return {code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USDT',instId:'BTC-USDT'},{state:'live',baseCcy:'ETH',quoteCcy:'USDT',instId:'ETH-USDT'}]};}
function okxRows(n:number){return Array.from({length:n},(_,i)=>[String(now()-30000-i*60000),'100','102','99','101','2','202','202',i===0?'0':'1']);}

test('403 falls back to independent OKX and paginates 800 real-format 1m bars, preserving USDT and confirmation',async()=>{
  let binanceRequests=0,pages=0;const history=okxRows(900);
  const client=createCryptoClient(async url=>{
    const u=new URL(url);
    if(u.hostname==='data-api.binance.vision'){binanceRequests++;return reply({},403);}
    assert.equal(u.hostname,'www.okx.com');
    if(u.pathname.includes('instruments'))return reply(okxDirectory());
    assert.equal(u.searchParams.get('bar'),'1m');assert.equal(u.searchParams.get('instId'),'BTC-USDT');pages++;
    const after=Number(u.searchParams.get('after')||Infinity),limit=Number(u.searchParams.get('limit'));
    return reply({code:'0',data:history.filter(r=>Number(r[0])<after).slice(0,limit)});
  },now);
  const data=await client.getCryptoCandles('BTCUSDT','1m',800);
  assert.equal(data.candles.length,800);assert.equal(pages,3);assert.equal(data.instrument.exchange,'OKX');
  assert.equal(data.instrument.currency,'USDT');assert.equal(data.instrument.symbol,'BTCUSDT');
  assert.equal(data.candles.at(-1)!.closed,false);assert.ok(data.candles.slice(0,-1).every(c=>c.closed));
  assert.ok(data.candles.every((c,i,a)=>i===0||c.time>a[i-1].time));
  await client.getCryptoCandles('BTCUSDT','1m',100);assert.equal(binanceRequests,1,'healthy source should be reused');
});

test('search falls back to a live directory and Chinese BTC name retains its actual venue',async()=>{
  const client=createCryptoClient(async url=>url.includes('binance')?reply({},403):reply(okxDirectory()),now);
  const results=await client.searchCrypto('比特币');
  assert.equal(results[0].symbol,'BTCUSDT');assert.equal(results[0].exchange,'OKX');
  assert.equal(results[0].currency,'USDT');
});

test('USD-only listings are never relabeled as BTCUSDT',async()=>{
  const client=createCryptoClient(async url=>{
    if(url.includes('binance'))return reply({symbols:[{symbol:'BTCUSD',status:'TRADING',baseAsset:'BTC',quoteAsset:'USD'}]});
    if(url.includes('okx'))return reply({code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USD',instId:'BTC-USD'}]});
    if(url.includes('bitget'))return reply(bitgetDirectory('USD'));
    if(url.includes('bybit'))return reply({retCode:0,result:{category:'spot',list:[{symbol:'BTCUSD',baseCoin:'BTC',quoteCoin:'USD',status:'Trading'}]}});
    return reply({error:[],result:{XXBTZUSD:{altname:'XBTUSD',wsname:'XBT/USD',status:'online'}}});
  },now);
  await assert.rejects(client.getCryptoCandles('BTCUSDT','1h'),e=>e instanceof CryptoDataError&&e.status===404);
});

test('Kraken backup maps XBT to BTC only, retains quote and excludes its current candle',async()=>{
  const history=Array.from({length:30},(_,i)=>[Math.floor(now()/1000)-3000+i*60,'100','103','99','102','101','3',2]);
  const client=createCryptoClient(async url=>{
    if(!url.includes('api.kraken.com'))return reply({},403);
    if(url.includes('AssetPairs'))return reply({error:[],result:{XBTUSDT:{altname:'XBTUSDT',wsname:'XBT/USDT',status:'online'}}});
    assert.ok(url.includes('pair=XBTUSDT'));assert.ok(url.includes('interval=1'));
    return reply({error:[],result:{XBTUSDT:history,last:123}});
  },now);
  const data=await client.getCryptoCandles('BTCUSDT','1m',100);
  assert.equal(data.instrument.exchange,'Kraken');assert.equal(data.instrument.currency,'USDT');
  assert.equal(data.candles.at(-1)!.closed,false);assert.ok(data.candles.slice(0,-1).every(c=>c.closed));
  assert.equal(data.candles[0].volume,3);
});

test('OKX calendar month uses 1Mutc and respects the returned completion flag',async()=>{
  const client=createCryptoClient(async url=>{
    if(url.includes('binance'))return reply({},403);
    if(url.includes('instruments'))return reply(okxDirectory());
    assert.equal(new URL(url).searchParams.get('bar'),'1Mutc');
    return reply({code:'0',data:Array.from({length:12},(_,i)=>[String(Date.UTC(2026,10-i,1)),'100','102','99','101','20','2020','2020',i?'1':'0'])});
  },now);
  const data=await client.getCryptoCandles('ETHUSDT','1M',100);
  assert.equal(data.candles.length,12);assert.equal(data.candles.at(-1)!.closed,false);
});

test('calendar-month aggregation omits truncated/gapped old months and preserves the open current month',()=>{
  const end=Date.UTC(2026,2,10,12);
  const daily:Candle[]=Array.from({length:69},(_,i)=>({time:Date.UTC(2026,0,1+i)/1000,open:100+i,high:103+i,low:99+i,close:102+i,volume:2,closed:i<68}));
  const months=aggregateCryptoMonths(daily,end);
  assert.equal(months.length,3);assert.equal(months[0].volume,62);assert.equal(months[0].closed,true);assert.equal(months[2].closed,false);
  assert.equal(aggregateCryptoMonths(daily.slice(1),end).length,2);
  assert.equal(aggregateCryptoMonths(daily.filter((_,i)=>i!==40),end).length,2);
});

test('invalid symbols/periods and complete provider failure produce errors without fabricated candles',async()=>{
  const client=createCryptoClient(async()=>reply({},403),now);
  await assert.rejects(client.getCryptoCandles('BTCUSDT?host=x','1h'),e=>e instanceof CryptoDataError&&e.status===400);
  await assert.rejects(client.getCryptoCandles('BTCUSDT','1h'),e=>e instanceof CryptoDataError&&e.status===502);
});

test('cancelling one chart does not poison a shared directory request for another chart',async()=>{
  let release!:(response:Response)=>void,directoryRequests=0;
  const directory=new Promise<Response>(resolve=>{release=resolve;});
  const client=createCryptoClient(async url=>{
    if(url.includes('exchangeInfo')){directoryRequests++;return directory;}
    assert.ok(url.includes('symbol=ETHUSDT'));
    return reply(Array.from({length:35},(_,i)=>[now()-3600000+i*60000,'100','102','99','101','2',now()-3540000+i*60000]));
  },now);
  const controller=new AbortController();
  const first=client.getCryptoCandles('ETHUSDT','1m',100,controller.signal);
  const canceled=assert.rejects(first,e=>e instanceof DOMException&&e.name==='AbortError');
  const second=client.getCryptoCandles('ETHUSDT','1m',100);
  controller.abort();
  release(reply({symbols:['BTC','ETH'].map(base=>({symbol:base+'USDT',status:'TRADING',baseAsset:base,quoteAsset:'USDT'}))}));
  const [,data]=await Promise.all([canceled,second]);
  assert.equal(data.instrument.symbol,'ETHUSDT');assert.equal(directoryRequests,1);
});

const monthlyRows=(n=100)=>Array.from({length:n},(_,i)=>[String(Date.UTC(2026,10-i,1)),'100','110','90','105','20']);
const bitgetDirectory=(quote='USDT')=>({code:'00000',data:[{status:'online',symbol:'BTC'+quote,baseCoin:'BTC',quoteCoin:quote}]});

test('a working Kraken minute feed cannot pin subsequent months to the 24-month daily window',async()=>{
  const visited:string[]=[];
  const client=createCryptoClient(async url=>{
    visited.push(url);
    if(url.includes('binance')||url.includes('okx'))return reply({},403);
    if(url.includes('bitget')) {
      if(url.includes('/symbols'))return reply(bitgetDirectory());
      assert.equal(new URL(url).searchParams.get('granularity'),'1Mutc');
      return reply({code:'00000',data:monthlyRows()});
    }
    if(url.includes('AssetPairs'))return reply({error:[],result:{XBTUSDT:{altname:'XBTUSDT',wsname:'XBT/USDT',status:'online'}}});
    assert.equal(new URL(url).searchParams.get('interval'),'1','monthly request must prefer native history');
    return reply({error:[],result:{XBTUSDT:[[now()/1000-60,'100','110','90','105','102','20',1],[now()/1000,'105','110','100','106','104','3',1]],last:1}});
  },now);
  const minute=await client.getCryptoCandles('BTCUSDT','1m');
  assert.equal(minute.instrument.exchange,'Kraken');
  const month=await client.getCryptoCandles('BTCUSDT','1M');
  assert.equal(month.instrument.exchange,'Bitget');assert.equal(month.instrument.currency,'USDT');
  assert.equal(month.candles.length,100);assert.equal(new Date(month.candles[0].time*1000).toISOString(),'2018-08-01T00:00:00.000Z');
  assert.equal(month.candles.at(-1)?.closed,false);assert.ok(month.candles.slice(0,-1).every(c=>c.closed));
  assert.equal(new Set(month.candles.map(c=>new Date(c.time*1000).toISOString().slice(0,7))).size,100);
  assert.equal(month.candles[0].volume,20);
  const again=await client.getCryptoCandles('BTCUSDT','1m');
  assert.equal(again.instrument.exchange,'Kraken','monthly preference must not change the established minute source');
});

test('Bybit independent month fallback verifies spot identity and preserves current month',async()=>{
  const client=createCryptoClient(async url=>{
    if(!url.includes('bybit'))return reply({},403);
    const u=new URL(url);assert.equal(u.searchParams.get('category'),'spot');
    if(url.includes('instruments-info'))return reply({retCode:0,result:{category:'spot',list:[{symbol:'ETHUSDT',baseCoin:'ETH',quoteCoin:'USDT',status:'Trading'}]}});
    assert.equal(u.searchParams.get('interval'),'M');
    return reply({retCode:0,result:{category:'spot',symbol:'ETHUSDT',list:monthlyRows(65)}});
  },now);
  const data=await client.getCryptoCandles('ETHUSDT','1M');
  assert.equal(data.candles.length,65);assert.equal(data.instrument.exchange,'Bybit');assert.equal(data.instrument.currency,'USDT');
  assert.equal(data.candles[0].open,100);assert.equal(data.candles[0].high,110);assert.equal(data.candles[0].low,90);assert.equal(data.candles[0].close,105);
  assert.equal(data.candles.at(-1)?.closed,false);assert.ok(data.candles.slice(0,-1).every(c=>c.closed));
});

test('monthly fallback rejects UTC+8 stamps and derivatives instead of disguising them as UTC spot months',async()=>{
  const client=createCryptoClient(async url=>{
    if(url.includes('bitget'))return url.includes('/symbols')?reply(bitgetDirectory()):reply({code:'00000',data:monthlyRows().map(r=>[String(Number(r[0])-8*3600000),...r.slice(1)])});
    if(url.includes('bybit'))return url.includes('instruments-info')?reply({retCode:0,result:{category:'spot',list:[{symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT',status:'Trading'}]}}):reply({retCode:0,result:{category:'linear',symbol:'BTCUSDT',list:monthlyRows()}});
    return reply({},403);
  },now);
  await assert.rejects(client.getCryptoCandles('BTCUSDT','1M'),e=>e instanceof CryptoDataError&&e.message.includes('UTC月首')&&e.message.includes('现货交易对不匹配'));
});

test('native monthly directories cannot substitute USD for requested USDT',async()=>{
  const client=createCryptoClient(async url=>{
    if(url.includes('bitget'))return reply(bitgetDirectory('USD'));
    if(url.includes('bybit'))return reply({retCode:0,result:{category:'spot',list:[{symbol:'BTCUSD',baseCoin:'BTC',quoteCoin:'USD',status:'Trading'}]}});
    if(url.includes('binance'))return reply({symbols:[{symbol:'BTCUSD',status:'TRADING',baseAsset:'BTC',quoteAsset:'USD'}]});
    if(url.includes('okx'))return reply({code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USD',instId:'BTC-USD'}]});
    return reply({error:[],result:{XXBTZUSD:{altname:'XBTUSD',wsname:'XBT/USD',status:'online'}}});
  },now);
  await assert.rejects(client.getCryptoCandles('BTCUSDT','1M'),e=>e instanceof CryptoDataError&&e.status===404);
});

test('after a temporary network outage the next XRP or BTC chart loads a small exact listing immediately',async()=>{
  let offline=true;
  const lookups:string[]=[];
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(offline){
      if(url.hostname.includes('kraken'))throw new TypeError('network disconnected');
      return reply({},503);
    }
    assert.equal(url.hostname,'data-api.binance.vision');
    const symbol=url.searchParams.get('symbol')!;
    if(url.pathname.endsWith('exchangeInfo')){
      assert.equal(url.searchParams.get('showPermissionSets'),'false');
      lookups.push(symbol);
      return reply({symbols:[{symbol,status:'TRADING',baseAsset:symbol.slice(0,-4),quoteAsset:'USDT'}]});
    }
    assert.equal(url.searchParams.get('interval'),'1h');
    const end=now()-30000,rows=Array.from({length:35},(_,i)=>[end-i*3600000,'1','2','0.9','1.15','7',end-(i-1)*3600000-1]);
    return reply(rows);
  },now);
  await assert.rejects(client.getCryptoCandles('XRPUSDT','1h',35),e=>e instanceof CryptoDataError&&e.status===502);
  offline=false;
  for(const symbol of ['XRPUSDT','BTCUSDT']){
    const data=await client.getCryptoCandles(symbol,'1h',35);
    assert.equal(data.instrument.symbol,symbol);assert.equal(data.candles.length,35);
  }
  assert.deepEqual(lookups,['XRPUSDT','BTCUSDT']);
});

test('a real network-route change clears access failures while preserving an explicit rate-limit deadline',async()=>{
  let clock=now(),attempts=0;const client=createCryptoClient(async url=>{
    if(!url.includes('binance'))return reply({},403);
    attempts++;
    return attempts===1?reply({},451):new Response(null,{status:429,headers:{'Retry-After':'90'}});
  },()=>clock);
  const fetchChart=()=>client.getCryptoCandles('XRPUSDT','1h',35);
  await assert.rejects(fetchChart(),/HTTP 451/);
  await assert.rejects(fetchChart(),/HTTP 451/);assert.equal(attempts,1);
  client.resetMarketNetworkFailures();
  await assert.rejects(fetchChart(),/HTTP 429/);assert.equal(attempts,2);
  client.resetMarketNetworkFailures();clock+=89000;
  await assert.rejects(fetchChart(),/HTTP 429/);assert.equal(attempts,2);
  clock+=1000;await assert.rejects(fetchChart(),/HTTP 429/);assert.equal(attempts,3);
});

test('XRP 1h can use either independent native spot backup at the correct interval and currency',async()=>{
  for(const venue of ['bitget','bybit']){
    const client=createCryptoClient(async input=>{
      const url=new URL(input);
      if(!url.hostname.includes(venue))return reply({},403);
      assert.equal(url.searchParams.get('symbol'),'XRPUSDT');
      if(url.pathname.includes('/symbols'))return reply({code:'00000',data:[{status:'online',symbol:'XRPUSDT',baseCoin:'XRP',quoteCoin:'USDT'}]});
      if(url.pathname.includes('instruments-info'))return reply({retCode:0,result:{category:'spot',list:[{status:'Trading',symbol:'XRPUSDT',baseCoin:'XRP',quoteCoin:'USDT'}]}});
      assert.equal(url.searchParams.get(venue==='bitget'?'granularity':'interval'),venue==='bitget'?'1h':'60');
      const rows=Array.from({length:800},(_,i)=>[String(now()-30000-i*3600000),'1.25','1.28','1.23','1.27','31']);
      return venue==='bitget'?reply({code:'00000',data:rows}):reply({retCode:0,result:{category:'spot',symbol:'XRPUSDT',list:rows}});
    },now);
    const result=await client.getCryptoCandles('XRPUSDT','1h',800);
    assert.equal(result.instrument.exchange.toLowerCase(),venue);
    assert.equal(result.instrument.currency,'USDT');assert.equal(result.candles.length,800);
    assert.equal(result.candles.at(-1)?.closed,false);assert.ok(result.candles.slice(0,-1).every(c=>c.closed));
  }
});

test('unknown listing is distinct from an upstream returning a generic 404',async()=>{
  let gateway=false;
  const client=createCryptoClient(async url=>{
    if(url.includes('binance'))return reply({code:-1121},400);
    if(url.includes('okx'))return reply(okxDirectory());
    if(url.includes('kraken'))return reply({error:['EQuery:Unknown asset pair']});
    if(url.includes('bitget'))return reply({code:'40034'},400);
    return gateway?reply({},404):reply({retCode:0,result:{category:'spot',list:[]}});
  },now);
  await assert.rejects(client.getCryptoCandles('UNLISTEDUSDT','1h'),e=>e instanceof CryptoDataError&&e.status===404);
  gateway=true;
  await assert.rejects(client.getCryptoCandles('UNAVAILABLEUSDT','1h'),e=>e instanceof CryptoDataError&&e.status===502);
});



test('Bitget candle stays unclosed during the ten-second settlement grace',async()=>{
  const clock=Date.UTC(2026,10,13,6,0,5);
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname==='api.bitget.com'){
      if(url.pathname.endsWith('/symbols'))return reply({code:'00000',data:[{status:'online',symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT'}]});
      const rows=Array.from({length:35},(_,i)=>{
        const time=Math.floor(clock/3600000)*3600000-(i+1)*3600000;
        return [String(time),'100','102','99','101','20','20','20'];
      });
      assert.equal(rows[0].length,8,'Bitget v2 spot candle payload has eight documented fields and no confirm flag');
      return reply({code:'00000',data:rows});
    }
    return reply({},403);
  },()=>clock);
  const data=await client.getCryptoCandles('BTCUSDT','1h',35);
  assert.equal(data.instrument.exchange,'Bitget');
  assert.equal(data.candles.at(-1)?.closed,false,'only five seconds have elapsed since the hourly boundary');
  assert.ok(data.candles.slice(0,-1).every(c=>c.closed===true));
});


test('Binance candle closure requires ten seconds after exchange close time',async()=>{
  const clock=Date.UTC(2026,10,13,6,0,5);
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname!=='data-api.binance.vision')return reply({},403);
    if(url.pathname.endsWith('exchangeInfo'))return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
    const rows=Array.from({length:35},(_,i)=>{
      const start=Math.floor(clock/3600000)*3600000-i*3600000;
      return [start,'100','102','99','101','20',start+3600000-1,'20'];
    });
    return reply(rows);
  },()=>clock);
  const data=await client.getCryptoCandles('BTCUSDT','1h',35);
  assert.equal(data.instrument.exchange,'Binance');
  assert.equal(data.candles.at(-1)?.closed,false,'current hourly candle is still forming');
  assert.equal(data.candles.at(-2)?.closed,false,'only five seconds have elapsed since the previous close');
  assert.equal(data.candles.at(-3)?.closed,true,'the older candle is beyond the ten-second grace');
});


test('weekly crypto feeds use Monday UTC anchors and skip Kraken Thursday-anchored weeks',async()=>{
  const visited:string[]=[];
  const client=createCryptoClient(async input=>{
    const url=new URL(input);visited.push(url.hostname);
    if(url.hostname==='data-api.binance.vision'||url.hostname==='www.okx.com')return reply({},403);
    if(url.hostname==='api.bitget.com'){
      if(url.pathname.endsWith('/symbols'))return reply(bitgetDirectory());
      assert.equal(url.searchParams.get('granularity'),'1Wutc');
      const monday=Date.UTC(2026,10,9);
      const data=Array.from({length:35},(_,i)=>{
        const start=monday-i*7*86400000;
        return [String(start),'100','102','99','101','20','2020','2020'];
      });
      return reply({code:'00000',data});
    }
    if(url.hostname.includes('kraken'))throw new Error('Kraken Thursday-based weekly bars must not be requested');
    return reply({},403);
  },now);
  const data=await client.getCryptoCandles('BTCUSDT','1w',35);
  assert.equal(data.instrument.exchange,'Bitget');
  assert.ok(data.candles.every(c=>new Date(c.time*1000).getUTCDay()===1));
  assert.equal(visited.includes('api.kraken.com'),false);
});

test('Binance backward pagination handles short pages without duplicate or missing candles',async()=>{
  const clock=now(),hour=3600000,base=Math.floor(clock/hour)*hour-800*hour;
  const history=Array.from({length:800},(_,i)=>{
    const start=base+i*hour;
    return [start,'100','102','99','101','20',start+hour-1,'20'];
  });
  const requests:Array<{end:number|null;limit:number}>=[];
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname!=='data-api.binance.vision')return reply({},403);
    if(url.pathname.endsWith('exchangeInfo'))return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
    const end=url.searchParams.has('endTime')?Number(url.searchParams.get('endTime')):null;
    const limit=Number(url.searchParams.get('limit'));
    requests.push({end,limit});
    const eligible=end===null?history:history.filter(row=>Number(row[6])<=end);
    return reply(eligible.slice(-Math.min(300,limit)));
  },()=>clock);
  const result=await client.getCryptoCandles('BTCUSDT','1h',800);
  assert.equal(result.instrument.exchange,'Binance');
  assert.equal(result.candles.length,800);
  assert.equal(requests.length,3,'three short pages are required to collect all 800 candles');
  assert.equal(requests[0].end,null);
  assert.ok(requests[1].end!==null&&requests[1].end<Number(history.at(-300)![0]),'second page cursor must move strictly before the first page');
  assert.ok(requests[2].end!==null&&requests[2].end<requests[1].end!,'third page cursor must continue moving backwards');
  assert.ok(result.candles.every((c,i,a)=>i===0||c.time>a[i-1].time),'merged history must be strictly ascending and unique');
  assert.deepEqual(result.candles.map(c=>c.time),history.map(row=>Number(row[0])/1000));
});

test('Bitget and Bybit historical cursors are exclusive and return sorted closed bars',async()=>{
  const clock=now(),hour=3600000,before=Math.floor(clock/hour)*3600-2*3600;
  for(const provider of ['bitget','bybit'] as const){
    let cursorSeen:string|null=null;
    const client=createCryptoClient(async input=>{
      const url=new URL(input);
      if(provider==='bitget'){
        if(url.hostname!=='api.bitget.com')return reply({},403);
        if(url.pathname.endsWith('/symbols'))return reply({code:'00000',data:[{status:'online',symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT'}]});
        assert.ok(url.pathname.endsWith('/history-candles'));
        cursorSeen=url.searchParams.get('endTime');
        const stamps=[before,before-3600,before-7200];
        return reply({code:'00000',data:stamps.map(t=>[String(t*1000),'100','102','99','101','20','20','20'])});
      }
      if(url.hostname!=='api.bybit.com')return reply({},403);
      if(url.pathname.endsWith('/instruments-info'))return reply({retCode:0,result:{category:'spot',list:[{status:'Trading',symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT'}]}});
      assert.ok(url.pathname.endsWith('/kline'));
      cursorSeen=url.searchParams.get('end');
      const stamps=[before,before-3600,before-7200];
      return reply({retCode:0,result:{category:'spot',symbol:'BTCUSDT',list:stamps.map(t=>[String(t*1000),'100','102','99','101','20','0'])}});
    },()=>clock);
    const label=provider==='bitget'?'Bitget':'Bybit';
    const history=await client.getCryptoHistory('BTCUSDT','1h',10,before,`${label} 公共现货行情 · BTCUSDT`,'原始成交价格，不复权');
    assert.equal(cursorSeen,String(before*1000-1),`${label} API cursor must end before the requested timestamp`);
    assert.deepEqual(history?.map(c=>c.time),[before-7200,before-3600],`${label} must exclude the cursor candle and sort older bars ascending`);
    assert.ok(history?.every(c=>c.closed===true));
  }
});

test('Bybit rejects a history page whose rows do not precede the exclusive cursor',async()=>{
  const clock=now(),hour=3600000,before=Math.floor(clock/hour)*3600-2*3600;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname!=='api.bybit.com')return reply({},403);
    if(url.pathname.endsWith('/instruments-info'))return reply({retCode:0,result:{category:'spot',list:[{status:'Trading',symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT'}]}});
    return reply({retCode:0,result:{category:'spot',symbol:'BTCUSDT',list:[before-3600,before+3600].map(t=>[String(t*1000),'100','102','99','101','20','0'])}});
  },()=>clock);
  await assert.rejects(client.getCryptoHistory('BTCUSDT','1h',10,before,'Bybit 公共现货行情 · BTCUSDT','原始成交价格，不复权'),/晚于游标/);
});

test('Binance historical pages use an exclusive endTime cursor and exclude the boundary candle',async()=>{
  const clock=now(),hour=3600000,before=Math.floor(clock/hour)*3600-2*3600;
  let requestedEnd:string|null=null;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname!=='data-api.binance.vision')return reply({},403);
    if(url.pathname.endsWith('exchangeInfo'))return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
    requestedEnd=url.searchParams.get('endTime');
    return reply([before,before-3600,before-7200].map(t=>[t*1000,'100','102','99','101','20',t*1000+hour-1]));
  },()=>clock);
  const history=await client.getCryptoHistory('BTCUSDT','1h',500,before,'Binance 公共现货行情 · BTCUSDT','原始成交价格，不复权');
  assert.equal(requestedEnd,String(before*1000-1));
  assert.deepEqual(history?.map(c=>c.time),[before-7200,before-3600]);
  assert.ok(history?.every(c=>c.closed===true));
});

test('provider rate-limit cooldown is shared across symbols within one monitor run',async()=>{
  let clock=now(),binanceRequests=0;
  const client=createCryptoClient(async url=>{
    if(url.includes('binance')){binanceRequests++;return new Response(null,{status:429,headers:{'Retry-After':'120'}});}
    return new Response(null,{status:403});
  },()=>clock);
  await assert.rejects(client.getCryptoCandles('BTCUSDT','1h',35));
  assert.equal(binanceRequests,1);
  await assert.rejects(client.getCryptoCandles('ETHUSDT','1h',35));
  assert.equal(binanceRequests,1,'the second symbol must respect the same provider cooldown');
  clock+=120000;
  await assert.rejects(client.getCryptoCandles('SOLUSDT','1h',35));
  assert.equal(binanceRequests,2,'the provider may be retried after Retry-After expires');
});

test('crypto source failover never runs more than two backup providers concurrently',async()=>{
  let active=0,maxActive=0,total=0;
  const hour=3600,base=Math.floor(now()/3600000)*hour;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    active++;total++;maxActive=Math.max(maxActive,active);
    try {
      await new Promise(resolve=>setTimeout(resolve,8));
      if(url.hostname==='data-api.binance.vision'&&url.pathname.endsWith('exchangeInfo')) {
        return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
      }
      if(url.hostname==='data-api.binance.vision'&&url.pathname.endsWith('/klines')) {
        const end=url.searchParams.has('endTime')?Number(url.searchParams.get('endTime')):base*1000+hour*1000;
        const latest=Math.floor(end/3600000);
        const rows=Array.from({length:35},(_,i)=>{
          const start=(latest-i)*3600*1000;
          return [start,'100','102','99','101','20',start+hour*1000-1,'20'];
        });
        return reply(rows);
      }
      // Independent backup directories are unavailable; the preferred feed
      // still provides a usable but deliberately short history.
      return reply({},403);
    } finally {
      active--;
    }
  },now);
  const data=await client.getCryptoCandles('BTCUSDT','1h',200);
  assert.equal(data.instrument.exchange,'Binance');
  assert.equal(maxActive,2,'only two independent backup providers may be in flight');
  assert.ok(total>=8,'primary pagination and independent backups were exercised');
});


test('cross-venue close fetch uses the same closed BTCUSDT candle from three independent spot feeds',async()=>{
  const clock=now(),candleTime=Math.floor(clock/3600000)*3600-3600;
  const seen:string[]=[];
  const client=createCryptoClient(async input=>{
    const url=new URL(input);seen.push(url.hostname+url.pathname);
    if(url.hostname==='data-api.binance.vision'){
      if(url.pathname.endsWith('/exchangeInfo'))return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
      return reply(Array.from({length:5},(_,i)=>{const t=(candleTime-i*3600)*1000;return [t,'100','102','99','101','20',t+3600000-1,'20'];}));
    }
    if(url.hostname==='www.okx.com'){
      if(url.pathname.endsWith('/instruments'))return reply({code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USDT',instId:'BTC-USDT'}]});
      return reply({code:'0',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','2020','2020','1'])});
    }
    if(url.hostname==='api.bitget.com'){
      if(url.pathname.endsWith('/symbols'))return reply(bitgetDirectory());
      return reply({code:'00000',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','20','20'])});
    }
    return reply({},403);
  },()=>clock);
  const result=await client.getCrossVenueCloses('BTCUSDT','1h',candleTime);
  assert.deepEqual(result.observations.map(x=>x.venue).sort(),['binance','bitget','okx']);
  assert.ok(result.observations.every(x=>x.symbol==='BTCUSDT'&&x.base==='BTC'&&x.quote==='USDT'&&x.candleTime===candleTime&&x.close===101));
  assert.equal(result.failures.length,2,'unavailable independent sources are recorded rather than fabricated');
  assert.ok(seen.some(x=>x.includes('/api/v3/klines')));
  assert.ok(seen.some(x=>x.includes('/api/v5/market/candles')));
  assert.ok(seen.some(x=>x.includes('/api/v2/spot/market/candles')));
  assert.equal(seen.filter(x=>x.includes('/api/v3/exchangeInfo')).length,1,'the seed venue identity lookup is reused rather than repeated');
});

test('cross-venue close fetch rejects a concatenated symbol with a different base/quote split',async()=>{
  const clock=now(),candleTime=Math.floor(clock/3600000)*3600-3600;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname==='data-api.binance.vision'){
      if(url.pathname.endsWith('/exchangeInfo'))return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
      return reply(Array.from({length:5},(_,i)=>{const t=(candleTime-i*3600)*1000;return [t,'100','102','99','101','20',t+3600000-1,'20'];}));
    }
    if(url.hostname==='www.okx.com'){
      if(url.pathname.endsWith('/instruments'))return reply({code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USDT',instId:'BTC-USDT'}]});
      return reply({code:'0',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','2020','2020','1'])});
    }
    if(url.hostname==='api.bitget.com'){
      if(url.pathname.endsWith('/symbols'))return reply({code:'00000',data:[{status:'online',symbol:'BTCUSDT',baseCoin:'BTCU',quoteCoin:'SDT'}]});
      return reply({code:'00000',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','20','20'])});
    }
    return reply({},403);
  },()=>clock);
  const result=await client.getCrossVenueCloses('BTCUSDT','1h',candleTime);
  assert.deepEqual(result.observations.map(x=>x.venue).sort(),['binance','okx']);
  assert.ok(result.failures.some(x=>x.includes('交易对身份不一致')));
});


test('cross-venue discovery does not retry a venue whose directory already failed',async()=>{
  const clock=now(),candleTime=Math.floor(clock/3600000)*3600-3600;
  let binanceDirectoryRequests=0;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname==='data-api.binance.vision'){
      if(url.pathname.endsWith('/exchangeInfo')){binanceDirectoryRequests++;return reply({},503);}
      throw new Error('Binance candles must not be requested after its directory failed');
    }
    if(url.hostname==='www.okx.com'){
      if(url.pathname.endsWith('/instruments'))return reply(okxDirectory());
      return reply({code:'0',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','2020','2020','1'])});
    }
    if(url.hostname==='api.bitget.com'){
      if(url.pathname.endsWith('/symbols'))return reply(bitgetDirectory());
      return reply({code:'00000',data:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20','20','20'])});
    }
    if(url.hostname==='api.bybit.com'){
      if(url.pathname.endsWith('/instruments-info'))return reply({retCode:0,result:{category:'spot',list:[{symbol:'BTCUSDT',baseCoin:'BTC',quoteCoin:'USDT',status:'Trading'}]}});
      return reply({retCode:0,result:{category:'spot',symbol:'BTCUSDT',list:Array.from({length:5},(_,i)=>[String((candleTime-i*3600)*1000),'100','102','99','101','20'])}});
    }
    return reply({},403);
  },()=>clock);
  const result=await client.getCrossVenueCloses('BTCUSDT','1h',candleTime);
  assert.deepEqual(result.observations.map(x=>x.venue).sort(),['bitget','bybit','okx']);
  assert.equal(binanceDirectoryRequests,1,'failed seed discovery must not be repeated during candle collection');
});


test('cross-venue close fetch aborts as a whole when the caller deadline expires during identity discovery',async()=>{
  const controller=new AbortController();
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname==='data-api.binance.vision'&&url.pathname.endsWith('/exchangeInfo')){
      controller.abort();
      return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
    }
    throw new Error('no further venue requests should start after caller abort');
  },now);
  await assert.rejects(
    client.getCrossVenueCloses('BTCUSDT','1h',Math.floor(now()/3600000)*3600-3600,controller.signal),
    (error:unknown)=>error instanceof Error&&error.name==='AbortError',
  );
});


test('cross-venue close fetch aborts as a whole during candle collection instead of returning partial consensus',async()=>{
  const controller=new AbortController();
  const candleTime=Math.floor(now()/3600000)*3600-3600;
  const client=createCryptoClient(async input=>{
    const url=new URL(input);
    if(url.hostname==='data-api.binance.vision'&&url.pathname.endsWith('/exchangeInfo'))
      return reply({symbols:[{symbol:'BTCUSDT',status:'TRADING',baseAsset:'BTC',quoteAsset:'USDT'}]});
    if(url.hostname==='data-api.binance.vision'&&url.pathname.endsWith('/klines')){
      controller.abort();
      throw new DOMException('caller deadline elapsed','AbortError');
    }
    if(url.hostname==='www.okx.com'&&url.pathname.endsWith('/instruments'))
      return reply(okxDirectory());
    if(url.hostname==='api.bitget.com'&&url.pathname.endsWith('/symbols'))
      return reply(bitgetDirectory());
    throw new Error('no additional candle result may turn an aborted request into consensus');
  },now);
  await assert.rejects(
    client.getCrossVenueCloses('BTCUSDT','1h',candleTime,controller.signal),
    (error:unknown)=>error instanceof Error&&error.name==='AbortError',
  );
});
