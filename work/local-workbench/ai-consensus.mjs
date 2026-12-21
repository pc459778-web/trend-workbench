// lib/ai/consensus.ts
var ROLES = ["trend", "momentum", "levels", "risk", "challenger"];
var DIRECTIONS = /* @__PURE__ */ new Set(["LONG", "SHORT", "NEUTRAL"]);
var clamp = (n, min, max) => Math.min(max, Math.max(min, n));
function safeEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Model endpoint must use HTTPS (or loopback for local models).");
  }
  if (url.username || url.password) throw new Error("Credentials must not be embedded in the model endpoint.");
  return url.toString();
}
function parseOpinion(raw, agent) {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Model did not return a JSON opinion.");
  const value = JSON.parse(raw.slice(start, end + 1));
  const direction = String(value.direction || "NEUTRAL").toUpperCase();
  if (!DIRECTIONS.has(direction)) throw new Error("Model returned an invalid direction.");
  const strings = (v) => Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 6) : [];
  return {
    agentId: agent.id,
    role: agent.role,
    direction,
    confidence: clamp(Number(value.confidence) || 0, 0, 100),
    reasons: strings(value.reasons),
    risks: strings(value.risks),
    invalidation: strings(value.invalidation)
  };
}
function analystPrompt(evidence, role) {
  return [
    "\u4F60\u662F\u52A0\u5BC6\u8D44\u4EA7\u7814\u7A76\u56E2\u961F\u4E2D\u7684\u72EC\u7ACB\u5206\u6790\u5458\u3002\u53EA\u4F9D\u636E\u8F93\u5165\u8BC1\u636E\uFF0C\u4E0D\u5F97\u865A\u6784\u884C\u60C5\u3001\u65B0\u95FB\u3001\u6307\u6807\u6216\u4EF7\u683C\u3002",
    `\u4F60\u7684\u804C\u8D23\uFF1A${role}\u3002\u8BF7\u72EC\u7ACB\u5224\u65AD\uFF0C\u4E0D\u8FCE\u5408\u5176\u4ED6\u5206\u6790\u5458\u3002`,
    "LONG=\u770B\u591A\uFF0CSHORT=\u770B\u7A7A\uFF0CNEUTRAL=\u8BC1\u636E\u4E0D\u8DB3\u6216\u89C2\u671B\u3002\u98CE\u9669\u5206\u6790\u5458\u548C\u8D28\u7591\u5206\u6790\u5458\u5E94\u4E3B\u52A8\u5BFB\u627E\u53CD\u8BC1\u3002",
    "confidence \u662F\u4E3B\u89C2\u8BC1\u636E\u7F6E\u4FE1\u5EA6 0-100\uFF0C\u4E0D\u662F\u80DC\u7387\u3002\u7F3A\u5C11\u6570\u636E\u65F6\u5FC5\u987B\u964D\u4F4E\u7F6E\u4FE1\u5EA6\u3002",
    '\u53EA\u8FD4\u56DE JSON\uFF1A{"direction":"LONG|SHORT|NEUTRAL","confidence":0,"reasons":[],"risks":[],"invalidation":[]}',
    "\u884C\u60C5\u8BC1\u636E\uFF1A",
    JSON.stringify(evidence)
  ].join("\n");
}
async function askAgent(agent, evidence, fetcher) {
  const endpoint = safeEndpoint(agent.endpoint);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname);
  if (!local) throw new Error("Remote model endpoints are disabled in local-only mode.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), clamp(agent.timeoutMs ?? 18e3, 1e3, 45e3));
  try {
    const response = await fetcher(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: agent.model,
        temperature: 0.1,
        messages: [
          { role: "system", content: "\u4F60\u662F\u4E25\u8C28\u3001\u72EC\u7ACB\u3001\u4FDD\u5B88\u7684\u5E02\u573A\u5206\u6790\u5458\u3002" },
          { role: "user", content: analystPrompt(evidence, agent.role) }
        ]
      })
    });
    if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}.`);
    const payload = await response.json();
    const text = payload.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("Provider response is missing message content.");
    return parseOpinion(text, agent);
  } finally {
    clearTimeout(timeout);
  }
}
async function analyzeConsensus(evidence, agents, options = {}) {
  const minAnalysts = clamp(options.minAnalysts ?? 3, 2, 5);
  const minConfidence = clamp(options.minConfidence ?? 68, 1, 100);
  const fetcher = options.fetcher ?? fetch;
  const unique = agents.filter((a, i) => ROLES.includes(a.role) && agents.findIndex((x) => x.id === a.id) === i).slice(0, 5);
  const settled = [];
  for (const agent of unique) {
    try {
      settled.push({ opinion: await askAgent(agent, evidence, fetcher) });
    } catch (error) {
      settled.push({
        error: {
          agentId: agent.id,
          message: error instanceof Error ? error.message : "Model request failed."
        }
      });
    }
  }
  const opinions = [];
  const errors = [];
  for (const item of settled) {
    if ("opinion" in item && item.opinion) opinions.push(item.opinion);
    else if ("error" in item && item.error) errors.push(item.error);
  }
  const directional = opinions.filter((x) => x.direction !== "NEUTRAL");
  const long = directional.filter((x) => x.direction === "LONG");
  const short = directional.filter((x) => x.direction === "SHORT");
  const winner = long.length === short.length ? null : long.length > short.length ? long : short;
  const agreement = opinions.length && winner ? winner.length / opinions.length * 100 : 0;
  const weight = (x) => Math.max(0.1, unique.find((a) => a.id === x.agentId)?.weight ?? 1);
  const totalWeight = winner?.reduce((sum, x) => sum + weight(x), 0) ?? 0;
  const confidence = totalWeight ? winner.reduce((sum, x) => sum + x.confidence * weight(x), 0) / totalWeight : 0;
  const enoughOpinions = opinions.length >= minAnalysts;
  const enoughWinner = !!winner && winner.length >= minAnalysts;
  const agreed = enoughOpinions && enoughWinner && agreement >= 75 && confidence >= minConfidence;
  const status = !opinions.length ? "ERROR" : !enoughOpinions ? "INSUFFICIENT" : agreed ? "AGREED" : "CONFLICT";
  return {
    status,
    direction: agreed && winner?.[0] ? winner[0].direction : "NEUTRAL",
    confidence: Math.round(confidence),
    agreement: Math.round(agreement),
    opinions,
    summary: status === "AGREED" ? "\u591A\u6A21\u578B\u65B9\u5411\u4E00\u81F4\uFF0C\u8FBE\u5230\u7F6E\u4FE1\u5EA6\u95E8\u69DB\uFF1B\u4ECD\u9700\u7ECF\u8FC7\u72EC\u7ACB\u98CE\u9669\u89C4\u5219\u3002" : status === "CONFLICT" ? "\u6A21\u578B\u610F\u89C1\u5B58\u5728\u5206\u6B67\u6216\u7F6E\u4FE1\u5EA6\u4E0D\u8DB3\uFF0C\u4FDD\u6301\u89C2\u671B\u3002" : status === "INSUFFICIENT" ? "\u6709\u6548\u5206\u6790\u6A21\u578B\u4E0D\u8DB3\uFF0C\u4FDD\u6301\u89C2\u671B\u3002" : "\u6CA1\u6709\u53D6\u5F97\u6709\u6548\u6A21\u578B\u610F\u89C1\uFF0C\u4FDD\u6301\u89C2\u671B\u3002",
    errors,
    generatedAt: Date.now()
  };
}
export {
  analyzeConsensus
};
