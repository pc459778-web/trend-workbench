import type { Analysis, Candle, Interval, Market } from './market-types';
import { candleAvailableAt, higherInterval } from './timeframe-context.ts';

export type AssessmentDecision = 'LONG' | 'SHORT' | 'WAIT' | 'INSUFFICIENT_DATA';
export type AssessmentRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export interface AssessmentEvidence { source: string; direction: 'long' | 'short' | 'neutral'; weight: number; detail: string }
export interface AssessmentInvalidation { side: 'long' | 'short'; condition: string; price: number | null; source: string; quoteStatus: 'crossed' | 'not-crossed' | 'unavailable' }
export interface ComprehensiveAssessment {
  decision: AssessmentDecision;
  bullScore: number | null;
  bearScore: number | null;
  risk: AssessmentRisk;
  riskReasons: string[];
  evidence: AssessmentEvidence[];
  invalidations: AssessmentInvalidation[];
  asOf: number | null;
  note: string;
}
type Input = { analysis: Analysis | null; candles: Candle[]; market: Market; interval: Interval; asOf?: number | null; observedPrice?: number | null };

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * Deterministic evidence summary. Scores express the balance/strength of
 * available evidence, not a probability, expected return, or win rate.
 * Callers must pass the point-in-time candle prefix for historical replay.
 */
export function buildComprehensiveAssessment(input: Input): ComprehensiveAssessment {
  const { analysis, market, interval } = input;
  const observedPrice = Number.isFinite(input.observedPrice) && (input.observedPrice ?? 0) > 0 ? input.observedPrice! : null;
  const completed = input.candles.filter(c => c.closed !== false && [c.time,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite));
  const last = completed.at(-1) ?? null;
  const asOf = input.asOf ?? last?.time ?? null;
  // A replay cutoff applies to every completed bar, not only the final array item.
  if (asOf !== null && completed.some(c => c.time > asOf)) {
    return { decision: 'INSUFFICIENT_DATA', bullScore: null, bearScore: null, risk: 'UNKNOWN', riskReasons: ['行情包含回放截面之后的K线，已阻止未来数据进入评分。'], evidence: [], invalidations: [], asOf, note: '回放时间边界不一致，暂不评分。' };
  }
  const candles = completed.filter(c => c.low > 0 && c.high >= Math.max(c.open,c.close) && c.low <= Math.min(c.open,c.close) && c.volume >= 0);
  if (candles.some((c,i) => i > 0 && c.time <= candles[i-1].time)) {
    return { decision: 'INSUFFICIENT_DATA', bullScore: null, bearScore: null, risk: 'UNKNOWN', riskReasons: ['K线时间顺序异常，无法保证回放与证据对应。'], evidence: [], invalidations: [], asOf, note: 'K线时间顺序异常，暂不评分。' };
  }
  const empty = (note: string): ComprehensiveAssessment => ({
    decision: 'INSUFFICIENT_DATA', bullScore: null, bearScore: null, risk: 'UNKNOWN',
    riskReasons: [note], evidence: [], invalidations: [], asOf, note,
  });
  if (!analysis || candles.length < 35 || !last || last.close <= 0) return empty('有效已完成K线或结构样本不足，暂不评分。');
  if (analysis.input?.lastBar && (analysis.input.lastBar.time !== last.time || analysis.input.lastBar.close !== last.close)) {
    return empty('结构分析与当前K线截面不一致，暂不合并评分。');
  }

  // Confluence is a separately derived snapshot. Validate its cutoff against
  // this exact primary candle and reject any higher bar published afterwards.
  const c = analysis.confluence;
  if (c) {
    const expectedCutoff = candleAvailableAt(last, market, interval, analysis.input?.source ?? '');
    const inputMatches = !c.input || (c.input.market === market && c.input.interval === interval &&
      c.input.lastBar?.time === last.time && c.input.lastBar?.close === last.close);
    if (!inputMatches || !Number.isFinite(c.asOf) || c.asOf !== expectedCutoff) {
      return empty('量价与高周期证据的主行情时间截面不匹配，暂不合并评分。');
    }
    if (c.higher.status === 'ready') {
      const expectedHigher = higherInterval(market, interval);
      if (!expectedHigher || c.higher.interval !== expectedHigher ||
          !Number.isFinite(c.higher.asOf) || (c.higher.asOf ?? Infinity) > c.asOf) {
        return empty('高周期证据时间晚于当前评估截面或周期不匹配，已阻止评分。');
      }
    }
  }

  const evidence: AssessmentEvidence[] = [];
  const add = (source: string, direction: AssessmentEvidence['direction'], weight: number, detail: string) => {
    evidence.push({ source, direction, weight, detail });
  };
  const bias = analysis.bias;
  if ([bias.long,bias.short].every(Number.isFinite)) {
    const delta = clamp((bias.long - bias.short) / 100, -1, 1);
    add('Chan structure bias', delta > 0.08 ? 'long' : delta < -0.08 ? 'short' : 'neutral',
      Math.abs(delta) * 30, `结构倾向：多方 ${round(bias.long)} / 空方 ${round(bias.short)}；不是胜率。`);
  }
  if (c) {
    if (c.macd.status === 'ready') add('MACD', c.macd.direction, c.macd.direction === 'neutral' ? 0 : 15,
      `MACD ${c.macd.direction}，动量${c.macd.momentum}。`);
    if (c.volume.status === 'ready') {
      const d = c.volume.priceDirection;
      add('Relative volume', d, c.volume.participation === 'expanded' && d !== 'neutral' ? 12 : 5,
        `相对量能 ${c.volume.ratio?.toFixed(2) ?? '—'} 倍，参与度：${c.volume.participation}。`);
    }
    if (c.higher.status === 'ready') add('Higher timeframe', c.higher.direction, c.higher.direction === 'neutral' ? 0 : 18,
      `高周期 ${c.higher.interval ?? '—'}：${c.higher.direction}。`);
  }
  const totals = (side: 'long' | 'short') => evidence.reduce((sum,e) => sum + (e.direction === side ? e.weight : 0), 0);
  const bull = clamp(50 + totals('long') - totals('short') * 0.45, 0, 100);
  const bear = clamp(50 + totals('short') - totals('long') * 0.45, 0, 100);
  const directionalSources = new Set(evidence.filter(e => e.direction !== 'neutral' && e.weight > 0).map(e => e.source));
  if (directionalSources.size < 2) return empty('独立方向证据不足两个来源，暂不输出多空评分。');

  const gap = Math.abs(bull - bear);
  const scoreDirection = bull > bear ? 'long' : 'short';
  const higherReady = c?.higher.status === 'ready';
  const higherAligned = higherReady && c?.higher.direction === scoreDirection;
  const higherConflict = higherReady && c?.higher.direction !== 'neutral' && !higherAligned;
  // A directional decision requires affirmative higher-timeframe confirmation.
  // Missing, neutral, loading or imported higher-timeframe evidence is not
  // equivalent to alignment and must remain WAIT rather than a guessed side.
  const higherUnconfirmed = !higherAligned;
  const decision: AssessmentDecision = higherUnconfirmed || gap < 12 ? 'WAIT' : bull > bear ? 'LONG' : 'SHORT';
  const riskReasons: string[] = [];
  if (candles.length < 60) riskReasons.push('历史样本偏短');
  if (!higherReady) riskReasons.push('高周期数据不可用或尚未确认');
  else if (c?.higher.direction === 'neutral') riskReasons.push('高周期方向中性，缺少多空确认');
  if (higherConflict) riskReasons.push('当前周期与高周期方向冲突：综合结论降为观望，不以平均分掩盖冲突');
  if (c?.macd.status === 'ready' && c.macd.direction !== 'neutral' &&
      ((bull > bear && c.macd.direction === 'short') || (bear > bull && c.macd.direction === 'long'))) riskReasons.push('MACD 与综合方向冲突');
  if (analysis.warnings.length) riskReasons.push('结构分析存在数据或样本警告');
  const risk: AssessmentRisk = riskReasons.length >= 3 ? 'HIGH' : riskReasons.length === 2 ? 'HIGH' : riskReasons.length === 1 ? 'MEDIUM' : 'LOW';

  const invalidations: AssessmentInvalidation[] = [];
  for (const scenario of analysis.scenarios) {
    if (scenario.side === 'range') continue;
    const side = scenario.side;
    if (scenario.invalidation.trim()) invalidations.push({ side, condition: scenario.invalidation, price: null, source: 'Chan scenario', quoteStatus: 'unavailable' });
  }
  for (const setup of analysis.tradeSetups) {
    if (!invalidations.some(x => x.side === setup.side && x.price === setup.invalidationPrice)) {
      invalidations.push({ side: setup.side, condition: setup.invalidation, price: setup.invalidationPrice, source: setup.kind,
        quoteStatus: observedPrice === null ? 'unavailable' : (setup.side === 'long' ? observedPrice <= setup.invalidationPrice : observedPrice >= setup.invalidationPrice) ? 'crossed' : 'not-crossed' });
    }
  }
  const note = `证据强度评分，不代表未来涨跌概率或胜率；${market}/${interval}。`;
  return {
    decision, bullScore: round(bull), bearScore: round(bear), risk,
    riskReasons, evidence, invalidations: invalidations.slice(0, 8), asOf, note,
  };
}
