import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMarketRegime } from './market-regime.mjs';
import { scanShortTermCandidates } from './short-term-candidate-scan.mjs';
import { buildDebateHardGates } from './ai-debate-gates.mjs';

const start=1577836800;
const candle=(i,close,radius=1)=>({time:start+i*3600,open:close,high:close+radius,low:close-radius,close,volume:100,closed:true});

test('runtime regime uses closed candles and agrees with the frontend trend classification',()=>{
  const rising=Array.from({length:80},(_,i)=>candle(i,100+i));
  const result=evaluateMarketRegime(rising);
  assert.equal(result.status,'ready');
  assert.equal(result.state,'trend');
  assert.equal(result.direction,'long');
  assert.equal(evaluateMarketRegime(rising.slice(0,27)).status,'insufficient');
  assert.equal(evaluateMarketRegime(rising.map((bar,i)=>i===79?{...bar,closed:false}:bar)).direction,'long');
});

test('runtime debate gate blocks range, volatile, insufficient and opposite regimes',()=>{
  const base={
    now:1001000000,asOf:1000000000,interval:'5m',closedCandleCount:80,latestClosedCandleTime:1000999900,
    energy:{status:'ready',score:82,coveragePct:92,oiAligned:true},
    higherTimeframes:[{interval:'1h',direction:'up',fresh:true},{interval:'4h',direction:'up',fresh:true}],
    candidate:{side:'long',riskReward:2,status:'watch'},
    entry:{triggerConfirmed:true,currentPrice:100,zoneLow:99,zoneHigh:101},
    marketRegime:{status:'ready',state:'trend',direction:'long'},
  };
  assert.equal(buildDebateHardGates(base).marketRegimeConfirmed,true);
  for(const marketRegime of [
    {status:'ready',state:'range',direction:'neutral'},
    {status:'ready',state:'volatile',direction:'neutral'},
    {status:'insufficient',state:'transition',direction:'neutral'},
    {status:'ready',state:'trend',direction:'short'},
  ]) assert.equal(buildDebateHardGates({...base,marketRegime}).marketRegimeConfirmed,false);
});

test('runtime trigger gate is independent of legacy forecast journal fields',()=>{
  const base={asOf:1000000000,now:1001000000,interval:'5m',closedCandleCount:80,latestClosedCandleTime:1000999900,
    energy:null,higherTimeframes:[],candidate:null,marketRegime:{status:'insufficient',state:'transition',direction:'neutral'},
    entry:{triggerConfirmed:true,currentPrice:100,zoneLow:99,zoneHigh:101}};
  assert.equal(buildDebateHardGates(base).closedCandleTrigger,true);
});


test('runtime candidate scanner no longer depends on a legacy forecast journal',()=>{
  const candles=Array.from({length:80},(_,i)=>{
    const close=100+i*0.25;
    return {time:1800000000+i*300,open:close-0.08,high:close+0.2,low:close-0.2,close,volume:i>74?180:100,closed:true};
  });
  const candidates=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles,higher:[]});
  const candidate=candidates.find(item=>item.family==='momentum-burst'&&item.side==='long');
  assert.ok(candidate);
  assert.equal(candidate.marketRegime.state,'trend');
  assert.equal(candidate.marketRegime.direction,'long');
  assert.ok(candidate.warnings.every(message=>!message.includes('预测日志确认')));
});
