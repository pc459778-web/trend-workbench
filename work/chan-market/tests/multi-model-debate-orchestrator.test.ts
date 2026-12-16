import test from 'node:test';
import assert from 'node:assert/strict';
import { runFullDebate, type ChallengeProviderAdapter, type AdjudicatorAdapter, type DebateBudget } from '../lib/multi-model-debate-orchestrator.ts';
import type { IndependentModelReport, ModelEvidence, DebateHardGates, AdjudicationProposal } from '../lib/multi-model-debate.ts';

const evidence:ModelEvidence[]=[{id:'e1',source:'market-data',observedAt:100,value:'closed bar'}];
const gates:DebateHardGates={dataFresh:true,dataComplete:true,closedCandleTrigger:true,priceInsideEntryZone:true,higherTimeframesAligned:true,energyConfirmed:true,riskRewardAtLeastMinimum:true,noInvalidation:true};
const budget:DebateBudget={maxCalls:3,maxConcurrent:3,timeoutMs:100,maxEstimatedCostUsd:3,minimumIndependentModels:3,maxChallengeCalls:3,maxChallengeCostUsd:1,adjudicationCostUsd:1};
function provider(id:string):ChallengeProviderAdapter{
 const providerId='p-'+id,providerModelId='canonical-'+id,modelId='m-'+id;
 return {
  providerId,providerModelId,modelVersion:'v1',estimatedCostUsdPerCall:0.01,
  async invoke(request){
   const report:IndependentModelReport={providerId,providerModelId,modelId,modelVersion:'v1',snapshotId:request.snapshotId,role:'general',stage:'independent',side:'long',confidence:0.8,thesis:'Upward structure',evidenceIds:['e1'],risks:[]};
   return {report};
  },
  async challenge(request){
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
test('runs independent, cross-challenge and central adjudication against one snapshot',async()=>{
 const result=await runFullDebate({snapshotId:'s1',evidence,providers:[provider('a'),provider('b'),provider('c')],adjudicator,gates,budget});
 assert.equal(result.independent.length,3);
 assert.equal(result.challenges.length,3);
 assert.equal(result.result.approved,true);
 assert.equal(result.result.decision,'ready');
 assert.ok(result.logs.length>=7);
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
