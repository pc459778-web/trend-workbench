// lib/multi-model-provider-adapter.ts
var roleFor = (role) => role === "trend" ? "trend" : role === "risk" ? "risk" : role === "challenger" ? "general" : role === "momentum" ? "flow" : "technical";
var UnknownEvidenceReferenceError = class extends Error {
};
function validateIndependentStructure(value, availableIds) {
  if (!Object.hasOwn(value, "evidenceIds") || !Object.hasOwn(value, "risks")) {
    throw new Error("\u6A21\u578B\u8FD4\u56DE\u7684\u5B57\u7B26\u4E32\u6570\u7EC4\u683C\u5F0F\u65E0\u6548\uFF1A\u7F3A\u5C11 evidenceIds \u6216 risks \u5B57\u6BB5\u3002");
  }
  const rawSide = value.side;
  const side = typeof rawSide === "string" ? rawSide.trim().toLowerCase() : rawSide;
  if (!["long", "short", "neutral"].includes(String(side))) {
    throw new Error(`\u72EC\u7ACB\u62A5\u544A\u65B9\u5411\u65E0\u6548\uFF1A${JSON.stringify(rawSide).slice(0, 80)}`);
  }
  if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) {
    throw new Error("\u72EC\u7ACB\u62A5\u544A\u7F6E\u4FE1\u5EA6\u65E0\u6548\u3002");
  }
  if (typeof value.thesis !== "string" || !value.thesis.trim()) {
    throw new Error("\u72EC\u7ACB\u62A5\u544A\u7F3A\u5C11\u8BBA\u70B9\u3002");
  }
  const evidenceIds = asStrings(value.evidenceIds, "evidenceIds", 12);
  const risks = asStrings(value.risks, "risks", 8);
  const unknownEvidenceIds = evidenceIds.filter((id) => !availableIds.includes(id));
  if (unknownEvidenceIds.length > 0) {
    throw new UnknownEvidenceReferenceError(
      `\u72EC\u7ACB\u62A5\u544A\u5F15\u7528\u4E86\u672A\u63D0\u4F9B\u7684\u8BC1\u636EID\uFF1A${unknownEvidenceIds.join(", ")}`
    );
  }
  return {
    side,
    confidence: value.confidence,
    thesis: value.thesis.trim(),
    evidenceIds,
    risks
  };
}
var asStrings = (value, field, max = 8) => {
  const actual = Array.isArray(value) ? `\u6570\u7EC4\uFF0C\u957F\u5EA6=${value.length}` : value === null ? "null" : typeof value;
  let reason = "";
  if (!Array.isArray(value)) reason = `\u4E0D\u662FJSON\u6570\u7EC4\uFF0C\u5B9E\u9645\u7C7B\u578B=${actual}`;
  else if (value.length > max) reason = `\u6570\u7EC4\u957F\u5EA6\u8D85\u8FC7\u4E0A\u9650${max}`;
  else if (!value.every((item) => typeof item === "string" && item.trim().length > 0)) {
    reason = "\u6570\u7EC4\u542B\u975E\u5B57\u7B26\u4E32\u6216\u7A7A\u5143\u7D20";
  }
  if (reason) {
    throw new Error(`\u6A21\u578B\u8FD4\u56DE\u7684\u5B57\u7B26\u4E32\u6570\u7EC4\u683C\u5F0F\u65E0\u6548\uFF1A\u5B57\u6BB5=${field}\uFF1B${reason}\u3002`);
  }
  return value.map((item) => item.trim());
};
function parseObject(content) {
  const trimmed = content.trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, "").replace(/\s*\u0060\u0060\u0060$/, "");
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("\u6A21\u578B\u5FC5\u987B\u8FD4\u56DE\u5355\u4E00JSON\u5BF9\u8C61\u3002");
  return parsed;
}
async function callProvider(agent, system, prompt, signal, maxTokens = 128) {
  const url = new URL(agent.endpoint);
  if (!agent.isLocal || url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Remote model endpoints are disabled in local-only mode.");
  }
  const isSmallContext = !/1[.]5b/i.test(agent.model);
  const promptLimit = isSmallContext ? 2200 : 5200;
  if (system.length + prompt.length > promptLimit) {
    throw new Error(`\u6A21\u578B\u8F93\u5165\u8D85\u8FC7\u5B89\u5168\u4E0A\u4E0B\u6587\u9884\u7B97\uFF08${system.length + prompt.length}/${promptLimit}\u5B57\u7B26\uFF09\u3002`);
  }
  const response = await fetch(agent.endpoint, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: agent.model,
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, { role: "user", content: prompt }]
    })
  });
  if (!response.ok) {
    const detail = (await response.text()).replace(/\s+/g, " ").slice(0, 240);
    throw new Error(`Provider returned HTTP ${response.status}${detail ? `: ${detail}` : ""}.`);
  }
  const payload = await response.json();
  const choice = payload.choices?.[0];
  if (choice?.finish_reason === "length") {
    throw new Error("\u6A21\u578B\u8F93\u51FA\u8FBE\u5230token\u4E0A\u9650\uFF0CJSON\u53EF\u80FD\u88AB\u622A\u65AD\uFF1B\u672C\u6B21\u7ED3\u679C\u4F5C\u5E9F\u3002");
  }
  const refusal = choice?.message?.refusal;
  if (typeof refusal === "string" && refusal.trim()) {
    throw new Error(`\u6A21\u578B\u62D2\u7EDD\u751F\u6210\u62A5\u544A\uFF1A${refusal.trim().slice(0, 240)}`);
  }
  const content = choice?.message?.content;
  if (typeof content !== "string" || content.length > 12e3) {
    throw new Error("\u6A21\u578B\u54CD\u5E94\u5185\u5BB9\u7F3A\u5931\u6216\u8FC7\u957F\u3002");
  }
  return parseObject(content);
}
function assertSubstantiveText(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field}\u7F3A\u5931\u6216\u4E3A\u7A7A\u3002`);
  }
  const normalized = value.trim().toLowerCase().replace(/[。.!！?？\s]/g, "");
  const placeholders = /* @__PURE__ */ new Set([
    "\u7B80\u77ED\u7406\u7531",
    "\u7B80\u77ED\u51B2\u7A81",
    "\u7B80\u77ED\u8BBA\u70B9",
    "\u7B80\u77ED\u98CE\u9669",
    "\u53EF\u89C1\u53CD\u8BC1id",
    "\u53EF\u89C1\u8BC1\u636Eid",
    "\u6839\u636E\u8BC1\u636E\u7ED9\u51FA\u5224\u65AD",
    "briefreason",
    "shortreason",
    "placeholder",
    "todo",
    "\u5F85\u586B\u5199",
    "\u5360\u4F4D\u5185\u5BB9",
    "\u98CE\u9669\u5206\u6790",
    "\u7ED3\u5408\u8BC1\u636E\u8BF4\u660E\u5224\u65AD\u4F9D\u636E",
    "\u8BF7\u6839\u636E\u8BC1\u636E\u5206\u6790",
    "\u5F85\u8865\u5145",
    "\u5F85\u5206\u6790",
    "\u5177\u4F53\u4F9D\u636E",
    "\u8BF7\u586B\u5199"
  ]);
  if (placeholders.has(normalized)) {
    throw new Error(`${field}\u662F\u5360\u4F4D\u6587\u672C\uFF0C\u4E0D\u662F\u5B9E\u8D28\u5206\u6790\u3002`);
  }
  const diagnosticPatterns = [
    /模型返回的.{0,30}(?:格式无效|类型无效)/i,
    /不是JSON数组/i,
    /字段\s*[=:：].{0,40}实际类型/i,
    /provider call failed|http\s+\d{3}/i,
    /(?:独立报告|模型输出).{0,20}(?:缺失|无效|失败)/i
  ];
  if (diagnosticPatterns.some((pattern) => pattern.test(value))) {
    throw new Error(`${field}\u5305\u542B\u6A21\u578B\u8BCA\u65AD\u4FE1\u606F\uFF0C\u4E0D\u662F\u5B9E\u8D28\u5206\u6790\u3002`);
  }
}
async function callValidatedProvider(agent, system, initialPrompt, signal, maxTokens, validate) {
  let prompt = initialPrompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    const value = await callProvider(agent, system, prompt, signal, maxTokens);
    try {
      validate(value);
      return value;
    } catch (error) {
      if (attempt === 1) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      prompt += `
\u4E0A\u4E00\u6B21JSON\u672A\u901A\u8FC7\u6821\u9A8C\uFF1A${reason}
\u8BF7\u91CD\u65B0\u751F\u6210\u5B8C\u6574JSON\u3002\u4E0D\u5F97\u7167\u6284\u793A\u4F8B\u6216\u5360\u4F4D\u6587\u5B57\uFF1B\u53EA\u80FD\u4F7F\u7528\u672C\u6B21\u63D0\u4F9B\u7684\u771F\u5B9E\u8BC1\u636EID\u3002`;
    }
  }
  throw new Error("\u6A21\u578B\u8F93\u51FA\u6821\u9A8C\u5931\u8D25\u3002");
}
function identity(agent) {
  const url = new URL(agent.endpoint);
  return { providerId: url.origin, providerModelId: agent.model, modelVersion: agent.model };
}
function evidenceBucket(value) {
  if (/能量总览|能量证据|价格能量|成交量能量|主动订单流|未平仓量|资金费率|OI/.test(value)) return "energy";
  if (/高周期|EMA方向/.test(value)) return "higher";
  if (/支撑|压力|摆动高点|摆动低点/.test(value)) return "structure";
  if (/策略候选|候选扫描|入场限制/.test(value)) return "candidate";
  if (/K线|收盘|价格变化|成交量/.test(value)) return "market";
  return "other";
}
function selectEvidence(evidence, maxItems) {
  const selected = [];
  const used = /* @__PURE__ */ new Set();
  const buckets = ["energy", "higher", "structure", "candidate", "market", "other"];
  for (const bucket of buckets) {
    if (selected.length >= maxItems) break;
    const item = evidence.find(
      (candidate) => !used.has(candidate.id) && evidenceBucket(candidate.value) === bucket
    );
    if (item) {
      selected.push(item);
      used.add(item.id);
    }
  }
  for (const item of evidence) {
    if (selected.length >= maxItems) break;
    if (!used.has(item.id)) {
      selected.push(item);
      used.add(item.id);
    }
  }
  return selected;
}
function evidencePrompt(evidence, maxItems = 4, maxValue = 100) {
  return JSON.stringify(selectEvidence(evidence, maxItems).map((item) => ({
    id: item.id,
    source: item.source,
    observedAt: item.observedAt,
    value: item.value.slice(0, maxValue)
  })));
}
function compactReport(report) {
  return {
    modelId: report.modelId,
    role: report.role,
    side: report.side,
    confidence: report.confidence,
    thesis: report.thesis.slice(0, 260),
    evidenceIds: report.evidenceIds.slice(0, 6),
    risks: report.risks.slice(0, 3)
  };
}
function compactChallenge(challenge) {
  return {
    modelId: challenge.modelId,
    targetModelId: challenge.targetModelId,
    agrees: challenge.agrees,
    objection: challenge.objection.slice(0, 180),
    counterEvidenceIds: challenge.counterEvidenceIds.slice(0, 4)
  };
}
function createDebateAdapters(agents) {
  const providers = agents.map((agent2) => {
    const id2 = identity(agent2);
    return {
      ...id2,
      estimatedCostUsdPerCall: agent2.isLocal ? 0 : agent2.estimatedCostUsdPerCall ?? Number.POSITIVE_INFINITY,
      timeoutMs: agent2.timeoutMs,
      async invoke(request, signal) {
        const isTinyModel = /0[.]5b|smollm2|360m/i.test(agent2.model);
        const selectedEvidence = selectEvidence(request.evidence, isTinyModel ? 3 : 5);
        const availableIds = selectedEvidence.map((item) => item.id);
        const tinyEvidence = selectedEvidence.map((item) => ({
          id: item.id,
          value: item.value.slice(0, 65)
        }));
        const independentSystem = isTinyModel ? "\u4F60\u662F\u72EC\u7ACB\u52A0\u5BC6\u5E02\u573A\u5206\u6790\u5458\u3002\u53EA\u4F9D\u636E\u8BC1\u636E\u5224\u65AD\uFF0C\u4E0D\u5F97\u7F16\u9020\u3002\u53EA\u8FD4\u56DE\u5B8C\u6574JSON\u5BF9\u8C61\uFF0C\u5FC5\u987B\u542Bside\u3001confidence\u3001thesis\u3001evidenceIds\u3001risks\u3002side\u4E3Along/short/neutral\uFF1Bconfidence\u4E3A0\u52301\u6570\u5B57\uFF1B\u4E24\u4E2A\u6570\u7EC4\u5747\u4E3A\u5B57\u7B26\u4E32\u6570\u7EC4\u3002" : "\u4F60\u662F\u72EC\u7ACB\u52A0\u5BC6\u5E02\u573A\u5206\u6790\u5458\u3002\u53EA\u4F9D\u636E\u7ED9\u51FA\u7684\u8BC1\u636E\uFF0C\u4E0D\u5F97\u7F16\u9020\u3002\u5FC5\u987B\u5B8C\u6574\u8F93\u51FAJSON\u5BF9\u8C61\u3002side\u53EA\u80FD\u662Flong\u3001short\u3001neutral\uFF1Bconfidence\u5FC5\u987B\u662F0\u52301\u6570\u5B57\uFF1Bthesis\u5FC5\u987B\u662F\u975E\u7A7A\u5B57\u7B26\u4E32\uFF1BevidenceIds\u548Crisks\u5FC5\u987B\u662FJSON\u5B57\u7B26\u4E32\u6570\u7EC4\u3002evidenceIds\u53EA\u80FD\u4F7F\u7528\u7ED9\u51FA\u7684\u771F\u5B9E\u8BC1\u636EID\uFF1B\u65E0\u98CE\u9669\u65F6risks\u8FD4\u56DE\u7A7A\u6570\u7EC4\u3002\u53EA\u8FD4\u56DEJSON\u3002";
        const independentPrompt = isTinyModel ? `\u72EC\u7ACB\u5206\u6790\u3002\u804C\u8D23:${roleFor(agent2.role)}\u3002\u8BC1\u636E:${JSON.stringify(tinyEvidence)}\u3002\u6839\u636E\u8BC1\u636E\u7ED9\u51FA\u65B9\u5411\u548C\u7F6E\u4FE1\u5EA6\uFF0Cthesis\u5199\u5177\u4F53\u4F9D\u636E\u4E14\u4E0D\u8D85\u8FC740\u5B57\uFF1BevidenceIds\u53EA\u80FD\u5F15\u7528\u4E0A\u8FF0ID\uFF1Brisks\u6700\u591A1\u6761\uFF0C\u4E0D\u8D85\u8FC720\u5B57\uFF1B\u65E0\u660E\u786E\u98CE\u9669\u7528[]\u3002\u53EA\u8F93\u51FAJSON\u3002` : `\u9636\u6BB5\uFF1A\u72EC\u7ACB\u5206\u6790\u3002\u5FEB\u7167\uFF1A${request.snapshotId}
\u804C\u8D23\uFF1A${roleFor(agent2.role)}
\u53EF\u7528\u8BC1\u636EID\uFF1A${JSON.stringify(availableIds)}
\u8BC1\u636E\uFF1A${JSON.stringify(selectedEvidence.map((item) => ({ id: item.id, source: item.source, observedAt: item.observedAt, value: item.value.slice(0, 100) })))}
\u8F93\u51FA\u683C\u5F0F\uFF1AJSON\u5BF9\u8C61\u5FC5\u987B\u5305\u542Bside\u3001confidence\u3001thesis\u3001evidenceIds\u3001risks\u4E94\u4E2A\u5B57\u6BB5\u3002side\u53EA\u80FD\u4E3Along\u3001short\u3001neutral\uFF1Bconfidence\u4E3A0\u52301\u4E4B\u95F4\u7684\u6570\u5B57\uFF1Bthesis\u5FC5\u987B\u662F\u5177\u4F53\u5224\u65AD\u4F9D\u636E\uFF1BevidenceIds\u548Crisks\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\uFF1BevidenceIds\u53EA\u80FD\u5F15\u7528\u4E0A\u65B9\u53EF\u7528\u8BC1\u636EID\uFF1B\u65E0\u660E\u786E\u98CE\u9669\u65F6risks\u7528\u7A7A\u6570\u7EC4\u3002\u4E0D\u8981\u8F93\u51FA\u793A\u4F8B\u6216\u5360\u4F4D\u5185\u5BB9\u3002`;
        let value;
        let tinyFormatRetryUsed = false;
        let tinySemanticRetryUsed = false;
        try {
          value = await callProvider(
            agent2,
            independentSystem,
            independentPrompt,
            signal,
            isTinyModel ? 320 : 192
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!isTinyModel || !message.includes("\u6A21\u578B\u8F93\u51FA\u8FBE\u5230token\u4E0A\u9650")) throw error;
          tinyFormatRetryUsed = true;
          const compactSystem = "\u4F60\u662F\u72EC\u7ACB\u52A0\u5BC6\u5E02\u573A\u5206\u6790\u5458\u3002\u4EC5\u4F9D\u636E\u7ED9\u51FA\u7684\u8BC1\u636E\u3002\u53EA\u8FD4\u56DE\u5B8C\u6574JSON\uFF0C\u5B57\u6BB5\u4E3Aside\u3001confidence\u3001thesis\u3001evidenceIds\u3001risks\u3002\u4E0D\u5F97\u7F16\u9020ID\u3002";
          const compactPrompt = `\u804C\u8D23:${roleFor(agent2.role)}\u3002\u8BC1\u636E:${JSON.stringify(tinyEvidence)}\u3002side\u53EA\u80FD\u4E3Along\u3001short\u3001neutral\uFF1Bconfidence\u5FC5\u987B\u4E3A0\u52301\u4E4B\u95F4\u7684\u6570\u5B57\uFF1Bthesis\u5FC5\u987B\u662F\u5177\u4F53\u5224\u65AD\uFF1BevidenceIds\u548Crisks\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\uFF1BevidenceIds\u53EA\u80FD\u4F7F\u7528\u8BC1\u636E\u4E2D\u7684ID\uFF1B\u65E0\u98CE\u9669\u7528[]\u3002\u53EA\u8F93\u51FAJSON\u3002`;
          value = await callProvider(agent2, compactSystem, compactPrompt, signal, 384);
        }
        let validated;
        try {
          validated = validateIndependentStructure(value, availableIds);
        } catch (error) {
          if (!isTinyModel || tinyFormatRetryUsed || error instanceof UnknownEvidenceReferenceError) {
            throw error;
          }
          tinyFormatRetryUsed = true;
          const correctionPrompt = `\u4E0A\u6B21\u8F93\u51FA\u7F3A\u5C11\u6216\u4E0D\u7B26\u5408\u5FC5\u9700\u5B57\u6BB5\u3002\u8BF7\u91CD\u65B0\u751F\u6210\u5B8C\u6574JSON\u5BF9\u8C61\uFF0C\u4E0D\u8981\u89E3\u91CA\uFF0C\u4E0D\u8981\u8F93\u51FA\u9519\u8BEF\u63D0\u793A\u3002
\u53EF\u7528\u8BC1\u636EID\uFF1A${JSON.stringify(availableIds)}
\u5FC5\u987B\u5305\u542Bside\u3001confidence\u3001thesis\u3001evidenceIds\u3001risks\u4E94\u4E2A\u5B57\u6BB5\u3002
side\u53EA\u80FD\u4E3Along\u3001short\u3001neutral\uFF1Bconfidence\u5FC5\u987B\u4E3A0\u52301\u4E4B\u95F4\u7684\u6570\u5B57\u3002
evidenceIds\u548Crisks\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\uFF1BevidenceIds\u53EA\u80FD\u5F15\u7528\u53EF\u7528\u8BC1\u636EID\uFF1B\u65E0\u98CE\u9669\u65F6risks\u7528[]\u3002
thesis\u5FC5\u987B\u662F\u57FA\u4E8E\u8BC1\u636E\u7684\u5177\u4F53\u5224\u65AD\u3002\u53EA\u8F93\u51FAJSON\u3002`;
          value = await callProvider(
            agent2,
            independentSystem,
            correctionPrompt,
            signal,
            256
          );
          validated = validateIndependentStructure(value, availableIds);
        }
        const validateSemantics = (output) => {
          assertSubstantiveText(output.thesis, "\u72EC\u7ACB\u62A5\u544A\u8BBA\u70B9");
          for (const risk of output.risks) {
            assertSubstantiveText(risk, "\u72EC\u7ACB\u62A5\u544A\u98CE\u9669");
          }
        };
        try {
          validateSemantics(validated);
        } catch (error) {
          if (tinySemanticRetryUsed) throw error;
          tinySemanticRetryUsed = true;
          const correctionPrompt = `\u8BF7\u91CD\u65B0\u8FDB\u884C\u72EC\u7ACB\u5206\u6790\uFF0C\u5E76\u8F93\u51FA\u5B8C\u6574JSON\u5BF9\u8C61\u3002
\u804C\u8D23\uFF1A${roleFor(agent2.role)}
\u53EF\u7528\u8BC1\u636EID\uFF1A${JSON.stringify(availableIds)}
\u8BBA\u70B9\u5FC5\u987B\u662F\u5177\u4F53\u3001\u5B9E\u8D28\u6027\u7684\u8BC1\u636E\u5206\u6790\uFF0C\u4E0D\u5F97\u4F7F\u7528\u5360\u4F4D\u6587\u5B57\u6216\u9519\u8BEF\u63D0\u793A\u3002
side\u53EA\u80FD\u4E3Along\u3001short\u3001neutral\uFF1Bconfidence\u5FC5\u987B\u4E3A0\u52301\u4E4B\u95F4\u7684\u6570\u5B57\u3002
evidenceIds\u548Crisks\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4\uFF1B\u65E0\u660E\u786E\u98CE\u9669\u65F6risks\u7528[]\u3002\u53EA\u8F93\u51FAJSON\u3002`;
          value = await callProvider(
            agent2,
            independentSystem,
            correctionPrompt,
            signal,
            isTinyModel ? 256 : 192
          );
          validated = validateIndependentStructure(value, availableIds);
          validateSemantics(validated);
        }
        const report = {
          ...id2,
          modelId: agent2.id,
          snapshotId: request.snapshotId,
          role: roleFor(agent2.role),
          stage: "independent",
          side: validated.side,
          confidence: validated.confidence,
          thesis: validated.thesis.slice(0, 1200),
          evidenceIds: validated.evidenceIds,
          risks: validated.risks
        };
        return { report };
      },
      async challenge(request, signal) {
        const isTinyChallengeModel = /0[.]5b/i.test(agent2.model);
        const tinyEvidence = selectEvidence(request.evidence, 2);
        const challengeEvidence = isTinyChallengeModel ? tinyEvidence : selectEvidence(request.evidence, 3);
        const availableIds = new Set(challengeEvidence.map((item) => item.id));
        const prompt = isTinyChallengeModel ? `\u5DF1\u65B9:${request.ownReport.side}|${request.ownReport.thesis.slice(0, 80)}
\u76EE\u6807:${request.targetReport.modelId}|${request.targetReport.side}|${request.targetReport.thesis.slice(0, 100)}
\u8BC1\u636E:${JSON.stringify(challengeEvidence.map((item) => ({ id: item.id, value: item.value.slice(0, 45) })))}
\u6307\u51FA\u76EE\u6807\u8BBA\u70B9\u7684\u5177\u4F53\u7F3A\u9677\u3002agrees\u4E3A\u5E03\u5C14\u503C\uFF1BcounterEvidenceIds\u53EA\u80FD\u7528\u7ED9\u51FA\u7684\u771F\u5B9EID\uFF0C\u65E0\u53CD\u8BC1\u7528[]\u3002\u53EA\u8F93\u51FA\u542Bagrees\u3001objection\u3001counterEvidenceIds\u7684JSON\u3002` : `\u5FEB\u7167\uFF1A${request.snapshotId}
\u5DF1\u65B9\u62A5\u544A\uFF1A${JSON.stringify(compactReport(request.ownReport))}
\u76EE\u6807\u62A5\u544A\uFF1A${JSON.stringify(compactReport(request.targetReport))}
\u53EF\u7528\u8BC1\u636E\uFF1A${evidencePrompt(challengeEvidence, 3, 90)}
\u8BF7\u5177\u4F53\u5BA1\u67E5\u76EE\u6807\u62A5\u544A\u7684\u8BBA\u70B9\uFF0C\u6307\u51FA\u903B\u8F91\u7F3A\u53E3\u3001\u8BC1\u636E\u4E0D\u8DB3\u6216\u98CE\u9669\u3002objection\u5FC5\u987B\u662F\u9488\u5BF9\u76EE\u6807\u62A5\u544A\u7684\u5B9E\u8D28\u7406\u7531\uFF0C\u4E0D\u80FD\u4F7F\u7528\u6A21\u677F\u6216\u5360\u4F4D\u6587\u5B57\u3002
agrees\u5FC5\u987B\u662F\u5E03\u5C14\u503C\u3002counterEvidenceIds\u53EA\u80FD\u586B\u5199\u53EF\u7528\u8BC1\u636E\u4E2D\u7684\u771F\u5B9EID\uFF1B\u6CA1\u6709\u76F4\u63A5\u53CD\u8BC1\u65F6\u586B\u5199\u7A7A\u6570\u7EC4\uFF0C\u5E76\u5728objection\u4E2D\u89E3\u91CA\u539F\u56E0\u3002
\u53EA\u8F93\u51FAJSON\u5BF9\u8C61\uFF0C\u5305\u542Bagrees\u3001objection\u3001counterEvidenceIds\u4E09\u4E2A\u5B57\u6BB5\u3002`;
        const value = await callValidatedProvider(
          agent2,
          isTinyChallengeModel ? "\u4F60\u662F\u53CD\u65B9\u5BA1\u67E5\u5458\u3002\u4F9D\u636E\u53CC\u65B9\u89C2\u70B9\u548C\u8BC1\u636E\u627E\u51FA\u5177\u4F53\u7F3A\u9677\uFF0C\u4E0D\u5F97\u7F16\u9020\u3002\u53EA\u8FD4\u56DEJSON\u3002" : "\u4F60\u662F\u4E25\u683C\u3001\u72EC\u7ACB\u7684\u53CD\u65B9\u5BA1\u67E5\u5458\u3002\u5FC5\u987B\u57FA\u4E8E\u7ED9\u5B9A\u62A5\u544A\u548C\u8BC1\u636E\u8FDB\u884C\u5BA1\u67E5\uFF0C\u4E0D\u5F97\u865A\u6784\u8BC1\u636E\uFF0C\u4E0D\u5F97\u7167\u6284\u6A21\u677F\u3002\u53EA\u8FD4\u56DEJSON\u3002",
          prompt,
          signal,
          96,
          (result) => {
            if (typeof result.agrees !== "boolean") {
              throw new Error("\u4EA4\u53C9\u8D28\u7591agrees\u5FC5\u987B\u662F\u5E03\u5C14\u503C\u3002");
            }
            assertSubstantiveText(result.objection, "\u4EA4\u53C9\u8D28\u7591\u7406\u7531");
            const ids = asStrings(result.counterEvidenceIds, "counterEvidenceIds", 12);
            if (ids.some((id3) => !availableIds.has(id3))) {
              throw new Error("\u4EA4\u53C9\u8D28\u7591\u5F15\u7528\u4E86\u5F53\u524D\u5FEB\u7167\u4E0D\u5B58\u5728\u7684\u8BC1\u636EID\u3002");
            }
          }
        );
        const challenge = {
          ...id2,
          modelId: request.ownReport.modelId,
          snapshotId: request.snapshotId,
          targetModelId: request.targetReport.modelId,
          stage: "challenge",
          agrees: value.agrees,
          objection: value.objection.trim().slice(0, 1200),
          counterEvidenceIds: asStrings(value.counterEvidenceIds, "counterEvidenceIds", 12)
        };
        return { challenge };
      }
    };
  });
  const agent = agents.find((item) => item.role === "trend") ?? agents.find((item) => item.role === "risk") ?? agents.find((item) => item.role === "challenger") ?? agents[agents.length - 1];
  if (!agent) throw new Error("No adjudicator model configured.");
  const id = identity(agent);
  const adjudicator = {
    ...id,
    estimatedCostUsdPerCall: agent.isLocal ? 0 : Number.POSITIVE_INFINITY,
    timeoutMs: agent.timeoutMs,
    async invoke(request, signal) {
      const adjudicationEvidence = selectEvidence(request.evidence, 4);
      const availableIds = new Set(adjudicationEvidence.map((item) => item.id));
      const prompt = `\u5FEB\u7167\uFF1A${request.snapshotId}
\u72EC\u7ACB\u62A5\u544A\uFF1A${JSON.stringify(request.reports.map(compactReport))}
\u4EA4\u53C9\u8D28\u7591\uFF1A${JSON.stringify(request.challenges.map(compactChallenge))}
\u672C\u5730\u786C\u95E8\u69DB\uFF08\u53EA\u8BFB\uFF0C\u4E0D\u5F97\u4FEE\u6539\uFF09\uFF1A${JSON.stringify(request.gates)}
\u8BC1\u636E\uFF1A${evidencePrompt(adjudicationEvidence, 4, 100)}
\u8BF7\u7EFC\u5408\u72EC\u7ACB\u62A5\u544A\u3001\u4EA4\u53C9\u8D28\u7591\u548C\u8BC1\u636E\uFF0C\u7ED9\u51FA\u7814\u7A76\u88C1\u51B3\u3002
side\u53EA\u80FD\u662Flong\u3001short\u6216neutral\u4E4B\u4E00\u3002
decision\u5FC5\u987B\u4E14\u53EA\u80FD\u9009\u62E9observe\u3001waiting\u3001ready\u3001reject\u4E4B\u4E00\uFF0C\u4E0D\u5F97\u8F93\u51FA\u9009\u9879\u5217\u8868\u3002
rationale\u5FC5\u987B\u8BF4\u660E\u88C1\u51B3\u4F9D\u636E\u548C\u4E3B\u8981\u98CE\u9669\uFF0C\u4E0D\u80FD\u4F7F\u7528\u5360\u4F4D\u6587\u5B57\u3002
acceptedEvidenceIds\u53EA\u80FD\u586B\u5199\u4E0A\u65B9\u771F\u5B9E\u8BC1\u636EID\uFF0C\u81F3\u5C11\u5F15\u7528\u4E00\u4E2A\uFF1BunresolvedConflicts\u586B\u5199\u5C1A\u672A\u89E3\u51B3\u7684\u51B2\u7A81\uFF0C\u6CA1\u6709\u5219\u4F7F\u7528\u7A7A\u6570\u7EC4\u3002
\u53EA\u8F93\u51FA\u5305\u542Bside\u3001decision\u3001rationale\u3001acceptedEvidenceIds\u3001unresolvedConflicts\u7684JSON\u5BF9\u8C61\u3002`;
      const value = await callValidatedProvider(
        agent,
        "\u4F60\u662F\u4E2D\u592E\u7814\u7A76\u88C1\u51B3\u5458\u3002\u53EA\u80FD\u7EFC\u5408\u72EC\u7ACB\u5206\u6790\u548C\u4EA4\u53C9\u8D28\u7591\u63D0\u51FA\u7814\u7A76\u610F\u89C1\u3002\u672C\u5730\u786C\u95E8\u69DB\u7531\u7A0B\u5E8F\u8BA1\u7B97\uFF0C\u7EDD\u4E0D\u80FD\u4FEE\u6539\u6216\u7ED5\u8FC7\u3002\u6A21\u578B\u7684ready\u4E0D\u4EE3\u8868\u6279\u51C6\u5165\u573A\u3002\u53EA\u8FD4\u56DEJSON\u3002",
        prompt,
        signal,
        128,
        (result) => {
          if (!["long", "short", "neutral"].includes(String(result.side))) {
            throw new Error("\u4E2D\u592E\u88C1\u51B3\u65B9\u5411\u65E0\u6548\u3002");
          }
          if (!["observe", "waiting", "ready", "reject"].includes(String(result.decision))) {
            throw new Error("\u4E2D\u592E\u88C1\u51B3\u51B3\u7B56\u65E0\u6548\uFF0C\u5FC5\u987B\u662F\u5355\u4E00\u5408\u6CD5\u9009\u9879\u3002");
          }
          assertSubstantiveText(result.rationale, "\u4E2D\u592E\u88C1\u51B3\u7406\u7531");
          const accepted = asStrings(result.acceptedEvidenceIds, "acceptedEvidenceIds", 16);
          if (accepted.length === 0) {
            throw new Error("\u4E2D\u592E\u88C1\u51B3\u81F3\u5C11\u9700\u8981\u5F15\u7528\u4E00\u6761\u771F\u5B9E\u8BC1\u636E\u3002");
          }
          if (accepted.some((id2) => !availableIds.has(id2))) {
            throw new Error("\u4E2D\u592E\u88C1\u51B3\u5F15\u7528\u4E86\u5F53\u524D\u5FEB\u7167\u4E0D\u5B58\u5728\u7684\u8BC1\u636EID\u3002");
          }
          asStrings(result.unresolvedConflicts, "unresolvedConflicts", 8);
        }
      );
      const proposal = {
        snapshotId: request.snapshotId,
        stage: "adjudication",
        side: value.side,
        decision: value.decision,
        rationale: value.rationale.trim().slice(0, 1600),
        acceptedEvidenceIds: asStrings(value.acceptedEvidenceIds, "acceptedEvidenceIds", 16),
        unresolvedConflicts: asStrings(value.unresolvedConflicts, "unresolvedConflicts", 8)
      };
      return { proposal };
    }
  };
  return { providers, adjudicator };
}
export {
  createDebateAdapters
};
