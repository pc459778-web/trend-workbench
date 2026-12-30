import type {Market} from './market-types';

export const marketNames = {
  crypto:['加密货币','Crypto'], us:['美股','US equities'], cn:['A股','A-shares'], hk:['港股','HK equities'],
  commodity:['大宗商品','Commodities'], cnf:['国内期货','Mainland futures'], hkf:['香港股指期货','HK index futures'],
  usf:['美国股指期货','US index futures'], perp:['永续合约','Perpetuals'],
} satisfies Record<Market,[string,string]>;

export function isMarket(value:unknown):value is Market {
  return typeof value==='string' && Object.hasOwn(marketNames,value);
}
export function isAsiaFuture(m:Market):m is 'cnf'|'hkf' { return m==='cnf'||m==='hkf'; }
export function isChicagoFuture(m:Market):m is 'commodity'|'usf' { return m==='commodity'||m==='usf'; }
export function tradesContinuously(m:Market):m is 'crypto'|'perp' { return m==='crypto'||m==='perp'; }
export function hasFuturesMenu(m:Market):m is 'cnf'|'hkf'|'usf'|'perp' { return isAsiaFuture(m)||m==='usf'||m==='perp'; }
