export const DEFAULT_PAPER_RISK_SETTINGS = Object.freeze({
  riskPerTradePct: 0.5,
  maxOpenRiskPct: 2,
  maxDailyLossPct: 2,
  maxDrawdownPct: 10,
  maxConcurrentPositions: 3,
  maxNotionalPct: 100,
  feeBps: 5,
  slippageBps: 5,
});

function positive(value) {
  return Number.isFinite(value) && value > 0;
}

function finiteNonNegative(value) {
  return Number.isFinite(value) && value >= 0;
}

function resolveSettings(overrides = {}) {
  const settings = { ...DEFAULT_PAPER_RISK_SETTINGS, ...overrides };
  for (const key of ['riskPerTradePct','maxOpenRiskPct','maxDailyLossPct','maxDrawdownPct','maxNotionalPct']) {
    if (!Number.isFinite(settings[key]) || settings[key] <= 0 || settings[key] > 100) {
      throw new TypeError(`模拟风控参数 ${key} 必须在 (0,100] 范围内。`);
    }
  }
  if (!Number.isSafeInteger(settings.maxConcurrentPositions) || settings.maxConcurrentPositions < 1 || settings.maxConcurrentPositions > 100) {
    throw new TypeError('模拟风控最大持仓数必须是 1 至 100 的整数。');
  }
  for (const key of ['feeBps','slippageBps']) {
    if (!finiteNonNegative(settings[key]) || settings[key] > 1000) {
      throw new TypeError(`模拟风控参数 ${key} 必须是 0 至 1000 的有限数值。`);
    }
  }
  return settings;
}

/**
 * Offline paper-position sizing only. This module has no exchange client,
 * order endpoint, credentials, or live-trading side effect.
 */
export function evaluatePaperRisk(input, overrides = {}) {
  if (!input || typeof input !== 'object') throw new TypeError('模拟风控输入必须是对象。');
  const {
    equity, peakEquity = equity, dailyStartEquity = equity,
    realizedPnlToday = 0, unrealizedPnlToday = 0, openRiskUsd = 0, openPositions = 0,
    side, entryPrice, stopPrice,
  } = input;
  if (!positive(equity) || !positive(peakEquity) || !positive(dailyStartEquity)) {
    throw new TypeError('模拟账户权益、峰值权益和当日初始权益必须为正数。');
  }
  if (!Number.isFinite(realizedPnlToday) || !Number.isFinite(unrealizedPnlToday) || !finiteNonNegative(openRiskUsd) ||
      !Number.isSafeInteger(openPositions) || openPositions < 0) {
    throw new TypeError('模拟账户当日盈亏、未平仓风险或持仓数无效。');
  }
  if (!['long','short'].includes(side) || !positive(entryPrice) || !positive(stopPrice)) {
    throw new TypeError('模拟仓位方向、入场价或止损价无效。');
  }
  if (side === 'long' ? stopPrice >= entryPrice : stopPrice <= entryPrice) {
    throw new TypeError('模拟仓位止损方向与多空方向不匹配。');
  }

  const settings = resolveSettings(overrides);
  const stopDistance = Math.abs(entryPrice - stopPrice);
  const roundTripCostPerUnit = entryPrice * (2 * settings.feeBps + 2 * settings.slippageBps) / 10_000;
  const riskPerUnit = stopDistance + roundTripCostPerUnit;
  const riskBudgetUsd = equity * settings.riskPerTradePct / 100;
  const maxNotionalUsd = equity * settings.maxNotionalPct / 100;
  const quantityByRisk = riskBudgetUsd / riskPerUnit;
  const quantityByNotional = maxNotionalUsd / entryPrice;
  const quantity = Math.floor(Math.min(quantityByRisk, quantityByNotional) * 1e8) / 1e8;
  const notionalUsd = quantity * entryPrice;
  const stopRiskUsd = quantity * stopDistance;
  const estimatedRoundTripCostsUsd = quantity * roundTripCostPerUnit;
  const totalRiskUsd = stopRiskUsd + estimatedRoundTripCostsUsd;
  const maxOpenRiskUsd = equity * settings.maxOpenRiskPct / 100;
  const projectedOpenRiskUsd = openRiskUsd + totalRiskUsd;
  const dailyLossPct = Math.max(0, -(realizedPnlToday + unrealizedPnlToday)) / dailyStartEquity * 100;
  const drawdownPct = Math.max(0, peakEquity - equity) / peakEquity * 100;

  const reasons = [];
  if (quantity <= 0 || !Number.isFinite(quantity)) reasons.push('模拟仓位数量低于最小精度，拒绝开仓。');
  if (openPositions >= settings.maxConcurrentPositions) reasons.push('已达到模拟账户最大并发持仓数。');
  if (projectedOpenRiskUsd > maxOpenRiskUsd + 1e-8) reasons.push('新增仓位将超过模拟账户总未平仓风险上限。');
  if (dailyLossPct >= settings.maxDailyLossPct) reasons.push('模拟账户已触及当日亏损上限。');
  if (drawdownPct >= settings.maxDrawdownPct) reasons.push('模拟账户已触及最大回撤上限。');

  return {
    allowed: reasons.length === 0,
    reasons,
    sizing: {
      side, entryPrice, stopPrice, quantity, notionalUsd,
      riskBudgetUsd, stopRiskUsd, estimatedRoundTripCostsUsd, totalRiskUsd,
      openRiskUsd, projectedOpenRiskUsd, maxOpenRiskUsd,
      dailyLossPct, drawdownPct,
      maxNotionalUsd,
      leverage: 1,
      executionMode: 'paper-only',
    },
    settings,
  };
}
