import type { AnalystRole, ModelAgent } from './consensus.ts';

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
  apiKeyEnv: string;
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
  if (!serialized.trim()) return { agents: [], warnings: ['TREND_AI_MODELS is not configured.'] };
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
    if (!id || ids.has(id) || !roles.has(role) || !isSafeEndpoint(endpoint) || !model || !/^[A-Z][A-Z0-9_]{2,80}$/.test(apiKeyEnv)) {
      warnings.push(`Model entry ${index + 1} has invalid or duplicate configuration.`);
      continue;
    }
    const apiKey = env[apiKeyEnv]?.trim();
    if (!apiKey) { warnings.push(`Model ${id} is missing its API key environment variable.`); continue; }
    ids.add(id);
    if (!(typeof row.estimatedCostUsdPerCall === 'number' && Number.isFinite(row.estimatedCostUsdPerCall) && row.estimatedCostUsdPerCall > 0)) {
      warnings.push(`Model ${id} has no positive estimatedCostUsdPerCall; it can use legacy analysis but is excluded from budgeted debate.`);
    }
    agents.push({
      id, role, endpoint, model, apiKey,
      ...(typeof row.weight === 'number' && Number.isFinite(row.weight) ? { weight: Math.max(0.1, Math.min(5, row.weight)) } : {}),
      ...(typeof row.timeoutMs === 'number' && Number.isFinite(row.timeoutMs) ? { timeoutMs: Math.max(1000, Math.min(45000, row.timeoutMs)) } : {}),
      ...(typeof row.estimatedCostUsdPerCall === 'number' && Number.isFinite(row.estimatedCostUsdPerCall) && row.estimatedCostUsdPerCall > 0 ? { estimatedCostUsdPerCall: Math.min(5, row.estimatedCostUsdPerCall) } : {}),
    });
  }
  return { agents, warnings };
}
