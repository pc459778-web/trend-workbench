"use client";

import { useMemo, useState } from 'react';
import { MessageCircle, Copy, ExternalLink, X } from 'lucide-react';
import type { Analysis, Candle, Interval, MarketData } from '@/lib/market-types';

type Props = {
  data: MarketData | null;
  candles: Candle[];
  analysis: Analysis | null;
  interval: Interval;
  replay: boolean;
  language: 'zh' | 'en';
};

export default function ChatGPTHandoff({ data, candles, analysis, interval, replay, language }: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const zh = language === 'zh';
  const prompt = useMemo(() => {
    const bars = candles.filter(bar => bar.closed !== false).slice(-80).map(bar => ({
      time: new Date(bar.time * 1000).toISOString(),
      open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume,
    }));
    const summary = analysis ? {
      ruleVersion: analysis.ruleVersion,
      decision: analysis.decision,
      bias: analysis.bias,
      confirmedStrokes: analysis.strokes.filter(item => item.confirmed).slice(-12),
      confirmedSegments: analysis.segments.filter(item => item.confirmed).slice(-8),
      latestCenters: analysis.centers.slice(-5),
      recentSignals: analysis.signals.slice(-12),
      scenarios: analysis.scenarios,
      warnings: analysis.warnings,
      calibration: analysis.calibration,
    } : null;
    return [
      zh ? '请基于以下工作台导出的资料进行独立、审慎的行情结构分析。' : 'Please independently and cautiously analyze the market structure using the workbench data below.',
      zh ? '【任务】区分已确认事实、条件性观察与推测；指出数据不足和可能的反方情景。不要编造指标或行情。' : '[Task] Separate confirmed facts, conditional observations, and hypotheses; identify missing data and opposing scenarios. Do not invent indicators or prices.',
      '',
      '【Instrument / 标的】',
      data ? JSON.stringify({ name: data.instrument.name, symbol: data.instrument.symbol, market: data.instrument.market, exchange: data.instrument.exchange, currency: data.instrument.currency }) : 'No market data loaded',
      '【Interval / 周期】' + interval,
      '【Data source / 数据源】' + (data?.source ?? 'Unavailable'),
      '【Market as-of / 行情时间】' + (data?.asOf ?? 'Unavailable'),
      '【Delay notice / 延迟说明】' + (data?.delayNotice ?? 'Unavailable'),
      '【Replay mode / 回放模式】' + (replay ? 'Yes / 是' : 'No / 否'),
      '【Warnings / 数据警告】' + JSON.stringify(data?.warnings ?? []),
      '',
      '【Candles / 已完成K线，最多最近80根】',
      JSON.stringify(bars),
      '',
      '【Workbench structure analysis / 工作台结构分析】',
      JSON.stringify(summary),
      '',
      zh ? '请先检查数据时间、来源和完整性，再给出：结构状态、关键支撑阻力、向上/向下条件、失效条件、仍需确认的证据。仅供研究讨论，不构成投资建议。' : 'First verify timestamps, source, and completeness. Then report structure, key support/resistance, bullish/bearish conditions, invalidation conditions, and evidence still needed. For research only, not investment advice.',
    ].join('\n');
  }, [data, candles, analysis, interval, replay, zh]);

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => { setOpen(true); setCopied(false); }}
        style={{display:'inline-flex',alignItems:'center',gap:8,padding:'10px 14px',borderRadius:10,border:'1px solid var(--border, #64748b)',background:'var(--panel, transparent)',color:'inherit',fontWeight:600,cursor:'pointer',margin:'12px 0'}}>
        <MessageCircle size={16}/>{zh ? 'AI 智能分析 · 交给 ChatGPT' : 'AI analysis · Send to ChatGPT'}
      </button>
      {open && <div role="dialog" aria-modal="true" aria-labelledby="chatgpt-handoff-title"
        style={{position:'fixed',inset:0,zIndex:1000,background:'rgba(0,0,0,.68)',display:'grid',placeItems:'center',padding:16}}>
        <section style={{width:'min(760px,100%)',maxHeight:'90vh',overflow:'auto',background:'var(--panel, #111827)',color:'var(--text, #fff)',border:'1px solid var(--border, #475569)',borderRadius:16,padding:16,boxShadow:'0 20px 60px rgba(0,0,0,.4)'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12}}>
            <h2 id="chatgpt-handoff-title" style={{fontSize:18,fontWeight:700,margin:0}}>{zh ? 'AI 智能分析资料' : 'AI analysis context'}</h2>
            <button type="button" aria-label={zh ? '关闭' : 'Close'} onClick={()=>setOpen(false)} style={{background:'transparent',border:0,color:'inherit',padding:8}}><X size={20}/></button>
          </div>
          <p style={{fontSize:13,opacity:.8,lineHeight:1.6}}>{zh ? '资料只在你点击复制时交给剪贴板；不会自动发送，也不会连接或读取你的 ChatGPT 登录信息。' : 'The context is copied only when you choose. It is not sent automatically and does not access your ChatGPT sign-in.'}</p>
          <textarea readOnly value={prompt} aria-label={zh ? '待复制的分析资料' : 'Analysis context to copy'}
            style={{width:'100%',minHeight:260,resize:'vertical',boxSizing:'border-box',padding:12,borderRadius:10,border:'1px solid var(--border, #475569)',background:'var(--background, #020617)',color:'inherit',fontSize:12,lineHeight:1.5}}/>
          <div style={{display:'flex',flexWrap:'wrap',gap:10,marginTop:12}}>
            <button type="button" onClick={()=>void copyPrompt()} style={{display:'inline-flex',alignItems:'center',gap:7,padding:'10px 14px',borderRadius:9,border:0,background:'var(--accent, #2563eb)',color:'#fff',fontWeight:700}}><Copy size={15}/>{copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制分析资料' : 'Copy context')}</button>
            <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer" style={{display:'inline-flex',alignItems:'center',gap:7,padding:'10px 14px',borderRadius:9,border:'1px solid var(--border, #64748b)',color:'inherit',textDecoration:'none'}}><ExternalLink size={15}/>{zh ? '打开 ChatGPT' : 'Open ChatGPT'}</a>
          </div>
          {!copied && <p style={{fontSize:12,opacity:.75,marginBottom:0}}>{zh ? '复制失败时，可长按上方文本框手动全选复制，再打开 ChatGPT 粘贴。' : 'If copying fails, select and copy the text above manually, then paste it into ChatGPT.'}</p>}
        </section>
      </div>}
    </>
  );
}
