import type {Instrument, Market} from './market-types';
import {searchEquityPerpetuals} from './perp-catalog.ts';
import {searchStockTokens} from './stock-tokens.ts';

export type SearchScope = Market | 'all' | 'stock-products';

export function stockProductMatches(scope:SearchScope, query:string):Instrument[] {
  if(scope==='perp')return searchEquityPerpetuals(query);
  if(scope!=='all'&&scope!=='crypto'&&scope!=='stock-products')return [];
  const spot=searchStockTokens(query), perps=searchEquityPerpetuals(query);
  return [...spot,...perps];
}

/** Keep the venue-pinned listing when a generic crypto directory returns the same pair. */
export function mergeStockProducts(rows:Instrument[], products:Instrument[], query:string):Instrument[] {
  if(!products.length)return rows;
  const byId=new Map(products.map(i=>[i.id,i]));
  const ranked=new Map([...rows,...products].map(i=>[i.id,byId.get(i.id)??i]));
  const key=query.trim().toUpperCase().replace(/[\s/-]/g,'');
  const exact=(i:Instrument)=>Number(i.symbol.replace(/-PERP$/,'')===key||i.symbol===key);
  return [...ranked.values()].sort((a,b)=>exact(b)-exact(a));
}
