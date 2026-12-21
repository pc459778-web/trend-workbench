import test from 'node:test';
import assert from 'node:assert/strict';
import { runFullDebate, type ChallengeProviderAdapter, type AdjudicatorAdapter, type DebateBudget } from '../lib/multi-model-debate-orchestrator.ts';
import type { IndependentModelReport, ModelEvidence, DebateHardGates, AdjudicationProposal } from '../lib/multi-model-debate.ts';

const evidence:ModelEvidence[]=[{id:'e1',source:'market-data',observedAt:100,value:'closed bar'}];
const gates:DebateHardGates={dataFresh:true,dataComplete:true,closedCandleTrigger:true,priceInsideEntryZone:true,higherTimeframesAligned:true,energyConfirmed:true,riskRewardAtLeastMinimum:true,noInvalidation:true, marketRegimeConfirmed:true,};
const budget:DebateBudget={maxCalls:3,maxConcurrent:3,timeoutMs:100,maxEstimatedCostUsd:3,minimumIndependentModels:3,maxChallengeCalls:3,maxChallengeCostUsd:1,adjudicationCostUsd:1};
function waitWithSignal(ms:number,signal:AbortSignal):Promise<void>{
 return new Promise((resolve,reject)=>{
  const onAbort=()=>{
   clearTimeout(timer);
   signal.removeEventListener('abort',onAbort);
   reject(new Error('aborted'));
  };
  const timer=setTimeout(()=>{
   signal.removeEventListener('abort',onAbort);
   resolve();
  },ms);
  signal.addEventListener('abort',onAbort,{once:true});
  if(signal.aborted)onAbort();
 });
}
function provider(id:string,options:{timeoutMs?:number;challengeDelayMs?:number}={}):ChallengeProviderAdapter{
 const providerId='p-'+id,providerModelId='canonical-'+id,modelId='m-'+id;
 return {
  providerId,providerModelId,modelVersion:'v1',estimatedCostUsdPerCall:0.01,timeoutMs:options.timeoutMs,
  async invoke(request){
   const report:IndependentModelReport={providerId,providerModelId,modelId,modelVersion:'v1',snapshotId:request.snapshotId,role:'general',stage:'independent',side:'long',confidence:0.8,thesis:'Upward structure',evidenceIds:['e1'],risks:[]};
   return {report};
  },
  async challenge(request,signal){
     if(options.challengeDelayMs)await waitWithSignal(options.challengeDelayMs,signal);
   return {challenge:{providerId,providerModelId,modelId,snapshotId:request.snapshotId,targetModelId:request.targetReport.modelId,stage:'challenge',agrees:true,objection:'Reviewed opposing thesis and cited same evidence.',counterEvidenceIds:['e1']}};
  },
 };
}
const adjudicator:AdjudicatorAdapter={
 providerId:'central',providerModelId:'central-model',modelVersion:'v1',estimatedCostUsdPerCall:0.02,
 async invoke(request){
  const proposal:AdjudicationProposal={snapshotId:request.snapshotId,stage:'adjudication',side:'long',decision:'ready',rationale:'All independent reports align; hard gates supplied.',acceptedEvidenceIds:['e1'],unresolvedConflicts:[]};
  return {proposal};
 }
};
function delayedAdjudicator(timeoutMs:number,delayMs:number):AdjudicatorAdapter{
 return {
  ...adjudicator,
  timeoutMs,
  async invoke(request,signal){
   await waitWithSignal(delayMs,signal);
   return adjudicator.invoke(request,signal);
  },
 };
}

test('provider-specific challenge timeout is enforced',async()=>{
 const result=await runFullDebate({
  snapshotId:'s1',evidence,
  providers:[provider('a',{timeoutMs:5,challengeDelayMs:30}),provider('b'),provider('c')],
  adjudicator,gates,budget:{...budget,challengeTimeoutMs:100},
 });
 assert.equal(result.challenges.length,2);
 assert.ok(result.logs.some(log=>log.providerId==='p-a'&&log.status==='error'&&log.error?.includes('timed out')));
});

test('P0: incomplete cross-challenge coverage must skip central adjudication',async()=>{
 let adjudicatorCalls=0;
 const trackedAdjudicator:AdjudicatorAdapter={
  ...adjudicator,
  async invoke(request,signal){
   adjudicatorCalls++;
   return adjudicator.invoke(request,signal);
  },
 };
 const result=await runFullDebate({
  snapshotId:'s1',
  evidence,
  providers:[
   provider('a',{timeoutMs:5,challengeDelayMs:30}),
   provider('b'),
   provider('c'),
  ],
  adjudicator:trackedAdjudicator,
  gates,
  budget:{...budget,challengeTimeoutMs:100},
 });

 assert.equal(result.independent.length,3);
 assert.equal(result.challenges.length,2);
 assert.equal(result.proposal,null);
 assert.equal(result.result.approved,false);
 assert.equal(result.result.validChallenges,2);
 assert.equal(adjudicatorCalls,0);
 assert.ok(result.errors.some(error=>error.includes('交叉质疑不完整')));
});

test('challenge stage timeout remains the upper bound',async()=>{
 const result=await runFullDebate({
  snapshotId:'s1',evidence,
  providers:[provider('a',{timeoutMs:100,challengeDelayMs:30}),provider('b'),provider('c')],
  adjudicator,gates,budget:{...budget,challengeTimeoutMs:5},
 });
 assert.equal(result.challenges.length,2);
 assert.ok(result.logs.some(log=>log.providerId==='p-a'&&log.status==='error'&&log.error?.includes('timed out')));
});

test('provider-specific adjudication timeout prevents a proposal',async()=>{
 const result=await runFullDebate({
  snapshotId:'s1',evidence,
  providers:[provider('a'),provider('b'),provider('c')],
  adjudicator:delayedAdjudicator(5,30),gates,
  budget:{...budget,adjudicationTimeoutMs:100},
 });
 assert.equal(result.proposal,null);
 assert.equal(result.result.approved,false);
 assert.ok(result.logs.some(log=>log.providerId==='central'&&log.status==='error'&&log.error?.includes('timed out')));
});

test('adjudication stage timeout remains the upper bound',async()=>{
 const result=await runFullDebate({
  snapshotId:'s1',evidence,
  providers:[provider('a'),provider('b'),provider('c')],
  adjudicator:delayedAdjudicator(100,30),gates,
  budget:{...budget,adjudicationTimeoutMs:5},
 });
 assert.equal(result.proposal,null);
 assert.equal(result.result.approved,false);
 assert.ok(result.logs.some(log=>log.providerId==='central'&&log.status==='error'&&log.error?.includes('timed out')));
});

test('runs independent, cross-challenge and central adjudication against one snapshot',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b'),provider('c')],adjudicator,gates,budget});
 assert.equal(result.independent.length,3);
 assert.equal(result.challenges.length,3);
 assert.equal(result.result.approved,true);
 assert.equal(result.result.decision,'ready');
 assert.ok(result.logs.length>=7);
});
test('mixed independent directions remain visible in the full debate result',async()=>{
 const sides=['long','short','neutral'] as const;
 const providers=[provider('a'),provider('b'),provider('c')].map((base,index)=>({
  ...base,
  async invoke(request:Parameters<typeof base.invoke>[0],signal:AbortSignal){
   const response=await base.invoke(request,signal);
   return {...response,report:{...response.report,side:sides[index]}};
  },
 }));
 const result=await runFullDebate({snapshotId:'s1',evidence,providers,adjudicator,gates,budget});
 assert.equal(result.independent.length,3);
 assert.deepEqual(result.independent.map(report=>report.side),['long','short','neutral']);
 assert.equal(result.result.consensus,'mixed');
 assert.equal(result.result.approved,false);
 assert.equal(result.result.decision,'waiting');
});

test('model proposal cannot pass deterministic hard gates',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b'),provider('c')],adjudicator,gates:{...gates,closedCandleTrigger:false},budget});
 assert.equal(result.result.approved,false);
 assert.ok(result.result.blockedBy.some(x=>x.includes('已收盘K线')));
});
test('skips central adjudication when its cost exceeds budget',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b'),provider('c')],adjudicator:{...adjudicator,estimatedCostUsdPerCall:2},gates,budget});
 assert.equal(result.proposal,null);
 assert.equal(result.result.approved,false);
 assert.ok(result.errors.some(x=>x.includes('费用预算')));
});
test('insufficient independent models stop the debate before challenge and adjudication',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b')],adjudicator,gates,budget});
 assert.equal(result.challenges.length,0);
 assert.equal(result.independent.length,2);
 assert.equal(result.result.validIndependentReports,2);
 assert.equal(result.result.approved,false);
 assert.equal(result.sufficient,false);
 assert.equal(result.proposal,null);
 assert.equal(result.result.consensus,'insufficient');
});

test('reserves challenge and adjudication spend inside the shared total budget',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b'),provider('c')],adjudicator,gates,
  budget:{...budget,maxEstimatedCostUsd:1.005,maxChallengeCostUsd:1,adjudicationCostUsd:1}});
 assert.equal(result.independent.length,0);
 assert.equal(result.result.consensus,'insufficient');
 assert.equal(result.proposal,null);
});

test('external abort cancels active independent analysis and skips later stages',async()=>{
 const controller=new AbortController();
 let abortedProviders=0;
 let challengeCalls=0;
 let adjudicatorCalls=0;
 let resolveStarted!:()=>void;
 const started=new Promise<void>(r=>{resolveStarted=r;});
 const makeProvider=(id:string):ChallengeProviderAdapter=>{
  const providerId='p-'+id,providerModelId='canonical-'+id,modelId='m-'+id;
  return {
   providerId,providerModelId,modelVersion:'v1',
   estimatedCostUsdPerCall:0.01,
   timeoutMs:5000,
   invoke(_request,signal){
    resolveStarted();
    return new Promise((_resolve,reject)=>{
     const onAbort=()=>{abortedProviders++;reject(Object.assign(new Error('aborted'),{name:'AbortError'}));};
     signal.addEventListener('abort',onAbort,{once:true});
     if(signal.aborted)onAbort();
    });
   },
   async challenge(){challengeCalls++;throw new Error('should not run');},
  };
 };
 const promise=runFullDebate({
  snapshotId:'s1',evidence,
  providers:[makeProvider('a'),makeProvider('b'),makeProvider('c')],
  adjudicator:{...adjudicator,async invoke(){adjudicatorCalls++;throw new Error('should not run');}},
  gates,
  budget:{...budget,timeoutMs:5000},
  signal:controller.signal,
 });
 await started;
 controller.abort();
 await assert.rejects(promise,(err:unknown)=>err instanceof Error&&err.name==='AbortError');
 assert.ok(abortedProviders>=1);
 assert.equal(challengeCalls,0);
 assert.equal(adjudicatorCalls,0);
});

test('external abort cancels active challenge and skips adjudication',async()=>{
 const controller=new AbortController();
 let challengeAborted=false;
 let adjudicatorCalls=0;
 let resolveStarted!:()=>void;
 const started=new Promise<void>(r=>{resolveStarted=r;});
 const makeProvider=(id:string):ChallengeProviderAdapter=>{
  const providerId='p-'+id,providerModelId='canonical-'+id,modelId='m-'+id;
  return {
   providerId,providerModelId,modelVersion:'v1',
   estimatedCostUsdPerCall:0.01,
   timeoutMs:5000,
   async invoke(request){
    const report:IndependentModelReport={providerId,providerModelId,modelId,modelVersion:'v1',snapshotId:request.snapshotId,role:'general',stage:'independent',side:'long',confidence:0.8,thesis:'Upward structure',evidenceIds:['e1'],risks:[]};
    return {report};
   },
   challenge(_request,signal){
    resolveStarted();
    return new Promise((_resolve,reject)=>{
     const onAbort=()=>{challengeAborted=true;reject(Object.assign(new Error('aborted'),{name:'AbortError'}));};
     signal.addEventListener('abort',onAbort,{once:true});
     if(signal.aborted)onAbort();
    });
   },
  };
 };
 const promise=runFullDebate({
  snapshotId:'s1',evidence,
  providers:[makeProvider('a'),makeProvider('b'),makeProvider('c')],
  adjudicator:{...adjudicator,async invoke(){adjudicatorCalls++;throw new Error('should not run');}},
  gates,
  budget:{...budget,timeoutMs:5000,challengeTimeoutMs:5000},
  signal:controller.signal,
 });
 await started;
 controller.abort();
 await assert.rejects(promise,(err:unknown)=>err instanceof Error&&err.name==='AbortError');
 assert.equal(challengeAborted,true);
 assert.equal(adjudicatorCalls,0);
});

test('external abort during adjudication rejects with AbortError, not neutral',async()=>{
 const controller=new AbortController();
 let adjudicatorAborted=false;
 let resolveStarted!:()=>void;
 const started=new Promise<void>(r=>{resolveStarted=r;});
 const promise=runFullDebate({
  snapshotId:'s1',evidence,
  providers:[provider('a'),provider('b'),provider('c')],
  adjudicator:{
   ...adjudicator,
   timeoutMs:5000,
   invoke(_request,signal){
    resolveStarted();
    return new Promise((_resolve,reject)=>{
     const onAbort=()=>{adjudicatorAborted=true;reject(Object.assign(new Error('aborted'),{name:'AbortError'}));};
     signal.addEventListener('abort',onAbort,{once:true});
     if(signal.aborted)onAbort();
    });
   },
  },
  gates,
  budget:{...budget,timeoutMs:5000,adjudicationTimeoutMs:5000},
  signal:controller.signal,
 });
 await started;
 controller.abort();
 await assert.rejects(promise,(err:unknown)=>err instanceof Error&&err.name==='AbortError');
 assert.equal(adjudicatorAborted,true);
});

test('external abort stops queued challenge workers when maxConcurrent is 1',async()=>{
 const controller=new AbortController();
 let challengeCalls=0;
 let resolveStarted!:()=>void;
 const started=new Promise<void>(r=>{resolveStarted=r;});
 const makeProvider=(id:string):ChallengeProviderAdapter=>{
  const providerId='p-'+id,providerModelId='canonical-'+id,modelId='m-'+id;
  return {
   providerId,providerModelId,modelVersion:'v1',
   estimatedCostUsdPerCall:0.01,
   timeoutMs:5000,
   async invoke(request){
    const report:IndependentModelReport={providerId,providerModelId,modelId,modelVersion:'v1',snapshotId:request.snapshotId,role:'general',stage:'independent',side:'long',confidence:0.8,thesis:'Upward structure',evidenceIds:['e1'],risks:[]};
    return {report};
   },
   challenge(_request,signal){
    challengeCalls++;
    if(challengeCalls===1)resolveStarted();
    return new Promise((_resolve,reject)=>{
     const onAbort=()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'}));
     signal.addEventListener('abort',onAbort,{once:true});
     if(signal.aborted)onAbort();
    });
   },
  };
 };
 const promise=runFullDebate({
  snapshotId:'s1',evidence,
  providers:[makeProvider('a'),makeProvider('b'),makeProvider('c')],
  adjudicator,
  gates,
  budget:{...budget,maxConcurrent:1,timeoutMs:5000,challengeTimeoutMs:5000},
  signal:controller.signal,
 });
 await started;
 controller.abort();
 await assert.rejects(promise,(err:unknown)=>err instanceof Error&&err.name==='AbortError');
 assert.equal(challengeCalls,1);
});

test('P0: challenge call budget exhaustion must skip central adjudication', async () => {
 let adjudicatorCalls = 0;
 let challengeCalls = 0;

 const trackedProviders = ['a', 'b', 'c'].map(id => {
  const base = provider(id);
  const original = base.challenge.bind(base);
  base.challenge = async (request, signal) => {
   challengeCalls++;
   return original(request, signal);
  };
  return base;
 });

 const trackedAdjudicator: AdjudicatorAdapter = {
  ...adjudicator,
  async invoke(request, signal) {
   adjudicatorCalls++;
   return adjudicator.invoke(request, signal);
  },
 };

 const result = await runFullDebate({
  snapshotId: 's1',
  evidence,
  providers: trackedProviders,
  adjudicator: trackedAdjudicator,
  gates,
  budget: {
   ...budget,
   maxChallengeCalls: 2,
   maxChallengeCostUsd: 1,
   maxEstimatedCostUsd: 3,
   adjudicationCostUsd: 1,
  },
 });

 assert.equal(result.independent.length, 3);
 assert.equal(challengeCalls, 2);
 assert.equal(result.challenges.length, 2);
 assert.equal(result.result.validIndependentReports, 3);
 assert.equal(result.result.validChallenges, 2);
 assert.equal(result.proposal, null);
 assert.equal(result.result.approved, false);
 assert.equal(adjudicatorCalls, 0);
 assert.ok(result.errors.some(error => error.includes('交叉质疑不完整')));
});

test('P0-1: duplicate identity with NaN cost cannot bypass challenge budget', async () => {
  let nanProviderCalls = 0;
  let validAChallengeCalls = 0;

  const nanProvider: ChallengeProviderAdapter = {
    ...provider('a'),
    estimatedCostUsdPerCall: NaN,
    async challenge() {
      nanProviderCalls++;
      throw new Error('NaN-cost provider challenge must not run');
    },
  };

  const validA: ChallengeProviderAdapter = provider('a');
  const originalChallenge = validA.challenge.bind(validA);
  validA.challenge = async (request, signal) => {
    validAChallengeCalls++;
    return originalChallenge(request, signal);
  };

  const result = await runFullDebate({
    snapshotId: 's1',
    evidence,
    providers: [nanProvider, validA, provider('b'), provider('c')],
    adjudicator,
    gates,
    budget: {
      ...budget,
      maxChallengeCalls: 3,
      maxChallengeCostUsd: 0.015,
      maxEstimatedCostUsd: 10,
      adjudicationCostUsd: 1,
    },
  });

  assert.equal(nanProviderCalls, 0, 'NaN-cost provider must never run');
  assert.equal(validAChallengeCalls, 1, 'valid duplicate adapter should be selected');
  assert.equal(result.challenges.length, 1, 'challenge budget must permit only one call');
});

test('P0-2: NaN maxEstimatedCostUsd cannot bypass budget', async () => {
  let invokeCalls = 0;
  const counting = (id: string): ChallengeProviderAdapter => {
    const base = provider(id);
    return { ...base, async invoke(req, sig) { invokeCalls++; return base.invoke(req, sig); } };
  };
  const result = await runFullDebate({
    snapshotId: 's1', evidence,
    providers: [counting('a'), counting('b'), counting('c')],
    adjudicator, gates,
    budget: { ...budget, maxEstimatedCostUsd: NaN },
  });
  assert.equal(invokeCalls, 0, 'NaN budget must not invoke providers');
  assert.equal(result.independent.length, 0);
  assert.equal(result.sufficient, false);
});

test('P1-1: duplicate identity with NaN cost does not shadow legal provider challenge', async () => {
  let legalChallengeCalls = 0;
  const legalBase = provider('a');
  const legalProvider: ChallengeProviderAdapter = {
    ...legalBase,
    async challenge(req, sig) { legalChallengeCalls++; return legalBase.challenge(req, sig); },
  };
  const nanProvider: ChallengeProviderAdapter = {
    ...provider('a'),
    estimatedCostUsdPerCall: NaN,
    async challenge() { throw new Error('NaN-cost provider challenge must not run'); },
  };
  const result = await runFullDebate({
    snapshotId: 's1', evidence,
    providers: [nanProvider, legalProvider, provider('b'), provider('c')],
    adjudicator, gates,
    budget: { ...budget, maxChallengeCalls: 3, maxChallengeCostUsd: 0.015, maxEstimatedCostUsd: 10, adjudicationCostUsd: 1 },
  });
  assert.equal(legalChallengeCalls, 1, 'legal provider with same identity must run its challenge');
  assert.equal(result.challenges.length, 1);
});


test('P0: full debate rejects invalid integer budget parameters before model calls', async () => {
  const invalidBudgets: DebateBudget[] = [
    { ...budget, maxCalls: 1.5 },
    { ...budget, maxConcurrent: 1.5 },
    { ...budget, minimumIndependentModels: 1 },
    { ...budget, minimumIndependentModels: 2.5 },
    { ...budget, maxChallengeCalls: 1.5 },
    { ...budget, maxChallengeCalls: -1 },
  ];

  for (const invalid of invalidBudgets) {
    const result = await runFullDebate({
      snapshotId: 'invalid-budget',
      evidence,
      providers: [],
      adjudicator,
      gates,
      budget: invalid,
    });
    assert.equal(result.sufficient, false);
    assert.equal(result.proposal, null);
    assert.equal(result.result.approved, false);
    assert.ok(result.errors.includes('Budget configuration is invalid.'));
  }
});
