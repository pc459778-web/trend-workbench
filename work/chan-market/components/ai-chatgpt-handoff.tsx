"use client";

import { useMemo, useState } from 'react';
import { Bot, Copy, ExternalLink, X } from 'lucide-react';
import type { Analysis, Candle, Instrument, Interval, MarketData } from '@/lib/market-types';

type Props = {
  instrument: Instrument;
  interval: Interval;
  data: MarketData | null;
  candles: Candle[];
  analysis: Analysis | null;
  replay: boolean;
  language: 'zh' | 'en';
};

function makeBrief({ instrument, interval, data, candles, analysis, replay, language }: Props) {
  const zh = language === 'zh';
  const bars = candles.filter((c) => c.closed !== false).slice(-80).map((c) => ({
    time: new Date(c.time * 1000).toISOString(),
    open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
    ...(c.closed === undefined ? {} : { closed: c.closed }),
  }));
  const summary = analysis ? {
    ruleVersion: analysis.ruleVersion,
    decision: analysis.decision,
    bias: analysis.bias,
    confirmedStrokes: analysis.strokes.filter((s) => s.confirmed).slice(-12),
    confirmedSegments: analysis.segments.filter((s) => s.confirmed).slice(-8),
    latestCenters: analysis.centers.slice(-5),
    recentSignals: analysis.signals.slice(-12),
    scenarios: analysis.scenarios,
    calibration: analysis.calibration,
    warnings: analysis.warnings,
  } : null;
  return [
    zh ? '请基于以下工作台导出的资料进行审慎的技术结构分析。' : 'Please provide a cautious technical-structure analysis based on this workbench export.',
    zh ? '要求：只使用提供的数据；不要编造行情或指标；区分已确认结构与候选信号；指出数据限制和不确定性；不构成投资建议。' : 'Use only the supplied data; do not invent prices or indicators; distinguish confirmed structures from candidate signals; state limitations and uncertainty; this is not investment advice.',
    '',
    JSON.stringify({
      exportedAt: new Date().toISOString(),
      instrument,
      interval,
      replay,
      marketData: data ? {
        source: data.source,
        asOf: data.asOf,
        delayNotice: data.delayNotice,
        adjustment: data.adjustment,
        warnings: data.warnings,
        candleCountIncluded: bars.length,
        candles: bars,
      } : null,
      analysis: summary,
      note: zh ? 'K线仅包含当前图表截面最后最多80根；回放模式仅导出回放截面可见数据。' : 'Candles include at most the last 80 bars visible in the current chart snapshot; replay mode exports only the visible replay slice.',
    }, null, 2),
  ].join('\n');
}

export default function AiChatgptHandoff(props: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const brief = useMemo(() => makeBrief(props), [props]);
  const zh = props.language === 'zh';

  async function copyAndOpen() {
    window.open('https://chatgpt.com/', '_blank', 'noopener,noreferrer');
    try {
      await navigator.clipboard.writeText(brief);
      setCopied(true);
      setError('');
    } catch {
      setCopied(false);
      setError(zh ? '自动复制未获浏览器授权。请长按下方文本并选择复制。' : 'Clipboard permission was unavailable. Long-press the text below and choose Copy.');
    }
  }

  async function copyOnly() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(brief);
      setCopied(true);
      setError('');
    } catch {
      setCopied(false);
      setError(zh ? '浏览器未开放自动复制。请长按下方文本并选择复制。' : 'Clipboard access is unavailable. Long-press the text and choose Copy.');
    }
  }

  return (
    <>
      <button type="button" className="text-button" onClick={() => { setOpen(true); setCopied(false); setError(''); }}>
        <Bot size={14} />{zh ? 'AI 智能分析' : 'AI analysis'}
      </button>
      {open && <div role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.62)', display: 'grid', placeItems: 'center', padding: 16 }}>
        <section role="dialog" aria-modal="true" aria-labelledby="ai-handoff-title" style={{ width: 'min(760px, 100%)', maxHeight: '90vh', overflow: 'auto', background: 'var(--panel, #111827)', color: 'var(--text, #f8fafc)', border: '1px solid var(--line, #334155)', borderRadius: 14, padding: 18, boxShadow: '0 20px 60px rgba(0,0,0,.4)' }}>
          <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <h2 id="ai-handoff-title" style={{ margin: 0, fontSize: 18 }}>{zh ? 'AI 智能分析资料' : 'AI analysis brief'}</h2>
            <button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label={zh ? '关闭' : 'Close'}><X size={18}/></button>
          </header>
          <p style={{ lineHeight: 1.6, color: 'var(--muted, #94a3b8)' }}>
            {zh ? '已整理当前标的、周期、行情来源、可见K线和结构分析。复制后打开 ChatGPT，在新对话中粘贴发送。不会读取或使用你的 ChatGPT 登录凭据。' : 'This brief contains the current instrument, timeframe, feed details, visible candles and structure analysis. Copy it, then paste it into a new ChatGPT chat. Your ChatGPT credentials are never accessed.'}
          </p>
          <textarea readOnly value={brief} aria-label={zh ? '分析资料' : 'Analysis brief'} style={{ boxSizing: 'border-box', width: '100%', minHeight: 220, maxHeight: '45vh', resize: 'vertical', padding: 12, borderRadius: 8, border: '1px solid var(--line, #475569)', background: 'var(--surface, #0b1220)', color: 'inherit', fontSize: 12, lineHeight: 1.5 }} />
          {error && <p role="alert" style={{ color: '#fbbf24' }}>{error}</p>}
          {copied && <p role="status" style={{ color: '#34d399' }}>{zh ? '已复制。请在 ChatGPT 对话框中粘贴并发送。' : 'Copied. Paste and send it in ChatGPT.'}</p>}
          <footer style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
            <button type="button" className="text-button" onClick={() => void copyAndOpen()}><ExternalLink size={14}/><Copy size={14}/>{zh ? '复制资料并打开 ChatGPT' : 'Copy brief & open ChatGPT'}</button>
            <button type="button" className="text-button" onClick={() => { void copyOnly(); }}><Copy size={14}/>{zh ? '只复制资料' : 'Copy brief only'}</button>
            <button type="button" className="text-button" onClick={() => setOpen(false)}>{zh ? '关闭' : 'Close'}</button>
          </footer>
        </section>
      </div>}
    </>
  );
}
