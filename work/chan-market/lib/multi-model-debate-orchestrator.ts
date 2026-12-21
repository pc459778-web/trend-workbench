import {
  adjudicateDebate,
  validateChallenges,
  type AdjudicationProposal,
  type DebateHardGates,
  type DebateResult,
  type IndependentModelReport,
  type ModelChallenge,
  type ModelEvidence,
} from './multi-model-debate.ts';
import {
  runIndependentRound,
  type ModelCallBudget,
  type ModelCallLog,
  type ModelProviderAdapter,
} from './multi-model-orchestrator.ts';

export interface ChallengeProviderAdapter extends ModelProviderAdapter {
  challenge(
    request: { snapshotId: string; evidence: ModelEvidence[]; ownReport: IndependentModelReport; targetReport: IndependentModelReport },
    signal: AbortSignal,
  ): Promise<{ challenge: ModelChallenge; inputTokens?: number; outputTokens?: number; actualCostUsd?: number }>;
}
export interface AdjudicatorAdapter {
  providerId: string;
  providerModelId: string;
  modelVersion: string;
  estimatedCostUsdPerCall: number;
  timeoutMs?: number;
  invoke(
    request: { snapshotId: string; evidence: ModelEvidence[]; reports: IndependentModelReport[]; challenges: ModelChallenge[]; gates: DebateHardGates },
    signal: AbortSignal,
  ): Promise<{ proposal: AdjudicationProposal; inputTokens?: number; outputTokens?: number; actualCostUsd?: number }>;
}
export interface DebateBudget extends ModelCallBudget {
  maxChallengeCalls: number;
  maxChallengeCostUsd: number;
  adjudicationCostUsd: number;
  challengeTimeoutMs?: number;
  adjudicationTimeoutMs?: number;
}
export interface FullDebateResult {
  snapshotId: string;
  independent: IndependentModelReport[];
  challenges: ModelChallenge[];
  proposal: AdjudicationProposal | null;
  result: DebateResult;
  logs: ModelCallLog[];
  sufficient: boolean;
  estimatedCostUsd: number;
  errors: string[];
}
const neutralResult = (reason: string): DebateResult => ({
  side: 'neutral', decision: 'observe', approved: false, blockedBy: [reason],
  validIndependentReports: 0, validChallenges: 0, consensus: 'insufficient', rationale: [],
});
function createAbortError(): Error {
  const error = new Error('Operation was aborted.');
  error.name = 'AbortError';
  return error;
}

async function bounded<T>(
  timeoutMs: number,
  invoke: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) throw createAbortError();

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const aborted = new Promise<never>((_, reject) => {
    if (!parentSignal) return;
    onParentAbort = () => {
      controller.abort();
      reject(createAbortError());
    };
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  });

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Provider call timed out.'));
    }, timeoutMs);
  });

  try {
    const call = Promise.resolve().then(() => {
      if (parentSignal?.aborted) throw createAbortError();
      return invoke(controller.signal);
    });
    return await Promise.race([call, timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

/**
 * Executes independent analysis -> bounded cross-examination -> central proposal
 * -> deterministic adjudication. No provider is configured here; real adapters
 * must be supplied by a trusted server-side integration.
 */
export async function runFullDebate(input:{
  snapshotId:string;
  evidence:ModelEvidence[];
  providers:ChallengeProviderAdapter[];
  adjudicator:AdjudicatorAdapter;
  gates:DebateHardGates;
  budget:DebateBudget;
  signal?: AbortSignal;
}):Promise<FullDebateResult>{
  if (input.signal?.aborted) throw createAbortError();

  {
    const b = input.budget;
    const minimumIndependentModels = b.minimumIndependentModels ?? 3;
    const invalidBudget =
      !Number.isFinite(b.maxEstimatedCostUsd) || b.maxEstimatedCostUsd < 0 ||
      !Number.isInteger(b.maxCalls) || b.maxCalls < 0 ||
      !Number.isInteger(b.maxConcurrent) || b.maxConcurrent < 1 ||
      !Number.isFinite(b.timeoutMs) || b.timeoutMs < 1 ||
      !Number.isInteger(minimumIndependentModels) || minimumIndependentModels < 2 ||
      !Number.isInteger(b.maxChallengeCalls) || b.maxChallengeCalls < 0 ||
      !Number.isFinite(b.maxChallengeCostUsd) || b.maxChallengeCostUsd < 0 ||
      !Number.isFinite(b.adjudicationCostUsd) || b.adjudicationCostUsd < 0 ||
      (b.challengeTimeoutMs !== undefined && (!Number.isFinite(b.challengeTimeoutMs) || b.challengeTimeoutMs < 1)) ||
      (b.adjudicationTimeoutMs !== undefined && (!Number.isFinite(b.adjudicationTimeoutMs) || b.adjudicationTimeoutMs < 1));
    if (invalidBudget) {
      return { snapshotId: input.snapshotId, independent: [], challenges: [], proposal: null,
        result: { ...neutralResult('预算配置无效；禁止继续执行。'), validIndependentReports: 0 },
        logs: [], sufficient: false, estimatedCostUsd: 0, errors: ['Budget configuration is invalid.'] };
    }
  }
  const reservedChallengeBudget=Math.max(0,input.budget.maxChallengeCostUsd);
  const reservedAdjudicationBudget=Math.max(0,input.budget.adjudicationCostUsd);
  const independentBudget:ModelCallBudget={...input.budget,
    maxEstimatedCostUsd:Math.max(0,input.budget.maxEstimatedCostUsd-reservedChallengeBudget-reservedAdjudicationBudget),
  };
  const independent=await runIndependentRound({
    snapshotId:input.snapshotId,evidence:input.evidence,providers:input.providers,budget:independentBudget,
    signal:input.signal,
  });
  const logs=[...independent.logs];
  const errors=[...independent.errors];
  if(!independent.sufficient){
    return {snapshotId:input.snapshotId,independent:independent.reports,challenges:[],proposal:null,result:{...neutralResult('独立模型数量不足；不允许模型共识。'),validIndependentReports:independent.reports.length},logs,sufficient:false,estimatedCostUsd:independent.estimatedCostUsd,errors};
  }

  const reports=independent.reports;
  const challengeLimit=Math.max(0,Math.min(Math.floor(input.budget.maxChallengeCalls),reports.length));
  const challengeCostLimit=Math.min(reservedChallengeBudget,Math.max(0,input.budget.maxEstimatedCostUsd-independent.estimatedCostUsd-reservedAdjudicationBudget));
  let challengeSpend=0;
  const challengeTasks:{provider:ChallengeProviderAdapter;own:IndependentModelReport;target:IndependentModelReport}[]=[];
  for(let i=0;i<reports.length&&challengeTasks.length<challengeLimit;i++){
    const own=reports[i];
    const provider=input.providers.find(p=>p.providerId===own.providerId&&p.providerModelId===own.providerModelId&&p.modelVersion===own.modelVersion&&Number.isFinite(p.estimatedCostUsdPerCall)&&p.estimatedCostUsdPerCall>=0&&typeof p.challenge==='function');
    if(!provider?.challenge)continue;
    if(!Number.isFinite(provider.estimatedCostUsdPerCall)||provider.estimatedCostUsdPerCall<0)continue;
    const target=reports[(i+1)%reports.length];
    if(provider.estimatedCostUsdPerCall+challengeSpend>challengeCostLimit+1e-12)continue;
    challengeTasks.push({provider,own,target});
    challengeSpend+=provider.estimatedCostUsdPerCall;
  }
  const challenges:ModelChallenge[]=[];
  let cursor=0;
  const challengeWorker=async()=>{
    while(cursor<challengeTasks.length){
      if (input.signal?.aborted) throw createAbortError();
      const task=challengeTasks[cursor++];
      const started=Date.now();
      try{
        const challengeTimeout=input.budget.challengeTimeoutMs??input.budget.timeoutMs;
        const effectiveChallengeTimeout=Math.max(1,Math.floor(Math.min(challengeTimeout,task.provider.timeoutMs??challengeTimeout)));
        const response=await bounded(effectiveChallengeTimeout,signal=>task.provider.challenge({
          snapshotId:input.snapshotId,evidence:input.evidence,ownReport:task.own,targetReport:task.target,
        },signal),input.signal);
        if(response.challenge.providerId!==task.provider.providerId||response.challenge.providerModelId!==task.provider.providerModelId||response.challenge.modelId!==task.own.modelId
          ||response.challenge.targetModelId!==task.target.modelId||response.challenge.snapshotId!==input.snapshotId){
          logs.push({providerId:task.provider.providerId,providerModelId:task.provider.providerModelId,status:'invalid',latencyMs:Date.now()-started,estimatedCostUsd:task.provider.estimatedCostUsdPerCall,actualCostUsd:response.actualCostUsd,error:'Challenge identity, target, or snapshot mismatch.'});
          errors.push('交叉质疑身份、目标模型或快照不匹配。');
        }else{
          challenges.push(response.challenge);
          logs.push({providerId:task.provider.providerId,providerModelId:task.provider.providerModelId,status:'success',latencyMs:Date.now()-started,inputTokens:response.inputTokens,outputTokens:response.outputTokens,estimatedCostUsd:task.provider.estimatedCostUsdPerCall,actualCostUsd:response.actualCostUsd});
        }
      }catch(error){
        if (input.signal?.aborted) throw createAbortError();
        logs.push({providerId:task.provider.providerId,providerModelId:task.provider.providerModelId,status:'error',latencyMs:Date.now()-started,estimatedCostUsd:task.provider.estimatedCostUsdPerCall,error:error instanceof Error?error.message.slice(0,180):'Challenge call failed.'});
        errors.push('交叉质疑调用失败；不会补造质疑结果。');
      }
    }
  };
  await Promise.all(Array.from({length:Math.max(1,Math.min(input.budget.maxConcurrent,challengeTasks.length))},challengeWorker));
  if (input.signal?.aborted) throw createAbortError();
  const checkedChallenges=validateChallenges(challenges,reports,input.evidence);
  if(checkedChallenges.errors.length)errors.push(...checkedChallenges.errors);

  // Do not spend adjudication budget unless every independent model challenged.
  const challengedModelIds = new Set(
    checkedChallenges.valid.map(challenge => challenge.modelId),
  );
  const missingChallengeModels = reports.filter(
    report => !challengedModelIds.has(report.modelId),
  );
  if (missingChallengeModels.length > 0) {
    errors.push(
      `交叉质疑不完整：${missingChallengeModels.length} 个独立模型缺少有效质疑，已跳过中央裁决。`,
    );
  }

  let proposal:AdjudicationProposal|null=null;
  const adjudicatorCost=input.adjudicator.estimatedCostUsdPerCall;
  const challengeEstimatedCost=challengeSpend; // Reserve the full amount for every attempted challenge, including failed calls.
  const remainingTotalBudget=input.budget.maxEstimatedCostUsd-independent.estimatedCostUsd-challengeEstimatedCost;
  if(missingChallengeModels.length > 0){
    // Keep proposal null; partial challenges remain visible for audit.
  }else if(!Number.isFinite(adjudicatorCost)||adjudicatorCost<0||adjudicatorCost>input.budget.adjudicationCostUsd||adjudicatorCost>remainingTotalBudget+1e-12){
    errors.push('中央裁决超出费用预算，已跳过。');
  }else{
    const started=Date.now();
    try{
      const adjudicationTimeout=input.budget.adjudicationTimeoutMs??input.budget.timeoutMs;
      const effectiveAdjudicationTimeout=Math.max(1,Math.floor(Math.min(adjudicationTimeout,input.adjudicator.timeoutMs??adjudicationTimeout)));
      const response=await bounded(effectiveAdjudicationTimeout,signal=>input.adjudicator.invoke({
        snapshotId:input.snapshotId,evidence:input.evidence,reports,challenges:checkedChallenges.valid,gates:input.gates,
      },signal),input.signal);
      if(response.proposal.snapshotId!==input.snapshotId||response.proposal.stage!=='adjudication'){
        errors.push('中央裁决快照或阶段标记无效。');
        logs.push({providerId:input.adjudicator.providerId,providerModelId:input.adjudicator.providerModelId,status:'invalid',latencyMs:Date.now()-started,estimatedCostUsd:adjudicatorCost,actualCostUsd:response.actualCostUsd,error:'Adjudication snapshot or stage mismatch.'});
      }else{
        proposal=response.proposal;
        logs.push({providerId:input.adjudicator.providerId,providerModelId:input.adjudicator.providerModelId,status:'success',latencyMs:Date.now()-started,inputTokens:response.inputTokens,outputTokens:response.outputTokens,estimatedCostUsd:adjudicatorCost,actualCostUsd:response.actualCostUsd});
      }
    }catch(error){
      if (input.signal?.aborted) throw createAbortError();
      errors.push('中央裁决调用失败；未生成裁决结果。');
      logs.push({providerId:input.adjudicator.providerId,providerModelId:input.adjudicator.providerModelId,status:'error',latencyMs:Date.now()-started,estimatedCostUsd:adjudicatorCost,error:error instanceof Error?error.message.slice(0,180):'Adjudication call failed.'});
    }
  }
  if (input.signal?.aborted) throw createAbortError();
  const result=proposal?adjudicateDebate({
    reports,challenges:checkedChallenges.valid,proposal,gates:input.gates,availableEvidence:input.evidence,
    minimumIndependentModels:input.budget.minimumIndependentModels,
  }):{...neutralResult(missingChallengeModels.length > 0?'交叉质疑不完整；禁止中央裁决。':'中央裁决缺失或无效；禁止升级为入场。'),validIndependentReports:reports.length,validChallenges:checkedChallenges.valid.length};
  const estimatedCostUsd=logs.reduce((sum,log)=>sum+log.estimatedCostUsd,0);
  return {snapshotId:input.snapshotId,independent:reports,challenges:checkedChallenges.valid,proposal:proposal??null,result,logs,sufficient:independent.sufficient,estimatedCostUsd,errors};
}
