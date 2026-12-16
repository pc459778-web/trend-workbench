import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { createCryptoClient } from '../lib/crypto-sources.ts';
import { checkCrossVenueClose } from '../lib/crypto-cross-venue.ts';
import { analyze } from '../lib/chan.ts';
import { buildForecast, availableForecastCandles, marketSnapshotCutoff } from '../lib/forecast.ts';
import { getFeedHealth } from '../lib/feed-health.ts';
import { latestHistoryGap } from '../lib/history-gaps.ts';
import { sendPhonePush } from '../lib/push-notifications.ts';
import { runCryptoMonitor } from '../lib/crypto-monitor-runner.ts';
import { formatCryptoMonitorMessage } from '../lib/crypto-monitor-format.ts';
import { formatCryptoMonitorSummary } from '../lib/crypto-monitor-summary.ts';
import { cryptoMonitorNotificationId, isAlignedMonitorForecast, isConfirmedCloseTrigger, latestTwoClosedCandles, monitorRiskReward, hasStructuralTargets, parseMonitorSymbols, isRecentClosedCandle, onlyClosedMonitorCandles } from '../lib/crypto-monitor-rules.ts';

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
    // Ensure the cache-save step has a real file even when this run finds no signals.
    await writeFile(statePath,JSON.stringify(state));
  } else {
    throw error;
  }
}
async function persistState(ids:string[]) {
  const temporaryPath=statePath+'.tmp-'+process.pid;
  await writeFile(temporaryPath,JSON.stringify({sent:ids}));
  await rename(temporaryPath,statePath);
}
const sent=new Set<string>(state.sent),topic=process.env.NTFY_TOPIC||'';
const results=await runCryptoMonitor({
  symbols,sent,topic,
  persist:persistState,
  send:(pushTopic,candidate)=>sendPhonePush(pushTopic,candidate),
  evaluate:async(symbol)=>{
    // Bound the combined 1h + 4h fetch budget for each symbol.
    const symbolDeadline=AbortSignal.timeout(30_000);
    const data=await client.getCryptoCandles(symbol,interval,800,symbolDeadline);
    const higher=await client.getCryptoCandles(symbol,higherInterval,800,symbolDeadline);
    const scanNow=Date.now();
    if(data.source.split(' 公共现货行情 ')[0]!==higher.source.split(' 公共现货行情 ')[0])throw new Error('高周期行情源不一致，暂停信号');
    const asOf=marketSnapshotCutoff(data.asOf,scanNow);
    const context={market:'crypto',symbol:data.instrument.symbol,interval,source:data.source,adjustment:data.adjustment} as const;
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
    if(side.status!=='ready')return null;
    if(!isConfirmedCloseTrigger({direction:forecast.direction,priorClose:prior.close,lastClose:last.close,lastHigh:last.high,lastLow:last.low,triggerPrice:side.triggerPrice,zoneLow:side.zoneLow,zoneHigh:side.zoneHigh,triggerRule:side.triggerRule}))return null;
    if(!hasStructuralTargets(side.targets))throw new Error('目标价包含估算值或缺少两个有效结构目标，暂停推送');
    const target1=side.targets[0].price,target2=side.targets[1].price;
    const rr1=monitorRiskReward({direction:forecast.direction,entry:last.close,stop:side.invalidationPrice,target1,target2});
    if(rr1==null)throw new Error('止损或目标价方向/数值无效，风险收益比无法确认');
    const crossVenue=await client.getCrossVenueCloses(symbol,interval,last.time,symbolDeadline);
    const crossVenueCheck=checkCrossVenueClose(crossVenue.observations,0.5);
    if(crossVenueCheck.status!=='aligned')throw new Error('跨交易所校验未通过：'+crossVenueCheck.reason+'；有效交易所 '+crossVenueCheck.venueCount+' 家；'+crossVenue.failures.join('；'));
    const id=cryptoMonitorNotificationId({symbol,interval,source:data.source,direction:forecast.direction,candleTime:last.time,setupId:side.id});
    const message=formatCryptoMonitorMessage([symbol+' · '+interval,forecast.direction==='long'?'方向：做多':'方向：做空','确认收盘价：'+last.close,'触发价：'+side.triggerPrice,'止损：'+side.invalidationPrice,'目标1：'+target1,'目标2：'+target2,'风险收益比（按确认收盘价至目标1）：'+rr1.toFixed(2),'行情源：'+data.source,'确认K线：'+new Date(last.time*1000).toISOString(),'跨交易所校验：通过；交易所 '+crossVenueCheck.venueCount+' 家；最大偏差 '+(crossVenueCheck.maxDeviationPct??0).toFixed(3)+'%；阈值 0.5%','信号去重编号：'+id,'说明：规则信号，不构成投资建议，不会自动下单']);
    return {id,title:'Trend Workbench · '+symbol+' 进场确认',message,priority:'high' as const};
  }
});
const checkedAt=new Date().toISOString();
console.log(JSON.stringify({checkedAt,interval,symbols:results},null,2));
if(process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY,formatCryptoMonitorSummary(results,checkedAt)+'\n','utf8');
}
