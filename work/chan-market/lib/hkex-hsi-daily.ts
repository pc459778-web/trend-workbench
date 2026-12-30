import type {Candle} from './market-types';
import {equitySessionOn} from './equity-calendar.ts';
import {asianFutureAvailableAt} from './asian-futures-time.ts';
import {HistoryBoundary} from './history-window.ts';

const months='JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const cache=new Map<string,Promise<Candle|null>>();

// The official final report gives a settlement (not the last trade) for
// each named delivery month. The combined high/low columns are lifetime
// contract extremes: compute this day's extremes from the two sessions.
export function parseHsiFinalReport(body:string,date:string):Candle|null {
  const plain=body.replace(/<[^>]*>/g,' ');
  if(!plain.includes('HANG SENG INDEX FUTURES DAILY MARKET REPORT (Final)')||
      !/HSI\s*-\s*Hang Seng Index Futures HK\$50 per index point/i.test(plain))return null;
  const header=/Prev\. Trading Day of the Exchange\s+Trading Day of the Exchange\s+[^\n]+?\s{2,}(\d{1,2}) ([A-Z]{3}) (\d{4}),/i.exec(plain);
  if(!header||header[3]+'-'+String(months.indexOf(header[2])+1).padStart(2,'0')+'-'+header[1].padStart(2,'0')!==date)return null;
  // The last business day may retain an EXPIRED placeholder for yesterday's
  // front month. The first unexpired month becomes the near contract.
  const row=plain.split(/\r?\n/).map(s=>s.trim()).find(s=>
    /^[A-Z]{3}-\d{2}\s/.test(s)&&!s.replace(/[\s|]/g,'').includes('EXPIRED'));
  if(!row)return null;
  const [night,day,total]=row.replaceAll(',','').split('|').map(s=>s.trim().split(/\s+/));
  if(!night||!day||!total||night.length!==6||day.length!==6||total.length!==5)return null;
  const n=night.slice(1).map(Number),d=day.map(Number),combined=Number(total[2]);
  if(!Number.isSafeInteger(combined)||combined<=0||!Number.isFinite(n[4])||!Number.isFinite(d[3])||n[4]+d[3]!==combined)return null;
  const sessions=[...(n[4]>0?[n]:[]),...(d[3]>0?[d]:[])];
  if(!sessions.length)return null;
  const open=sessions[0][0],high=Math.max(...sessions.map(s=>s[1])),low=Math.min(...sessions.map(s=>s[2])),close=d[4];
  if(![open,high,low,close].every(Number.isFinite)||low<=0||low>Math.min(open,close)||high<Math.max(open,close))return null;
  return {time:Date.parse(date+'T00:00:00+08:00')/1000,open,high,low,close,volume:combined};
}

async function fetchDate(date:string,fetcher:typeof fetch):Promise<Candle|null> {
  const short=date.slice(2).replaceAll('-','');
  const response=await fetcher('https://www.hkex.com.hk/eng/stat/dmstat/dayrpt/hsif'+short+'.htm',{
    headers:{Accept:'text/html','User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(4500),
  });
  if(response.status===404)return null;
  if(!response.ok)throw new Error('港交所期货日报暂时不可用。');
  return parseHsiFinalReport(await response.text(),date);
}
function getDate(date:string,fetcher:typeof fetch){
  if(fetcher!==fetch)return fetchDate(date,fetcher);
  const known=cache.get(date);
  if(known)return known;
  // Cache confirmed reports only. Missing publications and transient failures
  // must be retried at the next chart refresh.
  const result=fetchDate(date,fetcher).then(value=>{if(!value)cache.delete(date);return value;},error=>{cache.delete(date);throw error;});
  if(cache.size>=512)cache.delete(cache.keys().next().value!);
  cache.set(date,result);
  return result;
}
export async function hkexHsiDaily(limit:number,before:number|undefined,now:number,fetcher:typeof fetch) {
  const dates:string[]=[],day=86400;
  const last=Math.floor((Math.min(now,(before??Infinity)-1)+8*3600)/day)*day;
  // HKEX publishes one file per day. Bound the number of files fetched per
  // chart request; dragging left requests an earlier page.
  const size=Math.min(48,limit);
  for(let t=last;dates.length<size&&t>=Date.UTC(2019,0,1)/1000;t-=day){
    const date=new Date(t*1000).toISOString().slice(0,10);
    const session=equitySessionOn('hk',date);
    if(session.status==='unknown')break;
    if(session.status==='open'&&t-8*3600<=(before??now))dates.push(date);
  }
  if(!dates.length)throw new HistoryBoundary('unsupported');
  const found:Candle[]=[];
  let index=0,failures=0;
  async function read(){
    while(index<dates.length){
      const date=dates[index++];
      try{
        const bar=await getDate(date,fetcher);
        if(bar)found.push({...bar,closed:asianFutureAvailableAt('hkf',bar.time,'1d')<=now});
      }catch{failures++;}
    }
  }
  await Promise.all(Array.from({length:Math.min(6,dates.length)},read));
  if(!found.length)throw new Error('未取得可核对的恒指期货最终日报。');
  if(before&&failures)throw new Error('部分港交所日报读取失败，请重试历史分页。');
  const candles=found.sort((a,b)=>a.time-b.time);
  const received=new Set(candles.map(bar=>bar.time));
  const missingReports=dates.filter(date=>{
    const time=Date.parse(date+'T00:00:00+08:00')/1000;
    return !received.has(time)&&asianFutureAvailableAt('hkf',time,'1d')<=now;
  }).length;
  return {candles,missingReports};
}
