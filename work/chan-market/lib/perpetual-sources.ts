export type PerpetualProvider = 'binance' | 'okx';

export interface PerpetualSnapshot {
  provider: PerpetualProvider;
  symbol: string;
  instrumentId: string;
  base: string;
  quote: 'USDT';
  lastPrice: number | null;
  markPrice: number;
  indexPrice: number | null;
  fundingRate: number;
  nextFundingTime: number | null;
  openInterest: number;
  openInterestBase: number | null;
  openInterestValue: number | null;
  asOf: string;
  warnings: string[];
}

export class PerpetualDataError extends Error {
  status: number;
  upstreamStatus?: number;
  constructor(message: string, status = 502, upstreamStatus?: number) {
    super(message);
    this.name = 'PerpetualDataError';
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const positive = (value: unknown): number | null => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
};
const finite = (value: unknown): number | null => {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(number) ? number : null;
};
function identity(input: string) {
  const symbol = input.trim().toUpperCase().replace(/[\s/_-]/g, '');
  if (!/^[A-Z0-9]{5,20}$/.test(symbol) || !symbol.endsWith('USDT') || symbol.length <= 4) {
    throw new PerpetualDataError('目前只接受 USDT 本位永续合约，例如 BTCUSDT。', 400);
  }
  const base = symbol.slice(0, -4);
  if (!/^[A-Z0-9]{1,12}$/.test(base)) throw new PerpetualDataError('永续合约代码无效。', 400);
  return { symbol, base, quote: 'USDT' as const, okxId: `${base}-USDT-SWAP` };
}

async function request(fetcher: Fetcher, url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(6500), credentials: 'omit', headers: { Accept: 'application/json' } });
  } catch {
    throw new PerpetualDataError('合约行情源连接失败或超时。');
  }
  if (!response.ok) throw new PerpetualDataError(`合约行情源返回 HTTP ${response.status}。`, response.status === 404 ? 404 : 502, response.status);
  try { return await response.json(); }
  catch { throw new PerpetualDataError('合约行情源返回了无效数据。'); }
}

function okxData(payload: unknown, label: string): JsonRecord {
  const root = record(payload);
  if (root.code !== '0' || !Array.isArray(root.data) || !root.data.length) {
    throw new PerpetualDataError(`OKX ${label} 数据暂不可用。`);
  }
  return record(root.data[0]);
}

/** Public, credential-free GETs only. This adapter never places or modifies orders. */
export async function getPerpetualSnapshot(
  provider: PerpetualProvider,
  rawSymbol: string,
  fetcher: Fetcher = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): Promise<PerpetualSnapshot> {
  if (provider !== 'binance' && provider !== 'okx') throw new PerpetualDataError('不支持的合约行情源。', 400);
  const pair = identity(rawSymbol);
  if (provider === 'binance') {
    const [premiumPayload, interestPayload] = await Promise.all([
      request(fetcher, `https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${pair.symbol}`),
      request(fetcher, `https://fapi.binance.com/fapi/v1/openInterest?symbol=${pair.symbol}`),
    ]);
    const premium = record(premiumPayload), interest = record(interestPayload);
    if (premium.symbol !== pair.symbol || interest.symbol !== pair.symbol) {
      throw new PerpetualDataError('Binance 返回的合约代码与请求不一致。');
    }
    const markPrice = positive(premium.markPrice), indexPrice = positive(premium.indexPrice);
    const fundingRate = finite(premium.lastFundingRate);
    const openInterest = positive(interest.openInterest);
    if (!markPrice || fundingRate === null || !openInterest) throw new PerpetualDataError('Binance 合约指标字段不完整。');
    const lastPrice = positive(premium.lastPrice);
    return {
      provider, symbol: pair.symbol, instrumentId: pair.symbol, base: pair.base, quote: pair.quote,
      lastPrice, markPrice, indexPrice, fundingRate,
      nextFundingTime: positive(premium.nextFundingTime), openInterest,
      openInterestBase: openInterest, openInterestValue: openInterest * markPrice,
      asOf: new Date(now()).toISOString(), warnings: ['公开合约数据为独立快照；资金费率为当前周期费率，不代表未来收益。'],
    };
  }

  const [fundingPayload, markPayload, indexPayload, interestPayload, tickerPayload] = await Promise.all([
    request(fetcher, `https://www.okx.com/api/v5/public/funding-rate?instId=${pair.okxId}`),
    request(fetcher, `https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=${pair.okxId}`),
    request(fetcher, `https://www.okx.com/api/v5/market/index-tickers?instId=${pair.base}-USDT`),
    request(fetcher, `https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${pair.okxId}`),
    request(fetcher, `https://www.okx.com/api/v5/market/ticker?instId=${pair.okxId}`),
  ]);
  const funding = okxData(fundingPayload, '资金费率');
  const mark = okxData(markPayload, '标记价格');
  const index = okxData(indexPayload, '指数价格');
  const interest = okxData(interestPayload, '持仓量');
  const ticker = okxData(tickerPayload, '最新成交价');
  if ([funding.instId, mark.instId, interest.instId, ticker.instId].some(value => value !== pair.okxId)
    || index.instId !== `${pair.base}-USDT`) {
    throw new PerpetualDataError('OKX 返回的合约或指数代码与请求不一致。');
  }
  const markPrice = positive(mark.markPx), indexPrice = positive(index.idxPx);
  const fundingRate = finite(funding.fundingRate), openInterest = positive(interest.oi);
  if (!markPrice || fundingRate === null || !openInterest) throw new PerpetualDataError('OKX 合约指标字段不完整。');
  const openInterestBase = positive(interest.oiCcy);
  return {
    provider, symbol: pair.symbol, instrumentId: pair.okxId, base: pair.base, quote: pair.quote,
    lastPrice: positive(ticker.last), markPrice, indexPrice, fundingRate,
    nextFundingTime: positive(funding.nextFundingTime), openInterest, openInterestBase,
    // OKX contract count is not a base-coin quantity. Only calculate notional
    // when the venue supplies its converted coin-denominated open interest.
    openInterestValue: openInterestBase === null ? null : openInterestBase * markPrice,
    asOf: new Date(now()).toISOString(),
    warnings: ['公开合约数据为独立快照；OI 名义价值仅在交易所提供币本位换算值时显示。', '资金费率为当前周期费率，不代表未来收益。'],
  };
}
