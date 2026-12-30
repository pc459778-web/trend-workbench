import { normalizePoolAddress, normalizeTokenAddress } from './address.mjs';

const ORIGIN = 'https://api.geckoterminal.com/api/v2';
const NETWORKS = Object.freeze({ bsc: 'bsc', eth: 'eth', base: 'base', sol: 'solana', robinhood: 'robinhood' });
const HISTORY_LIMIT = 900;
const fail = code => Object.assign(new Error(code), { code });
const number = value => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '') && Number.isFinite(Number(value)) ? Number(value) : null;
const defaultPause = (ms, signal) => new Promise((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(fail('GECKO_ABORTED')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
});
const pauseWithAbort = (pause, ms, signal) => new Promise((resolve, reject) => {
  const finish = (fn, value) => { signal?.removeEventListener('abort', abort); fn(value); };
  const abort = () => finish(reject, fail('GECKO_ABORTED'));
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) return abort();
  Promise.resolve().then(() => pause(ms, signal)).then(value => finish(resolve, value), error => finish(reject, error));
});
function retryClock(value, now) {
  const text = String(value || '').trim();
  const seconds = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
  const parsed = seconds === null ? Date.parse(text) : now + Math.ceil(seconds * 1000);
  return Number.isSafeInteger(parsed) && parsed > now && parsed <= 8640000000000000 ? parsed : now + 60000;
}
function provenPool(row, chain, address) {
  const network = NETWORKS[chain], decode = (value, normalize) => typeof value === 'string' && value.startsWith(network + '_')
    ? normalize(chain, value.slice(network.length + 1)) : null;
  const declared = row?.attributes?.address, id = row?.id;
  const fromId = id === undefined ? null : decode(id, normalizePoolAddress);
  const pool = declared === undefined ? fromId : normalizePoolAddress(chain, declared);
  if (!pool || id !== undefined && (!fromId || fromId !== pool)) return null;
  const related = ['base_token', 'quote_token'].map(name => row?.relationships?.[name]?.data?.id).filter(value => value !== undefined);
  if (!related.length) return null;
  const tokens = related.map(value => decode(value, normalizeTokenAddress));
  return tokens.every(Boolean) && tokens.includes(address) ? pool : null;
}

// Public, read-only fallback used only when the requested AVE candle series is
// missing or unavailable. It never accepts a host or URL from the browser.
export class GeckoOhlcv {
  constructor({ fetchImpl = fetch, now = Date.now, pause = defaultPause, minGapMs = 2200 } = {}) {
    this.fetch = fetchImpl; this.now = now; this.pause = pause; this.minGapMs = minGapMs;
    this.nextAt = 0; this.cooldownUntil = 0; this.tail = Promise.resolve(); this.poolCache = new Map();
  }
  supports(chain) { return Boolean(NETWORKS[chain]); }
  async request(path, signal) {
    const operation = this.tail.then(async () => {
      if (this.cooldownUntil > this.now()) throw Object.assign(fail('GECKO_RATE_LIMITED'), { retryAt: this.cooldownUntil });
      while (this.nextAt > this.now()) await pauseWithAbort(this.pause, Math.min(this.nextAt - this.now(), 3600000), signal);
      if (signal?.aborted) throw fail('GECKO_ABORTED');
      this.nextAt = this.now() + this.minGapMs;
      const timeout = AbortSignal.timeout(12000), combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response;
      try { response = await this.fetch(ORIGIN + path, { method: 'GET', headers: { Accept: 'application/json' }, redirect: 'error', credentials: 'omit', signal: combined }); }
      catch (error) { if (combined.aborted) throw fail(signal?.aborted ? 'GECKO_ABORTED' : 'GECKO_TIMEOUT'); throw error; }
      if (response.status === 429) {
        this.cooldownUntil = retryClock(response.headers.get('retry-after'), this.now());
        this.nextAt = Math.max(this.nextAt, this.cooldownUntil);
        throw Object.assign(fail('GECKO_RATE_LIMITED'), { retryAt: this.cooldownUntil });
      }
      if (!response.ok) throw fail('GECKO_UPSTREAM');
      if (Number(response.headers.get('content-length')) > 1_000_000) throw fail('GECKO_SIZE');
      let body = '';
      try {
        for await (const chunk of response.body) {
          body += Buffer.from(chunk).toString('utf8');
          if (Buffer.byteLength(body) > 1_000_000) throw fail('GECKO_SIZE');
        }
      } catch (error) {
        if (combined.aborted) throw fail(signal?.aborted ? 'GECKO_ABORTED' : 'GECKO_TIMEOUT');
        throw error;
      }
      if (combined.aborted) throw fail(signal?.aborted ? 'GECKO_ABORTED' : 'GECKO_TIMEOUT');
      try { return JSON.parse(body); } catch { throw fail('GECKO_SCHEMA'); }
    });
    this.tail = operation.catch(() => {});
    return operation;
  }
  async pool(chain, address, signal) {
    const key = chain + ':' + address, cached = this.poolCache.get(key);
    if (cached && this.now() - cached.at < 10 * 60000) return cached.address;
    const network = NETWORKS[chain];
    const raw = await this.request('/networks/' + network + '/tokens/' + encodeURIComponent(address) + '/pools?page=1', signal);
    const rows = Array.isArray(raw?.data) && raw.data.length <= 20 ? raw.data : null;
    if (!rows) throw fail('GECKO_SCHEMA');
    if (!rows.length) throw fail('GECKO_UNAVAILABLE');
    let pool = null;
    for (const row of rows) {
      pool = provenPool(row, chain, address); if (pool) break;
    }
    if (!pool) throw fail('GECKO_SCHEMA');
    for (const [cachedKey, value] of this.poolCache) if (this.now() - value.at >= 10 * 60000) this.poolCache.delete(cachedKey);
    if (this.poolCache.size >= 128 && !this.poolCache.has(key)) this.poolCache.delete(this.poolCache.keys().next().value);
    this.poolCache.set(key, { address: pool, at: this.now() }); return pool;
  }
  async chartKlines(chain, value, { interval, signal, before, poolAddress: requestedPool } = {}) {
    if (!this.supports(chain) || ![1,5,15,60].includes(interval)) throw fail('GECKO_INPUT');
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0
      || before % (interval * 60000) !== 0 || before > this.now())) throw fail('GECKO_INPUT');
    const pinnedPool = requestedPool === undefined ? null : normalizePoolAddress(chain, requestedPool);
    if (requestedPool !== undefined && (before === undefined || !pinnedPool)) throw fail('GECKO_INPUT');
    const address = normalizeTokenAddress(chain, value); if (!address) throw fail('GECKO_INPUT');
    // A historical page keeps the already chosen pool even after the normal
    // head-refresh TTL; a new pool must not be spliced into older candles.
    const historyPool = before === undefined ? null : this.poolCache.get(chain + ':' + address);
    const poolAddress = pinnedPool || historyPool?.address || await this.pool(chain, address, signal), network = NETWORKS[chain];
    const timeframe = interval === 60 ? 'hour' : 'minute', aggregate = interval === 60 ? 1 : interval;
    const query = '?aggregate=' + aggregate + '&limit=' + HISTORY_LIMIT + '&currency=usd&include_empty_intervals=false&token=' + encodeURIComponent(address)
      + (before === undefined ? '' : '&before_timestamp=' + before / 1000);
    const raw = await this.request('/networks/' + network + '/pools/' + encodeURIComponent(poolAddress) + '/ohlcv/' + timeframe + query, signal);
    const source = raw?.data?.attributes?.ohlcv_list;
    if (!Array.isArray(source) || source.length > 1000) throw fail('GECKO_SCHEMA');
    const closedBefore = Math.min(before ?? Infinity, Math.floor(this.now() / (interval * 60000)) * interval * 60000), byTime = new Map();
    for (const point of source) {
      if (!Array.isArray(point) || point.length < 6 || !Number.isSafeInteger(point[0])) throw fail('GECKO_SCHEMA');
      const time = point[0] * 1000, open = number(point[1]), high = number(point[2]), low = number(point[3]), close = number(point[4]), volume = number(point[5]);
      if (!Number.isSafeInteger(time) || time <= 0 || time % (interval * 60000) !== 0 || ![open,high,low,close].every(n => n !== null && n > 0)
        || volume === null || volume < 0 || low > Math.min(open,close) || high < Math.max(open,close) || byTime.has(time)) throw fail('GECKO_SCHEMA');
      if (time >= closedBefore) continue;
      byTime.set(time, { time, open, high, low, close, volume });
    }
    const list = [...byTime.values()].sort((a,b) => a.time-b.time);
    return { list, capturedAt: this.now(), sourceUpdatedAt: list.length ? list.at(-1).time + interval * 60000 : null,
      volumeUnit: 'usd', source: 'GeckoTerminal', poolAddress,
      historyLimit: HISTORY_LIMIT, historyExhausted: source.length < HISTORY_LIMIT };
  }
}
