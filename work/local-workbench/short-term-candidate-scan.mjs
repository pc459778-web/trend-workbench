import { evaluateMarketRegime } from './market-regime.mjs';
// lib/support-resistance.ts
var valid = (bar) => Number.isFinite(bar.time) && Number.isFinite(bar.high) && Number.isFinite(bar.low) && Number.isFinite(bar.close) && bar.high >= bar.low && bar.close > 0;
function detectSupportResistance(input, options = {}) {
  const bars = input.filter((bar) => bar.closed === true && valid(bar)).slice().sort((a, b) => a.time - b.time);
  const lookback = Math.max(30, Math.min(240, options.lookback ?? 120));
  const radius = Math.max(2, Math.min(5, options.pivotRadius ?? 2));
  const sample = bars.slice(-lookback);
  if (sample.length < Math.max(30, radius * 2 + 15)) return null;
  const ranges = sample.slice(1).map((bar, i) => Math.max(bar.high - bar.low, Math.abs(bar.high - sample[i].close), Math.abs(bar.low - sample[i].close)));
  const atr2 = ranges.slice(-14).reduce((sum, value) => sum + value, 0) / Math.min(14, ranges.length);
  if (!Number.isFinite(atr2) || atr2 <= 0) return null;
  const current = sample.at(-1);
  const tolerance = atr2 * Math.max(0.15, Math.min(0.8, options.clusterAtr ?? 0.35));
  const pivots = [];
  for (let i = radius; i < sample.length - radius; i++) {
    const bar = sample[i], left = sample.slice(i - radius, i), right = sample.slice(i + 1, i + radius + 1);
    if (left.every((x) => bar.low <= x.low) && right.every((x) => bar.low < x.low)) pivots.push({ kind: "support", price: bar.low, time: bar.time });
    if (left.every((x) => bar.high >= x.high) && right.every((x) => bar.high > x.high)) pivots.push({ kind: "resistance", price: bar.high, time: bar.time });
  }
  const build = (kind) => {
    const relevant = pivots.filter((p) => p.kind === kind && (kind === "support" ? p.price < current.close : p.price > current.close));
    const clusters = [];
    for (const pivot of relevant) {
      let cluster = clusters.find((item) => Math.abs(item.prices.reduce((a, b) => a + b, 0) / item.prices.length - pivot.price) <= tolerance);
      if (!cluster) {
        cluster = { prices: [], times: [] };
        clusters.push(cluster);
      }
      cluster.prices.push(pivot.price);
      cluster.times.push(pivot.time);
    }
    const qualified = clusters.filter((cluster) => cluster.prices.length >= 2).map((cluster) => {
      const low = Math.min(...cluster.prices), high = Math.max(...cluster.prices);
      const midpoint = cluster.prices.reduce((a, b) => a + b, 0) / cluster.prices.length;
      const lastTouchedAt = Math.max(...cluster.times);
      const recency = Math.max(0, 1 - (current.time - lastTouchedAt) / (lookback * (sample[1].time - sample[0].time || 1)));
      return { kind, low, high, midpoint, touches: cluster.prices.length, strength: Math.min(100, cluster.prices.length * 20 + recency * 20), lastTouchedAt };
    });
    return qualified.sort((a, b) => Math.abs(a.midpoint - current.close) - Math.abs(b.midpoint - current.close))[0] ?? null;
  };
  return { support: build("support"), resistance: build("resistance"), atr: atr2, asOf: current.time };
}

// lib/technical-indicators.ts
var valid2 = (b) => Number.isFinite(b.time) && Number.isFinite(b.open) && Number.isFinite(b.high) && Number.isFinite(b.low) && Number.isFinite(b.close) && Number.isFinite(b.volume) && b.open > 0 && b.close > 0 && b.high >= Math.max(b.open, b.close, b.low) && b.low <= Math.min(b.open, b.close) && b.volume >= 0;
function emaSeries(values, period) {
  const out = Array(values.length).fill(null);
  if (values.length < period) return out;
  const alpha = 2 / (period + 1);
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = value;
  for (let i = period; i < values.length; i++) {
    value = values[i] * alpha + value * (1 - alpha);
    out[i] = value;
  }
  return out;
}
function bollinger(values, period = 20, multiplier = 2) {
  return values.map((_, i) => {
    if (i + 1 < period) return null;
    const window = values.slice(i + 1 - period, i + 1), middle = window.reduce((a, b) => a + b, 0) / period;
    const variance = window.reduce((sum, value) => sum + (value - middle) ** 2, 0) / period;
    const deviation = Math.sqrt(variance) * multiplier;
    return { middle, upper: middle + deviation, lower: middle - deviation };
  });
}
function rsiSeries(values, period = 14) {
  const out = Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    gain += Math.max(0, change);
    loss += Math.max(0, -change);
  }
  gain /= period;
  loss /= period;
  const calc = () => loss === 0 ? gain === 0 ? 50 : 100 : 100 - 100 / (1 + gain / loss);
  out[period] = calc();
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(0, change)) / period;
    loss = (loss * (period - 1) + Math.max(0, -change)) / period;
    out[i] = calc();
  }
  return out;
}
function atrSeries(bars, period = 14) {
  const out = Array(bars.length).fill(null), ranges = [];
  let average = null;
  for (let i = 0; i < bars.length; i++) {
    const previous = bars[i - 1]?.close;
    const range = Math.max(bars[i].high - bars[i].low, previous === void 0 ? 0 : Math.abs(bars[i].high - previous), previous === void 0 ? 0 : Math.abs(bars[i].low - previous));
    ranges.push(range);
    if (i === period - 1) average = ranges.reduce((a, b) => a + b, 0) / period;
    else if (i >= period && average !== null) average = (average * (period - 1) + range) / period;
    if (average !== null) out[i] = average;
  }
  return out;
}
function calculateTechnicalIndicators(input, options = { strictContinuity: true }) {
  const warnings = [];
  const completed = input.filter((b) => b.closed !== false);
  if (completed.some((b) => !valid2(b))) return { status: "invalid", points: [], latest: null, trend: "unknown", volumeState: "unknown", warnings: ["\u5B58\u5728\u65E0\u6548\u5DF2\u5B8C\u6210K\u7EBF\uFF0C\u6280\u672F\u6307\u6807\u672A\u8BA1\u7B97\u3002"] };
  const bars = completed.slice().sort((a, b) => a.time - b.time);
  if (new Set(bars.map((b) => b.time)).size !== bars.length) return { status: "invalid", points: [], latest: null, trend: "unknown", volumeState: "unknown", warnings: ["K\u7EBF\u65F6\u95F4\u6233\u91CD\u590D\uFF0C\u6280\u672F\u6307\u6807\u672A\u8BA1\u7B97\u3002"] };
  if (bars.length < 55) return { status: "insufficient", points: [], latest: null, trend: "unknown", volumeState: "unknown", warnings: ["\u81F3\u5C11\u9700\u898155\u6839\u5DF2\u5B8C\u6210K\u7EBF\u624D\u80FD\u540C\u65F6\u8BA1\u7B97EMA55\u3002"] };
  const steps = bars.slice(1).map((b, i) => b.time - bars[i].time);
  const sorted = [...steps].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
  if (!(median > 0) || options.strictContinuity !== false && steps.some((step) => step !== median)) return { status: "invalid", points: [], latest: null, trend: "unknown", volumeState: "unknown", warnings: ["K\u7EBF\u5B58\u5728\u65F6\u95F4\u7F3A\u53E3\uFF0C\u907F\u514D\u8DE8\u7F3A\u53E3\u8BA1\u7B97\u6307\u6807\u3002"] };
  const closes = bars.map((b) => b.close), ema9 = emaSeries(closes, 9), ema21 = emaSeries(closes, 21), ema55 = emaSeries(closes, 55);
  const bb = bollinger(closes), rsi = rsiSeries(closes), atr2 = atrSeries(bars);
  const points = bars.map((bar, i) => {
    const baseline = bars.slice(Math.max(0, i - 20), i);
    const average = baseline.length === 20 ? baseline.reduce((sum, b) => sum + b.volume, 0) / 20 : null;
    return { time: bar.time, ema9: ema9[i], ema21: ema21[i], ema55: ema55[i], bollinger: bb[i], rsi14: rsi[i], atr14: atr2[i], relativeVolume: average && average > 0 ? bar.volume / average : null };
  });
  const latest = points.at(-1);
  const trend = latest.ema9 !== null && latest.ema21 !== null && latest.ema55 !== null ? latest.ema9 > latest.ema21 && latest.ema21 > latest.ema55 ? "bullish" : latest.ema9 < latest.ema21 && latest.ema21 < latest.ema55 ? "bearish" : "mixed" : "unknown";
  const volumeState = latest.relativeVolume === null ? "unknown" : latest.relativeVolume >= 1.5 ? "expanded" : latest.relativeVolume <= 0.7 ? "contracted" : "normal";
  if (latest.relativeVolume === null) warnings.push("\u6210\u4EA4\u91CF\u57FA\u51C6\u4E0D\u8DB3\u6216\u4E3A\u96F6\uFF0C\u672A\u5224\u65AD\u91CF\u80FD\u3002");
  return { status: "ready", points, latest, trend, volumeState, warnings };
}

// lib/short-term-candidate-scan.ts
var valid3 = (bar) => Number.isFinite(bar.time) && Number.isFinite(bar.open) && Number.isFinite(bar.high) && Number.isFinite(bar.low) && Number.isFinite(bar.close) && Number.isFinite(bar.volume) && bar.open > 0 && bar.close > 0 && bar.high >= Math.max(bar.open, bar.close, bar.low) && bar.low <= Math.min(bar.open, bar.close) && bar.volume >= 0;
var mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
var ema = (values, period) => {
  if (values.length < period) return null;
  const alpha = 2 / (period + 1);
  let value = mean(values.slice(0, period));
  for (const next of values.slice(period)) value = next * alpha + value * (1 - alpha);
  return value;
};
function closedBars(input) {
  const seen = /* @__PURE__ */ new Map();
  for (const bar of input) if (bar.closed === true && valid3(bar)) seen.set(bar.time, bar);
  return [...seen.values()].sort((a, b) => a.time - b.time);
}
function direction(input) {
  const bars = closedBars(input);
  if (bars.length < 20) return "unknown";
  const closes = bars.map((b) => b.close), fast = ema(closes, 8), slow = ema(closes, 20);
  if (fast === null || slow === null) return "unknown";
  const last = closes.at(-1);
  if (fast > slow && last > fast) return "up";
  if (fast < slow && last < fast) return "down";
  return "flat";
}
function atr(bars) {
  const recent = bars.slice(-14);
  if (recent.length < 14) return null;
  return mean(recent.map((bar, i) => {
    const previous = bars[bars.length - recent.length + i - 1];
    return Math.max(bar.high - bar.low, previous ? Math.abs(bar.high - previous.close) : 0, previous ? Math.abs(bar.low - previous.close) : 0);
  }));
}
function scanShortTermCandidates(input) {
  if (input.candles.some((bar) => bar.closed === true && !valid3(bar))) return [];
  const closedTimes = input.candles.filter((bar) => bar.closed === true).map((bar) => bar.time);
  if (new Set(closedTimes).size !== closedTimes.length) return [];
  const bars = closedBars(input.candles);
  if (bars.length < 30) return [];
  const marketRegime = input.marketRegime ?? evaluateMarketRegime(bars);
  const recentWindow = bars.slice(-30);
  const gaps = recentWindow.slice(1).map((bar, index) => bar.time - recentWindow[index].time);
  const expectedStep = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (!Number.isFinite(expectedStep) || expectedStep <= 0 || gaps.some((step) => step !== expectedStep)) return [];
  const last = bars.at(-1), prior = bars.at(-2);
  const recent = bars.slice(-5), baseline = bars.slice(-25, -5);
  const relVol = mean(recent.map((b) => b.volume)) / (mean(baseline.map((b) => b.volume)) || Infinity);
  const atrValue = atr(bars);
  if (!atrValue || !Number.isFinite(relVol)) return [];
  const higherDirections = input.higher.map((feed) => ({ interval: feed.interval, direction: direction(feed.candles) }));
  const known = higherDirections.filter((x) => x.direction !== "unknown" && x.direction !== "flat");
  const longAligned = known.length > 0 && known.every((x) => x.direction === "up");
  const shortAligned = known.length > 0 && known.every((x) => x.direction === "down");
  const energy = input.energy?.status === "ready" ? input.energy : void 0;
  const localLevels = detectSupportResistance(bars);
  const higherLevels = input.higher.map((feed) => ({ interval: feed.interval, levels: detectSupportResistance(feed.candles) }));
  const supportLevels = [
    ...localLevels?.support ? [{ zone: localLevels.support, interval: input.interval }] : [],
    ...higherLevels.flatMap((item) => item.levels?.support ? [{ zone: item.levels.support, interval: item.interval }] : [])
  ].filter((item) => item.zone.high < last.close).sort((a, b) => last.close - a.zone.high - (last.close - b.zone.high));
  const resistanceLevels = [
    ...localLevels?.resistance ? [{ zone: localLevels.resistance, interval: input.interval }] : [],
    ...higherLevels.flatMap((item) => item.levels?.resistance ? [{ zone: item.levels.resistance, interval: item.interval }] : [])
  ].filter((item) => item.zone.low > last.close).sort((a, b) => a.zone.low - last.close - (b.zone.low - last.close));
  const levels = { support: supportLevels[0]?.zone ?? null, resistance: resistanceLevels[0]?.zone ?? null };
  const supportTimeframe = supportLevels[0]?.interval ?? null;
  const resistanceTimeframe = resistanceLevels[0]?.interval ?? null;
  const technical = calculateTechnicalIndicators(bars);
  const flowLong = energy?.takerImbalance != null && energy.takerImbalance > 0.05;
  const flowShort = energy?.takerImbalance != null && energy.takerImbalance < -0.05;
  const flowKnown = energy?.takerImbalance != null;
  const candidates = [];
  const add = (family, side, structure, reasons) => {
    const aligned = side === "long" ? longAligned : shortAligned;
    const opposing = known.some((x) => x.direction === (side === "long" ? "down" : "up"));
    const flow = side === "long" ? flowLong : flowShort;
    const components = [{ value: structure, weight: 35 }, { value: relVol >= 1.5 ? 1 : relVol >= 1 ? 0.6 : 0.25, weight: 20 }];
    const indicator = technical.latest;
    let technicalScore = null;
    if (technical.status === "ready" && indicator && indicator.ema9 !== null && indicator.ema21 !== null && indicator.ema55 !== null && indicator.rsi14 !== null && indicator.bollinger) {
      const trendAligned = side === "long" ? technical.trend === "bullish" : technical.trend === "bearish";
      const trendOpposed = side === "long" ? technical.trend === "bearish" : technical.trend === "bullish";
      const emaScore = trendAligned ? 1 : trendOpposed ? 0 : 0.5;
      const rsi = indicator.rsi14;
      const rsiScore = side === "long" ? rsi >= 50 && rsi <= 70 ? 1 : rsi > 70 ? 0.4 : 0.25 : rsi <= 50 && rsi >= 30 ? 1 : rsi < 30 ? 0.4 : 0.25;
      const bb = indicator.bollinger;
      const bbScore = side === "long" ? last.close >= bb.middle && last.close <= bb.upper ? 1 : last.close > bb.upper ? 0.4 : 0.25 : last.close <= bb.middle && last.close >= bb.lower ? 1 : last.close < bb.lower ? 0.4 : 0.25;
      technicalScore = emaScore * 0.45 + rsiScore * 0.35 + bbScore * 0.2;
      components.push({ value: technicalScore, weight: 15 });
    }
    if (known.length) components.push({ value: aligned ? 1 : opposing ? 0 : 0.5, weight: energy?.oiAligned ? 15 : 25 });
    if (flowKnown) components.push({ value: flow ? 1 : 0, weight: 20 });
    if (energy?.oiAligned && energy.oiChangePct !== null) components.push({ value: energy.oiChangePct > 0.2 ? 0.8 : 0.5, weight: 10 });
    const swing = bars.slice(-7, -1);
    const priorAtr = atr(bars.slice(0, -1));
    const lastRange = Math.max(last.high - last.low, Math.abs(last.high - prior.close), Math.abs(last.low - prior.close));
    const rangeSpike = priorAtr !== null && lastRange > priorAtr * 3;
    const energyOpposes = Boolean(energy && (side === "long" ? energy.direction === "down" : energy.direction === "up"));
    const energyMoveLimit = input.interval === "5m" ? 8 : 12;
    const energyMoveSpike = energy?.priceChangePct !== null && energy?.priceChangePct !== void 0 && Math.abs(energy.priceChangePct) > energyMoveLimit;
    const invalidationPrice = side === "long" ? Math.min(...swing.map((b) => b.low)) : Math.max(...swing.map((b) => b.high));
    const triggerPrice = last.close;
    const risk = Math.abs(triggerPrice - invalidationPrice);
    if (!risk || !Number.isFinite(risk)) return;
    const rawTarget = side === "long" ? triggerPrice + Math.max(risk * 2, atrValue) : triggerPrice - Math.max(risk * 2, atrValue);
    const opposingZone = side === "long" ? levels?.resistance : levels?.support;
    const zoneRoom = opposingZone ? side === "long" ? opposingZone.low - triggerPrice : triggerPrice - opposingZone.high : null;
    const roomToOpposingZoneR = zoneRoom === null ? null : zoneRoom / risk;
    const targetPrice = opposingZone && zoneRoom !== null && zoneRoom > 0 ? side === "long" ? Math.min(rawTarget, opposingZone.low) : Math.max(rawTarget, opposingZone.high) : rawTarget;
    const riskReward = Math.abs(targetPrice - triggerPrice) / risk;
    const zoneRoomAdequate = roomToOpposingZoneR === null || roomToOpposingZoneR >= 2;
    if (opposingZone) components.push({ value: zoneRoomAdequate ? 1 : 0.25, weight: 15 });
    const weightedEvidence = components.reduce((s, x) => s + x.value * x.weight, 0);
    const coveragePct = components.reduce((s, x) => s + x.weight, 0);
    const score = coveragePct > 0 ? Math.round(weightedEvidence / coveragePct * 100) : 0;
    const warnings = [];
    const regimeConfirmed = marketRegime.status === 'ready' && marketRegime.state === 'trend' && marketRegime.direction === side;
    if (marketRegime.status !== 'ready') warnings.push('市场环境样本不足，无法确认趋势状态；禁止升级为有效交易候选。');
    else if (marketRegime.state === 'volatile') warnings.push('市场处于极端波动环境；按本金保护规则暂停新交易。');
    else if (marketRegime.state === 'range') warnings.push('市场处于震荡环境；趋势策略不交易，等待区间有效突破。');
    else if (marketRegime.state === 'transition') warnings.push('市场处于趋势转换环境；方向优势不足，暂不交易。');
    else if (marketRegime.direction !== side) warnings.push(`市场主趋势方向为${marketRegime.direction === 'long' ? '多头' : '空头'}，与候选方向相反；候选已过滤。`);
    if (!known.length) warnings.push("\u7F3A\u5C11\u53EF\u7528\u9AD8\u5468\u671F\u65B9\u5411\u6570\u636E\uFF1B\u8BC4\u5206\u8986\u76D6\u5EA6\u4E0B\u964D\u3002");
    const uncertainHigher = higherDirections.filter((item) => item.direction === "unknown" || item.direction === "flat");
    if (uncertainHigher.length) warnings.push(`\u9AD8\u5468\u671F${uncertainHigher.map((item) => item.interval).join("/")}\u65B9\u5411\u5C1A\u672A\u660E\u786E\uFF1B\u4E0D\u4F5C\u4E3A\u6709\u6548\u65B9\u5411\u786E\u8BA4\u3002`);
    if (technicalScore === null) warnings.push("EMA9/21/55\u3001RSI14\u6216\u5E03\u6797\u5E26\u6570\u636E\u4E0D\u8DB3\uFF1B\u6280\u672F\u6307\u6807\u672A\u53C2\u4E0E\u8BC4\u5206\u3002");
    else warnings.push(`\u6280\u672F\u6307\u6807\u8BC4\u5206\u5DF2\u7EB3\u5165\uFF1AEMA\u8D8B\u52BF${technical.trend === "bullish" ? "\u504F\u591A" : technical.trend === "bearish" ? "\u504F\u7A7A" : "\u6DF7\u5408"}\uFF0CRSI14 ${indicator.rsi14.toFixed(1)}\uFF0C\u5E03\u6797\u5E26\u4F4D\u7F6E\u5DF2\u8BC4\u4F30\u3002`);
    if (!opposingZone) warnings.push(side === "long" ? "\u672A\u8BC6\u522B\u5230\u5F53\u524D\u53CA\u9AD8\u5468\u671F\u4E0A\u65B9\u591A\u6B21\u786E\u8BA4\u7684\u538B\u529B\u533A\u57DF\uFF1B\u4EC5\u4FDD\u7559\u89C2\u5BDF\u5019\u9009\uFF0C\u4E0D\u5141\u8BB8\u5347\u7EA7\u4E3A\u5165\u573A\u3002" : "\u672A\u8BC6\u522B\u5230\u5F53\u524D\u53CA\u9AD8\u5468\u671F\u4E0B\u65B9\u591A\u6B21\u786E\u8BA4\u7684\u652F\u6491\u533A\u57DF\uFF1B\u4EC5\u4FDD\u7559\u89C2\u5BDF\u5019\u9009\uFF0C\u4E0D\u5141\u8BB8\u5347\u7EA7\u4E3A\u5165\u573A\u3002");
    if (!levels.support && !levels.resistance) warnings.push("\u5F53\u524D\u53CA\u9AD8\u5468\u671F\u652F\u6491\u538B\u529B\u6837\u672C\u4E0D\u8DB3\uFF1B\u4EC5\u4FDD\u7559\u89C2\u5BDF\u5019\u9009\uFF0C\u4E0D\u5141\u8BB8\u5347\u7EA7\u4E3A\u5165\u573A\u3002");
    else if (!zoneRoomAdequate) warnings.push(`\u524D\u65B9${side === "long" ? "\u538B\u529B" : "\u652F\u6491"}\u533A\u57DF\u8DDD\u79BB\u4EC5${roomToOpposingZoneR.toFixed(2)}R\uFF0C\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u5019\u9009\u5DF2\u8FC7\u6EE4\u3002`);
    if (energyOpposes) warnings.push("5/15\u5206\u949F\u7EFC\u5408\u80FD\u91CF\u65B9\u5411\u4E0E\u5019\u9009\u65B9\u5411\u76F8\u53CD\uFF1B\u5019\u9009\u5DF2\u8FC7\u6EE4\u3002");
    if (energy && energy.direction === "mixed") warnings.push("\u77ED\u5468\u671F\u80FD\u91CF\u65B9\u5411\u6DF7\u5408\uFF0C\u8D8B\u52BF\u786E\u8BA4\u4E0D\u8DB3\u3002");
    if (energyMoveSpike) warnings.push(`\u77ED\u5468\u671F5\u6839K\u7EBF\u4EF7\u683C\u53D8\u5316\u8D85\u8FC7${energyMoveLimit}%\uFF1B\u7591\u4F3C\u5F02\u5E38\u6CE2\u52A8\uFF0C\u5019\u9009\u5DF2\u8FC7\u6EE4\u3002`);
    if (rangeSpike) warnings.push("\u6700\u65B0\u5355\u6839K\u7EBF\u771F\u5B9E\u6CE2\u5E45\u8D85\u8FC7\u6B64\u524DATR\u76843\u500D\uFF1B\u7591\u4F3C\u5F02\u5E38\u6CE2\u52A8\uFF0C\u5019\u9009\u5DF2\u8FC7\u6EE4\u3002");
    if (!energy) warnings.push("\u5408\u7EA6\u80FD\u91CF\u6570\u636E\u4E0D\u53EF\u7528\uFF1B\u5F53\u524D\u5019\u9009\u4EC5\u4F7F\u7528\u73B0\u8D27K\u7EBF\u548C\u9AD8\u5468\u671F\u7ED3\u6784\u3002");
    if (!flowKnown) warnings.push("\u7F3A\u5C11\u4E3B\u52A8\u4E70\u5356\u6D41\uFF1B\u672A\u4EE5K\u7EBF\u989C\u8272\u4EE3\u66FF\u3002");
    if (energy && !energy.oiAligned) warnings.push("OI\u6570\u636E\u7F3A\u5931\u6216\u65F6\u95F4\u672A\u5BF9\u9F50\uFF1B\u672A\u53C2\u4E0E\u8BC4\u5206\u3002");
    if (input.fundingRate === void 0 || input.fundingRate === null) warnings.push("\u8D44\u91D1\u8D39\u7387\u6682\u4E0D\u53EF\u7528\uFF1B\u672A\u4F5C\u4E3A\u8FC7\u6EE4\u6761\u4EF6\u3002");
    if (opposing) warnings.push("\u81F3\u5C11\u4E00\u4E2A\u9AD8\u5468\u671F\u65B9\u5411\u4E0E\u5019\u9009\u65B9\u5411\u51B2\u7A81\u3002");
    if (relVol < 1) warnings.push("\u6210\u4EA4\u91CF\u4F4E\u4E8E\u8FD1\u671F\u57FA\u51C6\u3002");
    if (input.fundingRate !== void 0 && input.fundingRate !== null && side === "long" && input.fundingRate >= 5e-4) warnings.push("\u6C38\u7EED\u8D44\u91D1\u8D39\u7387\u504F\u6B63\uFF0C\u6CE8\u610F\u591A\u5934\u62E5\u6324\u53CA\u6301\u4ED3\u6210\u672C\u3002");
    if (input.fundingRate !== void 0 && input.fundingRate !== null && side === "short" && input.fundingRate <= -5e-4) warnings.push("\u6C38\u7EED\u8D44\u91D1\u8D39\u7387\u504F\u8D1F\uFF0C\u6CE8\u610F\u7A7A\u5934\u62E5\u6324\u53CA\u6301\u4ED3\u6210\u672C\u3002");
    const minRR = Math.max(2, input.minRiskReward ?? 2);
    const sideDirection = side === "long" ? "up" : "down";
    const higherConfirmed = higherDirections.length >= 2 && higherDirections.every((item) => item.direction === sideDirection);
    const energyConfirmed = Boolean(energy && energy.direction === sideDirection && flowKnown && flow && energy.oiAligned && energy.oiChangePct !== null);
    const technicalConfirmed = Boolean(technical.status === "ready" && technical.trend === (side === "long" ? "bullish" : "bearish") && indicator?.rsi14 !== null && indicator?.rsi14 !== void 0 && (side === "long" ? indicator.rsi14 >= 50 && indicator.rsi14 <= 70 : indicator.rsi14 >= 30 && indicator.rsi14 <= 50));
    const levelConfirmed = Boolean(opposingZone && roomToOpposingZoneR !== null && roomToOpposingZoneR >= 2);
    const riskConfirmed = riskReward + 1e-9 >= minRR;
    const evidenceConfirmed = score >= 75 && coveragePct >= 80;
    // Candidate readiness is based on closed-candle strategy gates, never the legacy forecast journal.
    const entryStatus = regimeConfirmed && higherConfirmed && energyConfirmed && technicalConfirmed && levelConfirmed && riskConfirmed && evidenceConfirmed && !opposing && !energyOpposes && !energyMoveSpike && !rangeSpike ? "ready" : known.length ? "waiting" : "observe";
    if (!higherConfirmed) warnings.push("\u81F3\u5C11\u9700\u8981\u4E24\u4E2A\u5DF2\u786E\u8BA4\u4E14\u540C\u5411\u7684\u9AD8\u5468\u671F\u65B9\u5411\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    if (!energyConfirmed) warnings.push("\u5408\u7EA6\u80FD\u91CF\u3001\u4E3B\u52A8\u4E70\u5356\u6D41\u53CA\u65F6\u95F4\u5BF9\u9F50\u7684OI\u5C1A\u672A\u5168\u90E8\u786E\u8BA4\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    if (!technicalConfirmed) warnings.push("EMA\u8D8B\u52BF\u4E0ERSI\u5C1A\u672A\u540C\u65F6\u786E\u8BA4\u5019\u9009\u65B9\u5411\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    if (!levelConfirmed) warnings.push("\u524D\u65B9\u5173\u952E\u652F\u6491/\u538B\u529B\u53CA\u81F3\u5C112R\u7A7A\u95F4\u5C1A\u672A\u786E\u8BA4\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    if (!riskConfirmed) warnings.push("\u7ED3\u6784\u98CE\u9669\u56DE\u62A5\u672A\u8FBE\u5230\u6700\u4F4E\u8981\u6C42\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    if (!evidenceConfirmed) warnings.push("\u8BC1\u636E\u8BC4\u5206\u6216\u8986\u76D6\u5EA6\u4E0D\u8DB3\uFF1B\u5F53\u524D\u4E0D\u53EF\u6807\u8BB0\u4E3A\u53EF\u4EE5\u5165\u573A\u3002");
    candidates.push({
      id: [input.symbol, input.interval, family, last.time, side].join(":"),
      symbol: input.symbol,
      interval: input.interval,
      family,
      side,
      score,
      coveragePct,
      triggerPrice,
      invalidationPrice,
      targetPrice,
      riskReward,
      entryStatus,
      marketRegime,
      nearestSupport: levels.support ? { low: levels.support.low, high: levels.support.high, touches: levels.support.touches, distancePct: (triggerPrice - levels.support.high) / triggerPrice * 100, timeframe: supportTimeframe ?? input.interval } : null,
      nearestResistance: levels.resistance ? { low: levels.resistance.low, high: levels.resistance.high, touches: levels.resistance.touches, distancePct: (levels.resistance.low - triggerPrice) / triggerPrice * 100, timeframe: resistanceTimeframe ?? input.interval } : null,
      roomToOpposingZoneR,
      ...energy ? { takerImbalance: energy.takerImbalance, oiChangePct: energy.oiChangePct } : {},
      ...input.fundingRate !== void 0 ? { fundingRate: input.fundingRate } : {},
      ...input.derivativeVenue ? { derivativeVenue: input.derivativeVenue } : {},
      asOf: last.time,
      reasons,
      warnings,
      status: !regimeConfirmed || opposing || energyOpposes || energyMoveSpike || rangeSpike || !zoneRoomAdequate || riskReward + 1e-9 < minRR ? "filtered" : "watch"
    });
  };
  const closes = bars.map((b) => b.close), fast = ema(closes, 8), slow = ema(closes, 20);
  if (fast !== null && slow !== null && relVol >= 1.2) {
    if (last.close > prior.close && last.close > fast && fast > slow && (!flowKnown || flowLong)) add("momentum-burst", "long", 1, ["\u6536\u76D8\u4EF7\u4F4D\u4E8EEMA8\u4E0A\u65B9\u4E14EMA8\u9AD8\u4E8EEMA20\u3002", "\u6700\u8FD15\u6839\u6210\u4EA4\u91CF\u8F8320\u6839\u57FA\u51C6\u653E\u5927\u3002"]);
    if (last.close < prior.close && last.close < fast && fast < slow && (!flowKnown || flowShort)) add("momentum-burst", "short", 1, ["\u6536\u76D8\u4EF7\u4F4D\u4E8EEMA8\u4E0B\u65B9\u4E14EMA8\u4F4E\u4E8EEMA20\u3002", "\u6700\u8FD15\u6839\u6210\u4EA4\u91CF\u8F8320\u6839\u57FA\u51C6\u653E\u5927\u3002"]);
  }
  const pullback = bars.slice(-4, -1);
  if (fast !== null && slow !== null) {
    if (fast > slow && pullback.some((b) => b.low <= fast * 1.003) && last.close > fast && last.close > last.open) add("trend-pullback", "long", 0.9, ["\u9AD8\u4F4E\u70B9\u56DE\u8E29EMA8\u9644\u8FD1\u540E\uFF0C\u6700\u65B0\u5DF2\u6536\u76D8K\u7EBF\u91CD\u65B0\u7AD9\u56DEEMA8\u3002"]);
    if (fast < slow && pullback.some((b) => b.high >= fast * 0.997) && last.close < fast && last.close < last.open) add("trend-pullback", "short", 0.9, ["\u53CD\u5F39\u89E6\u53CAEMA8\u9644\u8FD1\u540E\uFF0C\u6700\u65B0\u5DF2\u6536\u76D8K\u7EBF\u91CD\u65B0\u8DCC\u56DEEMA8\u4E0B\u65B9\u3002"]);
  }
  const range = bars.slice(-21, -1), rangeHigh = Math.max(...range.map((b) => b.high)), rangeLow = Math.min(...range.map((b) => b.low));
  if (prior.close > rangeHigh && last.low <= rangeHigh * 1.003 && last.close > rangeHigh && last.close > last.open && relVol >= 1) add("breakout-retest", "long", 1, ["\u524D\u4E00\u6839\u5DF2\u6536\u76D8K\u7EBF\u7A81\u7834\u8FD120\u6839\u533A\u95F4\u9AD8\u70B9\u3002", "\u6700\u65B0\u5DF2\u6536\u76D8K\u7EBF\u56DE\u8E29\u8FB9\u754C\u5E76\u6536\u5728\u8FB9\u754C\u4E0A\u65B9\u3002"]);
  if (prior.close < rangeLow && last.high >= rangeLow * 0.997 && last.close < rangeLow && last.close < last.open && relVol >= 1) add("breakout-retest", "short", 1, ["\u524D\u4E00\u6839\u5DF2\u6536\u76D8K\u7EBF\u8DCC\u7834\u8FD120\u6839\u533A\u95F4\u4F4E\u70B9\u3002", "\u6700\u65B0\u5DF2\u6536\u76D8K\u7EBF\u53CD\u62BD\u8FB9\u754C\u5931\u8D25\u5E76\u6536\u5728\u8FB9\u754C\u4E0B\u65B9\u3002"]);
  return candidates.sort((a, b) => b.score - a.score || b.riskReward - a.riskReward);
}
function rankShortTermCandidates(candidates, nowMs = Date.now()) {
  return candidates.map((candidate) => {
    const ageSeconds = Math.max(0, nowMs / 1e3 - candidate.asOf);
    const intervalSeconds = candidate.interval === "5m" ? 300 : 900;
    const freshness = ageSeconds <= intervalSeconds * 2 ? "fresh" : "stale";
    const freshnessScore = freshness === "fresh" ? 20 : 0;
    const priorityScore = Math.round(candidate.score * 0.55 + candidate.coveragePct * 0.25 + freshnessScore);
    return { ...candidate, entryStatus: candidate.entryStatus === "ready" && freshness === "stale" ? "waiting" : candidate.entryStatus, freshness, ageSeconds, priorityScore };
  }).sort((a, b) => Number(b.freshness === "fresh") - Number(a.freshness === "fresh") || Number(b.status === "watch") - Number(a.status === "watch") || b.priorityScore - a.priorityScore || b.riskReward - a.riskReward || a.symbol.localeCompare(b.symbol));
}
export {
  rankShortTermCandidates,
  scanShortTermCandidates
};
