import type { ModelAgent } from './ai/consensus.ts';
import type { ChallengeProviderAdapter, AdjudicatorAdapter } from './multi-model-debate-orchestrator.ts';
import type { IndependentModelReport, ModelChallenge, AdjudicationProposal, ModelEvidence } from './multi-model-debate.ts';

type JsonObject = Record<string, unknown>;

const roleFor = (role: ModelAgent['role']): IndependentModelReport['role'] =>
  role === 'trend' ? 'trend' : role === 'risk' ? 'risk' :
  role === 'challenger' ? 'general' : role === 'momentum' ? 'flow' : 'technical';

class UnknownEvidenceReferenceError extends Error {}

type ValidatedIndependentOutput = {
  side: IndependentModelReport['side'];
  confidence: number;
  thesis: string;
  evidenceIds: string[];
  risks: string[];
};

function validateIndependentStructure(
  value: JsonObject,
  availableIds: string[],
): ValidatedIndependentOutput {
  if (!Object.hasOwn(value, 'evidenceIds') || !Object.hasOwn(value, 'risks')) {
    throw new Error('模型返回的字符串数组格式无效：缺少 evidenceIds 或 risks 字段。');
  }

  const rawSide = value.side;
  const side = typeof rawSide === 'string' ? rawSide.trim().toLowerCase() : rawSide;
  if (!['long', 'short', 'neutral'].includes(String(side))) {
    throw new Error(`独立报告方向无效：${JSON.stringify(rawSide).slice(0, 80)}`);
  }

  if (
    typeof value.confidence !== 'number' ||
    !Number.isFinite(value.confidence) ||
    value.confidence < 0 ||
    value.confidence > 1
  ) {
    throw new Error('独立报告置信度无效。');
  }

  if (typeof value.thesis !== 'string' || !value.thesis.trim()) {
    throw new Error('独立报告缺少论点。');
  }

  const evidenceIds = asStrings(value.evidenceIds, 'evidenceIds', 12);
  const risks = asStrings(value.risks, 'risks', 8);

  const unknownEvidenceIds = evidenceIds.filter(id => !availableIds.includes(id));
  if (unknownEvidenceIds.length > 0) {
    throw new UnknownEvidenceReferenceError(
      `独立报告引用了未提供的证据ID：${unknownEvidenceIds.join(', ')}`,
    );
  }

  return {
    side: side as IndependentModelReport['side'],
    confidence: value.confidence,
    thesis: value.thesis.trim(),
    evidenceIds,
    risks,
  };
}

const asStrings = (value: unknown, field: string, max = 8): string[] => {
  const actual = Array.isArray(value)
    ? `数组，长度=${value.length}`
    : value === null ? 'null' : typeof value;
  let reason = '';
  if (!Array.isArray(value)) reason = `不是JSON数组，实际类型=${actual}`;
  else if (value.length > max) reason = `数组长度超过上限${max}`;
  else if (!value.every(item => typeof item === 'string' && item.trim().length > 0)) {
    reason = '数组含非字符串或空元素';
  }
  if (reason) {
    throw new Error(`模型返回的字符串数组格式无效：字段=${field}；${reason}。`);
  }
  return (value as unknown[]).map((item: unknown) => (item as string).trim());
};
function parseObject(content: string): JsonObject {
  const trimmed = content.trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, '').replace(/\s*\u0060\u0060\u0060$/, '');
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型必须返回单一JSON对象。');
  return parsed as JsonObject;
}
async function callProvider(agent: ModelAgent, system: string, prompt: string, signal: AbortSignal, maxTokens = 128) {
  const url = new URL(agent.endpoint);
  if (!agent.isLocal || url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Remote model endpoints are disabled in local-only mode.');
  }
  const isSmallContext = !/1[.]5b/i.test(agent.model);
  const promptLimit = isSmallContext ? 2200 : 5200;
  if (system.length + prompt.length > promptLimit) {
    throw new Error(`模型输入超过安全上下文预算（${system.length + prompt.length}/${promptLimit}字符）。`);
  }
  const response = await fetch(agent.endpoint, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: agent.model,
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }]
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).replace(/\s+/g, ' ').slice(0, 240);
    throw new Error(`Provider returned HTTP ${response.status}${detail ? `: ${detail}` : ''}.`);
  }
  const payload = await response.json() as {
    choices?: Array<{ message?: { content?: unknown; refusal?: unknown }; finish_reason?: string | null }>
  };
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new Error('模型输出达到token上限，JSON可能被截断；本次结果作废。');
  }
  const refusal = choice?.message?.refusal;
  if (typeof refusal === 'string' && refusal.trim()) {
    throw new Error(`模型拒绝生成报告：${refusal.trim().slice(0, 240)}`);
  }
  const content = choice?.message?.content;
  if (typeof content !== 'string' || content.length > 12000) {
    throw new Error('模型响应内容缺失或过长。');
  }
  return parseObject(content);
}

function assertSubstantiveText(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field}缺失或为空。`);
  }
  const normalized = value.trim().toLowerCase().replace(/[。.!！?？\s]/g, '');
  const placeholders = new Set([
    '简短理由', '简短冲突', '简短论点', '简短风险',
    '可见反证id', '可见证据id', '根据证据给出判断',
    'briefreason', 'shortreason', 'placeholder', 'todo',
    '待填写', '占位内容', '风险分析',
    '结合证据说明判断依据', '请根据证据分析',
    '待补充', '待分析', '具体依据', '请填写'
  ]);
  if (placeholders.has(normalized)) {
    throw new Error(`${field}是占位文本，不是实质分析。`);
  }

  // 模型诊断、字段校验错误和调用异常不能伪装成独立分析论点。
  const diagnosticPatterns = [
    /模型返回的.{0,30}(?:格式无效|类型无效)/i,
    /不是JSON数组/i,
    /字段\s*[=:：].{0,40}实际类型/i,
    /provider call failed|http\s+\d{3}/i,
    /(?:独立报告|模型输出).{0,20}(?:缺失|无效|失败)/i,
  ];
  if (diagnosticPatterns.some(pattern => pattern.test(value))) {
    throw new Error(`${field}包含模型诊断信息，不是实质分析。`);
  }
}

async function callValidatedProvider(
  agent: ModelAgent,
  system: string,
  initialPrompt: string,
  signal: AbortSignal,
  maxTokens: number,
  validate: (value: JsonObject) => void
): Promise<JsonObject> {
  let prompt = initialPrompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    // 网络错误、HTTP错误和JSON解析错误直接抛出，不进行格式重试。
    const value = await callProvider(agent, system, prompt, signal, maxTokens);
    try {
      validate(value);
      return value;
    } catch (error) {
      if (attempt === 1) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      prompt += `\n上一次JSON未通过校验：${reason}\n请重新生成完整JSON。不得照抄示例或占位文字；只能使用本次提供的真实证据ID。`;
    }
  }
  throw new Error('模型输出校验失败。');
}

function identity(agent: ModelAgent) {
  const url = new URL(agent.endpoint);
  return { providerId: url.origin, providerModelId: agent.model, modelVersion: agent.model };
}
function evidenceBucket(value: string): string {
  if (/能量总览|能量证据|价格能量|成交量能量|主动订单流|未平仓量|资金费率|OI/.test(value)) return 'energy';
  if (/高周期|EMA方向/.test(value)) return 'higher';
  if (/支撑|压力|摆动高点|摆动低点/.test(value)) return 'structure';
  if (/策略候选|候选扫描|入场限制/.test(value)) return 'candidate';
  if (/K线|收盘|价格变化|成交量/.test(value)) return 'market';
  return 'other';
}

function selectEvidence(evidence: ModelEvidence[], maxItems: number): ModelEvidence[] {
  const selected: ModelEvidence[] = [];
  const used = new Set<string>();
  const buckets = ['energy', 'higher', 'structure', 'candidate', 'market', 'other'];

  // First pass: cover different evidence categories instead of taking only
  // the first entries, which may all belong to the same category.
  for (const bucket of buckets) {
    if (selected.length >= maxItems) break;
    const item = evidence.find(candidate =>
      !used.has(candidate.id) && evidenceBucket(candidate.value) === bucket
    );
    if (item) {
      selected.push(item);
      used.add(item.id);
    }
  }

  // Second pass: fill remaining slots in original chronological/source order.
  for (const item of evidence) {
    if (selected.length >= maxItems) break;
    if (!used.has(item.id)) {
      selected.push(item);
      used.add(item.id);
    }
  }

  return selected;
}

function evidencePrompt(evidence: ModelEvidence[], maxItems = 4, maxValue = 100) {
  return JSON.stringify(selectEvidence(evidence, maxItems).map(item => ({
    id: item.id,
    source: item.source,
    observedAt: item.observedAt,
    value: item.value.slice(0, maxValue),
  })));
}
function compactReport(report: IndependentModelReport) {
  return {
    modelId: report.modelId,
    role: report.role,
    side: report.side,
    confidence: report.confidence,
    thesis: report.thesis.slice(0, 260),
    evidenceIds: report.evidenceIds.slice(0, 6),
    risks: report.risks.slice(0, 3),
  };
}

function compactChallenge(challenge: ModelChallenge) {
  return {
    modelId: challenge.modelId,
    targetModelId: challenge.targetModelId,
    agrees: challenge.agrees,
    objection: challenge.objection.slice(0, 180),
    counterEvidenceIds: challenge.counterEvidenceIds.slice(0, 4),
  };
}
export function createDebateAdapters(agents: ModelAgent[]): {
  providers: ChallengeProviderAdapter[]; adjudicator: AdjudicatorAdapter;
} {
  const providers: ChallengeProviderAdapter[] = agents.map(agent => {
    const id = identity(agent);
    return {
      ...id, estimatedCostUsdPerCall: agent.isLocal ? 0 : (agent.estimatedCostUsdPerCall ?? Number.POSITIVE_INFINITY), timeoutMs: agent.timeoutMs,
      async invoke(request, signal) {
        const isTinyModel = /0[.]5b|smollm2|360m/i.test(agent.model);
        const selectedEvidence = selectEvidence(request.evidence, isTinyModel ? 3 : 5);
        const availableIds = selectedEvidence.map(item => item.id);
        const tinyEvidence = selectedEvidence.map(item => ({
          id: item.id,
          value: item.value.slice(0, 65)
        }));
        const independentSystem = isTinyModel
          ? '你是独立加密市场分析员。只依据证据判断，不得编造。只返回完整JSON对象，必须含side、confidence、thesis、evidenceIds、risks。side为long/short/neutral；confidence为0到1数字；两个数组均为字符串数组。'
          : '你是独立加密市场分析员。只依据给出的证据，不得编造。必须完整输出JSON对象。side只能是long、short、neutral；confidence必须是0到1数字；thesis必须是非空字符串；evidenceIds和risks必须是JSON字符串数组。evidenceIds只能使用给出的真实证据ID；无风险时risks返回空数组。只返回JSON。';
        const independentPrompt = isTinyModel
          ? `独立分析。职责:${roleFor(agent.role)}。证据:${JSON.stringify(tinyEvidence)}。根据证据给出方向和置信度，thesis写具体依据且不超过40字；evidenceIds只能引用上述ID；risks最多1条，不超过20字；无明确风险用[]。只输出JSON。`
          : `阶段：独立分析。快照：${request.snapshotId}\n职责：${roleFor(agent.role)}\n可用证据ID：${JSON.stringify(availableIds)}\n证据：${JSON.stringify(selectedEvidence.map(item => ({id:item.id,source:item.source,observedAt:item.observedAt,value:item.value.slice(0,100)})))}\n输出格式：JSON对象必须包含side、confidence、thesis、evidenceIds、risks五个字段。side只能为long、short、neutral；confidence为0到1之间的数字；thesis必须是具体判断依据；evidenceIds和risks必须是字符串数组；evidenceIds只能引用上方可用证据ID；无明确风险时risks用空数组。不要输出示例或占位内容。`;
        let value: Awaited<ReturnType<typeof callProvider>>;
        let tinyFormatRetryUsed = false;
        let tinySemanticRetryUsed = false;

        try {
          value = await callProvider(
            agent,
            independentSystem,
            independentPrompt,
            signal,
            isTinyModel ? 320 : 192,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!isTinyModel || !message.includes('模型输出达到token上限')) throw error;

          tinyFormatRetryUsed = true;
          const compactSystem =
            '你是独立加密市场分析员。仅依据给出的证据。只返回完整JSON，字段为side、confidence、thesis、evidenceIds、risks。不得编造ID。';
          const compactPrompt =
            `职责:${roleFor(agent.role)}。证据:${JSON.stringify(tinyEvidence)}。` +
            'side只能为long、short、neutral；confidence必须为0到1之间的数字；' +
            'thesis必须是具体判断；evidenceIds和risks必须是字符串数组；' +
            'evidenceIds只能使用证据中的ID；无风险用[]。只输出JSON。';

          value = await callProvider(agent, compactSystem, compactPrompt, signal, 384);
        }

        // 第一阶段：完整结构校验。小模型最多允许一次格式纠正。
        let validated: ValidatedIndependentOutput;
        try {
          validated = validateIndependentStructure(value, availableIds);
        } catch (error) {
          if (
            !isTinyModel ||
            tinyFormatRetryUsed ||
            error instanceof UnknownEvidenceReferenceError
          ) {
            throw error;
          }

          tinyFormatRetryUsed = true;
          const correctionPrompt =
            `上次输出缺少或不符合必需字段。请重新生成完整JSON对象，不要解释，不要输出错误提示。` +
            `\n可用证据ID：${JSON.stringify(availableIds)}` +
            '\n必须包含side、confidence、thesis、evidenceIds、risks五个字段。' +
            '\nside只能为long、short、neutral；confidence必须为0到1之间的数字。' +
            '\nevidenceIds和risks必须是字符串数组；evidenceIds只能引用可用证据ID；无风险时risks用[]。' +
            '\nthesis必须是基于证据的具体判断。只输出JSON。';

          value = await callProvider(
            agent,
            independentSystem,
            correctionPrompt,
            signal,
            256,
          );

          // 格式纠正后必须重新检查全部结构；不能直接信任第二次输出。
          validated = validateIndependentStructure(value, availableIds);
        }

        // 第二阶段：只对结构完全有效的报告进行语义检查。
        const validateSemantics = (output: ValidatedIndependentOutput) => {
          assertSubstantiveText(output.thesis, '独立报告论点');
          for (const risk of output.risks) {
            assertSubstantiveText(risk, '独立报告风险');
          }
        };

        try {
          validateSemantics(validated);
        } catch (error) {
          if (tinySemanticRetryUsed) throw error;
          tinySemanticRetryUsed = true;

          const correctionPrompt =
            `请重新进行独立分析，并输出完整JSON对象。` +
            `\n职责：${roleFor(agent.role)}` +
            `\n可用证据ID：${JSON.stringify(availableIds)}` +
            '\n论点必须是具体、实质性的证据分析，不得使用占位文字或错误提示。' +
            '\nside只能为long、short、neutral；confidence必须为0到1之间的数字。' +
            '\nevidenceIds和risks必须是字符串数组；无明确风险时risks用[]。只输出JSON。';

          value = await callProvider(
            agent,
            independentSystem,
            correctionPrompt,
            signal,
            isTinyModel ? 256 : 192,
          );

          // 语义纠正后同样重新检查全部结构和语义。
          validated = validateIndependentStructure(value, availableIds);
          validateSemantics(validated);
        }

        const report: IndependentModelReport = {
          ...id,
          modelId: agent.id,
          snapshotId: request.snapshotId,
          role: roleFor(agent.role),
          stage: 'independent',
          side: validated.side,
          confidence: validated.confidence,
          thesis: validated.thesis.slice(0, 1200),
          evidenceIds: validated.evidenceIds,
          risks: validated.risks,
        };
        return { report };
      },
      async challenge(request, signal) {
        const isTinyChallengeModel = /0[.]5b/i.test(agent.model);
        const tinyEvidence = selectEvidence(request.evidence, 2);
        const challengeEvidence = isTinyChallengeModel
          ? tinyEvidence
          : selectEvidence(request.evidence, 3);
        const availableIds = new Set(challengeEvidence.map(item => item.id));
        const prompt = isTinyChallengeModel
          ? `己方:${request.ownReport.side}|${request.ownReport.thesis.slice(0,80)}
目标:${request.targetReport.modelId}|${request.targetReport.side}|${request.targetReport.thesis.slice(0,100)}
证据:${JSON.stringify(challengeEvidence.map(item => ({id:item.id,value:item.value.slice(0,45)})))}
指出目标论点的具体缺陷。agrees为布尔值；counterEvidenceIds只能用给出的真实ID，无反证用[]。只输出含agrees、objection、counterEvidenceIds的JSON。`
          : `快照：${request.snapshotId}
己方报告：${JSON.stringify(compactReport(request.ownReport))}
目标报告：${JSON.stringify(compactReport(request.targetReport))}
可用证据：${evidencePrompt(challengeEvidence, 3, 90)}
请具体审查目标报告的论点，指出逻辑缺口、证据不足或风险。objection必须是针对目标报告的实质理由，不能使用模板或占位文字。
agrees必须是布尔值。counterEvidenceIds只能填写可用证据中的真实ID；没有直接反证时填写空数组，并在objection中解释原因。
只输出JSON对象，包含agrees、objection、counterEvidenceIds三个字段。`;
        const value = await callValidatedProvider(
          agent,
          isTinyChallengeModel
            ? '你是反方审查员。依据双方观点和证据找出具体缺陷，不得编造。只返回JSON。'
            : '你是严格、独立的反方审查员。必须基于给定报告和证据进行审查，不得虚构证据，不得照抄模板。只返回JSON。',
          prompt,
          signal,
          96,
          result => {
            if (typeof result.agrees !== 'boolean') {
              throw new Error('交叉质疑agrees必须是布尔值。');
            }
            assertSubstantiveText(result.objection, '交叉质疑理由');
            const ids = asStrings(result.counterEvidenceIds, 'counterEvidenceIds', 12);
            if (ids.some(id => !availableIds.has(id))) {
              throw new Error('交叉质疑引用了当前快照不存在的证据ID。');
            }
          }
        );
        const challenge: ModelChallenge = {
          ...id,
          modelId: request.ownReport.modelId,
          snapshotId: request.snapshotId,
          targetModelId: request.targetReport.modelId,
          stage: 'challenge',
          agrees: value.agrees as boolean,
          objection: (value.objection as string).trim().slice(0, 1200),
          counterEvidenceIds: asStrings(value.counterEvidenceIds, 'counterEvidenceIds', 12),
        };
        return { challenge };
      },
    };
  });
  const agent = agents.find(item => item.role === 'trend') ?? agents.find(item => item.role === 'risk') ?? agents.find(item => item.role === 'challenger') ?? agents[agents.length - 1];
  if (!agent) throw new Error('No adjudicator model configured.');
  const id = identity(agent);
  const adjudicator: AdjudicatorAdapter = {
    ...id, estimatedCostUsdPerCall: agent.isLocal ? 0 : Number.POSITIVE_INFINITY, timeoutMs: agent.timeoutMs,
    async invoke(request, signal) {
      const adjudicationEvidence = selectEvidence(request.evidence, 4);
      const availableIds = new Set(adjudicationEvidence.map(item => item.id));
      const prompt = `快照：${request.snapshotId}
独立报告：${JSON.stringify(request.reports.map(compactReport))}
交叉质疑：${JSON.stringify(request.challenges.map(compactChallenge))}
本地硬门槛（只读，不得修改）：${JSON.stringify(request.gates)}
证据：${evidencePrompt(adjudicationEvidence, 4, 100)}
请综合独立报告、交叉质疑和证据，给出研究裁决。
side只能是long、short或neutral之一。
decision必须且只能选择observe、waiting、ready、reject之一，不得输出选项列表。
rationale必须说明裁决依据和主要风险，不能使用占位文字。
acceptedEvidenceIds只能填写上方真实证据ID，至少引用一个；unresolvedConflicts填写尚未解决的冲突，没有则使用空数组。
只输出包含side、decision、rationale、acceptedEvidenceIds、unresolvedConflicts的JSON对象。`;
      const value = await callValidatedProvider(
        agent,
        '你是中央研究裁决员。只能综合独立分析和交叉质疑提出研究意见。本地硬门槛由程序计算，绝不能修改或绕过。模型的ready不代表批准入场。只返回JSON。',
        prompt,
        signal,
        128,
        result => {
          if (!['long', 'short', 'neutral'].includes(String(result.side))) {
            throw new Error('中央裁决方向无效。');
          }
          if (!['observe', 'waiting', 'ready', 'reject'].includes(String(result.decision))) {
            throw new Error('中央裁决决策无效，必须是单一合法选项。');
          }
          assertSubstantiveText(result.rationale, '中央裁决理由');
          const accepted = asStrings(result.acceptedEvidenceIds, 'acceptedEvidenceIds', 16);
          if (accepted.length === 0) {
            throw new Error('中央裁决至少需要引用一条真实证据。');
          }
          if (accepted.some(id => !availableIds.has(id))) {
            throw new Error('中央裁决引用了当前快照不存在的证据ID。');
          }
          asStrings(result.unresolvedConflicts, 'unresolvedConflicts', 8);
        }
      );
      const proposal: AdjudicationProposal = {
        snapshotId: request.snapshotId,
        stage: 'adjudication',
        side: value.side as AdjudicationProposal['side'],
        decision: value.decision as AdjudicationProposal['decision'],
        rationale: (value.rationale as string).trim().slice(0, 1600),
        acceptedEvidenceIds: asStrings(value.acceptedEvidenceIds, 'acceptedEvidenceIds', 16),
        unresolvedConflicts: asStrings(value.unresolvedConflicts, 'unresolvedConflicts', 8),
      };
      return { proposal };
    },
  };
  return { providers, adjudicator };
}
