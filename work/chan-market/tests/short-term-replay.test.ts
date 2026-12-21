import test from 'node:test';
import assert from 'node:assert/strict';
import {replayShortTermCandidate,summarizeShortTermReplays,groupShortTermReplays,runShortTermBatchReplay,runShortTermHistoricalReplay,runShortTermCostSensitivityReplay,runShortTermHistoricalCostSensitivityReplay,discoverShortTermHistoricalCandidates,SHORT_TERM_REPLAY_COST_SCENARIOS,MIN_SHORT_TERM_REPLAY_BARS} from '../lib/short-term-replay.ts';
import type {SignalCandidate} from '../lib/short-term-candidate-scan.ts';
import type {Candle,MarketData} from '../lib/market-types.ts';

const start=1_700_000_000;
const seconds=300;
const candidate=(overrides:Partial<SignalCandidate>={}):SignalCandidate=>{
  const side=overrides.side??'long';
  return {
    id:'BTCUSDT:5m:momentum:signal:long',symbol:'BTCUSDT',interval:'5m',family:'momentum-burst',
    side,score:85,coveragePct:100,triggerPrice:100,invalidationPrice:95,targetPrice:110,
    riskReward:2,asOf:start,reasons:[],warnings:[],status:'watch',entryStatus:'waiting',
    ...overrides,
    marketRegime:overrides.marketRegime??{version:'wilder-adx14-v1',status:'ready',state:'trend',direction:side,adx:35,plusDI:30,minusDI:10,atrPct:1,volatilityPercentile:50,volatilitySamples:60,samples:80,asOf:start},
  };
};
const candle=(i:number,open=100,high=102,low=99,close=101,closed=true):Candle=>({
  time:start+i*seconds,open,high,low,close,volume:100,closed,
});
function data(rows:Candle[]):MarketData {
  return {instrument:{id:'crypto:BTCUSDT',symbol:'BTCUSDT',name:'Bitcoin',market:'crypto',exchange:'Binance',currency:'USDT'},
    interval:'5m',source:'Binance',asOf:new Date(((rows.at(-1)?.time??start)+seconds)*1000).toISOString(),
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


test('summary excludes incomplete and ambiguous outcomes from win rate and drawdown',()=>{
  const outcomes=[
    {id:'1',symbol:'BTCUSDT',interval:'5m' as const,family:'momentum-burst' as const,side:'long' as const,status:'closed' as const,netR:2,netReturnPct:1,barsObserved:2,reason:'target'},
    {id:'2',symbol:'BTCUSDT',interval:'5m' as const,family:'momentum-burst' as const,side:'long' as const,status:'closed' as const,netR:-1,netReturnPct:-0.5,barsObserved:1,reason:'stop'},
    {id:'3',symbol:'BTCUSDT',interval:'5m' as const,family:'momentum-burst' as const,side:'short' as const,status:'closed' as const,netR:-0.5,netReturnPct:-0.2,barsObserved:3,reason:'stop'},
    {id:'4',symbol:'BTCUSDT',interval:'5m' as const,family:'momentum-burst' as const,side:'long' as const,status:'ambiguous-exit' as const,barsObserved:1,reason:'ambiguous'},
    {id:'5',symbol:'BTCUSDT',interval:'5m' as const,family:'momentum-burst' as const,side:'long' as const,status:'data-gap' as const,barsObserved:2,reason:'gap'},
  ];
  const summary=summarizeShortTermReplays(outcomes);
  assert.equal(summary.total,5);assert.equal(summary.completed,3);
  assert.equal(summary.wins,1);assert.equal(summary.losses,2);
  assert.ok(Math.abs((summary.winRatePct??0)-100/3)<1e-9);
  assert.equal(summary.averageNetR,1/6);
  assert.equal(summary.averageWinR,2);assert.equal(summary.averageLossR,-0.75);
  assert.equal(summary.profitFactor,2/1.5);
  assert.equal(summary.maxDrawdownR,1.5);
  assert.equal(summary.maxConsecutiveLosses,2);
  assert.equal(summary.excluded.ambiguousExit,1);assert.equal(summary.excluded.dataGap,1);
});


test('groups replay results by strategy family, symbol and interval and ranks completed evidence first',()=>{
  const make=(id:string,symbol:string,interval:'5m'|'15m',family:'momentum-burst'|'trend-pullback',netR:number):any=>({
    id,symbol,interval,family,side:'long',status:'closed',netR,netReturnPct:netR,barsObserved:2,reason:'closed',
  });
  const grouped=groupShortTermReplays([
    make('a','BTCUSDT','5m','momentum-burst',1),
    make('b','BTCUSDT','5m','momentum-burst',-0.5),
    make('c','ETHUSDT','15m','trend-pullback',2),
  ],1);
  assert.equal(grouped.length,2);
  assert.equal(grouped[0].family,'trend-pullback');
  assert.equal(grouped[0].symbol,'ETHUSDT');
  assert.equal(grouped[0].completed,1);
  assert.equal(grouped[1].family,'momentum-burst');
  assert.equal(grouped[1].completed,2);
});


test('drawdown is calculated chronologically even when replay outcomes arrive out of order',()=>{
  const make=(id:string,entryAt:number,netR:number):any=>({
    id,symbol:'BTCUSDT',interval:'5m',family:'momentum-burst',side:'long',status:'closed',
    entryAt,netR,netReturnPct:netR,barsObserved:1,reason:'closed',
  });
  const summary=summarizeShortTermReplays([
    make('late-loss',300,-0.5),make('first-win',100,2),make('middle-loss',200,-1),
  ]);
  assert.equal(summary.maxDrawdownR,1.5);
  assert.equal(summary.averageNetR,1/6);
});


test('minimum completed sample gate keeps thin groups visible but unranked',()=>{
  const make=(id:string,symbol:string,netR:number):any=>({
    id,symbol,interval:'5m',family:'momentum-burst',side:'long',status:'closed',
    netR,netReturnPct:netR,entryAt:Number(id),barsObserved:1,reason:'closed',
  });
  const groups=groupShortTermReplays([
    make('1','THINUSDT',8),
    make('2','SOLIDUSDT',1),make('3','SOLIDUSDT',-0.2),
  ],2);
  assert.equal(groups.length,2);
  assert.equal(groups[0].symbol,'SOLIDUSDT');
  assert.equal(groups[0].eligibleForRanking,true);
  assert.equal(groups[0].rank,1);
  assert.equal(groups[1].symbol,'THINUSDT');
  assert.equal(groups[1].eligibleForRanking,false);
  assert.equal(groups[1].rank,null);
  assert.equal(groups[1].minimumCompletedSamples,2);
  assert.throws(()=>groupShortTermReplays([],0),/positive integer/);
});

test('cross-symbol drawdown is calculated independently per strategy-symbol group',()=>{
  const make=(id:string,symbol:string,netR:number,entryAt:number):any=>({
    id,symbol,interval:'5m',family:'momentum-burst',side:'long',status:'closed',
    netR,netReturnPct:netR,entryAt,barsObserved:1,reason:'closed',
  });
  const outcomes=[
    make('a1','AAAUSDT',5,1),make('b1','BBBUSDT',-5,2),
    make('a2','AAAUSDT',-5,3),make('b2','BBBUSDT',5,4),
  ];
  const groups=groupShortTermReplays(outcomes);
  assert.equal(groups.length,2);
  assert.ok(groups.every(group=>group.maxDrawdownR===5));
  // A pooled, interleaved equity curve reports 10R drawdown because it
  // incorrectly nets simultaneous independent symbol paths together.
  assert.equal(summarizeShortTermReplays(outcomes).maxDrawdownR,10);
});

test('batch replay matches symbol and timeframe, and reports missing data separately',()=>{
  const good=candidate();
  const absent=candidate({id:'ETHUSDT:5m:momentum:signal:long',symbol:'ETHUSDT'});
  const filtered=candidate({id:'filtered',status:'filtered',symbol:'MISSINGUSDT'});
  const outcomes=runShortTermBatchReplay([good,absent,filtered],[data(twelve())]);
  assert.equal(outcomes.length,3);
  assert.equal(outcomes[0].status,'closed');
  assert.equal(outcomes[1].status,'missing-data');
  assert.equal(outcomes[2].status,'filtered');
  const summary=summarizeShortTermReplays(outcomes);
  assert.equal(summary.completed,1);
  assert.equal(summary.excluded.missingData,1);
  assert.equal(summary.excluded.filtered,1);
});

test('default ranking gate requires 30 completed trades and ignores excluded outcomes',()=>{
  const make=(id:string,status:'closed'|'data-gap',netR=0.1):any=>({
    id,symbol:'DEFAULTUSDT',interval:'5m',family:'momentum-burst',side:'long',status,
    ...(status==='closed'?{netR,netReturnPct:netR,entryAt:Number(id)}:{}),
    barsObserved:1,reason:status,
  });
  const outcomes=Array.from({length:29},(_,i)=>make(String(i+1),'closed'));
  outcomes.push(make('30','data-gap'));
  const groups=groupShortTermReplays(outcomes);
  assert.equal(groups.length,1);
  assert.equal(groups[0].completed,29);
  assert.equal(groups[0].excluded.dataGap,1);
  assert.equal(groups[0].minimumCompletedSamples,30);
  assert.equal(groups[0].eligibleForRanking,false);
  assert.equal(groups[0].rank,null);
  outcomes.push(make('31','closed'));
  const eligible=groupShortTermReplays(outcomes)[0];
  assert.equal(eligible.completed,30);
  assert.equal(eligible.eligibleForRanking,true);
  assert.equal(eligible.rank,1);
});

test('batch replay rejects duplicate datasets and duplicate candidate identifiers',()=>{
  const rows=twelve();
  assert.throws(()=>runShortTermBatchReplay([candidate()],[data(rows),data(rows)]),/Duplicate replay dataset/);
  assert.throws(()=>runShortTermBatchReplay([candidate(),candidate()],[data(rows)]),/Duplicate replay candidate/);
});


test('historical discovery only scans prefixes available at each signal close',()=>{
  const rows=Array.from({length:60},(_,i)=>({...candle(i,100+i,101+i,99+i,100.5+i),volume:i>=30?180:100}));
  const full=data(rows);
  const outcomes=runShortTermHistoricalReplay(full);
  assert.ok(outcomes.length>0,'the synthetic completed-bar trend should produce historical candidates');
  assert.ok(outcomes.some(outcome=>outcome.status==='closed'));
  assert.ok(outcomes.every(outcome=>outcome.entryAt===undefined || outcome.entryAt>start+29*seconds));
});

test('historical replay publishes and enforces the minimum candle count',()=>{
  assert.equal(MIN_SHORT_TERM_REPLAY_BARS,42);
  const rows=Array.from({length:MIN_SHORT_TERM_REPLAY_BARS-1},(_,i)=>candle(i));
  assert.deepEqual(runShortTermHistoricalReplay(data(rows)),[]);
});

test('historical discovery rejects unsupported market intervals and malformed capture time',()=>{
  assert.throws(()=>runShortTermHistoricalReplay({...data(twelve()),interval:'1h' as any}),/supports crypto 5m and 15m/);
  assert.throws(()=>runShortTermHistoricalReplay({...data(twelve()),asOf:'invalid'}),/valid capture timestamp/);
});


test('cost sensitivity keeps frozen signals identical and net R degrades as costs rise',()=>{
  const rows=twelve();rows[1]=candle(1,100,103,99,102);rows[2]=candle(2,102,111,101,110);
  const results=runShortTermCostSensitivityReplay([candidate()],[data(rows)]);
  assert.deepEqual(results.map(x=>x.id),['low','base','stress']);
  assert.deepEqual(results.map(x=>x.outcomes.map(y=>y.id)),[
    [candidate().id],[candidate().id],[candidate().id],
  ]);
  assert.ok(results.every(x=>x.summary.completed===1));
  assert.ok((results[0].outcomes[0].netR??0)>(results[1].outcomes[0].netR??0));
  assert.ok((results[1].outcomes[0].netR??0)>(results[2].outcomes[0].netR??0));
  assert.equal(results[0].outcomes[0].entryAt,results[2].outcomes[0].entryAt);
  assert.equal(results[0].outcomes[0].exitAt,results[2].outcomes[0].exitAt);
  assert.equal(SHORT_TERM_REPLAY_COST_SCENARIOS[1].feeBps,5);
  assert.equal(SHORT_TERM_REPLAY_COST_SCENARIOS[1].slippageBps,3);
});

test('extreme fees can turn a gross target winner into a net loser',()=>{
  const rows=twelve();rows[1]=candle(1,100,103,99,102);rows[2]=candle(2,102,111,101,110);
  const [plain,extreme]=runShortTermCostSensitivityReplay([candidate()],[data(rows)],[
    {id:'zero',label:'Zero',feeBps:0,slippageBps:0},
    {id:'extreme',label:'Extreme',feeBps:999,slippageBps:0},
  ]);
  assert.ok((plain.outcomes[0].netR??0)>0);
  assert.ok((extreme.outcomes[0].netR??0)<0);
});

test('cost sensitivity rejects duplicate scenarios and invalid cost inputs',()=>{
  assert.throws(()=>runShortTermCostSensitivityReplay([],[],[
    {id:'same',label:'A',feeBps:1,slippageBps:1},
    {id:'same',label:'B',feeBps:2,slippageBps:2},
  ]),/unique/);
  assert.throws(()=>runShortTermCostSensitivityReplay([],[],[
    {id:'bad',label:'Bad',feeBps:-1,slippageBps:1},
  ]),/between 0 and 1000/);
});


test('historical cost scenarios share one causally discovered frozen candidate set',()=>{
  const rows=Array.from({length:80},(_,i)=>({...candle(i,100+i,101+i,99+i,100.5+i),volume:i>=30?180:100}));
  const captured=data(rows);
  const frozen=discoverShortTermHistoricalCandidates(captured);
  const scenarios=runShortTermHistoricalCostSensitivityReplay([captured]);
  assert.ok(frozen.length>0);
  assert.equal(scenarios.length,3);
  const expected=frozen.map(x=>x.id);
  for(const scenario of scenarios)
    assert.deepEqual(scenario.outcomes.map(x=>x.id),expected);
});


test('historical signal discovery restarts its 30-bar warmup after a candle gap',()=>{
  const rows=Array.from({length:110},(_,i)=>({...candle(i,100+i,101+i,99+i,100.5+i),volume:i>=30?180:100}));
  rows.splice(45,1);
  const captured=data(rows);
  const frozen=discoverShortTermHistoricalCandidates(captured);
  const firstAllowedTime=start+75*seconds;
  assert.ok(frozen.length>0);
  assert.ok(frozen.every(item=>item.asOf<start+45*seconds||item.asOf>=firstAllowedTime),
    'signals after a gap must wait for a fresh 30-bar contiguous warmup');
  assert.ok(frozen.some(item=>item.asOf>=firstAllowedTime),
    'candidate discovery should resume once the contiguous warmup is complete');
});
