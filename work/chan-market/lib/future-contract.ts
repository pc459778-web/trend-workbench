const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const monthCodes = 'FGHJKMNQUVXZ';
const products:Record<string,{name:string;exchange:string}> = {
  GC:{name:'Gold',exchange:'CMX'}, SI:{name:'Silver',exchange:'CMX'}, CL:{name:'Crude Oil',exchange:'NYM'},
  ES:{name:'E-Mini S&P 500',exchange:'CME'}, NQ:{name:'Nasdaq 100',exchange:'CME'},
};

export function matchesFutureContract(symbol:string,contract:string):boolean {
  const root=symbol.split('=')[0], product=products[root];
  if(!product||symbol!==root+'=F'||!contract.startsWith(root))return false;
  const delivery=contract.slice(root.length);
  return product.exchange==='CME'?/^[HMUZ]\d{2}$/.test(delivery):/^[FGHJKMNQUVXZ]\d{2}$/.test(delivery);
}

/** A continuous ticker alone does not specify this month's listed contract. */
export function yahooFutureContract(symbol:string, metadata:unknown):string|undefined {
  if(!metadata || typeof metadata!=='object')return;
  const meta=metadata as Record<string,unknown>, root=symbol.split('=')[0], product=products[root];
  if(!product || symbol!==root+'=F' || meta.symbol!==symbol || meta.currency!=='USD'
    || meta.instrumentType!=='FUTURE' || meta.exchangeName!==product.exchange || typeof meta.shortName!=='string')return;
  const parts=meta.shortName.trim().match(/^(.+) ([A-Z][a-z]{2}) (\d{2}|20\d{2})$/);
  if(!parts || parts[1]!==product.name || !months.includes(parts[2]))return;
  const month=monthCodes[months.indexOf(parts[2])];
  const contract=root+month+parts[3].slice(-2);
  return matchesFutureContract(symbol,contract)?contract:undefined;
}
