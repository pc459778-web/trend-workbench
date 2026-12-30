import { CryptoDataError, getCryptoCandles, getCryptoHistory } from './crypto-sources.ts';
import type { Instrument, Interval } from './market-types';

// Bybit's spot directory reports symbolType=xstocks. The feed verifies this
// again when opening a chart, so a reused or delisted ticker cannot switch products.
const equities = [
  ['NVDA', '英伟达 NVIDIA'],
  ['TSLA', '特斯拉 Tesla'],
  ['AAPL', '苹果 Apple'],
  ['GOOGL', '谷歌 Alphabet Google'],
  ['AMZN', '亚马逊 Amazon'],
  ['META', 'Meta Platforms 脸书'],
  ['COIN', 'Coinbase'],
  ['HOOD', 'Robinhood 罗宾汉'],
  ['CRCL', 'Circle'],
  ['MCD', '麦当劳 McDonald’s'],
  ['SPCX', 'SpaceX 太空探索技术公司'],
] as const;

const instruments: Instrument[] = equities.map(([ticker, company]) => {
  const symbol = ticker + 'XUSDT';
  return { id: 'crypto:' + symbol, market: 'crypto', symbol, exchange: 'Bybit', currency: 'USDT',
    name: company + ' · xStocks 现货' };
});

function searchKey(value: string) {
  return value.toUpperCase().replace(/[\s/'’.\-]/g, '');
}

export function searchStockTokens(query: string): Instrument[] {
  const key = searchKey(query);
  return instruments.filter(row => searchKey(row.symbol).includes(key) || searchKey(row.name).includes(key)
    || '美股代币股票代币代币化股票'.includes(key));
}

export function isStockTokenSymbol(symbol: string): boolean {
  return instruments.some(row => row.symbol === searchKey(symbol));
}

export async function getStockTokenCandles(symbol: string, interval: Interval, limit: number, signal?: AbortSignal) {
  const instrument = instruments.find(row => row.symbol === searchKey(symbol));
  if (!instrument) throw new CryptoDataError('请选择已接入的股票代币现货。', 400);
  const data = await getCryptoCandles(instrument.symbol, interval, limit, signal, 'bybit-xstock');
  return { ...data, instrument };
}

export function getStockTokenHistory(symbol: string, interval: Interval, limit: number, before: number, source: string, adjustment: string) {
  if (!isStockTokenSymbol(symbol)) throw new CryptoDataError('请选择已接入的股票代币现货。', 400);
  return getCryptoHistory(searchKey(symbol), interval, limit, before, source, adjustment, 'bybit-xstock');
}
