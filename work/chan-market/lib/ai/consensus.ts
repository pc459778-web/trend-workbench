/**
 * Provider-neutral, OpenAI-compatible multi-model consensus core.
 *
 * Configuration is supplied by the local server from environment variables.
 * API keys are never returned in results or included in prompts.
 */
export type TradeDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type AnalystRole = 'trend' | 'momentum' | 'levels' | 'risk' | 'challenger';

export interface ModelAgent {
  id: string;
  role: AnalystRole;
  endpoint: string;
  model: string;
  apiKey?: string;
  isLocal?: boolean;
  weight?: number;
  timeoutMs?: number;
  /** Conservative per-call USD estimate required by the debate budget. */
  estimatedCostUsdPerCall?: number;
}

export interface MarketEvidence {
  symbol: string;
  timeframe: string;
  asOf: number;
  snapshot: Record<string, unknown>;
  technicalEvidence: string[];
}

export interface AnalystOpinion {
  agentId: string;
  role: AnalystRole;
  direction: TradeDirection;
  confidence: number;
  reasons: string[];
  risks: string[];
  invalidation: string[];
}

export interface ConsensusResult {
  status: 'AGREED' | 'CONFLICT' | 'INSUFFICIENT' | 'ERROR';
  direction: TradeDirection;
  confidence: number;
  agreement: number;
  opinions: AnalystOpinion[];
  summary: string;
  errors: { agentId: string; message: string }[];
  generatedAt: number;
}

const ROLES: AnalystRole[] = ['trend', 'momentum', 'levels', 'risk', 'challenger'];
const DIRECTIONS = new Set<TradeDirection>(['LONG', 'SHORT', 'NEUTRAL']);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function safeEndpoint(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Model endpoint must use HTTPS (or loopback for local models).');
  }
  if (url.username || url.password) throw new Error('Credentials must not be embedded in the model endpoint.');
  return url.toString();
}

function parseOpinion(raw: string, agent: ModelAgent): AnalystOpinion {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Model did not return a JSON opinion.');
  const value = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  const direction = String(value.direction || 'NEUTRAL').toUpperCase() as TradeDirection;
  if (!DIRECTIONS.has(direction)) throw new Error('Model returned an invalid direction.');
  const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
  return {
    agentId: agent.id,
    role: agent.role,
    direction,
    confidence: clamp(Number(value.confidence) || 0, 0, 100),
    reasons: strings(value.reasons),
    risks: strings(value.risks),
    invalidation: strings(value.invalidation),
  };
}

function analystPrompt(evidence: MarketEvidence, role: AnalystRole): string {
  return [
    '你是加密资产研究团队中的独立分析员。只依据输入证据，不得虚构行情、新闻、指标或价格。',
    `你的职责：${role}。请独立判断，不迎合其他分析员。`,
    'LONG=看多，SHORT=看空，NEUTRAL=证据不足或观望。风险分析员和质疑分析员应主动寻找反证。',
    'confidence 是主观证据置信度 0-100，不是胜率。缺少数据时必须降低置信度。',
    '只返回 JSON：{"direction":"LONG|SHORT|NEUTRAL","confidence":0,"reasons":[],"risks":[],"invalidation":[]}',
    '行情证据：',
    JSON.stringify(evidence),
  ].join('\n');
}

async function askAgent(agent: ModelAgent, evidence: MarketEvidence, fetcher: typeof fetch): Promise<AnalystOpinion> {
  const endpoint = safeEndpoint(agent.endpoint);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(endpoint).hostname);
  if (!local) throw new Error('Remote model endpoints are disabled in local-only mode.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), clamp(agent.timeoutMs ?? 18000, 1000, 45000));
  try {
    const response = await fetcher(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: agent.model,
        temperature: 0.1,
        messages: [
          { role: 'system', content: '你是严谨、独立、保守的市场分析员。' },
          { role: 'user', content: analystPrompt(evidence, agent.role) },
        ],
      }),
    });
    if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}.`);
    const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
    const text = payload.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('Provider response is missing message content.');
    return parseOpinion(text, agent);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Run independent analysts in parallel. A directional signal is emitted only
 * when at least three analysts agree and weighted confidence clears the gate.
 */
export async function analyzeConsensus(
  evidence: MarketEvidence,
  agents: ModelAgent[],
  options: { minAnalysts?: number; minConfidence?: number; fetcher?: typeof fetch } = {},
): Promise<ConsensusResult> {
  const minAnalysts = clamp(options.minAnalysts ?? 3, 2, 5);
  const minConfidence = clamp(options.minConfidence ?? 68, 1, 100);
  const fetcher = options.fetcher ?? fetch;
  const unique = agents.filter((a, i) => ROLES.includes(a.role) && agents.findIndex(x => x.id === a.id) === i).slice(0, 5);
  const settled: Array<
    { opinion: AnalystOpinion } |
    { error: { agentId: string; message: string } }
  > = [];
  for (const agent of unique) {
    try {
      settled.push({ opinion: await askAgent(agent, evidence, fetcher) });
    } catch (error) {
      settled.push({
        error: {
          agentId: agent.id,
          message: error instanceof Error ? error.message : 'Model request failed.',
        },
      });
    }
  }
  const opinions: AnalystOpinion[] = [];
  const errors: { agentId: string; message: string }[] = [];
  for (const item of settled) {
    if ('opinion' in item && item.opinion) opinions.push(item.opinion);
    else if ('error' in item && item.error) errors.push(item.error);
  }
  const directional = opinions.filter(x => x.direction !== 'NEUTRAL');
  const long = directional.filter(x => x.direction === 'LONG');
  const short = directional.filter(x => x.direction === 'SHORT');
  const winner = long.length === short.length ? null : long.length > short.length ? long : short;
  const agreement = opinions.length && winner ? winner.length / opinions.length * 100 : 0;
  const weight = (x: AnalystOpinion) => Math.max(0.1, unique.find(a => a.id === x.agentId)?.weight ?? 1);
  const totalWeight = winner?.reduce((sum, x) => sum + weight(x), 0) ?? 0;
  const confidence = totalWeight ? winner!.reduce((sum, x) => sum + x.confidence * weight(x), 0) / totalWeight : 0;
  const enoughOpinions = opinions.length >= minAnalysts;
  const enoughWinner = !!winner && winner.length >= minAnalysts;
  const agreed = enoughOpinions && enoughWinner && agreement >= 75 && confidence >= minConfidence;
  const status: ConsensusResult['status'] = !opinions.length ? 'ERROR' : !enoughOpinions ? 'INSUFFICIENT' : agreed ? 'AGREED' : 'CONFLICT';
  return {
    status,
    direction: agreed && winner?.[0] ? winner[0].direction : 'NEUTRAL',
    confidence: Math.round(confidence),
    agreement: Math.round(agreement),
    opinions,
    summary: status === 'AGREED' ? '多模型方向一致，达到置信度门槛；仍需经过独立风险规则。' :
      status === 'CONFLICT' ? '模型意见存在分歧或置信度不足，保持观望。' :
      status === 'INSUFFICIENT' ? '有效分析模型不足，保持观望。' : '没有取得有效模型意见，保持观望。',
    errors,
    generatedAt: Date.now(),
  };
}
