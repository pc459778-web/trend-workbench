import test from 'node:test';
import assert from 'node:assert/strict';
import type {Interval} from '../lib/market-types';
import {cnFutureSource as source,cnFutureAdjustment as adjustment,getAsianFutureCandles} from '../lib/asian-futures-data.ts';
import {getChinaFuturesQuote} from '../lib/cn-futures-quote.ts';
import {getFeedHealth} from '../lib/feed-health.ts';
import {selectQuoteOverlay} from '../lib/quote-overlay.ts';

const epoch=(stamp:string)=>Date.parse(stamp+'+08:00')/1000;
const evening=epoch('2026-11-26T21:17:32');
function packet(symbol='CU0',date='2026-11-26',clock='211732',close='100') {
  const names:Record<string,[string,string]>={CU0:['铜','沪'],RB0:['螺纹钢','沪'],I0:['铁矿石','连'],M0:['豆粕','连'],
    AU0:['黄金','沪'],AG0:['白银','沪'],SC0:['上海原油','沪']};
  const [name,venue]=names[symbol];
  return 'var hq_str_nf_'+symbol+'="'+[name+'连续',clock,'99','105','96','0','99','101',close,'0','97','2','3','1218','800',venue,name,date,'1'].join(',')+'";';
}
const row=(d:string,c=100,v=20)=>({d,o:99,h:101,l:97,c,v});
function quotes(body:string,bars:unknown[]=[]) {
  return (async url=>String(url).includes('hq.sinajs.cn')?new Response(body):Response.json(bars)) as typeof fetch;
}
const options=(interval:Interval,fetcher:typeof fetch,now=evening)=>({source,adjustment,interval,nowMs:now*1000,fetcher});

test('all four public continuous quotes carry checked identities, actual source time and a night-session daily bar',async()=>{
  for(const symbol of ['CU0','RB0','I0','M0']){
    const result=await getChinaFuturesQuote(symbol,options('1d',quotes(packet(symbol))));
    assert.equal(result.status,'quote');if(result.status!=='quote')continue;
    assert.equal(result.quote.symbol,symbol);
    assert.equal(result.quote.venue,['CU0','RB0'].includes(symbol)?'SHFE':'DCE');
    assert.equal(result.quote.quality,'observed');
    assert.equal(result.quote.time,evening);assert.equal(result.quote.price,100);
    assert.deepEqual(result.quote.bar,{interval:'1d',start:epoch('2026-11-26T21:00:00'),end:epoch('2026-11-27T15:00:00'),
      open:99,high:105,low:96,close:100,volume:800,provider:'sina-futures',priceBasis:'sina-continuous-native'});
  }
});

test('Shanghai RMB contracts return a validated live minute and hour and stop at the night close',async()=>{
  const trade=epoch('2026-11-27T01:18:23'),closed=epoch('2026-11-27T02:30:00');
  for(const symbol of ['AU0','AG0','SC0']){
    const venue=symbol==='SC0'?'INE':'SHFE';
    for(const [interval,label] of [['1m','2026-11-27 01:19:00'],['1h','2026-11-27 02:00:00']] as const){
      const raw=quotes(packet(symbol,'2026-11-27','011823'),[row(label)]);
      const data=await getAsianFutureCandles('cnf',symbol,interval,5,undefined,raw,trade*1000);
      assert.equal(data.candles.at(-1)?.closed,false);
      const q=await getChinaFuturesQuote(symbol,options(interval,raw,trade));
      assert.equal(q.status,'quote');if(q.status!=='quote')continue;
      assert.equal(q.quote.venue,venue);
      assert.equal(selectQuoteOverlay(data,q.quote,trade*1000)?.candle?.time,data.candles.at(-1)?.time);
      assert.equal(selectQuoteOverlay(data,{...q.quote,venue:venue==='INE'?'SHFE':'INE'},trade*1000),null);
      const off=await getChinaFuturesQuote(symbol,options(interval,async()=>{throw Error('unexpected fetch')},closed));
      assert.equal(off.status,'closed');
    }
  }
});

test('independent native OHLCV preserves its own close and only accepts the exact active bucket',async()=>{
  for(const [label,price,expected] of [['2026-11-26 21:20:00',100,true],['2026-11-26 21:20:00',99,true],
    ['2026-11-26 21:25:00',100,false],['2026-11-26 21:15:00',100,false]] as const){
    const result=await getChinaFuturesQuote('CU0',options('5m',quotes(packet(),[row(label,price)])));
    assert.equal(result.status,'quote');if(result.status==='quote'){
      assert.equal(!!result.quote.bar,expected);
      assert.equal(result.quote.price,100);
      if(expected){assert.equal(result.quote.bar?.close,price);assert.equal(result.quote.bar?.observedAt,evening);}
    }
  }
  const rows=[row('2026-11-26 21:15:00'),row('2026-11-26 21:30:00',100,10)];
  const complete=await getChinaFuturesQuote('CU0',options('4h',quotes(packet(),rows)));
  assert.equal(complete.status==='quote'&&complete.quote.bar?.volume,30);
  const missing=await getChinaFuturesQuote('CU0',options('4h',quotes(packet(),rows.slice(1))));
  assert.equal(missing.status==='quote'&&missing.quote.bar,undefined);
});

test('a fresh previous-minute trade and an independently observed current native bar keep their own times',async()=>{
  const now=epoch('2026-11-26T21:18:02'),tick=epoch('2026-11-26T21:17:59');
  const raw=quotes(packet('AG0','2026-11-26','211759'),[row('2026-11-26 21:19:00',101)]);
  const q=await getChinaFuturesQuote('AG0',options('1m',raw,now));
  assert.equal(q.status,'quote');if(q.status!=='quote')return;
  assert.equal(q.quote.time,tick);assert.equal(q.quote.price,100);
  assert.equal(q.quote.bar?.end,epoch('2026-11-26T21:19:00'));
  assert.equal(q.quote.bar?.close,101);assert.equal(q.quote.bar?.observedAt,now);
});

test('a native minute read crossing its boundary drops the prior bar, and a read crossing 02:30 closes the feed',async ctx=>{
  let start=epoch('2026-11-27T02:28:58'),now=start;
  ctx.mock.method(Date,'now',()=>now*1000);
  for(const [clock,label,expected] of [['022858','2026-11-27 02:29:00','quote'],['022958','2026-11-27 02:30:00','closed']]){
    const fetcher:typeof fetch=async url=>{
      if(String(url).includes('hq.sinajs.cn'))return new Response(packet('AU0','2026-11-27',clock));
      now=start+3;
      return Response.json([row(label)]);
    };
    const q=await getChinaFuturesQuote('AU0',{interval:'1m',source,adjustment,fetcher});
    assert.equal(q.status,expected);
    if(q.status==='quote')assert.equal(q.quote.bar,undefined);
    start+=60;now=start;
  }
});

test('unfinished native future labels are allowed only for the actual active bucket and never enter the archive',async()=>{
  const rows=[row('2026-11-26 21:15:00'),row('2026-11-26 21:30:00'),row('2026-11-26 21:45:00')];
  const fetcher=quotes(packet(),rows);
  const data=await getAsianFutureCandles('cnf','CU0','15m',20,undefined,fetcher,evening*1000);
  assert.equal(data.candles.length,2);assert.equal(data.candles.at(-1)?.time,epoch('2026-11-26T21:30:00'));
  assert.equal(data.candles.at(-1)?.closed,false);
  assert.equal(getFeedHealth(data,{nowMs:evening*1000}).state,'delayed');
  assert.equal(getFeedHealth({...data,candles:[{...data.candles.at(-1)!,closed:true}]},{nowMs:evening*1000}).state,'unknown');
  await assert.rejects(getAsianFutureCandles('cnf','CU0','15m',20,{before:evening+1800,source,adjustment},fetcher,evening*1000));
});

test('calendar bars require each previous trading day plus the live session',async()=>{
  const rows=[23,24,25,26].map(d=>row('2026-11-'+d));
  const full=await getChinaFuturesQuote('CU0',options('1w',quotes(packet(),rows)));
  assert.equal(full.status==='quote'&&full.quote.bar?.volume,880);
  const gap=await getChinaFuturesQuote('CU0',options('1w',quotes(packet(),rows.slice(1))));
  assert.equal(gap.status==='quote'&&gap.quote.bar,undefined);
});

test('closed or unverified contracts skip the network, stale or mismatched snapshots cannot update the chart',async()=>{
  const never:typeof fetch=async()=>{assert.fail('unexpected request')};
  assert.equal((await getChinaFuturesQuote('IF0',options('1d',never))).status,'closed');
  assert.equal((await getChinaFuturesQuote('CU2701',options('1d',never))).status,'unverified');
  assert.equal((await getChinaFuturesQuote('M0',{...options('1d',never),adjustment:'another basis'})).status,'unverified');
  for(const [body,status] of [[packet('I0'),'unverified'],[packet('CU0','2026-11-26','211620'),'stale'],
    [packet().replace('铜连续','螺纹钢连续'),'unverified'],[packet().replace(',沪,',',连,'),'unverified'],
    [packet('CU0','2026-11-26','211740'),'unverified'],[packet('CU0','2026-11-26','211732','1000'),'unverified']] as const){
    assert.equal((await getChinaFuturesQuote('CU0',options('1d',quotes(body)))).status,status);
  }
});

test('CFFEX day-session quote uses the native index layout rather than commodity offsets',async()=>{
  const fields=Array<string>(50).fill('0');
  ['3990','4020','3965','4005','2000'].forEach((v,i)=>fields[i]=v);
  fields[36]='2026-11-26';fields[37]='10:15:00';fields[49]='沪深300指数期货连续';
  const msg='var hq_str_nf_IF0="'+fields.join(',')+'";';
  const q=await getChinaFuturesQuote('IF0',options('1d',quotes(msg),epoch('2026-11-26T10:15:00')));
  assert.equal(q.status==='quote'&&q.quote.price,4005);assert.equal(q.status==='quote'&&q.quote.venue,'CFFEX');
});
