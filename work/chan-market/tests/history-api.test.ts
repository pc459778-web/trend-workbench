import assert from 'node:assert/strict';
import test from 'node:test';
import {createCryptoClient} from '../lib/crypto-sources.ts';
import {getOlderHistory} from '../lib/market-data.ts';
import {EARLIEST_HISTORY_TIME,HistoryBoundary,isHistoryTime,loadYahooHistory,readYahooPage,yahooHistoryWindow} from '../lib/history-window.ts';
import {equitySessionOn} from '../lib/equity-calendar.ts';

const before=Date.UTC(2026,0,12,12)/1000;
const basis='原始成交价格，不复权';
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});

test('historical crypto requests keep the original spot pair and exclude the boundary',async()=>{
  const urls:URL[]=[];
  const client=createCryptoClient(async raw=>{
    const url=new URL(raw);urls.push(url);
    if(url.pathname.endsWith('/instruments'))return reply({code:'0',data:[{state:'live',baseCcy:'BTC',quoteCcy:'USDT',instId:'BTC-USDT'}]});
    const rows=[before,before-3600,before-7200].map(t=>[String(t*1000),'12','14','9','10','5','0','0','1']);
    return reply({code:'0',data:rows});
  },()=>before*1000+86400000);
  const page=await client.getCryptoHistory('BTCUSDT','1h',500,before,'OKX 公共现货行情 · BTC-USDT',basis);
  assert.deepEqual(page?.map(c=>c.time),[before-7200,before-3600]);
  assert.equal(urls.length,2);
  assert.equal(urls[1].pathname,'/api/v5/market/history-candles');
  assert.equal(urls[1].searchParams.get('after'),String(before*1000));
  assert.equal(urls[1].searchParams.get('instId'),'BTC-USDT');
  await assert.rejects(client.getCryptoHistory('BTCUSDT','1h',500,before,'OKX 公共现货行情 · ETH-USDT',basis));
  assert.equal(urls.length,2);
});

test('a typed empty history is distinct from a failed or malformed response',async()=>{
  let next=reply([]);
  const client=createCryptoClient(async raw=>raw.includes('exchangeInfo')?
    reply({symbols:[{status:'TRADING',symbol:'BTCUSDT',baseAsset:'BTC',quoteAsset:'USDT'}]}):next);
  const load=()=>client.getCryptoHistory('BTCUSDT','1h',50,before,'Binance 公共现货行情 · BTCUSDT',basis);
  assert.deepEqual(await load(),[]);
  next=reply({message:'invalid body'});await assert.rejects(load());
  next=reply([],503);await assert.rejects(load());
  next=reply([[before*1000,'12','14','9','10','3',(before+3600)*1000-1]]);await assert.rejects(load());
});

test('an empty Yahoo window is not proof of an exhausted archive',async()=>{
  const url=new URL('https://query1.finance.yahoo.com/v8/finance/chart/AAPL');
  const window=yahooHistoryWindow('Yahoo Finance 网页行情 · query1.finance.yahoo.com','1d',before,50,before+86400)!;
  const load=(symbol:string,listing:number)=>loadYahooHistory(url,window,'AAPL',async raw=>String(raw).includes('range=5d')?
    reply({chart:{result:[{meta:{symbol,firstTradeDate:listing}}]}}):
    reply({chart:{error:{code:'Bad Request',description:"Data doesn't exist for startDate = 1, endDate = 2"}}},400));
  await assert.rejects(load('AAPL',before),error=>error instanceof HistoryBoundary&&error.status==='end');
  await assert.rejects(load('AAPL',before-86400),error=>error instanceof HistoryBoundary&&error.status==='unsupported');
  await assert.rejects(load('MSFT',before),error=>!(error instanceof HistoryBoundary));
  await assert.rejects(loadYahooHistory(url,window,'AAPL',async()=>reply({},429)),error=>!(error instanceof HistoryBoundary));
});

test('unrecognized source or cursor never fetches an arbitrary URL',async()=>{
  const params=new URLSearchParams({market:'us',interval:'1d',symbol:'AAPL',source:'https://example.org',adjustment:'raw',before:String(before)});
  const page=await getOlderHistory(params);assert.equal(page.status,'unsupported');assert.deepEqual(page.candles,[]);
  for(const value of ['-1','0',String(EARLIEST_HISTORY_TIME)]){
    params.set('before',value);assert.equal((await getOlderHistory(params)).status,'unsupported');
  }
  for(const value of ['',String(EARLIEST_HISTORY_TIME-1),'0.5']){
    params.set('before',value);await assert.rejects(getOlderHistory(params));
  }
  params.delete('before');await assert.rejects(getOlderHistory(params));
  params.set('before',String(before));params.set('limit','1001');await assert.rejects(getOlderHistory(params));
});

test('a verified empty Yahoo suspension window continues on the same archive across 1970',async()=>{
  const source='Yahoo Finance 网页行情 · query2.finance.yahoo.com',cursor=Date.UTC(1970,0,3)/1000;
  const windows:{start:number;end:number}[]=[];
  const recovered=Date.UTC(1969,11,19)/1000,listing=Date.UTC(1960,0,5)/1000;
  const out=await readYahooPage(source,'1d',cursor,1,before,async window=>{
    assert.equal(window.host,'query2.finance.yahoo.com');
    windows.push(window);
    const timestamps=window.start<=recovered&&recovered<window.end?[recovered]:[];
    const url=new URL('https://'+window.host+'/v8/finance/chart/TEST');
    return loadYahooHistory(url,window,'TEST',async()=>reply({chart:{result:[{meta:{symbol:'TEST',firstTradeDate:listing},timestamp:timestamps}]}}));
  });
  assert.equal(windows.length,2);assert.equal(windows[1].end,windows[0].start);
  assert.deepEqual((out as {chart:{result:{timestamp:number[]}[]}}).chart.result[0].timestamp,[recovered]);
  assert.ok(isHistoryTime(recovered)&&isHistoryTime(0));
});

test('a searched A-share minute archive sends a Shanghai minute cursor and preserves genuine earlier bars',async()=>{
  const requests:string[]=[],original=globalThis.fetch;
  globalThis.fetch=async input=>{
    const query=new URL(String(input));
    requests.push(query.searchParams.get('param')!);
    const rows=requests.length===1?[['202609301450',20,21,22,19,1000],['202609301455',21,22,23,20,1100]]:[];
    return reply({code:0,data:{sh601899:{m5:rows}}});
  };
  try{
    const params=new URLSearchParams({market:'cn',symbol:'601899.SH',interval:'5m',source:'腾讯证券 K线（独立备用） · ifzq.gtimg.cn',
      adjustment:'来源分钟OHLC（复权口径未独立核验）；成交量单位：股',before:String(Date.parse('2026-09-30T15:00:00+08:00')/1000),limit:'1000'});
    const page=await getOlderHistory(params);
    assert.equal(page.status,'more');assert.deepEqual(page.candles.map(c=>c.close),[21,22]);
    params.set('before',String(page.candles[0].time));assert.equal((await getOlderHistory(params)).status,'unsupported');
    assert.deepEqual(requests,['sh601899,m5,202609301500,800','sh601899,m5,202609301450,800']);
  }finally{globalThis.fetch=original;}
});

test('a one-bar Yahoo page excludes a duplicated cursor before limiting, including searches outside the watchlist',async()=>{
  const original=globalThis.fetch,cursor=1394544600,previous=1394458200;
  globalThis.fetch=async input=>{
    const url=new URL(String(input));
    assert.equal(url.pathname,'/v8/finance/chart/BRK-B');
    assert.equal(url.searchParams.get('period2'),String(cursor));
    return reply({chart:{result:[{meta:{symbol:'BRK-B',dataGranularity:'1d',exchangeTimezoneName:'America/New_York',currency:'USD'},
      timestamp:[previous,cursor],indicators:{quote:[{open:[100,110],high:[105,115],low:[99,109],close:[103,113],volume:[120,150]}]}}]}});
  };
  try{
    const page=await getOlderHistory(new URLSearchParams({market:'us',symbol:'BRK-B',interval:'1d',before:String(cursor),limit:'1',
      source:'Yahoo Finance 网页行情 · query1.finance.yahoo.com',adjustment:'来源原始OHLC；拆股或其他公司行动可能影响历史比较'}));
    assert.equal(page.status,'more');assert.deepEqual(page.candles.map(c=>c.time),[previous]);
  }finally{globalThis.fetch=original;}
});

test('Sina pages all 1,970 available native bars, then reports a source window rather than an IPO boundary',async()=>{
  const source='新浪财经 OHLC（独立备用） · quotes.sina.cn';
  const adjustment='来源原始OHLC（未请求复权）；成交量单位：股';
  const rows:{day:string;open:string;high:string;low:string;close:string;volume:string}[]=[];
  for(let d=Date.UTC(2025,7,1);rows.length<1970;d+=86400000){
    const date=new Date(d).toISOString().slice(0,10);
    for(const {start,end} of equitySessionOn('cn',date).segments){
      for(let m=start+5;m<=end&&rows.length<1970;m+=5){
        const hh=String(Math.floor(m/60)).padStart(2,'0'),mm=String(m%60).padStart(2,'0');
        rows.push({day:`${date} ${hh}:${mm}:00`,open:'20',high:'22',low:'18',close:'21',volume:'10000'});
      }
    }
  }
  const requested:number[]=[];
  const original=globalThis.fetch;
  globalThis.fetch=async input=>{
    const url=new URL(String(input)),count=Number(url.searchParams.get('datalen'));
    assert.equal(url.hostname,'quotes.sina.cn');
    requested.push(count);
    return new Response('var _data=('+JSON.stringify(count<=1970?rows.slice(-count):null)+');');
  };
  try{
    const t=(row:typeof rows[number])=>Date.parse(row.day.replace(' ','T')+'+08:00')/1000;
    let cursor=t(rows[1170]);
    const totals:number[]=[];
    let total=800;
    for(const [count,status] of [[500,'more'],[500,'more'],[170,'more'],[0,'unsupported']] as const){
      const page=await getOlderHistory(new URLSearchParams({market:'cn',symbol:'600519.SH',interval:'5m',source,adjustment,
        before:String(cursor),limit:'500'}));
      assert.equal(page.status,status);
      assert.equal(page.candles.length,count);
      assert.ok(page.candles.every(c=>c.closed&&c.time<cursor));
      if(count)cursor=page.candles[0].time;
      total+=count;totals.push(total);
    }
    assert.deepEqual(totals,[1300,1800,1970,1970]);
    assert.equal(cursor,t(rows[0]));
    assert.deepEqual(requested,[1970],'repeated page cursors reuse the same raw source window');
  }finally{globalThis.fetch=original;}
});
