import type { ModelAgent } from './ai/consensus.ts';
import type { ChallengeProviderAdapter, AdjudicatorAdapter } from './multi-model-debate-orchestrator.ts';
import type { IndependentModelReport, ModelChallenge, AdjudicationProposal, ModelEvidence } from './multi-model-debate.ts';

type JsonObject = Record<string, unknown>;

const roleFor = (role: ModelAgent['role']): IndependentModelReport['role'] =>
  role === 'trend' ? 'trend' : role === 'risk' ? 'risk' :
  role === 'challenger' ? 'general' : role === 'momentum' ? 'flow' : 'technical';
const asStrings = (value: unknown, max = 8): string[] => {
  if (!Array.isArray(value) || value.length > max || !value.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error('模型返回的字符串数组格式无效。');
  }
  return value.map(item => (item as string).trim());
};
function parseObject(content: string): JsonObject {
  const trimmed = content.trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, '').replace(/\s*\u0060\u0060\u0060$/, '');
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型必须返回单一JSON对象。');
  return parsed as JsonObject;
}
async function callProvider(agent: ModelAgent, system: string, prompt: string, signal: AbortSignal) {
  const url = new URL(agent.endpoint);
  if (!agent.isLocal || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Remote model endpoints are disabled in local-only mode.');
  }
  const response = await fetch(agent.endpoint, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: agent.model, temperature: 0.1, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] }),
  });
  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}.`);
  const payload = await response.json() as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.length > 12000) throw new Error('模型响应内容缺失或过长。');
  return parseObject(content);
}
function identity(agent: ModelAgent) {
  const url = new URL(agent.endpoint);
  return { providerId: url.origin, providerModelId: agent.model, modelVersion: agent.model };
}
function evidencePrompt(evidence: ModelEvidence[]) {
  return JSON.stringify(evidence);
}
export function createDebateAdapters(agents: ModelAgent[]): {
  providers: ChallengeProviderAdapter[]; adjudicator: AdjudicatorAdapter;
} {
  const providers: ChallengeProviderAdapter[] = agents.map(agent => {
    const id = identity(agent);
    return {
      ...id, estimatedCostUsdPerCall: agent.isLocal ? 0 : (agent.estimatedCostUsdPerCall ?? Number.POSITIVE_INFINITY),
      async invoke(request, signal) {
        const value = await callProvider(agent, '你是独立加密市场分析员。只依据证据，不得编造。置信度为0到1的主观证据置信度，不是胜率。只返回JSON。',
          `阶段：独立分析。快照：${request.snapshotId}\n职责：${roleFor(agent.role)}\n证据：${evidencePrompt(request.evidence)}\n输出格式：{"side":"long|short|neutral","confidence":0.0,"thesis":"...","evidenceIds":["证据ID"],"risks":["..."]}`, signal);
        const side = value.side;
        if (!['long','short','neutral'].includes(String(side))) throw new Error('独立报告方向无效。');
        if (typeof value.confidence !== 'number' || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) throw new Error('独立报告置信度无效。');
        if (typeof value.thesis !== 'string' || !value.thesis.trim()) throw new Error('独立报告缺少论点。');
        const report: IndependentModelReport = {
          ...id, modelId: agent.id, snapshotId: request.snapshotId, role: roleFor(agent.role), stage: 'independent',
          side: side as IndependentModelReport['side'], confidence: value.confidence, thesis: value.thesis.trim().slice(0, 1200),
          evidenceIds: asStrings(value.evidenceIds, 12), risks: asStrings(value.risks, 8),
        };
        return { report };
      },
      async challenge(request, signal) {
        const value = await callProvider(agent, '你是严格的反方审查员。必须检查对方论点，引用真实证据ID。不得虚构反证。只返回JSON。',
          `快照：${request.snapshotId}\n己方报告：${JSON.stringify(request.ownReport)}\n目标报告：${JSON.stringify(request.targetReport)}\n可用证据：${evidencePrompt(request.evidence)}\n输出格式：{"agrees":false,"objection":"...","counterEvidenceIds":["证据ID"]}`, signal);
        if (typeof value.agrees !== 'boolean' || typeof value.objection !== 'string' || !value.objection.trim()) throw new Error('交叉质疑字段无效。');
        const challenge: ModelChallenge = {
          ...id, modelId: request.ownReport.modelId, snapshotId: request.snapshotId,
          targetModelId: request.targetReport.modelId, stage: 'challenge', agrees: value.agrees,
          objection: value.objection.trim().slice(0, 1200), counterEvidenceIds: asStrings(value.counterEvidenceIds, 12),
        };
        return { challenge };
      },
    };
  });
  const agent = agents.find(item => item.role === 'challenger') ?? agents.find(item => item.role === 'risk') ?? agents[agents.length - 1];
  if (!agent) throw new Error('No adjudicator model configured.');
  const id = identity(agent);
  const adjudicator: AdjudicatorAdapter = {
    ...id, estimatedCostUsdPerCall: agent.isLocal ? 0 : Number.POSITIVE_INFINITY,
    async invoke(request, signal) {
      const value = await callProvider(agent, '你是中央裁决员。你只能在独立报告和交叉质疑基础上提出研究裁决。硬门槛由本地程序计算，绝不能修改。只返回JSON。',
        `快照：${request.snapshotId}\n独立报告：${JSON.stringify(request.reports)}\n交叉质疑：${JSON.stringify(request.challenges)}\n本地硬门槛（只读）：${JSON.stringify(request.gates)}\n证据：${evidencePrompt(request.evidence)}\n输出格式：{"side":"long|short|neutral","decision":"observe|waiting|ready|reject","rationale":"...","acceptedEvidenceIds":["证据ID"],"unresolvedConflicts":["..."]}`, signal);
      if (!['long','short','neutral'].includes(String(value.side))) throw new Error('中央裁决方向无效。');
      if (!['observe','waiting','ready','reject'].includes(String(value.decision))) throw new Error('中央裁决决策无效。');
      if (typeof value.rationale !== 'string' || !value.rationale.trim()) throw new Error('中央裁决缺少理由。');
      const proposal: AdjudicationProposal = {
        snapshotId: request.snapshotId, stage: 'adjudication', side: value.side as AdjudicationProposal['side'],
        decision: value.decision as AdjudicationProposal['decision'], rationale: value.rationale.trim().slice(0, 1600),
        acceptedEvidenceIds: asStrings(value.acceptedEvidenceIds, 16), unresolvedConflicts: asStrings(value.unresolvedConflicts, 8),
      };
      return { proposal };
    },
  };
  return { providers, adjudicator };
}
