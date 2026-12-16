import { readFile, rename, writeFile } from 'node:fs/promises';
import { createCryptoClient } from '../lib/crypto-sources.ts';
import { analyze } from '../lib/chan.ts';
import { buildForecast } from '../lib/forecast.ts';
import { availableForecastCandles, marketSnapshotCutoff } from '../lib/forecast.ts';
import { getFeedHealth } from '../lib/feed-health.ts';
import { latestHistoryGap } from '../lib/history-gaps.ts';
import { sendPhonePush } from '../lib/push-notifications.ts';
import { cryptoMonitorNotificationId, deliverMonitorNotification, isAlignedMonitorForecast, isConfirmedCloseTrigger, latestTwoClosedCandles, monitorRiskReward, hasStructuralTargets, parseMonitorSymbols, isRecentClosedCandle, onlyClosedMonitorCandles } from '../lib/crypto-monitor-rules.ts';

const symbols=parseMonitorSymbols(process.env.WATCH_SYMBOLS);
const interval='1h',higherInterval='4h',client=createCryptoClient();
const statePath=process.env.MONITOR_STATE||'monitor-state.json';
let state:{sent:string[]}={sent:[]};
try {
  const parsed:unknown=JSON.parse(await readFile(statePath,'utf8'));
  if(!parsed||typeof parsed!=='object'||!Array.isArray((parsed as {sent?:unknown}).sent)||!(parsed as {sent:unknown[]}).sent.every(id=>typeof id==='string')) {
    throw new Error('监测去重状态文件格式无效；为避免重复提醒，本轮停止扫描。');
  }
  state={sent:(parsed as {sent:string[]}).sent};
} catch(error) {
  if(error&&typeof error==='object'&&'code' in error&&(error as {code?:string}).code==='ENOENT') {
    state={sent:[]};
  } else {
    throw error;
  }
}
let persistenceFailed=false;
async function persistState(ids:string[]) {
  const temporaryPath=statePath+'.tmp-'+process.pid;
  try {
    await writeFile(temporaryPath,JSON.stringify({sent:ids}));
    await rename(temporaryPath,statePath);
  } catch(error) {
    persistenceFailed=true;
    throw error;
  }
}
const sent=new Set<string>(state.sent),topic=process.env.NTFY_TOPIC||'';
const results:Array<{symbol:string;status:string;reason?:string}>=[];
for(const symbol of symbols){
  try{
    // Bound the combined 1h + 4h fetch budget for each symbol. Without a
    // shared deadline, sequential provider failover across 12 symbols could
    // exceed the scheduled workflow's runtime budget.
    const symbolDeadline=AbortSignal.timeout(30_000);
    const data=await client.getCryptoCandles(symbol,interval,800,symbolDeadline);
    const higher=await client.getCryptoCandles(symbol,higherInterval,800,symbolDeadline);
    // Measure freshness against this symbol's actual fetch completion, not the
    // workflow start; a long multi-symbol scan must not make later feeds appear future-dated.
    const scanNow=Date.now();
    if(data.source.split(' 公共现货行情 ')[0]!==higher.source.split(' 公共现货行情 ')[0])throw new Error('高周期行情源不一致，暂停信号');
    const asOf=marketSnapshotCutoff(data.asOf,scanNow);
    const context={market:'crypto',symbol:data.instrument.symbol,interval,source:data.source,adjustment:data.adjustment} as const;
    // The monitor must not let an in-progress candle influence either the
    // current structure or the higher-timeframe direction used for confirmation.
    const closedCandles=onlyClosedMonitorCandles(data.candles);
    const snapshot={...data,candles:availableForecastCandles(closedCandles,context,asOf)};
    const higherContext={market:'crypto',symbol:higher.instrument.symbol,interval:higherInterval,source:higher.source,adjustment:higher.adjustment} as const;
    const higherClosedCandles=onlyClosedMonitorCandles(higher.candles);
    const higherSnapshot={...higher,candles:availableForecastCandles(higherClosedCandles,higherContext,asOf)};
    if(latestHistoryGap(snapshot)||latestHistoryGap(higherSnapshot))throw new Error('K线历史存在缺口');
    const health=getFeedHealth(snapshot,{nowMs:scanNow,interval});
    const higherHealth=getFeedHealth(higherSnapshot,{nowMs:scanNow,interval:higherInterval});
    if(health.state!=='fresh'||!health.allowSignals)throw new Error('1h 行情非 fresh 状态，暂停信号');
    if(higherHealth.state!=='fresh'||!higherHealth.allowSignals)throw new Error('4h 高周期行情非 fresh 状态，暂停信号');
    const analysis=analyze(snapshot.candles,{penMode:'new',skipCalibration:true,skipTradePlans:true,context:{...context,higher:{interval:higherInterval,status:'ready',data:higherSnapshot}}});
    const forecast=buildForecast(snapshot.candles,analysis,{...context,asOf});
    const assessment=forecast.timeframeAssessment;
    if(!isAlignedMonitorForecast({status:forecast.status,mode:forecast.mode,direction:forecast.direction,assessment,structureAsOf:forecast.structureAsOf}))throw new Error('结构或高周期未完全一致');
    const latestClosed=latestTwoClosedCandles(snapshot.candles);
    if(!latestClosed)throw new Error('已收盘K线不足');
    const [prior,last]=latestClosed;
    if(!isRecentClosedCandle({candleOpenTime:last.time,nowMs:scanNow,intervalMs:3_600_000,maxDelayMs:10*60_000}))throw new Error('确认K线已过期，禁止补发旧信号');
    const side=forecast.direction==='long'?forecast.long:forecast.short;
    if(side.status!=='ready')throw new Error('当前方向没有有效进场条件');
    if(!isConfirmedCloseTrigger({direction:forecast.direction,priorClose:prior.close,lastClose:last.close,lastHigh:last.high,lastLow:last.low,triggerPrice:side.triggerPrice,zoneLow:side.zoneLow,zoneHigh:side.zoneHigh,triggerRule:side.triggerRule}))throw new Error('尚未出现收盘确认进场信号');
    const id=cryptoMonitorNotificationId({symbol,interval,source:data.source,direction:forecast.direction,candleTime:last.time,setupId:side.id});
    if(sent.has(id))throw new Error('该根K线信号已推送');
    if(!hasStructuralTargets(side.targets))throw new Error('目标价包含估算值或缺少两个有效结构目标，暂停推送');
    const target1=side.targets[0].price,target2=side.targets[1].price;
    const rr1=monitorRiskReward({direction:forecast.direction,entry:last.close,stop:side.invalidationPrice,target1,target2});
    if(rr1==null)throw new Error('止损或目标价方向/数值无效，风险收益比无法确认');
    const message=[symbol+' · '+interval,forecast.direction==='long'?'方向：做多':'方向：做空','确认收盘价：'+last.close,'触发价：'+side.triggerPrice,'止损：'+side.invalidationPrice,'目标1：'+target1,'目标2：'+target2,'风险收益比（按确认收盘价至目标1）：'+rr1.toFixed(2),'行情源：'+data.source,'确认K线：'+new Date(last.time*1000).toISOString(),'说明：规则信号，不构成投资建议，不会自动下单'].join('\n');
    if(topic){await deliverMonitorNotification({id,sent,send:()=>sendPhonePush(topic,{title:'Trend Workbench · '+symbol+' 进场确认',message,priority:'high'}),persist:persistState});results.push({symbol,status:'pushed'});}
    else results.push({symbol,status:'confirmed-no-topic'});
  }catch(error){if(persistenceFailed)throw error;results.push({symbol,status:'paused',reason:error instanceof Error?error.message:'未知错误'});}
}
await persistState([...sent].slice(-2000));
console.log(JSON.stringify({checkedAt:new Date().toISOString(),interval,symbols:results},null,2));
