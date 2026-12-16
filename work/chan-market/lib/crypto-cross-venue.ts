const ALLOWED_VENUES = new Set(['binance', 'okx', 'bitget', 'bybit', 'kraken']);

export type CrossVenueClose = {
  venue: string;
  symbol: string;
  base: string;
  quote: string;
  candleTime: number;
  close: number;
};

export type CrossVenueCheck = {
  status: 'aligned' | 'divergent' | 'insufficient';
  venueCount: number;
  medianClose: number | null;
  maxDeviationPct: number | null;
  thresholdPct: number;
  reason: string;
};

/**
 * Compare the same explicitly closed candle across independent venues.
 * This helper deliberately does not fetch data: callers must supply verified,
 * same-pair, same-quote, same-candle observations from independent exchanges.
 */
export function checkCrossVenueClose(
  observations: CrossVenueClose[],
  thresholdPct = 0.5,
): CrossVenueCheck {
  const fail = (reason: string, venueCount = 0): CrossVenueCheck => ({
    status: 'insufficient', venueCount, medianClose: null,
    maxDeviationPct: null, thresholdPct, reason,
  });
  if (!Number.isFinite(thresholdPct) || thresholdPct <= 0 || thresholdPct > 5) {
    return fail('跨交易所偏差阈值无效');
  }
  if (!Array.isArray(observations)) return fail('跨交易所行情列表无效');
  const isValid = (item: CrossVenueClose) =>
    item !== null && typeof item === 'object'
    && typeof item.venue === 'string' && ALLOWED_VENUES.has(item.venue.toLowerCase())
    && typeof item.symbol === 'string' && item.symbol.length > 0
    && typeof item.base === 'string' && item.base.length > 0
    && typeof item.quote === 'string' && item.quote.length > 0
    && Number.isFinite(item.candleTime) && item.candleTime > 0
    && Number.isFinite(item.close) && item.close > 0;
  if (observations.some(item => !isValid(item))) return fail('跨交易所行情包含无效记录');
  const valid = observations;
  const venueNames = valid.map(item => item.venue.toLowerCase());
  if (new Set(venueNames).size !== venueNames.length) return fail('行情列表包含重复交易所，不能重复计数', new Set(venueNames).size);
  const unique = valid;
  if (unique.length < 3) return fail('独立有效行情源不足三个', unique.length);
  const first = unique[0];
  if (unique.some(item =>
    item.symbol !== first.symbol || item.base !== first.base
    || item.quote !== first.quote || item.candleTime !== first.candleTime,
  )) return fail('交易对身份、报价币或已收盘K线时间不一致', unique.length);
  const prices = unique.map(item => item.close).sort((a,b) => a-b);
  const middle = Math.floor(prices.length / 2);
  const medianClose = prices.length % 2
    ? prices[middle]
    : (prices[middle - 1] + prices[middle]) / 2;
  const maxDeviationPct = Math.max(...prices.map(price =>
    Math.abs(price - medianClose) / medianClose * 100,
  ));
  if (!Number.isFinite(maxDeviationPct)) return fail('跨交易所价格计算无效', unique.length);
  if (maxDeviationPct > thresholdPct) {
    return { status: 'divergent', venueCount: unique.length, medianClose,
      maxDeviationPct, thresholdPct, reason: '交易所收盘价偏差超过阈值，暂停提醒' };
  }
  return { status: 'aligned', venueCount: unique.length, medianClose,
    maxDeviationPct, thresholdPct, reason: '三个及以上独立交易所的同一根已收盘K线价格一致' };
}
