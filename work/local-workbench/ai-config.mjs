// lib/ai/config.ts
function isLocalEndpoint(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}
function isSafeEndpoint(value) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) && !url.username && !url.password;
  } catch {
    return false;
  }
}
function loadModelAgents(serialized = process.env.TREND_AI_MODELS ?? "", env = process.env) {
  const mode = (env.TREND_AI_MODE ?? "local").trim().toLowerCase();
  if (mode !== "local") return { agents: [], warnings: ["\u4EC5\u652F\u6301\u96F6 API \u8D39\u7528\u672C\u5730\u6A21\u5F0F\uFF1B\u8FDC\u7A0B\u6A21\u578B\u5DF2\u7981\u7528\u3002"] };
  if (!serialized.trim()) return { agents: [], warnings: ["TREND_AI_MODELS is not configured. \u672C\u5730 Ollama \u6A21\u578B\u9700\u5148\u542F\u52A8\u5E76\u914D\u7F6E\u3002"] };
  let rows;
  try {
    rows = JSON.parse(serialized);
  } catch {
    return { agents: [], warnings: ["TREND_AI_MODELS must be valid JSON."] };
  }
  if (!Array.isArray(rows)) return { agents: [], warnings: ["TREND_AI_MODELS must be a JSON array."] };
  const agents = [];
  const warnings = [];
  const roles = /* @__PURE__ */ new Set(["trend", "momentum", "levels", "risk", "challenger"]);
  const ids = /* @__PURE__ */ new Set();
  for (const [index, item] of rows.entries()) {
    if (!item || typeof item !== "object") {
      warnings.push(`Model entry ${index + 1} is invalid.`);
      continue;
    }
    const row = item;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const role = row.role;
    const endpoint = typeof row.endpoint === "string" ? row.endpoint.trim() : "";
    const model = typeof row.model === "string" ? row.model.trim() : "";
    const isLocal = isLocalEndpoint(endpoint);
    if (!id || ids.has(id) || !roles.has(role) || !isSafeEndpoint(endpoint) || !isLocal || !model) {
      warnings.push(`Model entry ${index + 1} has invalid or duplicate configuration.`);
      continue;
    }
    if (row.apiKeyEnv) warnings.push(`Model ${id}: API keys are ignored in local-only mode.`);
    if (row.estimatedCostUsdPerCall !== void 0 && row.estimatedCostUsdPerCall !== 0 && !(typeof row.estimatedCostUsdPerCall === "number" && Number.isFinite(row.estimatedCostUsdPerCall) && row.estimatedCostUsdPerCall > 0)) {
      warnings.push(`Model ${id} has an invalid cost estimate; it was excluded.`);
      continue;
    }
    ids.add(id);
    const cost = row.estimatedCostUsdPerCall === void 0 ? 0 : Number(row.estimatedCostUsdPerCall);
    agents.push({
      id,
      role,
      endpoint,
      model,
      isLocal: true,
      estimatedCostUsdPerCall: cost,
      ...typeof row.weight === "number" && Number.isFinite(row.weight) ? { weight: Math.max(0.1, Math.min(5, row.weight)) } : {},
      ...typeof row.timeoutMs === "number" && Number.isFinite(row.timeoutMs) ? { timeoutMs: Math.max(1e3, Math.min(45e3, row.timeoutMs)) } : {}
    });
  }
  return { agents, warnings };
}
export {
  loadModelAgents
};
