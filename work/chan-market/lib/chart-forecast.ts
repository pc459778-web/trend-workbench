import type { Candle } from './market-types';
import type { MarketForecast, ReadyForecastSide } from './forecast-types';

/** Display only. The caller supplies the chart's matched, same-period overlay,
 * never an independent ticker. REST remains the owner of every confirmed bar. */
export function withLiveReference(candles:Candle[],bar?:Candle):Candle[] {
  const tail=candles.at(-1);
  if(!tail||!bar||bar.closed!==false||!Number.isSafeInteger(bar.time)||bar.time<tail.time||
    ![bar.open,bar.high,bar.low,bar.close,bar.volume].every(Number.isFinite)||
    bar.low<=0||bar.volume<0||bar.low>Math.min(bar.open,bar.close)||bar.high<Math.max(bar.open,bar.close))return candles;
  if(bar.time===tail.time)return tail.closed===false?candles.with(-1,bar):candles;
  return tail.closed===false?candles:[...candles,bar];
}

export type EntryView={
  plan:ReadyForecastSide;
  position:'above'|'below'|'inside';
  distance:number;
  alternative:boolean;
};

/** Distance to the nearest edge is distinct from the close-confirmation rule. */
export function entryView(forecast:MarketForecast|null|undefined,side:'long'|'short'|null,price:number|undefined):EntryView|null {
  if(forecast?.status!=='ready'||forecast.direction==='neutral'||price===undefined||!Number.isFinite(price)||price<=0)return null;
  const plan=forecast[side??forecast.direction];
  if(plan.status!=='ready')return null;
  const position=price>plan.zoneHigh?'above':price<plan.zoneLow?'below':'inside';
  const nearest=Math.max(plan.zoneLow,Math.min(price,plan.zoneHigh));
  return {plan,position,distance:(nearest/price-1)*100,alternative:plan.side!==forecast.direction};
}
