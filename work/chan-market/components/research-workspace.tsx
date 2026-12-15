"use client";

import { useEffect, useMemo, useState } from "react";
import { BookOpen, Download, Save, X } from "lucide-react";
import type { Analysis, Candle, Instrument, Interval, MarketData } from "@/lib/market-types";

type Props = { instrument: Instrument; interval: Interval; data: MarketData | null; candles: Candle[]; analysis: Analysis | null; language: "zh" | "en" };
type RecordItem = { id: string; createdAt: string; symbol: string; market: string; interval: Interval; source: string; asOf: string | null; hypothesis: string; evidence: string; invalidation: string; confidence: string; unknowns: string; snapshot: { candles: Array<{time:number;open:number;high:number;low:number;close:number;volume:number}>; decision?: Analysis['decision']; bias?: Analysis['bias'] } };

const STORAGE_KEY = "trend-workbench.research-records.v1";

export default function ResearchWorkspace(props: Props) {
  const zh = props.language === "zh";
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [hypothesis, setHypothesis] = useState("");
  const [evidence, setEvidence] = useState("");
  const [invalidation, setInvalidation] = useState("");
  const [confidence, setConfidence] = useState("low");
  const [unknowns, setUnknowns] = useState("");

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setRecords(JSON.parse(raw) as RecordItem[]);
    } catch { /* Keep the workspace usable if browser storage is unavailable. */ }
  }, []);

  const completed = useMemo(() => props.candles.filter(c => c.closed !== false).slice(-120), [props.candles]);
  const save = () => {
    if (!props.data || !hypothesis.trim()) return;
    const item: RecordItem = {
      id: crypto.randomUUID(), createdAt: new Date().toISOString(),
      symbol: props.instrument.symbol, market: props.instrument.market, interval: props.interval,
      source: props.data.source, asOf: props.data.asOf,
      hypothesis: hypothesis.trim(), evidence: evidence.trim(), invalidation: invalidation.trim(),
      confidence, unknowns: unknowns.trim(),
      snapshot: {
        candles: completed.map(c => ({time:c.time,open:c.open,high:c.high,low:c.low,close:c.close,volume:c.volume})),
        ...(props.analysis ? { decision: props.analysis.decision, bias: props.analysis.bias } : {}),
      },
    };
    const next = [item, ...records].slice(0, 200);
    setRecords(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Export remains available. */ }
    setHypothesis(""); setEvidence(""); setInvalidation(""); setUnknowns("");
  };
  const exportRecords = () => {
    const blob = new Blob([JSON.stringify(records, null, 2)], {type:"application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href=url; a.download="trend-workbench-research.json"; a.click();
    URL.revokeObjectURL(url);
  };

  return <>
    <button type="button" className="text-button" onClick={() => setOpen(true)}><BookOpen size={14}/>{zh ? "研究记录" : "Research log"} · {records.length}</button>
    {open && <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setOpen(false);}}>
      <section className="search-modal" role="dialog" aria-modal="true" aria-labelledby="research-title" style={{width:"min(760px,100%)",maxHeight:"90vh",overflow:"auto"}}>
        <div className="modal-search-input"><BookOpen size={20}/><strong id="research-title">{zh?"量化研究工作区":"Quant research workspace"}</strong><button onClick={()=>setOpen(false)} aria-label={zh?"关闭":"Close"}><X size={20}/></button></div>
        <p className="micro-copy">{zh?"基于当前已完成K线创建带时间戳的研究假设。记录保存在本机浏览器，不会自动发送订单。":"Create timestamped hypotheses from completed candles. Records stay in this browser; no orders are submitted."}</p>
        <div style={{display:"grid",gap:10,padding:"12px 0"}}>
          <label>{zh?"研究假设（必填）":"Hypothesis (required)"}<textarea value={hypothesis} onChange={e=>setHypothesis(e.target.value)} placeholder={zh?"例如：价格可能在当前中枢区间内震荡……":"e.g. Price may remain range-bound around the current center..."} /></label>
          <label>{zh?"证据与观察":"Evidence and observations"}<textarea value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder={zh?"注明K线时间、结构、指标；区分事实与推导。":"Cite candle times and structures; separate facts from inference."}/></label>
          <label>{zh?"失效条件":"Invalidation conditions"}<textarea value={invalidation} onChange={e=>setInvalidation(e.target.value)} placeholder={zh?"什么情况出现时，假设应被否定？":"What would falsify this hypothesis?"}/></label>
          <label>{zh?"信心等级（不是胜率）":"Confidence (not win probability)"}<select value={confidence} onChange={e=>setConfidence(e.target.value)}><option value="low">{zh?"低":"Low"}</option><option value="medium">{zh?"中":"Medium"}</option><option value="high">{zh?"高":"High"}</option></select></label>
          <label>{zh?"未知与数据限制":"Unknowns and data limitations"}<textarea value={unknowns} onChange={e=>setUnknowns(e.target.value)} placeholder={zh?"例如：缺少资金费率、成交量分布或更长历史样本。":"e.g. Funding, volume profile or longer history unavailable."}/></label>
        </div>
        <p className="micro-copy">{props.data ? `${props.instrument.symbol} · ${props.interval} · ${props.data.source} · ${completed.length} ${zh?"根已完成K线":"completed candles"}` : (zh?"当前没有可用行情快照，暂不能保存。":"No market snapshot available; saving is disabled.")}</p>
        <div style={{display:"flex",gap:10,flexWrap:"wrap"}}><button className="text-button" disabled={!props.data||!hypothesis.trim()} onClick={save}><Save size={14}/>{zh?"保存研究记录":"Save research record"}</button><button className="text-button" disabled={!records.length} onClick={exportRecords}><Download size={14}/>{zh?"导出记录":"Export records"}</button></div>
        <h3>{zh?"最近记录":"Recent records"} ({records.length})</h3>
        {records.slice(0,12).map(r=><article key={r.id} className="panel" style={{padding:12,marginBottom:8}}><strong>{r.symbol} · {r.interval}</strong><small style={{display:"block",opacity:.7}}>{new Date(r.createdAt).toLocaleString()} · {r.source}</small><p>{r.hypothesis}</p><small>{zh?"信心":"Confidence"}: {r.confidence} · {r.snapshot.candles.length} {zh?"根K线":"candles"}</small></article>)}
        <p className="micro-copy">{zh?"研究假设不是交易信号；保存时只记录已完成K线。":"Hypotheses are not trade signals; only completed candles are stored."}</p>
      </section>
    </div>}
  </>;
}
