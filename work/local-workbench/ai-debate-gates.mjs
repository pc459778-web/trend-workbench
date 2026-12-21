// lib/ai/debate-gates.ts
function buildDebateHardGates(input) {
  const now = input.now ?? Date.now();
  const intervalMs = { "5m": 3e5, "15m": 9e5, "1h": 36e5, "4h": 144e5 }[input.interval];
  const age = input.latestClosedCandleTime === null ? Infinity : now - input.latestClosedCandleTime;
  const dataFresh = Number.isFinite(input.asOf) && input.asOf > 0 && now >= input.asOf - 2e3 && now - input.asOf <= intervalMs * 2;
  const dataComplete = Number.isInteger(input.closedCandleCount) && input.closedCandleCount >= 35 && Number.isFinite(age) && age >= 0 && age <= intervalMs * 2;
  const entry = input.entry;
  const priceInsideEntryZone = Boolean(entry && Number.isFinite(entry.currentPrice) && Number.isFinite(entry.zoneLow) && Number.isFinite(entry.zoneHigh) && entry.zoneLow > 0 && entry.zoneLow <= entry.zoneHigh && entry.currentPrice >= entry.zoneLow && entry.currentPrice <= entry.zoneHigh);
  const closedCandleTrigger = Boolean(entry?.triggerConfirmed === true);
  const higher = input.higherTimeframes;
  const candidate = input.candidate;
  const higherTimeframesAligned = Boolean(candidate && higher.length >= 2 && higher.every((item) => item.fresh && item.direction === (candidate.side === "long" ? "up" : "down")));
  const energyConfirmed = Boolean(input.energy && input.energy.status === "ready" && Number.isFinite(input.energy.score) && input.energy.score >= 65 && Number.isFinite(input.energy.coveragePct) && input.energy.coveragePct >= 80 && input.energy.oiAligned === true);
  const riskRewardAtLeastMinimum = Boolean(candidate && Number.isFinite(candidate.riskReward) && candidate.riskReward >= 1.5);
  const noInvalidation = Boolean(candidate && candidate.status !== "filtered" && candidate.invalidated !== true);
  const marketRegime = input.marketRegime;
  const marketRegimeConfirmed = Boolean(candidate && marketRegime?.status === "ready" && marketRegime.state === "trend" && marketRegime.direction === candidate.side);
  return { dataFresh, dataComplete, closedCandleTrigger, priceInsideEntryZone, higherTimeframesAligned, energyConfirmed, riskRewardAtLeastMinimum, noInvalidation, marketRegimeConfirmed };
}
export {
  buildDebateHardGates
};
