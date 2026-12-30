import type { Candle, Market, MarketData } from './market-types';
import { isCandle } from './market-response.ts';
import { endAtTime } from './chart-viewport.ts';

export type HistoryStatus = 'ready' | 'loading' | 'end' | 'unsupported' | 'error';
type HistoryState = { bars: Candle[]; status: HistoryStatus };
type Identity = Pick<MarketData, 'interval' | 'source' | 'adjustment'> & Pick<MarketData['instrument'], 'market' | 'symbol'>;
const pageSize = 500;
export const AUTO_HISTORY_TARGET = 3200;
export const emptyBars: Candle[] = [];

export function historySeriesKey(data: MarketData) {
  return JSON.stringify([data.instrument.id, data.interval, data.source, data.adjustment,data.instrument.contract??'',data.instrument.currency]);
}

export function referenceWindow(market: Market, bars: Candle[]): Candle[] {
  const size = market === 'hkf' ? 96 : AUTO_HISTORY_TARGET;
  return bars.length > size ? bars.slice(-size) : bars;
}

// Reject a changed OHLC basis at the seam (e.g. a new stock adjustment).
function matchingSeam(retained: Candle[], latest: Candle[]): number {
  if (!latest.length || !retained.length) return -1;
  const seam = endAtTime(retained, latest[0].time)-1;
  const old = retained[seam], fresh = latest[0];
  if (!old || old.time !== fresh.time) return -1;
  if (old.closed !== false && (old.open !== fresh.open || old.high !== fresh.high || old.low !== fresh.low || old.close !== fresh.close)) return -1;
  return seam;
}

export function joinSnapshot(retained: Candle[], latest: Candle[]): Candle[] {
  if (retained === latest) return latest;
  const seam = matchingSeam(retained, latest);
  if (seam <= 0) return latest;
  if (seam + latest.length === retained.length && latest.every((bar,index) => bar === retained[seam+index])) return retained;
  return retained.slice(0, seam).concat(latest);
}

export function decodePage(body: unknown, expected: Identity, before: number, limit = pageSize): {status:'more'|'end'|'unsupported';bars:Candle[]} {
  if (!body || typeof body !== 'object') throw new Error('Malformed history page');
  const page = body as Record<string, unknown>;
  if (Object.entries(expected).some(([k, v]) => page[k] !== v)) throw new Error('History series mismatch');
  const rows = page.candles;
  const status = page.status;
  if ((status !== 'more' && status !== 'end' && status !== 'unsupported') || !Array.isArray(rows)
    || rows.length > limit || (status === 'more' && !rows.length) || (status === 'unsupported' && rows.length)) throw new Error('Invalid history page');
  let previous = -Infinity;
  for (const row of rows) {
    if (!isCandle(row, expected.market === 'commodity') || row.closed === false || row.time <= previous || row.time >= before) throw new Error('Invalid historical candle');
    previous = row.time;
  }
  return {status, bars: rows as Candle[]};
}

export function createHistorySession(request: typeof fetch = fetch, seriesKey?: string) {
  let state: HistoryState = {bars: emptyBars, status: 'ready'};
  let latest = emptyBars;
  let pending: AbortController | undefined;
  let referenceRequested = false;
  let pagesLoaded = 0;
  const listeners = new Set<() => void>();
  function publish(bars: Candle[], status: HistoryStatus) {
    state = {bars, status};
    listeners.forEach(listener => listener());
  }
  function cancel() {
    referenceRequested = false;
    if (!pending) return;
    pending.abort();
    pending = undefined;
    publish(state.bars, 'ready');
  }
  function refresh(bars: Candle[]) {
    if (latest === bars) return;
    const prior = latest;
    latest = bars;
    if (!prior.length) return;
    const retained = state.bars.length ? state.bars : prior;
    if (matchingSeam(retained, bars) < 0) {
      cancel();
      pagesLoaded = 0;
      publish(emptyBars, 'ready');
    } else {
      const joined = joinSnapshot(retained, bars);
      if (state.bars.length || (pending && joined !== bars)) publish(joined, state.status);
    }
  }
  function withinReferenceBudget(market: Identity['market'], count: number, pages: number) {
    // The HSI archive requires one upstream report per trading day.
    return count > 0 && count < AUTO_HISTORY_TARGET && (market !== 'hkf' || pages === 0);
  }
  function referencePending(data: MarketData, count: number) {
    if (seriesKey !== undefined && seriesKey !== historySeriesKey(data)) return false;
    // The hook uses this during render, before refresh() has applied a split
    // or replaced a non-overlapping cached snapshot.
    if (data.candles !== latest && latest.length && matchingSeam(state.bars.length ? state.bars : latest, data.candles) < 0) {
      return withinReferenceBudget(data.instrument.market, count, 0);
    }
    return (state.status === 'ready' || state.status === 'loading') && withinReferenceBudget(data.instrument.market, count, pagesLoaded);
  }
  async function load(data: MarketData, automatic = false) {
    if (seriesKey !== undefined && seriesKey !== historySeriesKey(data)) return;
    refresh(data.candles);
    if (automatic) referenceRequested = true;
    if (pending || state.status === 'end' || state.status === 'unsupported' || !latest.length) return;
    const current = () => state.bars.length ? state.bars : latest;
    // A failed automatic request stays paused across quote refreshes until
    // the user retries. Manual paging always remains available past the target.
    if (automatic && !referencePending(data, current().length)) return;
    const {market, symbol} = data.instrument;
    const {source, adjustment, interval} = data;
    const identity = {market, symbol, interval, source, adjustment,...(data.instrument.contract&&{contract:data.instrument.contract})};
    const controller = new AbortController();
    pending = controller;
    publish(state.bars, 'loading');
    try {
      do {
        const before = current()[0].time;
        const remaining = AUTO_HISTORY_TARGET - current().length;
        const limit = referenceRequested && remaining > 0 ? Math.min(pageSize, remaining) : pageSize;
        const query = new URLSearchParams({...identity, before: String(before), limit: String(limit)});
        const response = await request('/api/history?' + query, {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])});
        if (!response.ok) throw new Error('History request failed');
        const page = decodePage(await response.json(), identity, before, limit);
        if (pending !== controller) return;
        const base = current();
        if (base[0]?.time !== before) { publish(state.bars, 'ready'); return; }
        pagesLoaded++;
        const bars = page.bars.length ? page.bars.concat(base) : state.bars;
        if (page.status !== 'more') { publish(bars, page.status); return; }
        if (!referenceRequested || !withinReferenceBudget(market, bars.length, pagesLoaded)) {
          publish(bars, 'ready');
          return;
        }
        publish(bars, 'loading');
      } while (pending === controller);
    } catch {
      if (pending === controller) publish(state.bars, 'error');
    } finally {
      if (pending === controller) pending = undefined;
    }
  }
  return {read: () => state, subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, load, refresh, cancel, referencePending};
}
