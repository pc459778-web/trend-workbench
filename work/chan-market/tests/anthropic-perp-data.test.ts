import assert from 'node:assert/strict';
import test from 'node:test';
import {getLiveTarget} from '../lib/live-stream.ts';
import {perpSource} from '../lib/perp-catalog.ts';
import {createPerpClient} from '../lib/perp-data.ts';

const pair='ANTUSDT',symbol=pair+'-PERP',period=15*60*1000;
const current=Date.UTC(2026,11,4,6),listed=current-6*period;
const bybitMeta={symbol:pair,baseCoin:'ANT',quoteCoin:'USDT',settleCoin:'USDT',contractType:'LinearPerpetual',
  status:'Trading',symbolType:'stock',marketRegion:'US',fullName:'Anthropic',underlyingTicker:'ANT',launchTime:String(listed)};
const binanceMeta={symbol:pair,pair,baseAsset:'ANT',quoteAsset:'USDT',marginAsset:'USDT',contractType:'TRADIFI_PERPETUAL',
  underlyingType:'EQUITY',status:'TRADING',onboardDate:listed};

type Feed = {meta?:Record<string,unknown>;offline?:boolean;times?:number[]};
function fixtures(bybit:Feed={},binance:Feed={}) {
  const calls:URL[]=[];
  const client=createPerpClient(async input=>{
    const url=new URL(String(input));calls.push(url);
    const isBybit=url.hostname==='api.bybit.com';
    assert.ok(isBybit||url.hostname==='fapi.binance.com');
    const feed=isBybit?bybit:binance;
    if(feed.offline)return new Response(null,{status:503});
    const bybitRows=(list:unknown[])=>Response.json({retCode:0,time:current+30000,result:{category:'linear',symbol:pair,list}});
    if(url.pathname.endsWith('instruments-info'))return bybitRows([{...bybitMeta,...feed.meta}]);
    if(url.pathname.endsWith('exchangeInfo'))return Response.json({symbols:[{...binanceMeta,...feed.meta}]});
    assert.equal(url.searchParams.get('symbol'),pair);
    assert.equal(url.searchParams.get('interval'),isBybit?'15':'15m');
    const end=url.searchParams.get(isBybit?'end':'endTime');
    const rows=(feed.times??[current]).filter(time=>end===null||time<=Number(end)).map(time=>
      [String(time),'115','117','114',isBybit?'116':'115.5','1200',isBybit?'139200':time+period-1]);
    return isBybit?bybitRows(rows.reverse()):Response.json(rows);
  },()=>current+30000);
  return {client,calls};
}

test('ANT 15m uses the verified Anthropic listing for REST and streaming',async()=>{
  const {client,calls}=fixtures();
  const result=await client.getPerpCandles(symbol,'15m');
  assert.equal(result.source,perpSource('bybit',pair));
  assert.equal(getLiveTarget(result)?.provider,'bybit');
  assert.equal(getLiveTarget(result)?.pair,pair);
  assert.equal(result.candles.at(-1)?.time,current/1000);
  assert.ok(calls.every(url=>url.hostname==='api.bybit.com'));
});

test('ANT falls back on a provider outage, old candles, or a different stock or crypto listing',async()=>{
  for(const bybit of [
    {offline:true},{times:[current-96*period]},
    {meta:{symbolType:'crypto'}},{meta:{fullName:'Aragon'}},{meta:{marketRegion:'HK'}},
    {meta:{underlyingTicker:'ANT2'}},{meta:{launchTime:'0'}},
  ]){
    const {client}=fixtures(bybit);
    const result=await client.getPerpCandles(symbol,'15m');
    assert.equal(result.source,perpSource('binance',pair));
    assert.equal(getLiveTarget(result)?.provider,'binance');
    assert.deepEqual(result.candles.map(c=>c.close),[115.5]);
  }
});

test('ANT cannot accept two stale feeds or unverifiable Binance fallback metadata',async()=>{
  const stale={times:[current-96*period]};
  for(const [bybit,binance] of [[stale,stale],[{offline:true},{meta:{onboardDate:0}}],
    [{offline:true},{meta:{contractType:'PERPETUAL',underlyingType:'COIN'}}]] as const){
    await assert.rejects(fixtures(bybit,binance).client.getPerpCandles(symbol,'15m'));
  }
});

test('ANT current and older bars exclude a prior contract incarnation on each venue',async()=>{
  const times=[listed-2*period,listed,current-period,current];
  for(const venue of ['bybit','binance'] as const){
    const {client,calls}=fixtures(venue==='bybit'?{times}:{offline:true},{times});
    const chart=await client.getPerpCandles(symbol,'15m');
    assert.equal(chart.source,perpSource(venue,pair));
    assert.deepEqual(chart.candles.map(c=>c.time),[listed,current-period,current].map(t=>t/1000));
    calls.length=0;
    const older=await client.getPerpHistory(symbol,'15m',800,current/1000,chart.source,chart.adjustment);
    assert.deepEqual(older?.map(c=>c.time),[listed/1000,(current-period)/1000]);
    assert.ok(calls.every(url=>url.hostname===(venue==='bybit'?'api.bybit.com':'fapi.binance.com')));
    assert.deepEqual(await client.getPerpHistory(symbol,'15m',800,listed/1000,chart.source,chart.adjustment),[]);
    assert.equal(await client.getPerpHistory(symbol,'15m',800,current/1000,perpSource(venue,'BTCUSDT'),chart.adjustment),null);
  }
});
