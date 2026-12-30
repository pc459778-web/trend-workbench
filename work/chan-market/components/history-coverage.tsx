import type {HistoryStatus} from '@/lib/earlier-history';
import type { Candle, MarketData } from '@/lib/market-types';
import { useLanguage, type Language } from '@/lib/language';

export default function HistoryCoverage({data,earlierBars=0,referencePending=false,historyStatus,replayBars,language:override}:{data:MarketData|null;earlierBars?:number;referencePending?:boolean;historyStatus?:HistoryStatus;replayBars?:Candle[];language?:Language}) {
  const context=useLanguage(),language=override??context.language,locale=language==='zh'?'zh-CN':'en-US';
  const t=(zh:string,en:string)=>language==='zh'?zh:en;
  if(!data)return null;
  const history=data.history;
  const received=replayBars?.length??(data.candles.length+earlierBars);
  const closed=(replayBars??data.candles).filter(candle=>candle.closed!==false).length+(replayBars?0:earlierBars);
  const status=history?.status??(closed<35?'insufficient':null);
  const statusText=status==='insufficient'?t('历史不足','Insufficient history'):status==='limited'?t('历史有限','Limited history'):status==='target-met'?t('已达加载目标','Load target met'):null;
  const archiveText=replayBars?t('截至回放位置','Through replay cursor'):referencePending?t('正在补充历史 K 线','Loading earlier candles'):
    historyStatus==='end'?t('已到行情源的历史起点','Earliest available candle reached'):
    historyStatus==='unsupported'?t('已显示此来源可读的历史','Available source history loaded'):
    historyStatus==='error'?t('历史补载中断，可重试','History loading interrupted. Retry available.'):null;
  return <div className={`history-coverage${status?` ${status}`:''}`} role="status" aria-label={t('历史数据覆盖','History coverage')} data-testid="history-coverage">
    <span>{t('已加载','Loaded')} <strong>{received.toLocaleString(locale)}</strong> {t('根','bars')}{!earlierBars&&!historyStatus&&history&&<> / {t('首批目标','initial target')} <strong>{history.requested.toLocaleString(locale)}</strong> {t('根','bars')}</>}</span>
    <span>{t('已完成','Completed')} <strong>{closed.toLocaleString(locale)}</strong> {t('根','bars')}</span>
    {(archiveText||!earlierBars&&!historyStatus&&statusText)&&<span className="history-coverage-state">{archiveText??statusText}</span>}
  </div>;
}
