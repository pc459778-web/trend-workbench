// lib/ai/risk-gate.ts
var blocked = (reason) => ({ status: "BLOCKED", direction: "NEUTRAL", entryReference: null, stopReference: null, targetReference: null, riskReward: null, stopDistanceAtr: null, reasons: [reason], disclaimer: "\u4EC5\u4E3A\u4FDD\u5B88\u7814\u7A76\u8FC7\u6EE4\uFF0C\u4E0D\u662F\u5165\u573A\u3001\u6B62\u635F\u6216\u6B62\u76C8\u6307\u4EE4\u3002" });
function evaluateRiskGate(direction, candles, minimumRiskReward = 2, maximumStopAtr = 2) {
  if (direction === "NEUTRAL") return { status: "NOT_APPLICABLE", direction, entryReference: null, stopReference: null, targetReference: null, riskReward: null, stopDistanceAtr: null, reasons: ["\u6A21\u578B\u672A\u5F62\u6210\u65B9\u5411\uFF0C\u4E0D\u8FDB\u884C\u65B9\u5411\u6027\u98CE\u9669\u8BC4\u4F30\u3002"], disclaimer: "\u4EC5\u4E3A\u4FDD\u5B88\u7814\u7A76\u8FC7\u6EE4\uFF0C\u4E0D\u662F\u5165\u573A\u3001\u6B62\u635F\u6216\u6B62\u76C8\u6307\u4EE4\u3002" };
  if (!Number.isFinite(minimumRiskReward) || !Number.isFinite(maximumStopAtr) || maximumStopAtr <= 0) return blocked("\u98CE\u63A7\u53C2\u6570\u65E0\u6548\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002");
  const effectiveMinimumRiskReward = Math.max(2, minimumRiskReward);
  if (!Array.isArray(candles) || candles.length < 35) return blocked("\u5DF2\u6536\u76D8K\u7EBF\u4E0D\u8DB335\u6839\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002");
  const valid = candles.every((c) => Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close) && c.low > 0 && c.high >= c.low && c.close >= c.low && c.close <= c.high);
  if (!valid) return blocked("K\u7EBF\u4EF7\u683C\u7ED3\u6784\u65E0\u6548\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002");
  const entry = candles.at(-1).close, prior = candles.slice(-21, -1), ranges = candles.slice(-15).map((c, i) => {
    const previous = candles[candles.length - 16 + i]?.close ?? c.close;
    return Math.max(c.high - c.low, Math.abs(c.high - previous), Math.abs(c.low - previous));
  });
  const atr = ranges.reduce((a, b) => a + b, 0) / ranges.length;
  if (!Number.isFinite(atr) || atr <= 0 || entry <= 0) return blocked("ATR\u6216\u53C2\u8003\u4EF7\u683C\u4E0D\u53EF\u7528\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002");
  const support = Math.min(...prior.map((c) => c.low)), resistance = Math.max(...prior.map((c) => c.high)), buffer = atr * 0.1;
  const stop = direction === "LONG" ? support - buffer : resistance + buffer;
  const target = direction === "LONG" ? resistance : support;
  const risk = direction === "LONG" ? entry - stop : stop - entry;
  const reward = direction === "LONG" ? target - entry : entry - target;
  if (risk <= 0 || reward <= 0) return blocked("\u6700\u8FD120\u6839\u5DF2\u6536\u76D8K\u7EBF\u672A\u63D0\u4F9B\u5408\u7406\u7684\u6B62\u635F\u4E0E\u76EE\u6807\u7A7A\u95F4\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002");
  const rr = reward / risk, stopAtr = risk / atr;
  const reasons = ["\u53C2\u8003\u98CE\u9669\u56DE\u62A5\u6BD4 " + rr.toFixed(2) + ":1\uFF08\u6700\u4F4E\u8981\u6C42 " + effectiveMinimumRiskReward + ":1\uFF09", "\u53C2\u8003\u6B62\u635F\u8DDD\u79BB " + stopAtr.toFixed(2) + " ATR\uFF08\u6700\u9AD8\u5141\u8BB8 " + maximumStopAtr + " ATR\uFF09", "\u53C2\u8003\u652F\u6491 " + support + "\uFF1B\u53C2\u8003\u538B\u529B " + resistance];
  if (rr + 1e-9 < effectiveMinimumRiskReward) return { ...blocked("\u53C2\u8003\u98CE\u9669\u56DE\u62A5\u6BD4\u4E0D\u8DB3\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002"), entryReference: entry, stopReference: stop, targetReference: target, riskReward: Number(rr.toFixed(3)), stopDistanceAtr: Number(stopAtr.toFixed(3)), reasons };
  if (stopAtr > maximumStopAtr) return { ...blocked("\u53C2\u8003\u6B62\u635F\u8DDD\u79BB\u8FC7\u5927\uFF0C\u72EC\u7ACB\u98CE\u63A7\u5426\u51B3\u65B9\u5411\u6027\u7ED3\u8BBA\u3002"), entryReference: entry, stopReference: stop, targetReference: target, riskReward: Number(rr.toFixed(3)), stopDistanceAtr: Number(stopAtr.toFixed(3)), reasons };
  return { status: "PASS", direction, entryReference: entry, stopReference: stop, targetReference: target, riskReward: Number(rr.toFixed(3)), stopDistanceAtr: Number(stopAtr.toFixed(3)), reasons, disclaimer: "\u901A\u8FC7\u57FA\u7840\u98CE\u9669\u8FC7\u6EE4\u4E0D\u4EE3\u8868\u4EA4\u6613\u4FE1\u53F7\uFF1B\u4ECD\u987B\u901A\u8FC7\u539F\u7B56\u7565\u3001\u884C\u60C5\u8D28\u91CF\u548C\u4EBA\u5DE5\u590D\u6838\u3002" };
}
export {
  evaluateRiskGate
};
