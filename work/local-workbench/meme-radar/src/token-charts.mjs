import { normalizeTokenAddress } from './address.mjs';

const entryKey = (kind, query) => [kind, query.chain, query.address, query.interval,
  ...(query.before === undefined ? [] : [query.before])].join(':');
const changed = () => Object.assign(new Error('chart_generation_changed'), { code: 'AVE_CHANGED' });
const timedOut = source => Object.assign(new Error('chart_request_timeout'), { code: source === 'GeckoTerminal' ? 'GECKO_TIMEOUT' : 'AVE_TIMEOUT' });
const PUBLIC_ERROR_CODES = new Set(['AVE_AUTH', 'AVE_CONFIG', 'AVE_DISABLED', 'AVE_FEATURE_AUTH', 'AVE_CHAIN_UNSUPPORTED',
  'AVE_BUDGET', 'AVE_QUOTA', 'AVE_HOURLY_BUDGET', 'AVE_TOTAL_BUDGET', 'AVE_BUDGET_STORE',
  'AVE_RATE_LIMITED', 'AVE_RATE_LIMIT', 'AVE_DISCOVERY_RESERVE', 'AVE_BUSY', 'AVE_WAIT', 'AVE_CHANGED', 'AVE_ABORTED',
  'AVE_NETWORK', 'AVE_CONNECT', 'AVE_TIMEOUT', 'AVE_UPSTREAM', 'AVE_SCHEMA', 'AVE_SIZE',
  'GECKO_ABORTED', 'GECKO_RATE_LIMITED', 'GECKO_UPSTREAM', 'GECKO_SIZE', 'GECKO_SCHEMA', 'GECKO_UNAVAILABLE', 'GECKO_TIMEOUT']);
const TRANSPORT_FALLBACK_CODES = new Set(['AVE_NETWORK', 'AVE_CONNECT', 'AVE_TIMEOUT', 'AVE_UPSTREAM']);
const positiveClock = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
const errorState = code => ['AVE_AUTH', 'AVE_CONFIG', 'AVE_DISABLED'].includes(code) ? 'credentials'
  : ['AVE_BUDGET', 'AVE_QUOTA', 'AVE_HOURLY_BUDGET', 'AVE_TOTAL_BUDGET', 'AVE_BUDGET_STORE'].includes(code) ? 'budget'
  : ['AVE_RATE_LIMITED', 'AVE_RATE_LIMIT', 'AVE_DISCOVERY_RESERVE', 'AVE_BUSY', 'AVE_WAIT', 'GECKO_RATE_LIMITED'].includes(code) ? 'waiting'
  : ['AVE_CHAIN_UNSUPPORTED', 'AVE_FEATURE_AUTH', 'GECKO_UNAVAILABLE'].includes(code) ? 'unavailable' : 'retry';
const view = (entry, ttl, now, missingState = 'waiting') => ({ state: entry?.loading ? 'loading' : entry?.state || missingState, data: entry?.data ?? null,
  stale: !!entry?.data && now - entry.at >= ttl, retryAt: entry?.retryAt || 0,
  errorCode: PUBLIC_ERROR_CODES.has(entry?.errorCode) ? entry.errorCode : null, startedAt: entry?.startedAt || 0 });

// On-demand only. Every upstream read uses the scanner's existing client,
// serializer, rate recovery and durable CU accounting. No second API key.
export class TokenCharts {
  constructor({ market, fallback = null, chains, now = Date.now, requestTimeoutMs = 30000 }) {
    if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 30000) throw new Error('INPUT');
    this.market = market; this.chains = new Set(chains); this.now = now;
    this.requestTimeoutMs = requestTimeoutMs;
    this.fallback = fallback; this.entries = new Map(); this.epoch = market.keyEpoch; this.active = 0;
  }
  read(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || !['address,chain,interval', 'address,before,chain,interval', 'address,chain,includeHolders,interval'].includes(Object.keys(body).sort().join(','))
      || Object.hasOwn(body, 'includeHolders') && body.includeHolders !== true
      || !this.chains.has(body.chain) || ![1,5,15,60].includes(body.interval)) throw new Error('INPUT');
    if (Object.hasOwn(body, 'before') && (!Number.isSafeInteger(body.before) || body.before <= 0
      || body.before % (body.interval * 60000) !== 0 || body.before > this.now())) throw new Error('INPUT');
    const address = normalizeTokenAddress(body.chain, body.address);
    if (!address) throw new Error('INPUT');
    if (this.epoch !== this.market.keyEpoch) {
      for (const entry of this.entries.values()) entry.controller?.abort();
      this.entries.clear(); this.epoch = this.market.keyEpoch;
    }
    const query = { chain: body.chain, address, interval: body.interval,
      ...(Object.hasOwn(body, 'before') ? { before: body.before } : {}) };
    const chart = this.part('candles', query, 60000);
    // The official bubble iframe has its own data connection. Candle reads
    // never spend another ten CU on an unused holder list. Explicit local
    // research clients may request it once with includeHolders:true; later
    // candle/interval/history reads only expose that independently cached data.
    const holderQuery = { chain: body.chain, address, interval: 0 };
    const holders = body.includeHolders === true ? this.part('holders', holderQuery, 300000)
      : view(this.entries.get(entryKey('holders', holderQuery)), 300000, this.now(), 'not_requested');
    return { ...query, source: chart.data?.source || 'AVE', execution: false, chart, holders };
  }
  part(kind, query, ttl) {
    const key = entryKey(kind, query);
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= 40) {
        const idle = [...this.entries].find(([,v]) => !v.loading);
        if (idle) this.entries.delete(idle[0]);
      }
      entry = { data: null, at: 0, retryAt: 0, loading: false, state: 'waiting', errorCode: null, startedAt: 0 };
      if (this.entries.size < 40) this.entries.set(key, entry);
    }
    if (!entry.loading && this.now() >= entry.retryAt && (!entry.at || this.now() - entry.at >= ttl)
      && this.active < 4 && this.entries.get(key) === entry) {
      entry.loading = true; entry.errorCode = null; entry.startedAt = this.now(); this.active++;
      // Queue waits and unavailable upstreams are bounded; a closed browser
      // cannot accumulate an unbounded background request queue.
      entry.controller = new AbortController();
      const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(this.requestTimeoutMs)]);
      const options = { signal, interval: query.interval,
        ...(query.before === undefined ? {} : { before: query.before }) };
      const epoch = this.epoch;
      const current = () => epoch === this.market.keyEpoch && epoch === this.epoch && this.entries.get(key) === entry;
      let requestSource = 'AVE';
      const check = () => { if (!current()) throw changed(); if (signal.aborted) throw timedOut(requestSource); };
      let onTimeout;
      const deadline = new Promise((_, reject) => {
        onTimeout = () => reject(timedOut(requestSource));
        signal.addEventListener('abort', onTimeout, { once: true });
      });
      // A history page follows the head's source, never an opportunistic mix
      // of AVE and another pool feed. Without a cached head, use AVE only.
      const headData = query.before === undefined ? null
        : this.entries.get(entryKey('candles', { ...query, before: undefined }))?.data;
      const headSource = headData?.source;
      const operation = Promise.resolve().then(async () => {
        check();
        if (kind !== 'candles') return this.market.topHolders(query.chain, query.address, options);
        if (query.before !== undefined && headSource === 'GeckoTerminal' && this.fallback?.supports(query.chain)) {
          check(); requestSource = 'GeckoTerminal'; return this.fallback.chartKlines(query.chain, query.address, { ...options,
            ...(headData.poolAddress ? { poolAddress: headData.poolAddress } : {}) });
        }
        let primary, primaryError;
        try { primary = await this.market.chartKlines(query.chain, query.address, options); }
        catch (error) { primaryError = error; }
        check();
        // Authorization, feature access, budgets and safety/schema failures
        // must remain visible. A public fallback is never an auth/quota bypass.
        if (primaryError && !TRANSPORT_FALLBACK_CODES.has(primaryError.code)) throw primaryError;
        if (query.before !== undefined) return primary ?? Promise.reject(primaryError);
        if (primary?.list?.length || !this.fallback?.supports(query.chain)) return primary ?? Promise.reject(primaryError);
        check();
        try { requestSource = 'GeckoTerminal'; return await this.fallback.chartKlines(query.chain, query.address, options); }
        catch (error) {
          check();
          // An empty primary is not a successful refresh of a real older
          // chart when the fallback also failed. Preserve the stale data.
          if (primary && !entry.data) return primary;
          throw primaryError || error;
        }
      });
      Promise.race([operation, deadline]).then(value => {
        if (!current()) return;
        if (signal.aborted) throw timedOut(requestSource);
        const data = kind === 'candles' ? {
          list: value.list.map(({time,open,high,low,close,volume}) => ({time,open,high,low,close,volume})),
          capturedAt: value.capturedAt, sourceUpdatedAt: value.sourceUpdatedAt, volumeUnit: value.volumeUnit,
          source: value.source === 'GeckoTerminal' ? 'GeckoTerminal' : 'AVE',
          ...(typeof value.historyExhausted === 'boolean' ? { historyExhausted: value.historyExhausted } : {}),
          ...(Number.isSafeInteger(value.historyLimit) && value.historyLimit > 0 ? { historyLimit: value.historyLimit } : {}),
          ...(value.source === 'GeckoTerminal' && typeof value.poolAddress === 'string' ? { poolAddress: value.poolAddress } : {})
        } : { rows: value.holders.map(({address,ratio,balanceUsd,amount,label,category}) => ({address,ratio,balanceUsd,amount,label,category})),
          capturedAt: value.capturedAt, coverageRatio: value.coverageRatio,
          relationshipsAvailable: value.relationshipsAvailable === true, labelsAvailable: value.labelsAvailable === true };
        if (kind === 'candles' && query.before === undefined
          && ((entry.data?.source || 'AVE') !== data.source || entry.data?.poolAddress !== data.poolAddress)) {
          // A refreshed head may recover AVE or select another fallback pool.
          // Its old pages are not interchangeable, even within their TTL.
          // Removing pending pages also makes their current() guard fail.
          for (const [pageKey, page] of this.entries) if (pageKey.startsWith(key + ':')) {
            page.controller?.abort(); this.entries.delete(pageKey);
          }
        }
        entry.at = this.now(); entry.retryAt = 0; entry.errorCode = null; entry.data = data;
        entry.state = 'ready';
      }).catch(error => {
        if (!current()) return;
        const code = PUBLIC_ERROR_CODES.has(error?.code) ? error.code : requestSource === 'GeckoTerminal' ? 'GECKO_UPSTREAM' : 'AVE_UPSTREAM';
        entry.errorCode = code; entry.state = errorState(code);
        const now = this.now();
        const retryAt = Math.max(positiveClock(error?.retryAt), positiveClock(this.market.nextAllowedAt),
          positiveClock(error?.retryAfterMs) ? now + positiveClock(error.retryAfterMs) : 0);
        entry.retryAt = retryAt > now ? retryAt : now + 60000;
      }).finally(() => { signal.removeEventListener('abort', onTimeout); entry.loading = false; this.active--; });
    } else if (!entry.loading && this.active >= 4 && !entry.data && !entry.retryAt) {
      // This local queue state is not proof of missing token history.
      entry.state = 'waiting'; entry.errorCode = 'AVE_BUSY';
    }
    return view(entry, ttl, this.now());
  }
}
