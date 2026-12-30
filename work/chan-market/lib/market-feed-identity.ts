/** Identify comparable OHLC prices across intervals of the same feed. */
export function provider(source: string): string {
  const value = source.replace(/\s*·\s*真实同源聚合\s*$/i, '').replace(/\s*·\s*(?:30分(?:钟)?|1小时)聚合4小时\s*$/i, '').trim().toLowerCase();
  if (/^yahoo finance/.test(value)) return 'yahoo-finance';
  if (/^腾讯证券/.test(value)) return 'tencent';
  if (/^东方财富/.test(value)) return 'eastmoney';
  if (/^新浪财经/.test(value)) return 'sina';
  return value;
}
export function adjustmentKind(value: string): string | null {
  if (/未独立核验|未知|unknown/i.test(value)) return null;
  if (value==='来源连续合约 OHLC；换月衔接口径未核验') return 'source-continuous-ohlc';
  if (value.startsWith('来源OHLC（未使用调整收盘价）')) return 'provider-unscaled-ohlc';
  if (/不复权|unadjusted|no adjustment/i.test(value)) return 'unadjusted';
  if (/后复权|backward adjusted/i.test(value)) return 'backward';
  if (/前复权|forward adjusted/i.test(value)) return 'forward';
  if (/按调整后收盘价等比例调整OHLC/i.test(value)) return 'adjusted-close-ratio';
  if (/来源原始OHLC|未请求复权/i.test(value)) return 'unadjusted';
  return null;
}
