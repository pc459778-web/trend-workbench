import type { AnalystRole, ModelAgent } from './consensus.ts';

function isLocalEndpoint(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname); } catch { return false; }
}
function isSafeEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) && !url.username && !url.password;
  } catch { return false; }
}

export interface ModelAgentConfig {
  id: string;
  role: AnalystRole;
  endpoint: string;
  model: string;
  apiKeyEnv?: string;
  weight?: number;
  timeoutMs?: number;
  estimatedCostUsdPerCall?: number;
}

/**
 * Load model topology from TREND_AI_MODELS (JSON) and secrets from named
 * environment variables. The JSON config contains environment-variable names,
 * never API key values.
 */
export function loadModelAgents(
  serialized = process.env.TREND_AI_MODELS ?? '',
  env: Record<string, string | undefined> = process.env,
): { agents: ModelAgent[]; warnings: string[] } {
  const mode = (env.TREND_AI_MODE ?? 'local').trim().toLowerCase();
  if (mode !== 'local') return { agents: [], warnings: ['仅支持零 API 费用本地模式；远程模型已禁用。'] };
  if (!serialized.trim()) return { agents: [], warnings: ['TREND_AI_MODELS is not configured. 本地 Ollama 模型需先启动并配置。'] };
  let rows: unknown;
  try { rows = JSON.parse(serialized); }
  catch { return { agents: [], warnings: ['TREND_AI_MODELS must be valid JSON.'] }; }
  if (!Array.isArray(rows)) return { agents: [], warnings: ['TREND_AI_MODELS must be a JSON array.'] };
  const agents: ModelAgent[] = [];
  const warnings: string[] = [];
  const roles = new Set<AnalystRole>(['trend', 'momentum', 'levels', 'risk', 'challenger']);
  const ids = new Set<string>();
  for (const [index, item] of rows.entries()) {
    if (!item || typeof item !== 'object') { warnings.push(`Model entry ${index + 1} is invalid.`); continue; }
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const role = row.role as AnalystRole;
    const endpoint = typeof row.endpoint === 'string' ? row.endpoint.trim() : '';
    const model = typeof row.model === 'string' ? row.model.trim() : '';
    const apiKeyEnv = typeof row.apiKeyEnv === 'string' ? row.apiKeyEnv.trim() : '';
    const isLocal = isLocalEndpoint(endpoint);
    if (!id || ids.has(id) || !roles.has(role) || !isSafeEndpoint(endpoint) || !isLocal || !model || (apiKeyEnv !== '' && !/^[A-Z][A-Z0-9_]{2,80}$/.test(apiKeyEnv))) {
      warnings.push(`Model entry ${index + 1} has invalid or duplicate configuration.`);
      continue;
    }
    const apiKey = apiKeyEnv ? env[apiKeyEnv]?.trim() : undefined;
    if (apiKeyEnv && !apiKey) { warnings.push(`Model ${id} is missing its API key environment variable.`); continue; }
    if (row.estimatedCostUsdPerCall !== undefined && row.estimatedCostUsdPerCall !== 0 && !(typeof row.estimatedCostUsdPerCall === 'number' && Number.isFinite(row.estimatedCostUsdPerCall) && row.estimatedCostUsdPerCall > 0)) {
      warnings.push(`Model ${id} has an invalid cost estimate; it was excluded.`); continue;
    }
    ids.add(id);
    const cost = row.estimatedCostUsdPerCall === undefined ? 0 : Number(row.estimatedCostUsdPerCall);
    agents.push({
      id, role, endpoint, model, apiKey: apiKey ?? '', isLocal: true, estimatedCostUsdPerCall: cost,
      ...(typeof row.weight === 'number' && Number.isFinite(row.weight) ? { weight: Math.max(0.1, Math.min(5, row.weight)) } : {}),
      ...(typeof row.timeoutMs === 'number' && Number.isFinite(row.timeoutMs) ? { timeoutMs: Math.max(1000, Math.min(45000, row.timeoutMs)) } : {}),

    });
  }
  return { agents, warnings };
}
