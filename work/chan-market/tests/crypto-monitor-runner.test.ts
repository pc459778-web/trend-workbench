import test from 'node:test';
import assert from 'node:assert/strict';
import { runCryptoMonitor, MonitorPersistenceError } from '../lib/crypto-monitor-runner.ts';

const candidate=(id:string)=>({id,title:'test alert',message:'test body',priority:'high' as const});

test('runner evaluates configured symbols in bounded batches and reports no-signal and paused results',async()=>{
  const visited:string[]=[];
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT','ETHUSDT','SOLUSDT'],sent:new Set(),topic:'topic-name-123456',
    evaluate:async symbol=>{visited.push(symbol);if(symbol==='BTCUSDT')return null;if(symbol==='ETHUSDT')throw new Error('timeframes disagree');return candidate('sol-1');},
    send:async()=>({ok:true}),persist:async()=>{}
  });
  assert.deepEqual(visited,['BTCUSDT','ETHUSDT','SOLUSDT']);
  assert.deepEqual(results.map(x=>x.status),['no-signal','paused','pushed']);
});

test('runner skips duplicate IDs even when a candidate is returned again after a source change',async()=>{
  const sent=new Set(['same-candle-setup']);
  let sends=0,persists=0;
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT'],sent,topic:'topic-name-123456',
    evaluate:async()=>candidate('same-candle-setup'),
    send:async()=>{sends++;},persist:async()=>{persists++;}
  });
  assert.equal(results[0].status,'duplicate');
  assert.equal(sends,0);
  assert.equal(persists,0);
});

test('runner never sends when a topic is not configured',async()=>{
  let sends=0,persists=0;
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT'],sent:new Set(),topic:'',
    evaluate:async()=>candidate('signal-1'),
    send:async()=>{sends++;},persist:async()=>{persists++;}
  });
  assert.equal(results[0].status,'confirmed-no-topic');
  assert.equal(sends,0);
  assert.equal(persists,0);
});

test('push failure pauses only that symbol and does not mark or persist its ID',async()=>{
  const sent=new Set<string>();let persists=0;
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT','ETHUSDT'],sent,topic:'topic-name-123456',
    evaluate:async symbol=>candidate(symbol),
    send:async(_topic,item)=>{if(item.id==='BTCUSDT')throw new Error('ntfy unavailable');},
    persist:async()=>{persists++;}
  });
  assert.equal(results[0].status,'paused');
  assert.equal(results[1].status,'pushed');
  assert.equal(sent.has('BTCUSDT'),false);
  assert.equal(sent.has('ETHUSDT'),true);
  assert.equal(persists,1);
});

test('state persistence failure aborts delivery and prevents the next evaluation batch',async()=>{
  const sent=new Set<string>();const visited:string[]=[];let sends=0;
  await assert.rejects(()=>runCryptoMonitor({
    symbols:['BTCUSDT','ETHUSDT','SOLUSDT'],sent,topic:'topic-name-123456',
    evaluate:async symbol=>{visited.push(symbol);return candidate(symbol);},
    send:async()=>{sends++;},
    persist:async()=>{throw new Error('disk unavailable');}
  }),error=>error instanceof MonitorPersistenceError&&/disk unavailable/.test(error.message));
  assert.deepEqual(visited,['BTCUSDT','ETHUSDT'],'the first batch may be evaluated together');
  assert.equal(sends,1,'a failed persistence stops delivery of the rest of the batch');
  assert.equal(sent.has('BTCUSDT'),true,'delivery succeeded, so keep the in-memory ID to prevent same-run duplicate');
  assert.equal(sent.has('ETHUSDT'),false);
});

test('successful notifications are persisted in order before the next evaluation batch starts',async()=>{
  const events:string[]=[];const sent=new Set<string>();
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT','ETHUSDT','SOLUSDT'],sent,topic:'topic-name-123456',
    evaluate:async symbol=>{events.push('evaluate:'+symbol);return candidate(symbol);},
    send:async(_topic,item)=>{events.push('send:'+item.id);},
    persist:async ids=>{events.push('persist:'+ids.join(','));}
  });
  assert.deepEqual(events,[
    'evaluate:BTCUSDT','evaluate:ETHUSDT',
    'send:BTCUSDT','persist:BTCUSDT',
    'send:ETHUSDT','persist:BTCUSDT,ETHUSDT',
    'evaluate:SOLUSDT','send:SOLUSDT','persist:BTCUSDT,ETHUSDT,SOLUSDT'
  ]);
  assert.deepEqual(results.map(x=>x.status),['pushed','pushed','pushed']);
});

test('explicit negative delivery acknowledgements are not marked or persisted',async()=>{
  const sent=new Set<string>();let persists=0;
  const results=await runCryptoMonitor({
    symbols:['BTCUSDT','ETHUSDT'],sent,topic:'topic-name-123456',
    evaluate:async symbol=>candidate(symbol),
    send:async(_topic,item)=>item.id==='BTCUSDT'?{ok:false,status:503}:{ok:true,status:200},
    persist:async()=>{persists++;}
  });
  assert.equal(results[0].status,'paused');
  assert.equal(results[1].status,'pushed');
  assert.equal(sent.has('BTCUSDT'),false);
  assert.equal(sent.has('ETHUSDT'),true);
  assert.equal(persists,1);
});

test('runner scans the full 12-symbol limit in pairs and preserves configured result order',async()=>{
  let active=0,maxActive=0;
  const symbols=['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','ADAUSDT','DOGEUSDT','TONUSDT','LINKUSDT','AVAXUSDT','DOTUSDT','LTCUSDT'];
  const visited:string[]=[];
  const results=await runCryptoMonitor({
    symbols,sent:new Set(),topic:'',
    evaluate:async symbol=>{
      visited.push(symbol);active++;maxActive=Math.max(maxActive,active);
      await new Promise(resolve=>setTimeout(resolve,5));
      active--;return null;
    },
    send:async()=>{throw new Error('must not send without topic');},persist:async()=>{}
  });
  assert.equal(maxActive,2);
  assert.deepEqual(visited,symbols);
  assert.deepEqual(results.map(x=>x.symbol),symbols);
  assert.ok(results.every(x=>x.status==='no-signal'));
});
