import test from 'node:test';
import assert from 'node:assert/strict';
import {replayShortTermCandidate} from '../lib/short-term-replay.ts';
import type {SignalCandidate} from '../lib/short-term-candidate-scan.ts';
import type {Candle,MarketData} from '../lib/market-types.ts';

const start=1_800_000_000;
const seconds=300;
const candidate=(overrides:Partial<SignalCandidate>={}):SignalCandidate=>({
  id:'BTCUSDT:5m:momentum:signal:long',symbol:'BTCUSDT',interval:'5m',family:'momentum-burst',
  side:'long',score:85,coveragePct:100,triggerPrice:100,invalidationPrice:95,targetPrice:110,
  riskReward:2,asOf:start,reasons:[],warnings:[],status:'watch',...overrides,
});
const candle=(i:number,open=100,high=102,low=99,close=101,closed=true):Candle=>({
  time:start+i*seconds,open,high,low,close,volume:100,closed,
});
function data(rows:Candle[]):MarketData {
  return {instrument:{id:'crypto:BTCUSDT',symbol:'BTCUSDT',name:'Bitcoin',market:'crypto',exchange:'Binance',currency:'USDT'},
    interval:'5m',source:'Binance',asOf:new Date((start+13*seconds)*1000).toISOString(),
    adjustment:'原始成交价格，不复权',delayNotice:'',warnings:[],availableIntervals:['5m'],candles:rows};
}
const twelve=()=>Array.from({length:13},(_,i)=>candle(i));

test('uses only the immediately following open and records a net target result after costs',()=>{
  const rows=twelve();rows[1]=candle(1,100,103,99,102);rows[2]=candle(2,102,111,101,110);
  const out=replayShortTermCandidate(candidate(),data(rows),{feeBps:5,slippageBps:3});
  assert.equal(out.status,'closed');assert.equal(out.entryAt,rows[1].time);assert.equal(out.exitReason,'target');
  assert.ok((out.netR??0)>0);assert.ok((out.netReturnPct??0)>0);assert.ok((out.mfeR??0)>0);assert.equal(out.barsObserved,2);
});

test('dual stop and target touches on one OHLC candle are ambiguous and never counted as a win',()=>{
  const rows=twelve();rows[1]=candle(1,100,111,94,103);
  const out=replayShortTermCandidate(candidate(),data(rows),{feeBps:0,slippageBps:0});
  assert.equal(out.status,'ambiguous-exit');assert.equal(out.netR,undefined);assert.equal(out.exitPrice,undefined);
});

test('an opening gap through invalidation exits at the worse opening price',()=>{
  const rows=twelve();rows[1]=candle(1,100,102,99,101);rows[2]=candle(2,93,96,92,94);
  const out=replayShortTermCandidate(candidate(),data(rows),{feeBps:0,slippageBps:0});
  assert.equal(out.status,'closed');assert.equal(out.exitReason,'gap-stop');assert.equal(out.exitPrice,93);
  assert.ok((out.netR??0)<0);
});

test('a missing bar invalidates the full forward window instead of skipping ahead',()=>{
  const rows=twelve();rows.splice(4,1);
  const out=replayShortTermCandidate(candidate(),data(rows));
  assert.equal(out.status,'data-gap');assert.equal(out.netR,undefined);
});

test('less than twelve completed forward candles is not treated as a completed sample',()=>{
  const rows=twelve().slice(0,8);
  const out=replayShortTermCandidate(candidate(),data(rows));
  assert.equal(out.status,'insufficient-window');assert.equal(out.netR,undefined);
});

test('forming candles and future bars cannot leak into the replay window',()=>{
  const rows=twelve();rows[12]={...rows[12],closed:false};
  const out=replayShortTermCandidate(candidate(),data(rows));
  assert.equal(out.status,'insufficient-window');
});

test('filtered candidates are excluded and mismatched source identity is rejected',()=>{
  assert.equal(replayShortTermCandidate(candidate({status:'filtered'}),data(twelve())).status,'filtered');
  assert.throws(()=>replayShortTermCandidate(candidate(),{...data(twelve()),instrument:{...data(twelve()).instrument,symbol:'ETHUSDT'}}),/does not match/);
});

test('round-trip costs reduce net R and short direction uses adverse fills',()=>{
  const rows=twelve();rows[1]=candle(1,100,101,99,100);rows[2]=candle(2,100,100,89,90);
  const plain=replayShortTermCandidate(candidate(),data(rows),{feeBps:0,slippageBps:0});
  const costly=replayShortTermCandidate(candidate(),data(rows),{feeBps:10,slippageBps:10});
  assert.ok((costly.netR??0)<(plain.netR??0));
  const short=candidate({side:'short',triggerPrice:100,invalidationPrice:105,targetPrice:90});
  const shortRows=twelve();shortRows[1]=candle(1,100,101,99,100);shortRows[2]=candle(2,100,101,89,90);
  const shortOut=replayShortTermCandidate(short,data(shortRows),{feeBps:0,slippageBps:0});
  assert.equal(shortOut.status,'closed');assert.equal(shortOut.exitReason,'target');assert.ok((shortOut.netR??0)>0);
});
