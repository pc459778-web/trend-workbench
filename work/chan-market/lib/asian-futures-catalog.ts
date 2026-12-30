import type {Instrument,Interval} from './market-types';

export type AsianFuturesMarket='cnf'|'hkf';
const products=[
  ['cnf','CU0','沪铜主连','SHFE','沪铜 铜 铜期货 CU Shanghai copper'],
  ['cnf','AU0','沪金主连（元/克）','SHFE','沪金 黄金 上海黄金 上期所 黄金期货 AU Shanghai gold'],
  ['cnf','AG0','沪银主连（元/千克）','SHFE','沪银 白银 上海白银 上期所 白银期货 AG Shanghai silver'],
  ['cnf','SC0','上海原油主连（元/桶）','INE','上海原油 原油 石油 上期能源 原油期货 SC Shanghai crude oil'],
  ['cnf','RB0','螺纹钢主连','SHFE','螺纹钢 螺纹 RB steel rebar'],
  ['cnf','I0','铁矿石主连','DCE','铁矿石 铁矿 I iron ore'],
  ['cnf','M0','豆粕主连','DCE','豆粕 M soybean meal'],
  ['cnf','IF0','沪深300股指期货主连','CFFEX','沪深300 沪深300股指 IF CSI 300'],
  ['hkf','HSI','恒生指数期货近月','HKFE','恒指 恒生指数 香港股指 恆生指數 Hang Seng HSI'],
] as const;
export const ASIAN_FUTURES_INSTRUMENTS:Instrument[]=products.map(([market,symbol,name,exchange])=>({
  market,symbol,name,exchange,id:market+':'+symbol,currency:market==='cnf'?'CNY':'HKD',
}));
export function normalizeAsianFuture(market:AsianFuturesMarket,input:string):string|null {
  const text=input.trim().toUpperCase();
  return products.find(([m,s])=>m===market&&(s===text||(market==='cnf'&&s.slice(0,-1)===text)))?.[1]??null;
}
export function searchAsianFutures(market:AsianFuturesMarket,query:string):Instrument[] {
  const text=query.trim().toLowerCase(),exact=normalizeAsianFuture(market,text);
  return ASIAN_FUTURES_INSTRUMENTS.filter((item,i)=>item.market===market&&(exact?item.symbol===exact:products[i].join(' ').toLowerCase().includes(text)));
}
export function asianFutureIntervals(market:AsianFuturesMarket):Interval[] {
  return market==='cnf'?['1m','5m','15m','30m','1h','4h','1d','1w','1M']:['1d'];
}
