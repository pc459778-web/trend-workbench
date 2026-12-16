import { readFile, writeFile } from 'node:fs/promises';
import { createCryptoClient } from '../lib/crypto-sources.ts';
import { analyze } from '../lib/chan.ts';
import { buildForecast } from '../lib/forecast.ts';
import { availableForecastCandles, marketSnapshotCutoff } from '../lib/forecast.ts';
import { getFeedHealth } from '../lib/feed-health.ts';
import { latestHistoryGap } from '../lib/history-gaps.ts';
import { sendPhonePush } from '../lib/push-notifications.ts';

const symbols=(process.env.WATCH_SYMBOLS||'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT').split(',').map(s=>s.trim().toUpperCase()).filter(Boolean).slice(0,12);
const interval='1h',higherInterval='4h',now=Date.now(),client=createCryptoClient();
const statePath=process.env.MONITOR_STATE||'monitor-state.json';
let state:{sent:string[]}={sent:[]};
try{state=JSON.parse(await readFile(statePath,'utf8'));if(!Array.isArray(state.sent))state={sent:[]};}catch{}
const sent=new Set<string>(state.sent),topic=process.env.NTFY_TOPIC||'';
const results:Array<{symbol:string;status:string;reason?:string}>=[];
for(const symbol of symbols){
  try{
    const data=await client.getCryptoCandles(symbol,interval,800);
    const higher=await client.getCryptoCandles(symbol,higherInterval,800);
    if(data.source.split(' 公共现货行情 ')[0]!==higher.source.split(' 公共现货行情 ')[0])throw new Error('高周期行情源不一致，暂停信号');
    const asOf=marketSnapshotCutoff(data.asOf,now);
    const context={market:'crypto',symbol:data.instrument.symbol,interval,source:data.source,adjustment:data.adjustment} as const;
    const snapshot={...data,candles:availableForecastCandles(data.candles,context,asOf)};
    const higherContext={market:'crypto',symbol:higher.instrument.symbol,interval:higherInterval,source:higher.source,adjustment:higher.adjustment} as const;
    const higherSnapshot={...higher,candles:availableForecastCandles(higher.candles,higherContext,asOf)};
    if(latestHistoryGap(snapshot)||latestHistoryGap(higherSnapshot))throw new Error('K线历史存在缺口');
    const health=getFeedHealth(snapshot,{nowMs:now,lastSuccessAtMs:now});
    if(health.state!=='fresh'||!health.allowSignals)throw new Error('行情非 fresh 状态，暂停信号');
    const analysis=analyze(snapshot.candles,{penMode:'new',skipCalibration:true,skipTradePlans:true,context:{...context,higher:{interval:higherInterval,status:'ready',data:higherSnapshot}}});
    const forecast=buildForecast(snapshot.candles,analysis,{...context,asOf});
    const assessment=forecast.timeframeAssessment;
    if(forecast.status!=='ready'||forecast.mode!=='structure'||forecast.direction==='neutral'||assessment?.status!=='aligned'||assessment.currentDirection!==forecast.direction||assessment.higherDirection!==forecast.direction||assessment.higherAsOf===null||assessment.asOf!==forecast.structureAsOf)throw new Error('结构或高周期未完全一致');
    const closed=snapshot.candles.filter(c=>c.closed!==false),last=closed.at(-1),prior=closed.at(-2);
    if(!last||!prior)throw new Error('已收盘K线不足');
    const side=forecast.direction==='long'?forecast.long:forecast.short;
    if(side.status!=='ready')throw new Error('当前方向没有有效进场条件');
    const crossed=forecast.direction==='long'?prior.close<side.triggerPrice&&last.close>=side.triggerPrice:prior.close>side.triggerPrice&&last.close<=side.triggerPrice;
    const inside=last.close>=side.zoneLow&&last.close<=side.zoneHigh;
    if(!crossed||!inside)throw new Error('尚未出现收盘确认进场信号');
    const id=[symbol,interval,data.source,forecast.direction,last.time,side.id].join('|');
    if(sent.has(id))throw new Error('该根K线信号已推送');
    const rr1=Math.abs(side.targets[0].price-last.close)/Math.abs(last.close-side.invalidationPrice);
    if(!Number.isFinite(rr1)||rr1<=0)throw new Error('风险收益比无效');
    const message=[symbol+' · '+interval,forecast.direction==='long'?'方向：做多':'方向：做空','确认收盘价：'+last.close,'触发价：'+side.triggerPrice,'止损：'+side.invalidationPrice,'目标1：'+side.targets[0].price,'目标2：'+side.targets[1].price,'风险收益比：'+rr1.toFixed(2),'行情源：'+data.source,'确认K线：'+new Date(last.time*1000).toISOString(),'说明：规则信号，不是下单指令'].join('\n');
    if(topic){await sendPhonePush(topic,{title:'Trend Workbench · '+symbol+' 进场确认',message,priority:'high'});sent.add(id);results.push({symbol,status:'pushed'});}
    else results.push({symbol,status:'confirmed-no-topic'});
  }catch(error){results.push({symbol,status:'paused',reason:error instanceof Error?error.message:'未知错误'});}
}
await writeFile(statePath,JSON.stringify({sent:[...sent].slice(-2000)}));
console.log(JSON.stringify({checkedAt:new Date(now).toISOString(),interval,symbols:results},null,2));
