import type {Instrument} from './market-types';

const listings=[
  {symbol:'ES=F',name:'标普500股指期货',aliases:['ES','标普500','标准普尔500','S&P 500','SP500','E-mini S&P 500','标普股指期货']},
  {symbol:'NQ=F',name:'纳斯达克100股指期货',aliases:['NQ','纳斯达克100','纳指','纳指100','Nasdaq 100','Nasdaq-100','E-mini Nasdaq 100']},
];

export const US_FUTURES_INSTRUMENTS:Instrument[]=listings.map(({symbol,name})=>({
  id:'usf:'+symbol,market:'usf',symbol,name,exchange:'CME',currency:'USD',
}));

const key=(s:string)=>s.trim().toLowerCase().replace(/[\s-]+/g,'');
export function normalizeUsFuturesSymbol(query:string):string|null {
  const match=key(query);
  return listings.find(item=>[item.symbol,item.name,...item.aliases].some(alias=>key(alias)===match))?.symbol??null;
}
export function searchUsFutures(query:string):Instrument[] {
  const match=key(query);
  return US_FUTURES_INSTRUMENTS.filter((item,i)=>[item.symbol,item.name,item.exchange,...listings[i].aliases].some(alias=>key(alias).includes(match)));
}
