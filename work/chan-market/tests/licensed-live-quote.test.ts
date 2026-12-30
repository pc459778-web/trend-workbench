import test from 'node:test';
import assert from 'node:assert/strict';
import { getLicensedLiveQuote } from '../lib/licensed-live-quote.ts';
import { yahooFutureContract } from '../lib/future-contract.ts';
import {quotePeriodBounds} from '../lib/quote-overlay.ts';

const epoch=(s:string)=>Date.parse(s)/1000;
const time=epoch('2026-11-18T14:32:10Z'), minute=time-10, nowMs=time*1000;
const env={BARCHART_API_KEY:'unit-token'};
const prices={open:100,low:98,high:102,close:101,volume:90};
const fetchBody=(value:unknown):typeof fetch=>async()=>Response.json(value);
const result=(value:unknown[])=>({status:{code:200},results:value});
const row={...prices,symbol:'GCZ26',exchange:'COMEX',flag:'',mode:'R',tradeTimestamp:'2026-11-18T09:32:10-05:00',tradeDate:'2026-11-18',lastPrice:101};
const meta={currency:'USD',instrumentType:'FUTURE',exchangeName:'CMX',symbol:'GC=F',shortName:'Gold Dec 26'};
const publicMeta={currency:'USD',symbol:'AAPL',exchangeTimezoneName:'America/New_York',exchangeName:'NMS',instrumentType:'EQUITY',
  regularMarketTime:time,regularMarketPrice:101,dataGranularity:'1m'};
const chart=(m:Record<string,unknown>=publicMeta,timestamps=[minute-120,minute-60,minute])=>({chart:{result:[{
  meta:m,timestamp:timestamps,indicators:{quote:[{open:[99,99,100],high:[102,101,102],low:[98,98,99],close:[100,100,101],volume:[12,18,40]}]},
}]}});

test('continuous commodities resolve only the exact named futures product, exchange and delivery month',()=>{
  assert.equal(yahooFutureContract('GC=F',meta),'GCZ26');
  assert.equal(yahooFutureContract('SI=F',{...meta,symbol:'SI=F',shortName:'Silver Dec 2026'}),'SIZ26');
  assert.equal(yahooFutureContract('CL=F',{...meta,symbol:'CL=F',exchangeName:'NYM',shortName:'Crude Oil Jan 27'}),'CLF27');
  for(const patch of [{currency:'EUR'},{instrumentType:'ETF'},{exchangeName:'NYM'},{symbol:'SI=F'},
    {shortName:'Micro Gold Dec 26'},{shortName:'Gold Q4 26'}, {shortName:'Gold'}])assert.equal(yahooFutureContract('GC=F',{...meta,...patch}),undefined);
});
test('no-key US public snapshot aggregates only a fully observed session-aligned current bucket',async()=>{
  const r=await getLicensedLiveQuote('us','AAPL','4h',{nowMs,env:{},fetcher:fetchBody(chart())});
  assert.equal(r.status,'quote');
  if(r.status!=='quote')return;
  assert.equal(r.quote.provider,'yahoo');
  assert.equal(r.quote.quality,'observed');
  assert.deepEqual(r.quote.bar,{open:99,high:102,low:98,close:101,volume:70,
    start:epoch('2026-11-18T14:30:00Z'),end:epoch('2026-11-18T18:30:00Z'),interval:'4h'});
  for(const src of [chart(publicMeta,[minute-180,minute-60,minute]),chart({...publicMeta,regularMarketPrice:102})]){
    const incomplete=await getLicensedLiveQuote('us','AAPL','4h',{nowMs,env:{},fetcher:fetchBody(src)});
    assert.equal(incomplete.status,'quote');
    if(incomplete.status==='quote')assert.equal(incomplete.quote.bar,undefined);
  }
});
test('a US index uses its own published level even when it has no traded volume',async()=>{
  const body=chart({...publicMeta,symbol:'^GSPC',instrumentType:'INDEX'});
  body.chart.result[0].indicators.quote[0].volume=[0,0,0];
  const data=await getLicensedLiveQuote('us','^GSPC','5m',{nowMs,env,fetcher:fetchBody(body)});
  assert.equal(data.status,'quote');
  if(data.status==='quote'){
    assert.equal(data.quote.symbol,'^GSPC');
    assert.equal(data.quote.price,101);
    assert.equal(data.quote.bar,undefined);
  }
});
test('US equities prefer a newer verified public snapshot when Yahoo lags or fails, including class shares and DST',async()=>{
  for(const [day,utc] of [['2026-07-16','14:32:10'],['2026-11-18','15:32:10']]){
    const nowMs=Date.parse(day+'T'+utc+'Z'),now=nowMs/1000;
    const fields=Array<string>(40).fill('');
    Object.assign(fields,{0:'200',2:'BRK.B.N',3:'500.25',30:day+' 10:32:08',35:'USD'});
    const snapshot=(rows:string[],key='usBRK.B')=>new Response('v_'+key+'="'+rows.join('~')+'";');
    const yahoo=()=>Response.json(chart({...publicMeta,symbol:'BRK-B',regularMarketTime:now-25}));
    for(const first of [yahoo,()=>new Response('',{status:429})]){
      const q=await getLicensedLiveQuote('us','BRK-B','5m',{nowMs,env:{},fetcher:async url=>
        String(url)==='https://qt.gtimg.cn/q=usBRK.B'?snapshot(fields):first()});
      assert.equal(q.status,'quote');
      if(q.status==='quote')assert.deepEqual(q.quote,{market:'us',symbol:'BRK-B',currency:'USD',price:500.25,time:now-2,
        venue:'Tencent',provider:'tencent',quality:'observed'});
    }
    for(const [idx,value] of [[2,'BRK.A.N'],[2,'BRK.B.OTC'],[35,'EUR'],[30,day+' 10:15:00'],[30,day+' 10:33:00']] as const){
      const bad=fields.slice();bad[idx]=value;
      const q=await getLicensedLiveQuote('us','BRK-B','5m',{nowMs,env:{},fetcher:async url=>
        String(url).includes('gtimg')?snapshot(bad):yahoo()});
      assert.equal(q.status==='quote'&&q.quote.provider,'yahoo');
    }
  }
});
test('public fallback uses actual benchmark identities for US index levels',async()=>{
  const fields=Array<string>(40).fill('');
  Object.assign(fields,{0:'200',2:'.INX',3:'7402.59',30:'2026-11-18 09:32:09',35:'USD'});
  const fetcher:typeof fetch=async url=>String(url)==='https://qt.gtimg.cn/q=us.INX'?
    new Response('v_us.INX="'+fields.join('~')+'";'):new Response('',{status:503});
  const valid=await getLicensedLiveQuote('us','^GSPC','15m',{nowMs,env:{},fetcher});
  assert.equal(valid.status==='quote'&&valid.quote.price,7402.59);
  fields[2]='SPY.AM';
  const mismatch=await getLicensedLiveQuote('us','^GSPC','15m',{nowMs,env:{},fetcher});
  assert.notEqual(mismatch.status,'quote');
});
test('wrong listings, advertised delay, stale/future timestamps and an after-hours quote do not report live',async()=>{
  for(const [patch,status,at] of [
    [{symbol:'MSFT'},'unverified',nowMs],[{exchangeDataDelayedBy:15},'delayed',nowMs],
    [{regularMarketTime:time-61},'stale',nowMs],[{regularMarketTime:time+4},'stale',nowMs],
    [{regularMarketTime:epoch('2026-11-21T14:32:10Z')},'stale',Date.parse('2026-11-21T14:32:10Z')],
  ] as const){
    const r=await getLicensedLiveQuote('us','AAPL','1m',{nowMs:at,env:{},fetcher:fetchBody(chart({...publicMeta,...patch}))});
    assert.equal(r.status,status);
  }
});
test('public daily bars aggregate through this trading day and reject a missing weekday',async()=>{
  const dates=['2026-11-16','2026-11-17','2026-11-18'].map(d=>epoch(d+'T14:30:00Z'));
  const full=await getLicensedLiveQuote('us','AAPL','1w',{nowMs,env:{},fetcher:fetchBody(chart({...publicMeta,dataGranularity:'1d'},dates))});
  assert.equal(full.status,'quote');
  if(full.status==='quote'){
    assert.equal(full.quote.bar?.volume,70);
    assert.equal(full.quote.sessionBar?.volume,40);
  }
  const missing=await getLicensedLiveQuote('us','AAPL','1w',{nowMs,env:{},fetcher:fetchBody(chart({...publicMeta,dataGranularity:'1d'},[dates[0],dates[0],dates[2]]))});
  assert.equal(missing.status==='quote'&&missing.quote.bar,undefined);
});
test('unconfigured futures issue no requests, delayed mode and contract mismatch cannot create a live price',async()=>{
  const offline=await getLicensedLiveQuote('commodity','GC=F','1d',{nowMs,env:{},fetcher:async()=>{assert.fail('unexpected fetch');}});
  assert.equal(offline.status,'unconfigured');
  for(const [patch,status] of [[{mode:'I'},'delayed'],[{mode:'D'},'delayed'],[{symbol:'GCG27'},'unverified'],[{tradeDate:'2026-11-19'},'unverified']] as const){
    const r=await getLicensedLiveQuote('commodity','GC=F','1d',{nowMs,env,contract:'GCZ26',fetcher:fetchBody(result([{...row,...patch}]))});
    assert.equal(r.status,status);
  }
});
test('Barchart current named contract uses form POST and exchange timestamp; minute, volume and contract align',async()=>{
  const calls:string[]=[];
  const f:typeof fetch=async(url,init)=>{
    const u=new URL(String(url));calls.push(u.hostname+u.pathname);
    if(u.hostname.includes('yahoo'))return Response.json(chart(meta));
    assert.equal(u.search,'');assert.equal(init?.method,'POST');
    const form=new URLSearchParams(String(init?.body));
    assert.equal(form.get('apikey'),'unit-token');
    if(u.pathname.includes('Quote')){
      assert.equal(form.get('symbols'),'GCZ26');return Response.json(result([row]));
    }
    assert.equal(form.get('symbol'),'GCZ26');
    return Response.json(result([{symbol:'GCZ26',timestamp:'2026-11-18T09:32:00-05:00',tradingDay:row.tradeDate,...prices}]));
  };
  const r=await getLicensedLiveQuote('commodity','GC=F','1m',{nowMs,env,fetcher:f});
  assert.equal(calls.length,3);
  assert.equal(r.status,'quote');
  if(r.status!=='quote')return;
  assert.equal(r.quote.quality,'realtime');assert.equal(r.quote.contract,'GCZ26');assert.equal(r.quote.time,time);
  assert.deepEqual(r.quote.sessionBar,prices);
  assert.deepEqual(r.quote.bar,{...prices,start:minute,end:minute+60,interval:'1m',
    provider:'barchart',priceBasis:'barchart-contract-native',observedAt:time});
});

test('asynchronous futures OHLC preserves its own close when an actual current-minute history trade corroborates it',async()=>{
  for(const [symbol,contract,venue] of [['GC=F','GCZ26','COMEX'],['SI=F','SIZ26','COMEX'],['CL=F','CLF27','NYMEX'],['ES=F','ESZ26','CME']]){
    const market=symbol==='ES=F'?'usf':'commodity';
    for(const interval of ['1m','5m','15m','30m','1h','4h'] as const){
      const bounds=quotePeriodBounds(market,interval,time)!;
      const count=(minute-bounds.start)/60+1;
      const result=await getLicensedLiveQuote(market,symbol,interval,{contract,env,nowMs:nowMs+4000,
        fetcher:async (url,init)=>{
          const form=new URLSearchParams(String(init?.body));
          let results;
          if(String(url).includes('getQuote')){
            results=[{...row,symbol:contract,exchange:venue}];
          }else if(form.get('type')==='ticks'){
            results=[{symbol:contract,timestamp:new Date((time+2)*1000).toISOString(),tradingDay:row.tradeDate,tickPrice:102,tickSize:2}];
          }else{
            results=Array.from({length:count},(_,i)=>({symbol:contract,tradingDay:row.tradeDate,
              timestamp:new Date((bounds.start+i*60)*1000).toISOString(),...prices,close:i===count-1?102:101}));
          }
          return Response.json({status:{code:200},results});
        }});
      assert.equal(result.status,'quote');
      if(result.status!=='quote')continue;
      assert.equal(result.quote.price,101);
      assert.equal(result.quote.time,time);
      assert.deepEqual(result.quote.bar,{...prices,volume:prices.volume*count,close:102,...bounds,interval,observedAt:time+4,
        provider:'barchart',priceBasis:'barchart-contract-native'});
    }
  }
});

test('missing, delayed or differently dated history does not promote a minute label to a live futures bar',async()=>{
  const baseMinute={...prices,symbol:'GCZ26',tradingDay:row.tradeDate,timestamp:new Date(minute*1000).toISOString(),close:102};
  const baseTick={symbol:'GCZ26',tradingDay:row.tradeDate,timestamp:new Date((time-1)*1000).toISOString(),tickPrice:102,tickSize:1};
  const cases:{minutes?:Record<string,unknown>[];ticks?:Record<string,unknown>[];at?:number;denied?:boolean}[]=[
    {denied:true},{ticks:[]},{ticks:[{...baseTick,timestamp:new Date((minute-1)*1000).toISOString()}]},
    {ticks:[{...baseTick,timestamp:new Date((time+1)*1000).toISOString()}]},
    {ticks:[{...baseTick,mode:'D'}]},{ticks:[{...baseTick,exchange:'NYMEX'}]},{ticks:[{...baseTick,symbol:'GCG27'}]},
    {ticks:[{...baseTick,tradingDay:'2026-11-17'}]},{ticks:[{...baseTick,tickPrice:100}]},{ticks:[{...baseTick,tickSize:0}]},
    {minutes:[{...baseMinute,mode:'I'}]},{minutes:[{...baseMinute,exchange:'NYMEX'}]},{minutes:[{...baseMinute,symbol:'GCG27'}]},
    {minutes:[{...baseMinute,tradingDay:'2026-11-17'}]},{minutes:[{...baseMinute,timestamp:new Date((minute-60)*1000).toISOString()}]},
    {minutes:[baseMinute,baseMinute]},{at:minute+60},
  ];
  for(const item of cases){
    const response=await getLicensedLiveQuote('commodity','GC=F','1m',{contract:'GCZ26',env,nowMs:(item.at??time)*1000,
      fetcher:async(url,init)=>{
        if(String(url).includes('getQuote'))return Response.json(result([row]));
        const ticks=new URLSearchParams(String(init?.body)).get('type')==='ticks';
        if(ticks&&item.denied)return new Response(null,{status:403});
        return Response.json(result(ticks?item.ticks??[baseTick]:item.minutes??[baseMinute]));
      }});
    assert.equal(response.status,'quote');
    if(response.status!=='quote')continue;
    assert.equal(response.quote.price,101);
    assert.equal(response.quote.bar,undefined);
  }
});
test('lack of history entitlement preserves only the independently authorized price and day range',async()=>{
  const r=await getLicensedLiveQuote('commodity','GC=F','4h',{nowMs,env,contract:'GCZ26',
    fetcher:async u=>String(u).includes('History')?new Response(null,{status:403}):Response.json(result([row]))});
  assert.equal(r.status,'quote');
  if(r.status==='quote'){assert.equal(r.quote.bar,undefined);assert.deepEqual(r.quote.sessionBar,prices);}
});

test('metals and oil require the realtime venue, active contract and an actual trade rather than a settlement',async()=>{
  for(const [symbol,contract,exchange] of [['GC=F','GCZ26','COMEX'],['SI=F','SIZ26','COMEX'],['CL=F','CLF27','NYMEX']]){
    const read=(extra:Record<string,unknown>)=>getLicensedLiveQuote('commodity',symbol,'1d',{nowMs,env,contract,
      fetcher:fetchBody(result([{...row,symbol:contract,exchange,...extra}]))});
    const live=await read({});
    assert.equal(live.status,'quote');if(live.status==='quote')assert.equal(live.quote.venue,exchange);
    for(const extra of [{exchange:'OTC'},{exchange:undefined},{symbol:'GCY00'},{flag:'c'},{flag:'p'},{flag:'s'},{flag:'?'},{tradeDate:undefined}]){
      assert.equal((await read(extra)).status,'unverified');
    }
  }
});

test('an evening Globex minute queries the preceding civil date and a fresh session price survives a history delay',async()=>{
  const night=epoch('2026-11-17T23:02:10Z'),last=night-10;
  const quoteRow={...row,tradeTimestamp:new Date(night*1000).toISOString()};
  for(const missing of [false,true]){
    const q=await getLicensedLiveQuote('commodity','GC=F','5m',{nowMs:night*1000,contract:'GCZ26',env,
      fetcher:async(url,init)=>{
        const form=new URLSearchParams(String(init?.body));
        if(String(url).includes('getQuote'))return Response.json(result([quoteRow]));
        assert.equal(form.get('startDate'),'20261117');assert.equal(form.get('endDate'),'20261119');
        return Response.json(result((missing?[last-120,last-60]:[last-120,last-60,last]).map(t=>({
          ...prices,symbol:'GCZ26',tradingDay:'2026-11-18',timestamp:new Date(t*1000).toISOString(),
        }))));
      }});
    assert.equal(q.status,'quote');if(q.status!=='quote')continue;
    assert.equal(q.quote.price,101);
    assert.equal(q.quote.bar?.volume,missing?undefined:270);
  }
});
test('Alpaca returns the stated venue coverage with credentials only in HTTPS headers',async()=>{
  const r=await getLicensedLiveQuote('us','BRK-B','1m',{nowMs,env:{APCA_API_KEY_ID:'k',APCA_API_SECRET_KEY:'s'},
    fetcher:async (u,init)=>{
      const url=new URL(String(u));
      assert.equal(url.searchParams.get('feed'),'iex');assert.equal(url.searchParams.get('symbols'),'BRK.B');
      assert.equal(new Headers(init?.headers).get('APCA-API-SECRET-KEY'),'s');
      return Response.json({trades:{'BRK.B':{p:101,t:'2026-11-18T14:32:10.123456789Z'}}});
    }});
  assert.equal(r.status,'quote');
  if(r.status==='quote'){assert.equal(r.quote.venue,'IEX');assert.equal(r.quote.quality,'realtime');}
});
