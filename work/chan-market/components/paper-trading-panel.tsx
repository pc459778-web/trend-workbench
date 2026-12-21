'use client';

import {useEffect,useState} from 'react';
import {useLanguage} from '@/lib/language';

type PaperPosition={
  signal_id:string;symbol:string;interval:string;side:'long'|'short';status:string;
  signal_result?:string|null;quantity:number;entry_price:number;stop_price:number;target_price:number;
  realized_pnl?:number|null;unrealized_pnl?:number|null;opened_at:number;closed_at?:number|null;
};
type PaperPayload={
  summary:{
    mode:string;initialEquity:number;realizedEquity:number;unrealizedPnl:number;equity:number;realizedPnl:number;openRiskUsd:number;
    dailyLossPct:number;drawdownPct:number;openPositions:number;
    settings:{maxConcurrentPositions:number};
  };
  trades:PaperPosition[];
};
const money=(value:number)=>`${value.toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2})} USDT`;

export default function PaperTradingPanel(){
  const {t}=useLanguage();
  const [payload,setPayload]=useState<PaperPayload|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true,busy=false;
    const load=async()=>{
      if(busy)return;
      busy=true;
      try{
        const response=await fetch('/api/paper-trading',{cache:'no-store'});
        if(!response.ok)throw new Error(`HTTP ${response.status}`);
        const next=await response.json() as PaperPayload;
        if(active){setPayload(next);setError('');}
      }catch(cause){
        if(active)setError(cause instanceof Error?cause.message:'模拟账户暂不可用。');
      }finally{busy=false;}
    };
    void load();
    const timer=window.setInterval(()=>void load(),15000);
    return()=>{active=false;window.clearInterval(timer);};
  },[]);
  const s=payload?.summary;
  const label=(position:PaperPosition)=>{
    if(position.status==='open')return t('持仓中','Open');
    if(position.status==='review')return t('待复核','Review');
    if(position.status==='closed'&&position.signal_result==='won')return t('目标触发','Target');
    if(position.status==='closed'&&position.signal_result==='lost')return t('止损触发','Stop');
    return position.status;
  };
  return <section className="paper-trading-panel panel" aria-label={t('模拟交易账户','Paper trading account')} data-testid="paper-trading-panel">
    <div className="card-top">
      <span>{t('模拟交易账户','Paper trading account')}</span>
      <span className="paper-only-label">{t('仅模拟 · 不发送真实委托','Paper only · No live orders')}</span>
    </div>
    <p className="paper-disclaimer">{t('仅根据服务端确认的入场与收盘K线结果模拟；仓位包含估算手续费和滑点。权益及回撤包含最新已收盘K线估算的未实现盈亏，并非真实成交价。','Simulation uses server-confirmed entries and closed-candle outcomes, including estimated fees and slippage. Equity and drawdown include unrealized PnL estimated from the latest closed candle, not actual fills.')}</p>
    {s?<>
      <div className="paper-metrics-grid">
        <div className="paper-metric"><span>{t('模拟账户权益','Paper equity')}</span><strong>{money(s.equity)}</strong><small>{t('已实现权益','Realized equity')}: {money(s.realizedEquity)}</small></div>
        <div className="paper-metric"><span>{t('已实现盈亏','Realized PnL')}</span><strong className={s.realizedPnl>=0?'positive':'negative'}>{s.realizedPnl>=0?'+':''}{money(s.realizedPnl)}</strong></div>
        <div className="paper-metric"><span>{t('未实现盈亏','Unrealized PnL')}</span><strong className={s.unrealizedPnl>=0?'positive':'negative'}>{s.unrealizedPnl>=0?'+':''}{money(s.unrealizedPnl)}</strong></div>
        <div className="paper-metric"><span>{t('未平仓风险','Open risk')}</span><strong>{money(s.openRiskUsd)}</strong></div>
        <div className="paper-metric"><span>{t('当日亏损（含浮动）','Daily loss incl. open PnL')}</span><strong>{s.dailyLossPct.toFixed(2)}%</strong></div>
        <div className="paper-metric"><span>{t('最大回撤（含浮动）','Drawdown incl. open PnL')}</span><strong>{s.drawdownPct.toFixed(2)}%</strong></div>
        <div className="paper-metric"><span>{t('模拟持仓','Paper positions')}</span><strong>{s.openPositions}/{s.settings.maxConcurrentPositions}</strong></div>
      </div>
      <div className="paper-trades">
        <div className="paper-trades-heading"><b>{t('模拟交易记录','Paper trade history')}</b><small>{t('最近','Recent')} {payload.trades.length}</small></div>
        {payload.trades.length?<div className="paper-table-wrap"><table>
          <thead><tr><th>{t('标的','Symbol')}</th><th>{t('方向','Side')}</th><th>{t('数量','Quantity')}</th><th>{t('模拟入场','Paper entry')}</th><th>{t('止损 / 目标','Stop / target')}</th><th>{t('状态','Status')}</th><th>{t('盈亏','PnL')}</th></tr></thead>
          <tbody>{payload.trades.slice(0,12).map(position=><tr key={position.signal_id}>
            <td>{position.symbol} <small>{position.interval}</small></td>
            <td className={position.side==='long'?'positive':'negative'}>{position.side==='long'?t('做多','Long'):t('做空','Short')}</td>
            <td>{position.quantity.toFixed(6)}</td>
            <td>{position.entry_price.toLocaleString(undefined,{maximumFractionDigits:6})}</td>
            <td>{position.stop_price.toLocaleString(undefined,{maximumFractionDigits:6})} / {position.target_price.toLocaleString(undefined,{maximumFractionDigits:6})}</td>
            <td>{label(position)}</td>
            <td className={(position.status==='closed'?position.realized_pnl:position.unrealized_pnl)==null?'':(position.status==='closed'?position.realized_pnl:position.unrealized_pnl)!>=0?'positive':'negative'}>{(position.status==='closed'?position.realized_pnl:position.unrealized_pnl)==null?'—':money((position.status==='closed'?position.realized_pnl:position.unrealized_pnl)! )}</td>
          </tr>)}</tbody>
        </table></div>:<p className="empty-mini">{t('尚无已确认入场的模拟仓位。','No confirmed paper entries yet.')}</p>}
      </div>
    </>:<p className="empty-mini">{t('正在读取本地模拟账户…','Loading local paper account…')}</p>}
    {error&&<p className="paper-error" role="status">{t('模拟账户读取失败','Paper account unavailable')}: {error}</p>}
  </section>;
}
