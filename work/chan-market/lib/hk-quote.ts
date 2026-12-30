import {equityExchangeClock, equitySessionOn} from './equity-calendar.ts';
import type {SourceQuote} from './quote-overlay';

// Public price snapshots have their own observation time. Their cumulative
// turnover and volume must not be spliced into another vendor's candles.
export async function getHongKongQuote(symbol:string, fetcher=fetch, now=Date.now):Promise<SourceQuote|null> {
  if(!/^\d{5}\.HK$/.test(symbol))return null;
  const code=symbol.slice(0,5);
  const response=await fetcher('https://qt.gtimg.cn/q=r_hk'+code+',hk'+code,{
    cache:'no-store',headers:{Accept:'text/plain,*/*','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(3500),
  });
  if(!response.ok)throw new Error('港股报价暂时不可用。');
  const text=new TextDecoder('gb18030').decode(await response.arrayBuffer());
  const current=Math.floor(now()/1000);
  let newest:SourceQuote|null=null;
  for(const line of text.split(/\r?\n/)){
    const row=/^\s*v_(?:r_)?hk(\d{5})="([^"]+)";?\s*$/.exec(line);
    if(!row||row[1]!==code)continue;
    const quote=snapshot(row[2],symbol,code,current);
    if(quote&&(!newest||quote.time>newest.time))newest=quote;
  }
  return newest;
}

function snapshot(body:string,symbol:string,code:string,current:number):SourceQuote|null {
  const fields=body.split('~');
  const price=Number(fields[3]),currency=fields[75],stamp=fields[30]??'';
  if(fields[2]!==code||!Number.isFinite(price)||price<=0||!['HKD','CNY','USD'].includes(currency))return null;
  if(!/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp))return null;
  const local=stamp.replaceAll('/','-').replace(' ','T');
  const time=Date.parse(local+'+08:00')/1000;
  if(!Number.isSafeInteger(time)||time>current||current-time>60)return null;
  if(new Date((time+8*3600)*1000).toISOString().slice(0,19)!==local)return null;
  const traded=equityExchangeClock('hk',time),checked=equityExchangeClock('hk',current);
  if(traded.date!==checked.date||!equitySessionOn('hk',traded.date).segments.some(
    s=>traded.minute>=s.start&&checked.minute<s.end))return null;
  return {market:'hk',symbol,currency,price,time,venue:'XHKG',provider:'tencent',quality:'observed'};
}
