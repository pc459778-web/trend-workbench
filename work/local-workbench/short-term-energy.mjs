// lib/short-term-energy.ts
var finitePositive = (value) => Number.isFinite(value) && value > 0;
var clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function analyzeShortTermEnergy(input) {
  const warnings = [];
  const evidence = [];
  const candles = input.candles.filter((bar) => bar.closed === true).slice().sort((a, b) => a.time - b.time);
  const base = {
    scoreMeaning: "evidence_alignment_not_win_probability",
    sampleCount: candles.length,
    latestCloseTime: candles.at(-1)?.time ?? null,
    evidence,
    warnings
  };
  if (candles.some((bar) => !Number.isFinite(bar.time) || !finitePositive(bar.close) || !Number.isFinite(bar.volume) || bar.volume < 0 || !Number.isFinite(bar.high) || !Number.isFinite(bar.low) || bar.high < bar.low)) {
    return {
      ...base,
      status: "invalid",
      direction: "unknown",
      score: null,
      coveragePct: 0,
      priceChangePct: null,
      relativeVolume: null,
      takerImbalance: null,
      oiChangePct: null,
      oiAligned: false
    };
  }
  const scoringWindow = candles.slice(-25);
  if (scoringWindow.length >= 2) {
    const timeSteps = scoringWindow.slice(1).map((bar, index) => bar.time - scoringWindow[index].time);
    const sortedSteps = [...timeSteps].sort((a, b) => a - b);
    const expectedStep = sortedSteps[Math.floor(sortedSteps.length / 2)];
    if (!Number.isFinite(expectedStep) || expectedStep <= 0 || timeSteps.some((step) => step !== expectedStep)) {
      warnings.push("\u5DF2\u6536\u76D8K\u7EBF\u5B58\u5728\u91CD\u590D\u65F6\u95F4\u6233\u6216\u7F3A\u5931\u5468\u671F\uFF1B\u4E0D\u8BA1\u7B97\u77ED\u671F\u80FD\u91CF\uFF0C\u907F\u514D\u8DE8\u7F3A\u53E3\u6BD4\u8F83\u3002");
      return {
        ...base,
        status: "invalid",
        direction: "unknown",
        score: null,
        coveragePct: 0,
        priceChangePct: null,
        relativeVolume: null,
        takerImbalance: null,
        oiChangePct: null,
        oiAligned: false
      };
    }
  }
  if (candles.length < 25) {
    warnings.push("\u81F3\u5C11\u9700\u898125\u6839\u5DF2\u6536\u76D8K\u7EBF\uFF1B\u672A\u6536\u76D8K\u7EBF\u4E0D\u8BA1\u5165\u6837\u672C\u3002");
    return {
      ...base,
      status: "insufficient",
      direction: "unknown",
      score: null,
      coveragePct: 0,
      priceChangePct: null,
      relativeVolume: null,
      takerImbalance: null,
      oiChangePct: null,
      oiAligned: false
    };
  }
  const latest = candles.at(-1);
  const previous = candles.at(-6);
  const priceChangePct = (latest.close / previous.close - 1) * 100;
  const recentVolume = candles.slice(-5).reduce((sum, bar) => sum + bar.volume, 0) / 5;
  const baselineBars = candles.slice(-25, -5);
  const baselineVolume = baselineBars.reduce((sum, bar) => sum + bar.volume, 0) / baselineBars.length;
  const relativeVolume = baselineVolume > 0 ? recentVolume / baselineVolume : null;
  if (relativeVolume === null) warnings.push("\u5386\u53F2\u57FA\u51C6\u6210\u4EA4\u91CF\u4E3A\u96F6\uFF0C\u65E0\u6CD5\u8BA1\u7B97\u76F8\u5BF9\u6210\u4EA4\u91CF\u3002");
  else if (relativeVolume >= 1.5) evidence.push("\u6700\u8FD15\u6839\u5E73\u5747\u6210\u4EA4\u91CF\u8FBE\u5230\u8FC7\u53BB20\u6839\u5747\u503C\u76841.5\u500D\u4EE5\u4E0A\u3002");
  const flowBars = candles.slice(-5);
  const hasFlow = flowBars.every((bar) => Number.isFinite(bar.takerBuyBase) && Number.isFinite(bar.takerSellBase) && bar.takerBuyBase >= 0 && bar.takerSellBase >= 0);
  const buy = hasFlow ? flowBars.reduce((sum, bar) => sum + bar.takerBuyBase, 0) : 0;
  const sell = hasFlow ? flowBars.reduce((sum, bar) => sum + bar.takerSellBase, 0) : 0;
  const takerImbalance = hasFlow && buy + sell > 0 ? (buy - sell) / (buy + sell) : null;
  if (takerImbalance === null) warnings.push("\u7F3A\u5C11\u5B8C\u6574\u4E3B\u52A8\u4E70\u5356\u6210\u4EA4\u91CF\u5B57\u6BB5\uFF1B\u672A\u7528K\u7EBF\u6DA8\u8DCC\u989C\u8272\u4EE3\u66FF\u8BA2\u5355\u6D41\u3002");
  else if (Math.abs(takerImbalance) >= 0.1) evidence.push(takerImbalance > 0 ? "\u4E3B\u52A8\u4E70\u5165\u6210\u4EA4\u91CF\u5360\u4F18\u3002" : "\u4E3B\u52A8\u5356\u51FA\u6210\u4EA4\u91CF\u5360\u4F18\u3002");
  const oi = (input.openInterest ?? []).slice().sort((a, b) => a.time - b.time);
  const validOi = oi.length >= 2 && oi.every((point) => point.timestampBasis !== "unknown" && Number.isFinite(point.time) && finitePositive(point.openInterestUsd));
  const tolerance = Math.max(0, input.alignmentToleranceSeconds ?? 0);
  const intervalSeconds = latest.time - candles.at(-2).time;
  const startBarIndex = candles.length - 6;
  const sameBasis = validOi && oi.every((point) => point.timestampBasis === oi[0].timestampBasis);
  let oiStart;
  let oiEnd;
  if (sameBasis && oi[0].timestampBasis === "observation" && intervalSeconds > 0) {
    const startBoundary = candles[startBarIndex + 1].time;
    const endBoundary = latest.time + intervalSeconds;
    const pickAtOrBefore = (boundary) => oi.filter((point) => point.timestampBasis === "observation" && point.time <= boundary && boundary - point.time <= tolerance).sort((a, b) => b.time - a.time)[0];
    oiStart = pickAtOrBefore(startBoundary);
    oiEnd = pickAtOrBefore(endBoundary);
  } else if (sameBasis && intervalSeconds > 0) {
    oiStart = oi[0];
    oiEnd = oi.at(-1);
  }
  const expectedOiTime = (sample, barIndex) => {
    const bar = candles[barIndex];
    const closeTime = barIndex + 1 < candles.length ? candles[barIndex + 1].time : bar.time + intervalSeconds;
    return sample.timestampBasis === "candle_open" ? bar.time : closeTime;
  };
  const oiAligned = Boolean(oiStart && oiEnd && oiStart !== oiEnd && oiStart.time < oiEnd.time && intervalSeconds > 0 && (oiStart.timestampBasis === "observation" ? oiEnd.timestampBasis === "observation" && candles[startBarIndex + 1].time - oiStart.time <= tolerance && latest.time + intervalSeconds - oiEnd.time <= tolerance : Math.abs(oiStart.time - expectedOiTime(oiStart, startBarIndex)) <= tolerance && Math.abs(oiEnd.time - expectedOiTime(oiEnd, candles.length - 1)) <= tolerance));
  const oiChangePct = oiAligned && oiStart && oiEnd ? (oiEnd.openInterestUsd / oiStart.openInterestUsd - 1) * 100 : null;
  if (!oiAligned) warnings.push("OI\u6837\u672C\u4E0D\u8DB3\u3001\u65F6\u95F4\u6233\u8BED\u4E49\u672A\u77E5\u6216\u672A\u4E0EK\u7EBF\u65F6\u95F4\u5BF9\u9F50\uFF1B\u4E0D\u53C2\u4E0E\u80FD\u91CF\u8BC4\u5206\u3002");
  else if (Math.abs(oiChangePct) >= 0.5) evidence.push(oiChangePct > 0 ? "\u672A\u5E73\u4ED3\u91CF\u589E\u52A0\uFF0C\u4EE3\u8868\u6301\u4ED3\u53C2\u4E0E\u589E\u52A0\uFF0C\u4E0D\u4EE3\u8868\u51C0\u591A\u589E\u52A0\u3002" : "\u672A\u5E73\u4ED3\u91CF\u4E0B\u964D\uFF0C\u53EF\u80FD\u4F34\u968F\u5E73\u4ED3\u6216\u53BB\u6760\u6746\u3002");
  const priceDirection = priceChangePct > 0.05 ? "up" : priceChangePct < -0.05 ? "down" : "mixed";
  const flowDirection = takerImbalance === null ? null : takerImbalance > 0.03 ? "up" : takerImbalance < -0.03 ? "down" : "mixed";
  const oiDirection = oiChangePct === null ? null : oiChangePct > 0.2 ? priceDirection : oiChangePct < -0.2 ? "mixed" : null;
  const direction = priceDirection === "mixed" ? "mixed" : flowDirection && flowDirection !== "mixed" && flowDirection !== priceDirection ? "mixed" : priceDirection;
  const components = [
    { value: priceDirection === "mixed" ? 0.5 : 1, weight: 35 }
  ];
  if (relativeVolume !== null) components.push({ value: clamp(relativeVolume / 1.5, 0, 1), weight: 20 });
  if (flowDirection !== null) components.push({ value: flowDirection === "mixed" ? 0.5 : flowDirection === priceDirection ? 1 : 0, weight: 25 });
  if (oiDirection !== null) components.push({ value: oiDirection === priceDirection ? 1 : 0.5, weight: 20 });
  const score = Math.round(components.reduce((sum, part) => sum + part.value * part.weight, 0));
  const coveragePct = components.reduce((sum, part) => sum + part.weight, 0);
  if (direction === "mixed") evidence.push("\u4EF7\u683C\u4E0E\u4E3B\u52A8\u6210\u4EA4\u65B9\u5411\u4E0D\u4E00\u81F4\u6216\u4EF7\u683C\u5904\u4E8E\u6A2A\u76D8\u72B6\u6001\uFF0C\u65B9\u5411\u786E\u8BA4\u4E0D\u8DB3\u3002");
  return {
    ...base,
    status: "ready",
    direction,
    score,
    priceChangePct,
    relativeVolume,
    takerImbalance,
    oiChangePct,
    oiAligned,
    coveragePct
  };
}
export {
  analyzeShortTermEnergy
};
