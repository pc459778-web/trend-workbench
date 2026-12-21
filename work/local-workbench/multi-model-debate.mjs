// lib/multi-model-debate.ts
var nonEmpty = (value) => typeof value === "string" && value.trim().length > 0;
var unique = (values) => new Set(values).size === values.length;
function validateIndependentReports(reports, availableEvidence) {
  const errors = [];
  const evidenceIds = new Set(availableEvidence.map((item) => item.id));
  const modelIds = /* @__PURE__ */ new Set();
  const providerModels = /* @__PURE__ */ new Set();
  let commonSnapshotId = null;
  const valid = [];
  for (const report of reports) {
    const providerModel = JSON.stringify([report.providerId, report.providerModelId, report.modelVersion]);
    const reasons = [];
    if (!nonEmpty(report.providerId)) reasons.push("providerId");
    if (!nonEmpty(report.providerModelId)) reasons.push("providerModelId");
    if (!nonEmpty(report.modelId)) reasons.push("modelId");
    if (!nonEmpty(report.modelVersion)) reasons.push("modelVersion");
    if (!nonEmpty(report.snapshotId)) reasons.push("snapshotId\u7F3A\u5931");
    else if (commonSnapshotId !== null && report.snapshotId !== commonSnapshotId) reasons.push("snapshotId\u4E0D\u4E00\u81F4");
    if (modelIds.has(report.modelId)) reasons.push("modelId\u91CD\u590D");
    if (providerModels.has(providerModel)) reasons.push("\u6A21\u578B\u8EAB\u4EFD\u91CD\u590D");
    if (report.stage !== "independent") reasons.push("stage");
    if (!["trend", "technical", "flow", "risk", "general"].includes(report.role)) reasons.push("role");
    if (!["long", "short", "neutral"].includes(report.side)) reasons.push("side");
    if (!Number.isFinite(report.confidence) || report.confidence < 0 || report.confidence > 1) reasons.push("confidence");
    if (!nonEmpty(report.thesis)) reasons.push("thesis");
    if (!Array.isArray(report.evidenceIds)) reasons.push("evidenceIds\u4E0D\u662F\u6570\u7EC4");
    else {
      if (!report.evidenceIds.length) reasons.push("evidenceIds\u4E3A\u7A7A");
      if (!unique(report.evidenceIds)) reasons.push("evidenceIds\u91CD\u590D");
      if (report.evidenceIds.some((id) => !evidenceIds.has(id))) reasons.push("evidenceIds\u542B\u672A\u77E5\u8BC1\u636E");
    }
    if (!Array.isArray(report.risks)) reasons.push("risks\u4E0D\u662F\u6570\u7EC4");
    if (reasons.length) {
      errors.push(`\u6A21\u578B\u62A5\u544A\u65E0\u6548\uFF1A${report.modelId || "unknown"}\uFF1B\u539F\u56E0\uFF1A${reasons.join("\u3001")}`);
      continue;
    }
    modelIds.add(report.modelId);
    providerModels.add(providerModel);
    commonSnapshotId ??= report.snapshotId;
    valid.push(report);
  }
  return { valid, errors };
}
function validateChallenges(challenges, reports, availableEvidence) {
  const errors = [];
  const modelIds = new Set(reports.map((item) => item.modelId));
  const providerIds = new Map(reports.map((item) => [item.modelId, JSON.stringify([item.providerId, item.providerModelId])]));
  const snapshotIds = new Set(reports.map((item) => item.snapshotId));
  const evidenceIds = new Set(availableEvidence.map((item) => item.id));
  const valid = [];
  const challengePairs = /* @__PURE__ */ new Set();
  for (const challenge of challenges) {
    const invalid = !nonEmpty(challenge.providerId) || !nonEmpty(challenge.providerModelId) || !nonEmpty(challenge.modelId) || !modelIds.has(challenge.modelId) || providerIds.get(challenge.modelId) !== JSON.stringify([challenge.providerId, challenge.providerModelId]) || !nonEmpty(challenge.snapshotId) || !snapshotIds.has(challenge.snapshotId) || snapshotIds.size !== 1 || !nonEmpty(challenge.targetModelId) || !modelIds.has(challenge.targetModelId) || challenge.modelId === challenge.targetModelId || challenge.stage !== "challenge" || typeof challenge.agrees !== "boolean" || !nonEmpty(challenge.objection) || !Array.isArray(challenge.counterEvidenceIds) || !challenge.counterEvidenceIds.every(nonEmpty) || !unique(challenge.counterEvidenceIds) || challenge.counterEvidenceIds.some((id) => !evidenceIds.has(id)) || challengePairs.has(JSON.stringify([challenge.modelId, challenge.targetModelId]));
    if (invalid) {
      errors.push(`\u6A21\u578B\u8D28\u7591\u65E0\u6548\u6216\u7F3A\u5C11\u53EF\u8FFD\u6EAF\u8BC1\u636E\uFF1A${challenge.modelId || "unknown"}`);
      continue;
    }
    challengePairs.add(JSON.stringify([challenge.modelId, challenge.targetModelId]));
    valid.push(challenge);
  }
  return { valid, errors };
}
function adjudicateDebate(input) {
  const checkedReports = validateIndependentReports(input.reports, input.availableEvidence);
  const checkedChallenges = validateChallenges(input.challenges, checkedReports.valid, input.availableEvidence);
  const minimum = Math.max(2, input.minimumIndependentModels ?? 3);
  const sides = new Set(checkedReports.valid.map((item) => item.side));
  const consensus = checkedReports.valid.length < minimum ? "insufficient" : sides.size === 1 && !sides.has("neutral") ? "aligned" : "mixed";
  const blockedBy = [
    ...checkedReports.errors,
    ...checkedChallenges.errors
  ];
  const challengedModelIds = new Set(
    checkedChallenges.valid.map((challenge) => challenge.modelId)
  );
  const missingChallengeModels = checkedReports.valid.filter(
    (report) => !challengedModelIds.has(report.modelId)
  );
  if (missingChallengeModels.length > 0) {
    blockedBy.push(
      `\u4EA4\u53C9\u8D28\u7591\u4E0D\u5B8C\u6574\uFF1A${missingChallengeModels.length} \u4E2A\u6709\u6548\u72EC\u7ACB\u6A21\u578B\u7F3A\u5C11\u6709\u6548\u8D28\u7591\u3002`
    );
  }
  if (checkedReports.valid.length < minimum) blockedBy.push(`\u72EC\u7ACB\u6A21\u578B\u4E0D\u8DB3\uFF1A\u81F3\u5C11\u9700\u8981${minimum}\u4E2A\u6709\u6548\u62A5\u544A\u3002`);
  if (consensus !== "aligned") blockedBy.push("\u72EC\u7ACB\u6A21\u578B\u65B9\u5411\u672A\u5F62\u6210\u4E00\u81F4\u7ED3\u8BBA\u3002");
  if (input.proposal.stage !== "adjudication") blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u9636\u6BB5\u6807\u8BB0\u65E0\u6548\u3002");
  if (!["long", "short", "neutral"].includes(input.proposal.side)) blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u65B9\u5411\u5B57\u6BB5\u65E0\u6548\u3002");
  if (!["observe", "waiting", "ready", "reject"].includes(input.proposal.decision)) blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u51B3\u7B56\u5B57\u6BB5\u65E0\u6548\u3002");
  if (!Array.isArray(input.proposal.acceptedEvidenceIds) || !input.proposal.acceptedEvidenceIds.length || !input.proposal.acceptedEvidenceIds.every(nonEmpty) || !unique(input.proposal.acceptedEvidenceIds)) {
    blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u8BC1\u636E\u5217\u8868\u683C\u5F0F\u65E0\u6548\u6216\u5B58\u5728\u91CD\u590D\u3002");
  }
  if (!Array.isArray(input.proposal.unresolvedConflicts) || !input.proposal.unresolvedConflicts.every(nonEmpty)) {
    blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u672A\u89E3\u51B3\u51B2\u7A81\u5217\u8868\u683C\u5F0F\u65E0\u6548\u3002");
  }
  const reportSnapshotIds = new Set(checkedReports.valid.map((item) => item.snapshotId));
  if (!nonEmpty(input.proposal.snapshotId) || reportSnapshotIds.size !== 1 || !reportSnapshotIds.has(input.proposal.snapshotId)) {
    blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u4E0E\u72EC\u7ACB\u62A5\u544A\u672A\u4F7F\u7528\u540C\u4E00\u51BB\u7ED3\u884C\u60C5\u5FEB\u7167\u3002");
  }
  if (!nonEmpty(input.proposal.rationale)) blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u7F3A\u5C11\u7406\u7531\u3002");
  const requiredEvidence = new Set(input.availableEvidence.map((item) => item.id));
  if (Array.isArray(input.proposal.acceptedEvidenceIds) && input.proposal.acceptedEvidenceIds.some((id) => !requiredEvidence.has(id))) {
    blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u5F15\u7528\u7684\u8BC1\u636E\u65E0\u6CD5\u8FFD\u6EAF\u3002");
  }
  const gateKeys = [
    "dataFresh",
    "dataComplete",
    "closedCandleTrigger",
    "priceInsideEntryZone",
    "higherTimeframesAligned",
    "energyConfirmed",
    "riskRewardAtLeastMinimum",
    "noInvalidation",
    "marketRegimeConfirmed"
  ];
  for (const key of gateKeys) {
    if (typeof input.gates?.[key] !== "boolean") blockedBy.push(`\u786C\u95E8\u69DB\u5B57\u6BB5${key}\u7F3A\u5931\u6216\u683C\u5F0F\u65E0\u6548\u3002`);
  }
  const gateLabels = [
    ["dataFresh", "\u884C\u60C5\u6570\u636E\u8FC7\u671F"],
    ["dataComplete", "\u884C\u60C5\u6570\u636E\u4E0D\u5B8C\u6574"],
    ["closedCandleTrigger", "\u7F3A\u5C11\u5DF2\u6536\u76D8K\u7EBF\u89E6\u53D1\u786E\u8BA4"],
    ["priceInsideEntryZone", "\u5F53\u524D\u4EF7\u683C\u4E0D\u5728\u8BA1\u5212\u5165\u573A\u533A\u95F4"],
    ["higherTimeframesAligned", "\u9AD8\u5468\u671F\u65B9\u5411\u672A\u5BF9\u9F50"],
    ["energyConfirmed", "\u884C\u60C5\u80FD\u91CF\u672A\u786E\u8BA4"],
    ["riskRewardAtLeastMinimum", "\u98CE\u9669\u56DE\u62A5\u672A\u8FBE\u5230\u6700\u4F4E\u95E8\u69DB"],
    ["noInvalidation", "\u7B56\u7565\u5931\u6548\u6761\u4EF6\u5DF2\u89E6\u53D1"],
    ["marketRegimeConfirmed", "\u5E02\u573A\u72B6\u6001\u4E0D\u662F\u4E0E\u5019\u9009\u65B9\u5411\u4E00\u81F4\u7684\u5DF2\u786E\u8BA4\u8D8B\u52BF"]
  ];
  for (const [key, label] of gateLabels) if (!input.gates[key]) blockedBy.push(label);
  const side = input.proposal.side;
  if (side !== "neutral" && sides.size === 1 && !sides.has(side)) blockedBy.push("\u4E2D\u592E\u88C1\u51B3\u65B9\u5411\u4E0E\u72EC\u7ACB\u6A21\u578B\u4E00\u81F4\u65B9\u5411\u76F8\u53CD\uFF0C\u9700\u91CD\u65B0\u8FA9\u8BBA\u3002");
  const approved = blockedBy.length === 0 && input.proposal.decision === "ready" && side !== "neutral";
  const decision = approved ? "ready" : input.proposal.decision === "reject" ? "reject" : checkedReports.valid.length < minimum ? "observe" : "waiting";
  return {
    side,
    decision,
    approved,
    blockedBy: [...new Set(blockedBy)],
    validIndependentReports: checkedReports.valid.length,
    validChallenges: checkedChallenges.valid.length,
    consensus,
    rationale: [input.proposal.rationale, ...Array.isArray(input.proposal.unresolvedConflicts) ? input.proposal.unresolvedConflicts.filter(nonEmpty) : []]
  };
}

// lib/multi-model-orchestrator.ts
var ProviderTimeoutError = class extends Error {
  constructor() {
    super("Provider call timed out.");
    this.name = "TimeoutError";
  }
};
function createAbortError() {
  const error = new Error("Operation was aborted.");
  error.name = "AbortError";
  return error;
}
async function invokeWithTimeout(invoke, timeoutMs, parentSignal) {
  if (parentSignal?.aborted) throw createAbortError();
  const controller = new AbortController();
  let timer;
  let onParentAbort;
  const aborted = new Promise((_, reject) => {
    if (!parentSignal) return;
    onParentAbort = () => {
      controller.abort();
      reject(createAbortError());
    };
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderTimeoutError());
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
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}
async function runIndependentRound(input) {
  if (input.signal?.aborted) throw createAbortError();
  const { snapshotId, evidence, providers, budget } = input;
  {
    const minimumIndependentModels = budget.minimumIndependentModels ?? 3;
    const invalidBudget = !Number.isFinite(budget.maxEstimatedCostUsd) || budget.maxEstimatedCostUsd < 0 || !Number.isInteger(budget.maxCalls) || budget.maxCalls < 0 || !Number.isInteger(budget.maxConcurrent) || budget.maxConcurrent < 1 || !Number.isFinite(budget.timeoutMs) || budget.timeoutMs < 1 || !Number.isInteger(minimumIndependentModels) || minimumIndependentModels < 2;
    if (invalidBudget) {
      return { snapshotId, reports: [], logs: [], errors: ["Budget configuration is invalid."], sufficient: false, estimatedCostUsd: 0 };
    }
  }
  const maxCalls = budget.maxCalls;
  const concurrency = budget.maxConcurrent;
  const timeoutMs = Math.max(1, Math.floor(budget.timeoutMs));
  const maxCost = budget.maxEstimatedCostUsd;
  const minimum = budget.minimumIndependentModels ?? 3;
  const logs = [];
  const reports = [];
  const errors = [];
  const identities = /* @__PURE__ */ new Set();
  const eligible = [];
  for (const provider of providers) {
    const identity = JSON.stringify([provider.providerId, provider.providerModelId, provider.modelVersion]);
    if (!provider.providerId.trim() || !provider.providerModelId.trim() || !provider.modelVersion.trim() || !Number.isFinite(provider.estimatedCostUsdPerCall) || provider.estimatedCostUsdPerCall < 0) {
      errors.push("Provider configuration is incomplete or has an invalid cost estimate.");
      continue;
    }
    if (identities.has(identity)) {
      errors.push(`Duplicate canonical model identity skipped: ${provider.providerId}/${provider.providerModelId}.`);
      continue;
    }
    identities.add(identity);
    eligible.push(provider);
  }
  const selected = [];
  let reservedCost = 0;
  for (const provider of eligible) {
    if (selected.length >= maxCalls) {
      logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: "budget-skipped", latencyMs: 0, estimatedCostUsd: 0 });
      continue;
    }
    if (reservedCost + provider.estimatedCostUsdPerCall > maxCost + 1e-12) {
      logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: "budget-skipped", latencyMs: 0, estimatedCostUsd: 0 });
      continue;
    }
    selected.push(provider);
    reservedCost += provider.estimatedCostUsdPerCall;
  }
  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      if (input.signal?.aborted) throw createAbortError();
      const provider = selected[cursor++];
      const started = Date.now();
      try {
        const providerTimeoutMs = Math.max(
          1,
          Math.floor(Math.min(timeoutMs, provider.timeoutMs ?? timeoutMs))
        );
        const result = await invokeWithTimeout(
          (signal) => provider.invoke(
            { stage: "independent", snapshotId, evidence },
            signal
          ),
          providerTimeoutMs,
          input.signal
        );
        const latencyMs = Date.now() - started;
        const report = result.report;
        const identityMatches = report.providerId === provider.providerId && report.providerModelId === provider.providerModelId && report.modelVersion === provider.modelVersion && report.snapshotId === snapshotId && report.stage === "independent";
        if (!identityMatches) {
          logs.push({
            providerId: provider.providerId,
            providerModelId: provider.providerModelId,
            status: "invalid",
            latencyMs,
            estimatedCostUsd: provider.estimatedCostUsdPerCall,
            actualCostUsd: result.actualCostUsd,
            error: "Provider identity or snapshot mismatch."
          });
          errors.push(
            `Invalid provider identity or snapshot from ${provider.providerId}/${provider.providerModelId}.`
          );
        } else {
          reports.push(report);
          logs.push({
            providerId: provider.providerId,
            providerModelId: provider.providerModelId,
            status: "success",
            latencyMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            estimatedCostUsd: provider.estimatedCostUsdPerCall,
            actualCostUsd: result.actualCostUsd
          });
        }
      } catch (error) {
        if (input.signal?.aborted) throw createAbortError();
        const timedOut = error instanceof ProviderTimeoutError;
        const message = error instanceof Error ? error.message.slice(0, 180) : "Provider call failed.";
        logs.push({
          providerId: provider.providerId,
          providerModelId: provider.providerModelId,
          status: timedOut ? "timeout" : "error",
          latencyMs: Date.now() - started,
          estimatedCostUsd: provider.estimatedCostUsdPerCall,
          error: timedOut ? "Provider call timed out." : message
        });
        errors.push(
          `Provider call failed (${provider.providerId}/${provider.providerModelId}): ${timedOut ? "Provider call timed out." : message}`
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, selected.length) }, worker)
  );
  const checked = validateIndependentReports(reports, evidence);
  if (checked.errors.length) errors.push(...checked.errors);
  const validReports = checked.valid;
  const distinct = new Set(validReports.map((report) => JSON.stringify([report.providerId, report.providerModelId, report.modelVersion])));
  const estimatedCostUsd = logs.reduce((sum, log) => sum + log.estimatedCostUsd, 0);
  return {
    snapshotId,
    reports: validReports,
    logs,
    errors,
    sufficient: distinct.size >= minimum,
    estimatedCostUsd
  };
}

// lib/multi-model-debate-orchestrator.ts
var neutralResult = (reason) => ({
  side: "neutral",
  decision: "observe",
  approved: false,
  blockedBy: [reason],
  validIndependentReports: 0,
  validChallenges: 0,
  consensus: "insufficient",
  rationale: []
});
function createAbortError2() {
  const error = new Error("Operation was aborted.");
  error.name = "AbortError";
  return error;
}
async function bounded(timeoutMs, invoke, parentSignal) {
  if (parentSignal?.aborted) throw createAbortError2();
  const controller = new AbortController();
  let timer;
  let onParentAbort;
  const aborted = new Promise((_, reject) => {
    if (!parentSignal) return;
    onParentAbort = () => {
      controller.abort();
      reject(createAbortError2());
    };
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  });
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Provider call timed out."));
    }, timeoutMs);
  });
  try {
    const call = Promise.resolve().then(() => {
      if (parentSignal?.aborted) throw createAbortError2();
      return invoke(controller.signal);
    });
    return await Promise.race([call, timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }
}
async function runFullDebate(input) {
  if (input.signal?.aborted) throw createAbortError2();
  {
    const b = input.budget;
    const minimumIndependentModels = b.minimumIndependentModels ?? 3;
    const invalidBudget = !Number.isFinite(b.maxEstimatedCostUsd) || b.maxEstimatedCostUsd < 0 || !Number.isInteger(b.maxCalls) || b.maxCalls < 0 || !Number.isInteger(b.maxConcurrent) || b.maxConcurrent < 1 || !Number.isFinite(b.timeoutMs) || b.timeoutMs < 1 || !Number.isInteger(minimumIndependentModels) || minimumIndependentModels < 2 || !Number.isInteger(b.maxChallengeCalls) || b.maxChallengeCalls < 0 || !Number.isFinite(b.maxChallengeCostUsd) || b.maxChallengeCostUsd < 0 || !Number.isFinite(b.adjudicationCostUsd) || b.adjudicationCostUsd < 0 || b.challengeTimeoutMs !== void 0 && (!Number.isFinite(b.challengeTimeoutMs) || b.challengeTimeoutMs < 1) || b.adjudicationTimeoutMs !== void 0 && (!Number.isFinite(b.adjudicationTimeoutMs) || b.adjudicationTimeoutMs < 1);
    if (invalidBudget) {
      return {
        snapshotId: input.snapshotId,
        independent: [],
        challenges: [],
        proposal: null,
        result: { ...neutralResult("\u9884\u7B97\u914D\u7F6E\u65E0\u6548\uFF1B\u7981\u6B62\u7EE7\u7EED\u6267\u884C\u3002"), validIndependentReports: 0 },
        logs: [],
        sufficient: false,
        estimatedCostUsd: 0,
        errors: ["Budget configuration is invalid."]
      };
    }
  }
  const reservedChallengeBudget = Math.max(0, input.budget.maxChallengeCostUsd);
  const reservedAdjudicationBudget = Math.max(0, input.budget.adjudicationCostUsd);
  const independentBudget = {
    ...input.budget,
    maxEstimatedCostUsd: Math.max(0, input.budget.maxEstimatedCostUsd - reservedChallengeBudget - reservedAdjudicationBudget)
  };
  const independent = await runIndependentRound({
    snapshotId: input.snapshotId,
    evidence: input.evidence,
    providers: input.providers,
    budget: independentBudget,
    signal: input.signal
  });
  const logs = [...independent.logs];
  const errors = [...independent.errors];
  if (!independent.sufficient) {
    return { snapshotId: input.snapshotId, independent: independent.reports, challenges: [], proposal: null, result: { ...neutralResult("\u72EC\u7ACB\u6A21\u578B\u6570\u91CF\u4E0D\u8DB3\uFF1B\u4E0D\u5141\u8BB8\u6A21\u578B\u5171\u8BC6\u3002"), validIndependentReports: independent.reports.length }, logs, sufficient: false, estimatedCostUsd: independent.estimatedCostUsd, errors };
  }
  const reports = independent.reports;
  const challengeLimit = Math.max(0, Math.min(Math.floor(input.budget.maxChallengeCalls), reports.length));
  const challengeCostLimit = Math.min(reservedChallengeBudget, Math.max(0, input.budget.maxEstimatedCostUsd - independent.estimatedCostUsd - reservedAdjudicationBudget));
  let challengeSpend = 0;
  const challengeTasks = [];
  for (let i = 0; i < reports.length && challengeTasks.length < challengeLimit; i++) {
    const own = reports[i];
    const provider = input.providers.find((p) => p.providerId === own.providerId && p.providerModelId === own.providerModelId && p.modelVersion === own.modelVersion && Number.isFinite(p.estimatedCostUsdPerCall) && p.estimatedCostUsdPerCall >= 0 && typeof p.challenge === "function");
    if (!provider?.challenge) continue;
    if (!Number.isFinite(provider.estimatedCostUsdPerCall) || provider.estimatedCostUsdPerCall < 0) continue;
    const target = reports[(i + 1) % reports.length];
    if (provider.estimatedCostUsdPerCall + challengeSpend > challengeCostLimit + 1e-12) continue;
    challengeTasks.push({ provider, own, target });
    challengeSpend += provider.estimatedCostUsdPerCall;
  }
  const challenges = [];
  let cursor = 0;
  const challengeWorker = async () => {
    while (cursor < challengeTasks.length) {
      if (input.signal?.aborted) throw createAbortError2();
      const task = challengeTasks[cursor++];
      const started = Date.now();
      try {
        const challengeTimeout = input.budget.challengeTimeoutMs ?? input.budget.timeoutMs;
        const effectiveChallengeTimeout = Math.max(1, Math.floor(Math.min(challengeTimeout, task.provider.timeoutMs ?? challengeTimeout)));
        const response = await bounded(effectiveChallengeTimeout, (signal) => task.provider.challenge({
          snapshotId: input.snapshotId,
          evidence: input.evidence,
          ownReport: task.own,
          targetReport: task.target
        }, signal), input.signal);
        if (response.challenge.providerId !== task.provider.providerId || response.challenge.providerModelId !== task.provider.providerModelId || response.challenge.modelId !== task.own.modelId || response.challenge.targetModelId !== task.target.modelId || response.challenge.snapshotId !== input.snapshotId) {
          logs.push({ providerId: task.provider.providerId, providerModelId: task.provider.providerModelId, status: "invalid", latencyMs: Date.now() - started, estimatedCostUsd: task.provider.estimatedCostUsdPerCall, actualCostUsd: response.actualCostUsd, error: "Challenge identity, target, or snapshot mismatch." });
          errors.push("\u4EA4\u53C9\u8D28\u7591\u8EAB\u4EFD\u3001\u76EE\u6807\u6A21\u578B\u6216\u5FEB\u7167\u4E0D\u5339\u914D\u3002");
        } else {
          challenges.push(response.challenge);
          logs.push({ providerId: task.provider.providerId, providerModelId: task.provider.providerModelId, status: "success", latencyMs: Date.now() - started, inputTokens: response.inputTokens, outputTokens: response.outputTokens, estimatedCostUsd: task.provider.estimatedCostUsdPerCall, actualCostUsd: response.actualCostUsd });
        }
      } catch (error) {
        if (input.signal?.aborted) throw createAbortError2();
        logs.push({ providerId: task.provider.providerId, providerModelId: task.provider.providerModelId, status: "error", latencyMs: Date.now() - started, estimatedCostUsd: task.provider.estimatedCostUsdPerCall, error: error instanceof Error ? error.message.slice(0, 180) : "Challenge call failed." });
        errors.push("\u4EA4\u53C9\u8D28\u7591\u8C03\u7528\u5931\u8D25\uFF1B\u4E0D\u4F1A\u8865\u9020\u8D28\u7591\u7ED3\u679C\u3002");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(input.budget.maxConcurrent, challengeTasks.length)) }, challengeWorker));
  if (input.signal?.aborted) throw createAbortError2();
  const checkedChallenges = validateChallenges(challenges, reports, input.evidence);
  if (checkedChallenges.errors.length) errors.push(...checkedChallenges.errors);
  const challengedModelIds = new Set(
    checkedChallenges.valid.map((challenge) => challenge.modelId)
  );
  const missingChallengeModels = reports.filter(
    (report) => !challengedModelIds.has(report.modelId)
  );
  if (missingChallengeModels.length > 0) {
    errors.push(
      `\u4EA4\u53C9\u8D28\u7591\u4E0D\u5B8C\u6574\uFF1A${missingChallengeModels.length} \u4E2A\u72EC\u7ACB\u6A21\u578B\u7F3A\u5C11\u6709\u6548\u8D28\u7591\uFF0C\u5DF2\u8DF3\u8FC7\u4E2D\u592E\u88C1\u51B3\u3002`
    );
  }
  let proposal = null;
  const adjudicatorCost = input.adjudicator.estimatedCostUsdPerCall;
  const challengeEstimatedCost = challengeSpend;
  const remainingTotalBudget = input.budget.maxEstimatedCostUsd - independent.estimatedCostUsd - challengeEstimatedCost;
  if (missingChallengeModels.length > 0) {
  } else if (!Number.isFinite(adjudicatorCost) || adjudicatorCost < 0 || adjudicatorCost > input.budget.adjudicationCostUsd || adjudicatorCost > remainingTotalBudget + 1e-12) {
    errors.push("\u4E2D\u592E\u88C1\u51B3\u8D85\u51FA\u8D39\u7528\u9884\u7B97\uFF0C\u5DF2\u8DF3\u8FC7\u3002");
  } else {
    const started = Date.now();
    try {
      const adjudicationTimeout = input.budget.adjudicationTimeoutMs ?? input.budget.timeoutMs;
      const effectiveAdjudicationTimeout = Math.max(1, Math.floor(Math.min(adjudicationTimeout, input.adjudicator.timeoutMs ?? adjudicationTimeout)));
      const response = await bounded(effectiveAdjudicationTimeout, (signal) => input.adjudicator.invoke({
        snapshotId: input.snapshotId,
        evidence: input.evidence,
        reports,
        challenges: checkedChallenges.valid,
        gates: input.gates
      }, signal), input.signal);
      if (response.proposal.snapshotId !== input.snapshotId || response.proposal.stage !== "adjudication") {
        errors.push("\u4E2D\u592E\u88C1\u51B3\u5FEB\u7167\u6216\u9636\u6BB5\u6807\u8BB0\u65E0\u6548\u3002");
        logs.push({ providerId: input.adjudicator.providerId, providerModelId: input.adjudicator.providerModelId, status: "invalid", latencyMs: Date.now() - started, estimatedCostUsd: adjudicatorCost, actualCostUsd: response.actualCostUsd, error: "Adjudication snapshot or stage mismatch." });
      } else {
        proposal = response.proposal;
        logs.push({ providerId: input.adjudicator.providerId, providerModelId: input.adjudicator.providerModelId, status: "success", latencyMs: Date.now() - started, inputTokens: response.inputTokens, outputTokens: response.outputTokens, estimatedCostUsd: adjudicatorCost, actualCostUsd: response.actualCostUsd });
      }
    } catch (error) {
      if (input.signal?.aborted) throw createAbortError2();
      errors.push("\u4E2D\u592E\u88C1\u51B3\u8C03\u7528\u5931\u8D25\uFF1B\u672A\u751F\u6210\u88C1\u51B3\u7ED3\u679C\u3002");
      logs.push({ providerId: input.adjudicator.providerId, providerModelId: input.adjudicator.providerModelId, status: "error", latencyMs: Date.now() - started, estimatedCostUsd: adjudicatorCost, error: error instanceof Error ? error.message.slice(0, 180) : "Adjudication call failed." });
    }
  }
  if (input.signal?.aborted) throw createAbortError2();
  const result = proposal ? adjudicateDebate({
    reports,
    challenges: checkedChallenges.valid,
    proposal,
    gates: input.gates,
    availableEvidence: input.evidence,
    minimumIndependentModels: input.budget.minimumIndependentModels
  }) : { ...neutralResult(missingChallengeModels.length > 0 ? "\u4EA4\u53C9\u8D28\u7591\u4E0D\u5B8C\u6574\uFF1B\u7981\u6B62\u4E2D\u592E\u88C1\u51B3\u3002" : "\u4E2D\u592E\u88C1\u51B3\u7F3A\u5931\u6216\u65E0\u6548\uFF1B\u7981\u6B62\u5347\u7EA7\u4E3A\u5165\u573A\u3002"), validIndependentReports: reports.length, validChallenges: checkedChallenges.valid.length };
  const estimatedCostUsd = logs.reduce((sum, log) => sum + log.estimatedCostUsd, 0);
  return { snapshotId: input.snapshotId, independent: reports, challenges: checkedChallenges.valid, proposal: proposal ?? null, result, logs, sufficient: independent.sufficient, estimatedCostUsd, errors };
}
export {
  runFullDebate
};
