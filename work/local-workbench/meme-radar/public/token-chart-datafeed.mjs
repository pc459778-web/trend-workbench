import { notifyServiceUnavailable } from './desktop-entry.mjs';
export const SUPPORTED_RESOLUTIONS = ['1', '5', '15', '60'];
const MAX_HISTORY_PAGES = 4;
const MAX_CACHED_PAGES = 48;
const INITIAL_HISTORY_BARS = 900;
// TokenCharts gives a queued upstream job 30 seconds. These are deduplicated
// local status reads, not additional upstream requests or a rate-limit bypass.
const MAX_LOADING_POLLS = 24;
const LOADING_POLL_MS = 1500;
const failure = (reason, retryAt = 0) => Object.assign(Error(reason), {
  chartReason: reason, retryAt: Number.isSafeInteger(retryAt) && retryAt > 0 ? retryAt : 0
});
const sameAddress = (chain, a, b) => chain === 'sol' ? a === b : String(a).toLowerCase() === String(b).toLowerCase();
const chainSlug = chain => ({ sol: 'solana' }[chain] || chain);
export function intervalNumber(resolution) {
  const value = Number(resolution); return [1, 5, 15, 60].includes(value) ? value : 1;
}

// Sparse trading has real gaps. Fit the actual returned history instead of
// reserving a mostly empty 300-minute screen, without synthesizing candles.
export function initialChartRange(rows, interval) {
  if (!rows?.length) return null;
  const step = intervalNumber(interval) * 60;
  return { from: rows[0].time / 1000 - step, to: rows.at(-1).time / 1000 + step * 3 };
}

export function createAveDatafeed(token, {
  fetchImpl = fetch, now = Date.now, signal, isActive = () => true,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  defer = callback => setTimeout(callback, 0),
  setIntervalImpl = setInterval, clearIntervalImpl = clearInterval,
  onFirstHistory = () => {}, onStatus = null
} = {}) {
  const pages = new Map(), pending = new Map(), subscriptions = new Map();
  const sources = new Map();
  const controller = new AbortController();
  const feedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let destroyed = false;
  const alive = () => !destroyed && !feedSignal.aborted && isActive();
  const assertAlive = () => { if (!alive()) throw Error('closed'); };
  const notify = callback => defer(() => { if (alive()) callback(); });

  function readPage(data, interval, before) {
    if (!data || !Array.isArray(data.list) || data.list.length > 1000
      || !Number.isInteger(data.historyLimit) || data.historyLimit < 1 || data.historyLimit > 1000
      || typeof data.historyExhausted !== 'boolean' || !['AVE', 'GeckoTerminal'].includes(data.source)) throw Error('schema');
    const source = sources.get(interval);
    const pool = data.source === 'GeckoTerminal' ? data.poolAddress : null;
    if (data.source === 'GeckoTerminal' && (typeof pool !== 'string'
      || !(token.chain === 'sol' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pool) : /^0x[0-9a-f]{40}$/i.test(pool)))) throw Error('schema');
    if (source && (source.name !== data.source || pool && !sameAddress(token.chain, source.pool, pool))) throw Error('source');
    const byTime = new Map(), step = interval * 60000;
    for (const bar of data.list) {
      if (!Number.isSafeInteger(bar?.time) || bar.time <= 0 || bar.time % step
        || ![bar.open, bar.high, bar.low, bar.close].every(value => Number.isFinite(value) && value > 0)
        || !Number.isFinite(bar.volume) || bar.volume < 0 || bar.high < Math.max(bar.open, bar.close)
        || bar.low > Math.min(bar.open, bar.close) || bar.low > bar.high
        || before !== undefined && bar.time >= before) throw Error('schema');
      const row = { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };
      const prior = byTime.get(row.time);
      if (prior && JSON.stringify(prior) !== JSON.stringify(row)) throw Error('schema');
      byTime.set(row.time, row);
    }
    sources.set(interval, { name: data.source, pool });
    return { rows: [...byTime.values()].sort((a, b) => a.time - b.time),
      historyExhausted: data.historyExhausted, source: data.source, at: now() };
  }

  async function page(interval, before, { fresh = false } = {}) {
    assertAlive();
    const key = interval + ':' + (before ?? 'latest'), cached = pages.get(key);
    if (!fresh && cached && (before !== undefined || now() - cached.at < 45000)) return cached;
    if (pending.has(key)) return pending.get(key);
    if (pending.size >= 8) throw Error('busy');
    const deadline = AbortSignal.timeout(MAX_LOADING_POLLS * LOADING_POLL_MS);
    const requestSignal = AbortSignal.any([feedSignal, deadline]);
    const job = (async () => {
      for (let attempt = 0; attempt < MAX_LOADING_POLLS; attempt++) {
        assertAlive();
        if (deadline.aborted) throw failure('timeout');
        let response;
        try { response = await fetchImpl('/api/token-chart', { method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chain: token.chain, address: token.address, interval,
            ...(before === undefined ? {} : { before }) }), signal: requestSignal }); }
        catch (error) { if (alive() && globalThis.window?.radarDesktop) notifyServiceUnavailable(); throw error; }
        assertAlive();
        if (response.status === 402) { notifyServiceUnavailable(); throw failure('transport'); }
        if (!response.ok) throw failure('transport');
        const payload = await response.json(); assertAlive();
        if (payload.chain !== token.chain || !sameAddress(token.chain, payload.address, token.address)
          || payload.interval !== interval || payload.before !== before) throw Error('identity');
        const chart = payload.chart;
        if (chart?.data?.list && chart.state === 'ready') {
          const value = readPage(chart.data, interval, before);
          if (pages.size >= MAX_CACHED_PAGES) pages.delete(pages.keys().next().value);
          pages.set(key, value); return value;
        }
        if (['credentials', 'budget', 'unavailable', 'retry'].includes(chart?.state)
          || chart?.state === 'waiting' && chart.retryAt > now()) {
          const code = String(chart.errorCode || '');
          const reason = /FEATURE_AUTH/.test(code) ? 'permission'
            : /CHAIN_UNSUPPORTED/.test(code) ? 'unsupported' : /TIMEOUT/.test(code) ? 'timeout'
              : /SCHEMA|SIZE/.test(code) ? 'response' : chart.state;
          throw failure(reason, chart.retryAt);
        }
        if (!['loading', 'waiting'].includes(chart?.state)) throw failure('response');
        await pause(LOADING_POLL_MS);
      }
      throw failure('timeout');
    })();
    pending.set(key, job);
    try { return await job; }
    catch (error) { if (deadline.aborted && alive()) throw failure('timeout'); throw error; }
    finally { if (pending.get(key) === job) pending.delete(key); }
  }

  return {
    onReady: callback => notify(() => callback({ supported_resolutions: SUPPORTED_RESOLUTIONS,
      supports_marks: false, supports_timescale_marks: false, supports_time: false })),
    searchSymbols: (_input, _exchange, _type, callback) => notify(() => callback([])),
    resolveSymbol: (_name, onResolve) => notify(() => onResolve({
      ticker: token.address + '-' + chainSlug(token.chain), name: token.symbol || 'TOKEN',
      description: (token.symbol || 'TOKEN') + ' · AVE', type: 'crypto', session: '24x7',
      timezone: 'Asia/Shanghai', exchange: 'AVE', listed_exchange: 'AVE', format: 'price',
      minmov: 1, pricescale: 1000000000000, has_intraday: true, has_daily: false,
      has_weekly_and_monthly: false, supported_resolutions: SUPPORTED_RESOLUTIONS,
      volume_precision: 2, data_status: 'streaming'
    })),
    getBars: async (_symbol, resolution, period, onHistory, onError) => {
      const interval = intervalNumber(resolution);
      const status = (state, extra = {}) => onStatus?.({ state, interval, firstDataRequest: period.firstDataRequest === true, ...extra });
      try {
        if (onStatus) notify(() => status('loading'));
        const step = interval * 60000;
        const end = Number(period.to) * 1000;
        if (!Number.isFinite(end) || end <= 0) throw Error('period');
        const to = Math.floor(Math.min(end, now()) / step) * step;
        const requested = Number(period.countBack);
        const count = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 3000) : 300;
        let current = await page(interval), loaded = 1, byTime = new Map();
        if (current.rows.length && to <= current.rows[0].time && !current.historyExhausted) {
          current = await page(interval, to); loaded++;
        }
        for (;;) {
          for (const row of current.rows) if (row.time < to) byTime.set(row.time, row);
          if (byTime.size >= count || current.historyExhausted) break;
          if (loaded >= MAX_HISTORY_PAGES) break;
          const cursor = byTime.size ? Math.min(...byTime.keys()) : to;
          if (cursor <= 0) throw Error('history');
          const older = await page(interval, cursor);
          if (!older.historyExhausted && (!older.rows.length || older.rows[0].time >= cursor)) throw Error('history');
          current = older; loaded++;
        }
        assertAlive();
        // The library's screen-sized countBack is a minimum, not a cap.
        // Keep the already-fetched first page so 1m can fit the same genuine
        // launch history as 5m; later pans return only their requested count.
        const displayCount = period.firstDataRequest ? Math.max(count, INITIAL_HISTORY_BARS) : count;
        const visible = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-displayCount).map(row => ({ ...row }));
        const firstHistory = period.firstDataRequest ? visible.map(row => ({ ...row })) : null;
        // Empty history is conclusive only after an explicit upstream end;
        // network/budget failures go through onError, never fake noData.
        if (!visible.length && !current.historyExhausted) throw Error('history');
        notify(() => {
          onHistory(visible, { noData: !visible.length && current.historyExhausted });
          if (alive()) status(visible.length ? 'ready' : 'empty', { source: current.source });
          if (firstHistory?.length && alive()) onFirstHistory({ interval, rows: firstHistory });
        });
      } catch (error) {
        if (error.message !== 'closed') notify(() => {
          // The library otherwise calls every data failure a "symbol error".
          // Keep its error callback truthful and opaque, and separately give
          // our own UI a safe, actionable state without raw upstream details.
          onError('AVE_DATA_UNAVAILABLE');
          if (alive()) status('error', { reason: error.chartReason
            || (['schema', 'identity', 'source', 'period', 'history'].includes(error.message) ? 'response' : 'transport'),
          retryAt: error.retryAt || 0 });
        });
      }
    },
    subscribeBars: (_symbol, resolution, onRealtime, uid) => {
      clearIntervalImpl(subscriptions.get(uid));
      const interval = intervalNumber(resolution);
      // The first streaming update must not go backwards behind candles
      // already handed to the chart during its initial history request.
      let lastTime = pages.get(interval + ':latest')?.rows.at(-1)?.time || 0;
      const timer = setIntervalImpl(() => {
        if (!alive() || subscriptions.get(uid) !== timer) return;
        void page(interval, undefined, { fresh: true }).then(value => {
          if (!alive() || subscriptions.get(uid) !== timer) return;
          const last = value.rows.at(-1);
          if (last && last.time >= lastTime) { lastTime = last.time; onRealtime({ ...last }); }
          if (onStatus) notify(() => onStatus({ state: 'ready', interval, firstDataRequest: false,
            realtime: true, source: value.source }));
        }).catch(error => {
          if (!alive() || subscriptions.get(uid) !== timer || !onStatus) return;
          // A refreshed head from another provider/pool may not be appended
          // to the current chart. Ask for a clean, explicit chart reload.
          notify(() => onStatus({ state: 'error', interval, firstDataRequest: error.message === 'source',
            realtime: true, reason: error.message === 'source' ? 'source'
              : error.chartReason || (['schema', 'identity', 'period', 'history'].includes(error.message) ? 'response' : 'transport'),
            retryAt: error.retryAt || 0 }));
        });
      }, 60000);
      subscriptions.set(uid, timer);
    },
    unsubscribeBars: uid => { clearIntervalImpl(subscriptions.get(uid)); subscriptions.delete(uid); },
    destroy: () => {
      destroyed = true; controller.abort(); for (const timer of subscriptions.values()) clearIntervalImpl(timer);
      subscriptions.clear(); pages.clear(); sources.clear(); pending.clear();
    }
  };
}
