// lib/crypto-sources.ts
var CryptoDataError = class extends Error {
  status;
  upstreamStatus;
  constructor(message, status = 502, upstreamStatus) {
    super(message);
    this.name = "CryptoDataError";
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
};
var intervals = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
var labels = { binance: "Binance", okx: "OKX", bitget: "Bitget", bybit: "Bybit", kraken: "Kraken" };
var minutes = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080, "1M": 0 };
var okxBars = { "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "1H", "4h": "4H", "1d": "1Dutc", "1w": "1Wutc", "1M": "1Mutc" };
var bitgetBars = { "1m": "1min", "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h", "4h": "4h", "1d": "1Dutc", "1w": "1Wutc", "1M": "1Mutc" };
var bybitBars = { "1m": "1", "5m": "5", "15m": "15", "30m": "30", "1h": "60", "4h": "240", "1d": "D", "1w": "W", "1M": "M" };
var names = { BTC: "\u6BD4\u7279\u5E01 Bitcoin", ETH: "\u4EE5\u592A\u574A Ethereum", SOL: "Solana", BNB: "BNB", DOGE: "\u72D7\u72D7\u5E01 Dogecoin", XRP: "XRP", ADA: "Cardano", AVAX: "Avalanche", LINK: "Chainlink", SUI: "Sui" };
var alias = (value) => value === "XBT" ? "BTC" : value === "XDG" ? "DOGE" : value;
var record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var rows = (value) => Array.isArray(value) ? value.filter(Array.isArray) : [];
function canonical(input) {
  const value = input.trim().toUpperCase().replace(/[\/-]/g, "");
  if (!/^[A-Z0-9]{4,30}$/.test(value)) throw new CryptoDataError("\u8BF7\u8F93\u5165\u73B0\u8D27\u4EA4\u6613\u5BF9\uFF0C\u4F8B\u5982 BTCUSDT\u3002", 400);
  return value;
}
function clean(input) {
  const valid2 = input.filter((c) => [c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) && c.time > 0 && c.low > 0 && c.volume >= 0 && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close));
  return [...new Map(valid2.map((c) => [c.time, c])).values()].sort((a, b) => a.time - b.time);
}
function instrument(pair, provider) {
  return { id: `crypto:${pair.symbol}`, symbol: pair.symbol, name: names[pair.base] || `${pair.base} / ${pair.quote}`, market: "crypto", exchange: labels[provider], currency: pair.quote };
}
function currentPeriodStart(interval, at) {
  const date = new Date(at);
  if (interval === "1M") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1e3;
  if (interval === "1w") return (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - (date.getUTCDay() + 6) % 7 * 864e5) / 1e3;
  const seconds3 = minutes[interval] * 60;
  return Math.floor(at / 1e3 / seconds3) * seconds3;
}
function deeperCurrentHistory(a, b) {
  const latest = a.candles.at(-1).time - b.candles.at(-1).time;
  if (latest !== 0) return latest > 0 ? a : b;
  const complete = a.candles.filter((c) => c.closed !== false).length - b.candles.filter((c) => c.closed !== false).length;
  if (complete !== 0) return complete > 0 ? a : b;
  return a.candles.length >= b.candles.length ? a : b;
}
function aggregateCryptoMonths(daily, now = Date.now()) {
  const groups = /* @__PURE__ */ new Map();
  for (const c of clean(daily)) {
    const d = new Date(c.time * 1e3), key = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1e3;
    const group = groups.get(key) || [];
    group.push(c);
    groups.set(key, group);
  }
  return [...groups].flatMap(([start, bars]) => {
    if (bars[0].time !== start || bars.some((b, i) => i > 0 && b.time - bars[i - 1].time !== 86400)) return [];
    const d = new Date(start * 1e3), end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1e3;
    const complete = end * 1e3 <= now && bars.at(-1).time + 86400 === end && bars.every((b) => b.closed !== false);
    if (end * 1e3 <= now && !complete) return [];
    return [{ time: start, open: bars[0].open, high: Math.max(...bars.map((b) => b.high)), low: Math.min(...bars.map((b) => b.low)), close: bars.at(-1).close, volume: bars.reduce((sum, b) => sum + b.volume, 0), closed: complete }];
  });
}
function createCryptoClient(fetcher = (url, init) => fetch(url, init), now = Date.now) {
  const directories = /* @__PURE__ */ new Map();
  const cooldowns = /* @__PURE__ */ new Map();
  let routeVersion = 0;
  function resetMarketNetworkFailures2() {
    routeVersion++;
    for (const [provider, entry] of cooldowns) if (entry.error.upstreamStatus !== 429) cooldowns.delete(provider);
  }
  let lastGood;
  let lastGoodMonthly;
  function order(interval) {
    if (interval === "1M") {
      const native = ["binance", "okx", "bitget", "bybit"];
      return [...lastGoodMonthly && native.includes(lastGoodMonthly) ? [lastGoodMonthly, ...native.filter((p) => p !== lastGoodMonthly)] : native, "kraken"];
    }
    const all = ["binance", "okx", "kraken", "bitget", "bybit"];
    return lastGood ? [lastGood, ...all.filter((p) => p !== lastGood)] : all;
  }
  async function get(provider, url, signal) {
    const cooldown = cooldowns.get(provider);
    if (cooldown && cooldown.until > now()) throw cooldown.error;
    const requestRoute = routeVersion;
    const controller = new AbortController(), abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 6500);
    try {
      const response = await fetcher(url, { signal: controller.signal, credentials: "omit", headers: { Accept: "application/json" } });
      if (!response.ok) {
        if (response.status === 400) {
          const body = record(await response.json().catch(() => null));
          if (provider === "binance" && body.code === -1121 || provider === "bitget" && body.code === "40034") {
            throw new CryptoDataError(`${labels[provider]} \u672A\u6536\u5F55\u8BE5\u4EA4\u6613\u5BF9`, 404, 400);
          }
        }
        const error = new CryptoDataError(`${labels[provider]} \u8FD4\u56DE HTTP ${response.status}`, response.status === 404 ? 404 : 502, response.status);
        if (response.status === 429 || requestRoute === routeVersion && [403, 451].includes(response.status)) {
          let delay = response.status === 429 ? 6e4 : 3e5;
          const retry = response.headers.get("retry-after");
          if (retry && response.status === 429) {
            const wait = /^\d+$/.test(retry) ? Number(retry) * 1e3 : Date.parse(retry) - now();
            if (Number.isFinite(wait) && wait >= 0) delay = wait;
          }
          cooldowns.set(provider, { until: now() + delay, error });
        }
        throw error;
      }
      return await response.json();
    } catch (error) {
      if (signal?.aborted) throw new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError");
      if (error instanceof CryptoDataError) throw error;
      throw new CryptoDataError(`${labels[provider]} \u8FDE\u63A5\u8D85\u65F6\u6216\u6570\u636E\u683C\u5F0F\u5F02\u5E38`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  async function directory(provider, signal, symbol, hint) {
    const waitForCaller = (value2) => {
      if (!signal) return value2;
      if (signal.aborted) return Promise.reject(new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError"));
      return new Promise((resolve, reject) => {
        const abort = () => {
          signal.removeEventListener("abort", abort);
          reject(new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError"));
        };
        signal.addEventListener("abort", abort, { once: true });
        value2.then((result) => {
          signal.removeEventListener("abort", abort);
          resolve(result);
        }, (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        });
      });
    };
    const lookup = provider === "okx" ? hint ? `${hint.base}-${hint.quote}` : void 0 : symbol;
    const key = `${provider}:${lookup || "*"}`;
    const cached2 = directories.get(key);
    if (cached2 && cached2.expires > now()) return waitForCaller(cached2.value);
    const parameter = lookup ? encodeURIComponent(lookup) : "";
    const value = (async () => {
      let result = [];
      if (provider === "binance") {
        const payload = record(await get(provider, "https://data-api.binance.vision/api/v3/exchangeInfo?showPermissionSets=false" + (parameter ? "&symbol=" + parameter : "")));
        if (!Array.isArray(payload.symbols)) throw new CryptoDataError("Binance \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        result = (Array.isArray(payload.symbols) ? payload.symbols : []).flatMap((item) => {
          const r = record(item);
          return r.status === "TRADING" && r.isSpotTradingAllowed !== false && typeof r.symbol === "string" && typeof r.baseAsset === "string" && typeof r.quoteAsset === "string" && r.symbol === r.baseAsset + r.quoteAsset ? [{ symbol: r.symbol, base: r.baseAsset, quote: r.quoteAsset, providerId: r.symbol }] : [];
        });
      } else if (provider === "okx") {
        const payload = record(await get(provider, "https://www.okx.com/api/v5/public/instruments?instType=SPOT" + (parameter ? "&instId=" + parameter : "")));
        if (lookup && payload.code === "51001") return [];
        if (payload.code !== "0" || !Array.isArray(payload.data)) throw new CryptoDataError("OKX \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        result = (Array.isArray(payload.data) ? payload.data : []).flatMap((item) => {
          const r = record(item);
          return r.state === "live" && typeof r.baseCcy === "string" && typeof r.quoteCcy === "string" && typeof r.instId === "string" && r.instId === `${r.baseCcy}-${r.quoteCcy}` ? [{ symbol: r.baseCcy + r.quoteCcy, base: r.baseCcy, quote: r.quoteCcy, providerId: r.instId }] : [];
        });
      } else if (provider === "bitget") {
        const payload = record(await get(provider, "https://api.bitget.com/api/v2/spot/public/symbols" + (parameter ? "?symbol=" + parameter : "")));
        if (payload.code !== "00000" || !Array.isArray(payload.data)) throw new CryptoDataError("Bitget \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        result = (Array.isArray(payload.data) ? payload.data : []).flatMap((item) => {
          const r = record(item);
          return r.status === "online" && typeof r.symbol === "string" && typeof r.baseCoin === "string" && typeof r.quoteCoin === "string" && r.symbol === r.baseCoin.toUpperCase() + r.quoteCoin.toUpperCase() ? [{ symbol: r.symbol, base: r.baseCoin.toUpperCase(), quote: r.quoteCoin.toUpperCase(), providerId: r.symbol }] : [];
        });
      } else if (provider === "bybit") {
        const payload = record(await get(provider, "https://api.bybit.com/v5/market/instruments-info?category=spot" + (parameter ? "&symbol=" + parameter : "")));
        const data = record(payload.result);
        if (payload.retCode !== 0 || data.category !== "spot" || !Array.isArray(data.list)) throw new CryptoDataError("Bybit \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        result = (Array.isArray(data.list) ? data.list : []).flatMap((item) => {
          const r = record(item);
          return r.status === "Trading" && typeof r.symbol === "string" && typeof r.baseCoin === "string" && typeof r.quoteCoin === "string" && r.symbol === r.baseCoin + r.quoteCoin ? [{ symbol: r.symbol, base: r.baseCoin, quote: r.quoteCoin, providerId: r.symbol }] : [];
        });
      } else {
        const payload = record(await get(provider, "https://api.kraken.com/0/public/AssetPairs" + (parameter ? "?pair=" + parameter : "")));
        if (lookup && Array.isArray(payload.error) && payload.error.includes("EQuery:Unknown asset pair")) return [];
        if (Array.isArray(payload.error) && payload.error.length) throw new CryptoDataError("Kraken \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        if (!payload.result || Array.isArray(payload.result) || typeof payload.result !== "object") throw new CryptoDataError("Kraken \u73B0\u8D27\u76EE\u5F55\u6682\u4E0D\u53EF\u7528\u3002");
        result = Object.entries(record(payload.result)).flatMap(([key2, item]) => {
          const r = record(item), parts = typeof r.wsname === "string" ? r.wsname.split("/") : [];
          if (parts.length !== 2 || r.status && r.status !== "online") return [];
          const base = alias(parts[0]), quote = alias(parts[1]);
          return [{ symbol: base + quote, base, quote, providerId: typeof r.altname === "string" ? r.altname : key2, responseId: key2 }];
        });
      }
      result = result.filter((r) => /^[A-Z0-9]{4,30}$/.test(r.symbol) && /^[A-Z0-9-]+$/.test(r.providerId));
      if (!lookup && !result.length) throw new CryptoDataError(`${labels[provider]} \u672A\u8FD4\u56DE\u6709\u6548\u73B0\u8D27\u76EE\u5F55\u3002`);
      return result;
    })().catch((error) => {
      if (lookup && error instanceof CryptoDataError && error.status === 404 && error.upstreamStatus === 400) return [];
      if (directories.get(key)?.value === value) directories.delete(key);
      throw error;
    });
    directories.delete(key);
    if (directories.size >= 256) directories.delete(directories.keys().next().value);
    directories.set(key, { expires: now() + 30 * 6e4, value });
    return waitForCaller(value);
  }
  async function candlesFor(provider, pair, interval, limit, signal, callerSignal, before) {
    const historical = before !== void 0;
    function readPage(payload2) {
      if (historical && (!Array.isArray(payload2) || payload2.some((row) => !Array.isArray(row) || row.length < 6 || row.slice(0, 6).some((v) => v == null || v === "")))) throw new CryptoDataError("\u5386\u53F2\u884C\u60C5\u683C\u5F0F\u4E0D\u5B8C\u6574\u3002");
      return rows(payload2);
    }
    const observed = (input) => {
      const parsed2 = clean(input).filter((c) => c.time * 1e3 <= now());
      if (historical && parsed2.some((c) => c.time !== currentPeriodStart(interval, c.time * 1e3))) throw new CryptoDataError("\u5386\u53F2K\u7EBF\u5468\u671F\u4E0D\u5339\u914D\u3002");
      const eligible = before === void 0 ? parsed2 : parsed2.filter((c) => c.time < before && c.closed === true);
      if (historical && input.length && !eligible.length) throw new CryptoDataError("\u5386\u53F2\u884C\u60C5\u672A\u8FD4\u56DE\u6E38\u6807\u4E4B\u524D\u7684\u6709\u6548K\u7EBF\u3002");
      return eligible;
    };
    if (provider === "bitget" || provider === "bybit") {
      let raw2;
      if (provider === "bitget") {
        const resource = historical ? "history-candles" : "candles";
        const cursor = before === void 0 ? "" : `&endTime=${before * 1e3 - 1}`;
        const payload2 = record(await get(provider, `https://api.bitget.com/api/v2/spot/market/${resource}?symbol=${encodeURIComponent(pair.providerId)}&granularity=${bitgetBars[interval]}&limit=${historical ? Math.min(limit, 200) : limit}${cursor}`, signal));
        if (payload2.code !== "00000") throw new CryptoDataError(`Bitget \u6682\u65E0 ${pair.providerId} \u7684\u8BE5\u5468\u671F\u6570\u636E\u3002`, 404);
        raw2 = readPage(payload2.data);
      } else {
        const cursor = before === void 0 ? "" : `&end=${before * 1e3 - 1}`;
        const payload2 = record(await get(provider, `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(pair.providerId)}&interval=${bybitBars[interval]}&limit=${limit}${cursor}`, signal));
        const data2 = record(payload2.result);
        if (payload2.retCode !== 0 || data2.category !== "spot" || data2.symbol !== pair.providerId) throw new CryptoDataError("Bybit \u884C\u60C5\u54CD\u5E94\u7684\u73B0\u8D27\u4EA4\u6613\u5BF9\u4E0D\u5339\u914D\u3002");
        raw2 = readPage(data2.list);
      }
      const parsed2 = observed(raw2.map((r) => {
        const time = Number(r[0]) / 1e3, d = new Date(time * 1e3);
        const end = interval === "1M" ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : (time + minutes[interval] * 60) * 1e3;
        return { time, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]), closed: end <= now() - 2e3 };
      }));
      if (parsed2.some((c) => c.time !== currentPeriodStart(interval, c.time * 1e3))) throw new CryptoDataError(interval === "1M" ? `${labels[provider]} \u8FD4\u56DE\u7684\u65F6\u95F4\u4E0D\u662FUTC\u6708\u9996\uFF0C\u672A\u4F5C\u4E3A\u6708\u7EBF\u4F7F\u7528\u3002` : `${labels[provider]} \u8FD4\u56DE\u7684K\u7EBF\u65F6\u95F4\u4E0E\u6240\u9009\u5468\u671F\u4E0D\u7B26\u3002`);
      return parsed2.slice(-limit);
    }
    if (provider === "binance") {
      let accumulated = [], cursor = before === void 0 ? void 0 : before * 1e3 - 1;
      for (let page = 0; page < (historical ? 1 : 4) && accumulated.length < limit; page++) {
        const query = new URLSearchParams({ symbol: pair.providerId, interval, limit: String(Math.min(1e3, limit - accumulated.length)) });
        if (cursor !== void 0) query.set("endTime", String(cursor));
        let raw2;
        try {
          raw2 = readPage(await get(provider, `https://data-api.binance.vision/api/v3/klines?${query}`, signal));
        } catch (error) {
          if (callerSignal?.aborted || !accumulated.length) throw error;
          break;
        }
        if (!raw2.length) break;
        const parsed2 = observed(raw2.map((r) => ({ time: Number(r[0]) / 1e3, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]), closed: Number(r[6]) < now() - 2e3 })));
        accumulated = observed([...parsed2, ...accumulated]);
        const stamps = raw2.map((r) => Number(r[0])).filter((t) => Number.isFinite(t) && t > 0);
        const next = stamps.length ? Math.min(...stamps) - 1 : NaN;
        if (!Number.isFinite(next) || cursor !== void 0 && next >= cursor) break;
        cursor = next;
      }
      return accumulated.slice(-limit);
    }
    if (provider === "okx") {
      let accumulated = [], cursor = before === void 0 ? void 0 : before * 1e3;
      const resource = historical ? "history-candles" : "candles";
      for (let page = 0; page < (historical ? 1 : 4) && accumulated.length < limit; page++) {
        const query = new URLSearchParams({ instId: pair.providerId, bar: okxBars[interval], limit: String(Math.min(300, limit - accumulated.length + (cursor === void 0 ? 0 : 1))) });
        if (cursor !== void 0) query.set("after", String(cursor));
        let pageRows2;
        try {
          const payload2 = record(await get(provider, `https://www.okx.com/api/v5/market/${resource}?${query}`, signal));
          if (payload2.code !== "0") throw new CryptoDataError(`OKX \u6682\u65E0 ${pair.providerId} \u7684\u8BE5\u5468\u671F\u6570\u636E\u3002`, 404);
          pageRows2 = readPage(payload2.data);
        } catch (error) {
          if (callerSignal?.aborted || !accumulated.length) throw error;
          break;
        }
        if (!pageRows2.length) break;
        const parsed2 = observed(pageRows2.map((r) => ({ time: Number(r[0]) / 1e3, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[5]), closed: r[8] === "1" })));
        accumulated = observed([...parsed2, ...accumulated]);
        const stamps = pageRows2.map((r) => Number(r[0])).filter((t) => Number.isFinite(t) && t > 0);
        const next = stamps.length ? Math.min(...stamps) : NaN;
        if (!Number.isFinite(next) || cursor !== void 0 && next >= cursor) break;
        cursor = next;
      }
      return accumulated.slice(-limit);
    }
    const providerInterval = interval === "1M" ? 1440 : minutes[interval];
    const payload = record(await get(provider, `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair.providerId)}&interval=${providerInterval}`, signal));
    if (Array.isArray(payload.error) && payload.error.length) throw new CryptoDataError(`Kraken \u6682\u65E0 ${pair.providerId} \u7684\u8BE5\u5468\u671F\u6570\u636E\u3002`, 404);
    const data = Object.entries(record(payload.result)).filter(([key, value]) => key !== "last" && Array.isArray(value));
    if (data.length !== 1) throw new CryptoDataError("Kraken \u884C\u60C5\u54CD\u5E94\u7F3A\u5C11\u552F\u4E00\u4EA4\u6613\u5BF9\u3002");
    if (data[0][0] !== pair.providerId && data[0][0] !== pair.responseId) throw new CryptoDataError("Kraken \u884C\u60C5\u54CD\u5E94\u7684\u73B0\u8D27\u4EA4\u6613\u5BF9\u4E0D\u5339\u914D\u3002");
    const raw = rows(data[0][1]), lastTime = Math.max(...raw.map((r) => Number(r[0])));
    const parsed = observed(raw.map((r) => ({ time: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[6]), closed: Number(r[0]) < lastTime && Number(r[0]) + providerInterval * 60 < now() / 1e3 - 2 })));
    return (interval === "1M" ? aggregateCryptoMonths(parsed, now()) : parsed).slice(-limit);
  }
  async function getCryptoCandles2(rawSymbol, interval, requestedLimit = 800, signal) {
    const symbol = canonical(rawSymbol);
    if (!intervals.includes(interval)) throw new CryptoDataError("\u4E0D\u652F\u6301\u8BE5\u52A0\u5BC6\u8D27\u5E01\u5468\u671F\u3002", 400);
    const limit = Math.max(35, Math.min(1e3, Math.floor(requestedLimit) || 800)), failures = [];
    let missing = 0;
    const providers = order(interval);
    let identity, best;
    async function attempt(provider2, establishIdentity) {
      const deadline = AbortSignal.timeout(1e4);
      const providerSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        const pair2 = (await directory(provider2, providerSignal, symbol, identity)).find((r) => r.symbol === symbol);
        if (!pair2) return { missing: true, failure: `${labels[provider2]} \u672A\u6536\u5F55\u8BE5\u4EA4\u6613\u5BF9` };
        if (identity && (pair2.base !== identity.base || pair2.quote !== identity.quote)) throw new CryptoDataError(`${labels[provider2]} \u73B0\u8D27\u4EA4\u6613\u5BF9\u7684\u57FA\u7840\u5E01\u6216\u62A5\u4EF7\u5E01\u4E0D\u5339\u914D\u3002`);
        if (!identity) {
          if (!establishIdentity) throw new CryptoDataError("\u5C1A\u672A\u6838\u9A8C\u73B0\u8D27\u4EA4\u6613\u5BF9\u8EAB\u4EFD\u3002");
          identity = pair2;
        }
        const candles2 = await candlesFor(provider2, pair2, interval, limit, providerSignal, signal);
        if (!candles2.length) throw new CryptoDataError(`${labels[provider2]} \u672A\u8FD4\u56DE\u6709\u6548K\u7EBF\u3002`, 404);
        if (interval === "1M" && candles2.some((c) => {
          const d = new Date(c.time * 1e3);
          return c.time * 1e3 !== Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
        })) throw new CryptoDataError(`${labels[provider2]} \u8FD4\u56DE\u7684\u65F6\u95F4\u4E0D\u662FUTC\u6708\u9996\uFF0C\u672A\u4F5C\u4E3A\u6708\u7EBF\u4F7F\u7528\u3002`);
        return { candidate: { provider: provider2, pair: pair2, candles: candles2 } };
      } catch (error) {
        if (signal?.aborted) throw new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError");
        if (deadline.aborted) return { failure: `${labels[provider2]} \u8FDE\u63A5\u8D85\u65F6` };
        return { failure: error instanceof Error ? error.message : `${labels[provider2]} \u6682\u4E0D\u53EF\u7528` };
      }
    }
    function accept(outcome) {
      if (outcome.missing) missing++;
      if (outcome.failure) failures.push(outcome.failure);
      if (outcome.candidate) best = best ? deeperCurrentHistory(best, outcome.candidate) : outcome.candidate;
    }
    let nextProvider = 0;
    while (nextProvider < providers.length && !best) accept(await attempt(providers[nextProvider++], true));
    if (best && !(best.candles.length >= limit && best.candles.at(-1).time >= currentPeriodStart(interval, now()))) {
      const remaining = providers.slice(nextProvider), outcomes = new Array(remaining.length);
      let next = 0;
      const exceedsKrakenMonths = (candidate) => candidate && candidate.candles.filter((c) => c.closed !== false).length >= 26 && candidate.candles.at(-1).time >= currentPeriodStart(interval, now());
      async function collect() {
        while (next < remaining.length) {
          if (signal?.aborted) throw new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError");
          const index = next++, provider2 = remaining[index];
          if (provider2 === "kraken" && interval === "1M" && (exceedsKrakenMonths(best) || outcomes.some((outcome) => exceedsKrakenMonths(outcome?.candidate)))) continue;
          outcomes[index] = await attempt(provider2, false);
        }
      }
      await Promise.all([collect(), collect()]);
      for (const outcome of outcomes) if (outcome) accept(outcome);
    }
    if (!best) throw new CryptoDataError(`\u73B0\u8D27\u884C\u60C5\u6682\u4E0D\u53EF\u7528\uFF1A${failures.join("\uFF1B")}\u3002\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002`, missing === providers.length ? 404 : 502);
    if (signal?.aborted) throw new DOMException("\u8BF7\u6C42\u5DF2\u53D6\u6D88", "AbortError");
    const { provider, pair, candles } = best;
    if (interval === "1M") lastGoodMonthly = provider;
    else lastGood = provider;
    const warnings = ["\u73B0\u8D27\u6570\u636E\u6765\u81EA\u9875\u9762\u6807\u660E\u7684\u4EA4\u6613\u6240\uFF1B\u4E0D\u540C\u4EA4\u6613\u6240\u4EF7\u683C\u3001\u6210\u4EA4\u91CF\u548C\u7ED3\u6784\u53EF\u80FD\u4E0D\u540C\u3002"];
    if (provider !== "binance") warnings.push(`\u5F53\u524D\u4F7F\u7528 ${labels[provider]} \u7684 ${pair.base}/${pair.quote} \u73B0\u8D27\uFF1B\u4FDD\u7559\u76F8\u540C\u62A5\u4EF7\u5E01\uFF0C\u6CA1\u6709\u4F7F\u7528USD\u66FF\u4EE3USDT\u3002`);
    if (provider !== providers[0] && failures.length) warnings.push(`\u5DF2\u81EA\u52A8\u5207\u6362\u884C\u60C5\u6E90\uFF1A${failures.join("\uFF1B")}\u3002`);
    if (provider === "kraken") warnings.push("Kraken\u5355\u5468\u671F\u53EA\u63D0\u4F9B\u6700\u8FD1\u7EA6720\u6839\uFF1B\u5176\u6700\u540E\u4E00\u6839\u6309\u672A\u6536\u76D8\u5904\u7406\u3002");
    if (provider === "kraken" && interval === "1M") warnings.push("\u6708\u7EBF\u7531Kraken\u65E5\u7EBF\u6309UTC\u81EA\u7136\u6708\u5408\u6210\uFF0C\u622A\u65AD\u9996\u6708\u4E0E\u7F3A\u65E5\u5386\u53F2\u6708\u5DF2\u6392\u9664\uFF0C\u5386\u53F2\u957F\u5EA6\u53D7\u65E5\u7EBF\u7A97\u53E3\u9650\u5236\u3002");
    if ((provider === "bitget" || provider === "bybit") && interval === "1M") warnings.push("\u4F7F\u7528\u4EA4\u6613\u6240\u539F\u751FUTC\u81EA\u7136\u6708OHLC\uFF1B\u5F53\u524D\u6708\u672A\u6536\u76D8\uFF0C\u5DF2\u6392\u9664\u51FA\u5DF2\u786E\u8BA4\u7ED3\u6784\u3002\u5386\u53F2\u4E0D\u4E0E\u5176\u4ED6\u4EA4\u6613\u6240\u62FC\u63A5\u3002");
    if (candles.length < limit || candles.length < 200) warnings.push(`\u672C\u6B21\u4EC5\u53D6\u5F97${candles.length}\u6839K\u7EBF\uFF0C\u7ED3\u6784\u4E0E\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
    return { instrument: instrument(pair, provider), interval, candles, source: `${labels[provider]} \u516C\u5171\u73B0\u8D27\u884C\u60C5 \xB7 ${pair.providerId}`, asOf: new Date(now()).toISOString(), delayNotice: "\u4EA4\u6613\u6240\u516C\u5F00\u884C\u60C5 \xB7 \u81EA\u52A8\u5237\u65B0\u53D6\u6570\uFF0C\u975E\u9010\u7B14\u63A8\u9001 \xB7 \u65F6\u95F4\u4E3A\u5468\u671F\u5F00\u76D8\u65F6\u95F4", adjustment: "\u539F\u59CB\u6210\u4EA4\u4EF7\u683C\uFF0C\u4E0D\u590D\u6743", warnings, availableIntervals: intervals };
  }
  async function searchCrypto2(query, signal) {
    const raw = query.trim().slice(0, 60), lower = raw.toLowerCase();
    const nameMatches = Object.entries(names).filter(([, name]) => name.toLowerCase().includes(lower)).map(([base]) => base);
    const key = raw.toUpperCase().replace(/[\s/-]/g, "");
    let succeeded = false;
    for (const provider of order()) {
      try {
        const all = await directory(provider, signal);
        succeeded = true;
        const matches = all.filter((p) => !key || p.symbol.includes(key) || nameMatches.includes(p.base));
        matches.sort((a, b) => Number(b.symbol === key) - Number(a.symbol === key) || Number(b.base === key) - Number(a.base === key) || Number(b.quote === "USDT") - Number(a.quote === "USDT") || a.symbol.localeCompare(b.symbol));
        if (matches.length) {
          lastGood = provider;
          return matches.slice(0, 30).map((p) => instrument(p, provider));
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    if (!succeeded) throw new CryptoDataError("\u5F53\u524D\u65E0\u6CD5\u8FDE\u63A5\u73B0\u8D27\u76EE\u5F55\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    return [];
  }
  async function getCryptoHistory2(symbol, interval, limit, before, source, adjustment) {
    const provider = Object.keys(labels).find((key) => source.startsWith(labels[key] + " \u516C\u5171\u73B0\u8D27\u884C\u60C5 \xB7 "));
    if (!provider || adjustment !== "\u539F\u59CB\u6210\u4EA4\u4EF7\u683C\uFF0C\u4E0D\u590D\u6743") return null;
    const signal = AbortSignal.timeout(12e3);
    const pair = (await directory(provider, signal, symbol)).find((p) => p.symbol === symbol && source === labels[provider] + " \u516C\u5171\u73B0\u8D27\u884C\u60C5 \xB7 " + p.providerId);
    if (!pair) throw new CryptoDataError("\u5386\u53F2\u884C\u60C5\u4EA4\u6613\u5BF9\u4E0E\u5F53\u524D\u56FE\u8868\u4E0D\u4E00\u81F4\u3002");
    if (provider === "kraken") {
      const recent = await candlesFor(provider, pair, interval, 720, signal, signal);
      if (!recent.length) throw new CryptoDataError("\u5386\u53F2\u884C\u60C5\u672A\u8FD4\u56DE\u6709\u6548K\u7EBF\u3002");
      const older = recent.filter((c) => c.time < before && c.closed === true).slice(-limit);
      return older.length ? older : null;
    }
    return candlesFor(provider, pair, interval, limit, signal, signal, before);
  }
  return { getCryptoCandles: getCryptoCandles2, getCryptoHistory: getCryptoHistory2, searchCrypto: searchCrypto2, resetMarketNetworkFailures: resetMarketNetworkFailures2 };
}
var client = createCryptoClient();
var getCryptoCandles = client.getCryptoCandles;
var getCryptoHistory = client.getCryptoHistory;
var searchCrypto = client.searchCrypto;
var resetMarketNetworkFailures = client.resetMarketNetworkFailures;

// lib/okx-perpetual-trades.ts
function createOkxPerpetualTradeCollector(openSocket = (url) => new WebSocket(url), now = Date.now, options = {}) {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 2e4;
  const pongTimeoutMs = options.pongTimeoutMs ?? 1e4;
  const states = /* @__PURE__ */ new Map();
  function clearConnection(state) {
    if (state.heartbeat) clearInterval(state.heartbeat);
    if (state.pongTimeout) clearTimeout(state.pongTimeout);
    state.heartbeat = void 0;
    state.pongTimeout = void 0;
    state.subscribedAt = void 0;
    state.trades.clear();
  }
  function connect(state) {
    if (state.stopped) return;
    let socket;
    try {
      socket = openSocket("wss://wsus.okx.com/ws/v5/public");
      state.socket = socket;
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : "WebSocket \u521B\u5EFA\u5931\u8D25";
      scheduleReconnect(state);
      return;
    }
    socket.onopen = () => {
      if (state.stopped || state.socket !== socket) {
        socket.close();
        return;
      }
      try {
        socket.send(JSON.stringify({
          op: "subscribe",
          args: [{ channel: "trades", instId: state.instId }]
        }));
      } catch {
        state.lastError = "WebSocket \u8BA2\u9605\u8BF7\u6C42\u53D1\u9001\u5931\u8D25";
        socket.close();
      }
    };
    socket.onmessage = (event) => {
      if (state.stopped || state.socket !== socket) return;
      const raw = typeof event.data === "string" ? event.data : "";
      if (raw === "pong") {
        if (state.pongTimeout) clearTimeout(state.pongTimeout);
        state.pongTimeout = void 0;
        return;
      }
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (message.event === "subscribe") {
        if (message.code && message.code !== "0" || message.arg?.channel !== "trades" || message.arg.instId !== state.instId) {
          state.lastError = message.msg || "OKX \u8BA2\u9605\u786E\u8BA4\u4E0E\u8BF7\u6C42\u7684\u9891\u9053\u6216\u5408\u7EA6\u4E0D\u5339\u914D";
          socket.close();
          return;
        }
        state.lastError = void 0;
        state.failures = 0;
        state.subscribedAt = now();
        state.heartbeat = setInterval(() => {
          if (state.stopped || state.socket !== socket) return;
          if (state.pongTimeout) {
            state.lastError = "OKX WebSocket \u5FC3\u8DF3 pong \u8D85\u65F6";
            socket.close();
            return;
          }
          try {
            socket.send("ping");
            state.pongTimeout = setTimeout(() => {
              state.lastError = "OKX WebSocket \u5FC3\u8DF3 pong \u8D85\u65F6";
              socket.close();
            }, pongTimeoutMs);
          } catch {
            socket.close();
          }
        }, heartbeatIntervalMs);
        return;
      }
      if (message.event === "error") {
        state.lastError = message.msg || "OKX WebSocket \u8FD4\u56DE\u9519\u8BEF\u4E8B\u4EF6";
        socket.close();
        return;
      }
      if (message.arg?.channel !== "trades" || message.arg.instId !== state.instId || !Array.isArray(message.data) || state.subscribedAt === void 0) return;
      for (const trade of message.data) {
        const time = Number(trade.ts);
        const size = Number(trade.sz);
        const price = Number(trade.px);
        if (!trade.tradeId || state.trades.has(trade.tradeId) || !Number.isFinite(time) || time < state.subscribedAt || time > now() + 2e3 || !Number.isFinite(size) || size <= 0 || !Number.isFinite(price) || price <= 0 || trade.side !== "buy" && trade.side !== "sell") continue;
        const baseSize = size * state.ctVal * state.ctMult;
        if (!Number.isFinite(baseSize) || baseSize <= 0) continue;
        state.trades.set(trade.tradeId, {
          time,
          baseSize,
          side: trade.side
        });
        state.tradeCount++;
        state.lastTradeAt = Math.max(state.lastTradeAt ?? 0, time);
      }
      const cutoff = now() - 2 * 60 * 60 * 1e3;
      for (const [id, trade] of state.trades) {
        if (trade.time < cutoff) state.trades.delete(id);
      }
    };
    socket.onerror = () => {
      state.lastError = "WebSocket \u7F51\u7EDC\u9519\u8BEF";
      try {
        socket.close();
      } catch {
      }
    };
    socket.onclose = (event) => {
      if (state.socket !== socket) return;
      state.lastCloseCode = event.code;
      state.lastCloseReason = event.reason || "";
      state.lastDisconnectAt = now();
      state.socket = void 0;
      clearConnection(state);
      scheduleReconnect(state);
    };
  }
  function scheduleReconnect(state) {
    if (state.stopped || state.reconnect) return;
    state.reconnectCount++;
    const delay = Math.min(3e4, 1500 * 2 ** Math.min(state.failures++, 5));
    state.reconnect = setTimeout(() => {
      state.reconnect = void 0;
      connect(state);
    }, delay);
  }
  function prewarm(instId, ctVal, ctMult) {
    if (!/^[A-Z0-9]+-USDT-SWAP$/.test(instId) || !Number.isFinite(ctVal) || ctVal <= 0 || !Number.isFinite(ctMult) || ctMult <= 0) return false;
    let state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult) {
      if (state) stopState(state);
      state = {
        instId,
        ctVal,
        ctMult,
        failures: 0,
        stopped: false,
        trades: /* @__PURE__ */ new Map(),
        tradeCount: 0,
        reconnectCount: 0
      };
      states.set(instId, state);
      connect(state);
    }
    return true;
  }
  function getSnapshot(instId, ctVal, ctMult) {
    const state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult || !state.socket || state.socket.readyState !== 1 || state.subscribedAt === void 0) return void 0;
    return {
      subscribedAt: state.subscribedAt,
      trades: [...state.trades.entries()].map(([tradeId, trade]) => ({
        tradeId,
        ...trade
      }))
    };
  }
  function getFlow(instId, interval, ctVal, ctMult, bars) {
    let state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult) {
      if (state) stopState(state);
      state = {
        instId,
        ctVal,
        ctMult,
        failures: 0,
        stopped: false,
        trades: /* @__PURE__ */ new Map(),
        tradeCount: 0,
        reconnectCount: 0
      };
      states.set(instId, state);
      connect(state);
    }
    const stepMs = interval === "5m" ? 3e5 : 9e5;
    if (bars.length !== 5 || bars.some(
      (bar, i) => !Number.isFinite(bar) || bar % stepMs !== 0 || i > 0 && bar - bars[i - 1] !== stepMs
    )) return [];
    if (!state.socket || state.socket.readyState !== 1 || state.subscribedAt === void 0 || state.subscribedAt > bars[0] || bars[4] + stepMs > now()) return [];
    return bars.map((barTime) => {
      let buy = 0;
      let sell = 0;
      for (const trade of state.trades.values()) {
        if (trade.time < barTime || trade.time >= barTime + stepMs) continue;
        if (trade.side === "buy") buy += trade.baseSize;
        else sell += trade.baseSize;
      }
      return {
        time: barTime / 1e3,
        takerBuyBase: buy,
        takerSellBase: sell
      };
    });
  }
  function stopState(state) {
    state.stopped = true;
    if (state.reconnect) clearTimeout(state.reconnect);
    state.reconnect = void 0;
    clearConnection(state);
    const socket = state.socket;
    state.socket = void 0;
    if (socket && socket.readyState < 2) {
      try {
        socket.close();
      } catch {
      }
    }
  }
  function getDiagnostics() {
    return [...states.values()].map((state) => {
      const readyState = state.socket?.readyState;
      const connection = readyState === 0 ? "connecting" : readyState === 1 ? "connected" : "disconnected";
      const subscription = state.subscribedAt !== void 0 && readyState === 1 ? "confirmed" : state.lastError ? "failed" : "waiting";
      return {
        instId: state.instId,
        connection,
        subscription,
        lastTradeAt: state.lastTradeAt ?? null,
        tradeCount: state.tradeCount,
        reconnectCount: state.reconnectCount,
        lastError: state.lastError ?? null,
        lastCloseCode: state.lastCloseCode ?? null,
        lastCloseReason: state.lastCloseReason ?? null,
        lastDisconnectAt: state.lastDisconnectAt ?? null
      };
    });
  }
  function stop() {
    for (const state of states.values()) stopState(state);
    states.clear();
  }
  return { getFlow, getSnapshot, prewarm, getDiagnostics, stop };
}
var collector = createOkxPerpetualTradeCollector();
function getOkxPerpetualFlow(instId, interval, ctVal, ctMult, bars) {
  return collector.getFlow(instId, interval, ctVal, ctMult, bars);
}
function getOkxPerpetualTradeSnapshot(instId, ctVal, ctMult) {
  return collector.getSnapshot(instId, ctVal, ctMult);
}
function prewarmOkxPerpetualTrades(instId, ctVal, ctMult) {
  return collector.prewarm(instId, ctVal, ctMult);
}
function getOkxPerpetualTradeDiagnostics() {
  return collector.getDiagnostics();
}
function stopOkxPerpetualTradeCollector() {
  collector.stop();
}

// lib/okx-history-backfill.ts
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
function compareOkxTradeAge(a, b) {
  if (a.time !== b.time) return a.time - b.time;
  if (/^\d+$/.test(a.tradeId) && /^\d+$/.test(b.tradeId)) {
    const left = BigInt(a.tradeId);
    const right = BigInt(b.tradeId);
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return a.tradeId.localeCompare(b.tradeId, void 0, { numeric: true });
}
function oldestOkxTrade(trades) {
  let oldest;
  for (const trade of trades) {
    if (!oldest || compareOkxTradeAge(trade, oldest) < 0) oldest = trade;
  }
  return oldest;
}
function createOkxHistoryBackfill(options) {
  const now = options.now ?? Date.now;
  const jobs = /* @__PURE__ */ new Map();
  const loading = /* @__PURE__ */ new Map();
  const running = /* @__PURE__ */ new Set();
  const scheduled = /* @__PURE__ */ new Map();
  const tasks = /* @__PURE__ */ new Set();
  let closed2 = false;
  const identityOf = (value) => {
    const { boundary: _boundary, subscriptionStartedAt: _epoch, ...stable } = value;
    return JSON.stringify(stable);
  };
  const fileOf = (identity) => join(options.cacheDir, createHash("sha256").update(identity).digest("hex") + ".json");
  async function load(identity) {
    const existing = jobs.get(identity);
    if (existing) return existing;
    let pending = loading.get(identity);
    if (!pending) {
      pending = (async () => {
        try {
          const parsed = JSON.parse(await readFile(fileOf(identity), "utf8"));
          if (parsed.version !== 2 || parsed.identity !== identity || !Array.isArray(parsed.trades) || !Array.isArray(parsed.seenCursors) || typeof parsed.boundary !== "number" || !Number.isFinite(parsed.oldestTime)) return void 0;
          jobs.set(identity, parsed);
          return parsed;
        } catch {
          return void 0;
        }
      })();
      loading.set(identity, pending);
    }
    try {
      return await pending;
    } finally {
      loading.delete(identity);
    }
  }
  async function save(state) {
    await mkdir(options.cacheDir, { recursive: true });
    const file = fileOf(state.identity);
    const temp = file + "." + randomUUID() + ".tmp";
    await writeFile(temp, JSON.stringify(state), { mode: 384 });
    await rename(temp, file);
  }
  async function run(key, state, fetchPage) {
    if (running.has(key)) return;
    running.add(key);
    const deadline = now() + 12e3;
    let retryDelay;
    const known = new Set(state.trades.map((item) => item.tradeId));
    try {
      if (state.complete) {
        const remaining = deadline - now();
        if (remaining <= 0) throw new Error("\u6700\u65B0\u6210\u4EA4\u5237\u65B0\u8D85\u65F6");
        const page = await fetchPage(void 0, Math.min(7e3, remaining));
        if (!Number.isInteger(page.count) || page.count < 1 || page.count > 100 || !page.trades.length || page.trades.length > page.count || !page.oldestId || !Number.isFinite(page.oldestTime) || page.trades.some((trade) => !trade || !trade.tradeId || !Number.isFinite(trade.time) || !Number.isFinite(trade.baseSize) || trade.baseSize <= 0 || trade.side !== "buy" && trade.side !== "sell")) {
          throw new Error("\u6700\u65B0\u6210\u4EA4\u5237\u65B0\u8FD4\u56DE\u7A7A\u9875\u6216\u65E0\u6548\u6570\u636E");
        }
        const oldest = oldestOkxTrade(page.trades);
        const oldestTime = oldest?.time ?? NaN;
        if (!oldest || oldest.time !== page.oldestTime || oldest.tradeId !== page.oldestId) {
          throw new Error("\u6700\u65B0\u6210\u4EA4\u5237\u65B0\u6E38\u6807\u4E0E\u5B9E\u9645\u8BB0\u5F55\u4E0D\u4E00\u81F4");
        }
        state.latestTradeIds = page.trades.map((trade) => trade.tradeId);
        for (const trade of page.trades) {
          if (!known.has(trade.tradeId)) {
            state.trades.push(trade);
            known.add(trade.tradeId);
          }
        }
        state.latestUpdatedAt = now();
        state.error = void 0;
        state.updatedAt = now();
        await save(state);
        retryDelay = 15e3;
        return;
      }
      for (let pageNo = 0; pageNo < 100; pageNo++) {
        const remaining = deadline - now();
        if (remaining <= 0) {
          retryDelay = 250;
          break;
        }
        const page = await fetchPage(state.after, Math.min(7e3, remaining));
        if (!Number.isInteger(page.count) || page.count < 1 || page.count > 100 || !page.trades.length || page.trades.length > page.count || typeof page.oldestId !== "string" || !page.oldestId || !Number.isFinite(page.oldestTime) || page.trades.some((trade) => !trade || typeof trade.tradeId !== "string" || !trade.tradeId || !Number.isFinite(trade.time) || !Number.isFinite(trade.baseSize) || trade.baseSize <= 0 || trade.side !== "buy" && trade.side !== "sell")) {
          state.error = "\u5386\u53F2\u5206\u9875\u8FD4\u56DE\u7A7A\u9875\u6216\u65E0\u6548\u6E38\u6807";
          break;
        }
        const actualOldest = oldestOkxTrade(page.trades);
        const actualOldestTime = actualOldest?.time ?? NaN;
        if (!actualOldest || actualOldestTime !== page.oldestTime || actualOldest.tradeId !== page.oldestId) {
          state.error = "\u5386\u53F2\u5206\u9875\u6700\u65E9\u6210\u4EA4\u65F6\u95F4\u6216\u6E38\u6807\u4E0E\u5B9E\u9645\u8BB0\u5F55\u4E0D\u4E00\u81F4";
          await save(state);
          break;
        }
        for (const trade of page.trades) {
          if (!known.has(trade.tradeId)) {
            state.trades.push(trade);
            known.add(trade.tradeId);
          }
        }
        state.oldestTime = Math.min(state.oldestTime, page.oldestTime);
        if (pageNo === 0) {
          state.latestUpdatedAt = now();
          state.latestTradeIds = page.trades.map((trade) => trade.tradeId);
        }
        state.error = void 0;
        state.updatedAt = now();
        if (page.oldestTime <= state.boundary) {
          state.complete = true;
          state.error = void 0;
          await save(state);
          break;
        }
        if (state.seenCursors.includes(page.oldestId) || page.count < 100) {
          state.error = "\u5386\u53F2\u6210\u4EA4\u5C1A\u672A\u8986\u76D6\u6700\u65E9\u76EE\u6807K\u7EBF\u6216\u6E38\u6807\u91CD\u590D";
          await save(state);
          break;
        }
        state.seenCursors.push(page.oldestId);
        state.after = page.oldestId;
        if ((pageNo + 1) % 5 === 0) await save(state);
      }
      if (!state.complete && !state.error && retryDelay === void 0) retryDelay = 250;
      if (state.complete && !state.error && retryDelay === void 0) retryDelay = 15e3;
      state.updatedAt = now();
      await save(state);
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      state.updatedAt = now();
      try {
        await save(state);
      } catch {
      }
      retryDelay = 5e3;
    } finally {
      running.delete(key);
      if (!closed2 && retryDelay !== void 0 && !scheduled.has(key)) {
        const timer = setTimeout(() => {
          scheduled.delete(key);
          startRun(key, state, fetchPage);
        }, retryDelay);
        timer.unref?.();
        scheduled.set(key, timer);
      }
    }
  }
  function startRun(key, state, fetchPage) {
    if (closed2 || running.has(key)) return;
    const task = run(key, state, fetchPage);
    tasks.add(task);
    void task.then(() => tasks.delete(task), () => tasks.delete(task));
  }
  async function close() {
    closed2 = true;
    for (const timer of scheduled.values()) clearTimeout(timer);
    scheduled.clear();
    await Promise.all([...tasks]);
  }
  async function get(input) {
    if (closed2) throw new Error("OKX history backfill worker is closed");
    const identity = identityOf(input.identity);
    const key = createHash("sha256").update(identity).digest("hex");
    let state = await load(identity);
    if (!state) {
      state = {
        version: 2,
        identity,
        boundary: input.identity.boundary,
        seenCursors: [],
        oldestTime: Number.MAX_SAFE_INTEGER,
        complete: false,
        trades: [],
        updatedAt: now()
      };
      jobs.set(identity, state);
      await save(state);
    }
    const previousBoundary = state.boundary;
    state.boundary = input.identity.boundary;
    if (state.complete && state.oldestTime > state.boundary) state.complete = false;
    if (previousBoundary !== state.boundary) {
      state.updatedAt = now();
      await save(state);
    }
    const latestStale = !state.latestUpdatedAt || now() - state.latestUpdatedAt > 15e3;
    if (latestStale && scheduled.has(key)) {
      clearTimeout(scheduled.get(key));
      scheduled.delete(key);
    }
    if ((!state.complete || latestStale) && !running.has(key) && !scheduled.has(key)) {
      startRun(key, state, input.fetchPage);
    }
    return {
      complete: state.complete,
      latestFresh: !!state.latestUpdatedAt && now() - state.latestUpdatedAt <= 3e4,
      latestTradeIds: state.latestTradeIds ?? [],
      trades: state.complete ? [...state.trades] : [],
      pagesCursor: state.after,
      error: state.error
    };
  }
  return { get, close };
}

// lib/perpetual-metrics.ts
var okxHistoryBackfill;
function configureOkxPerpetualHistoryCache(cacheDir) {
  okxHistoryBackfill = createOkxHistoryBackfill({ cacheDir });
}
var number = (value) => typeof value === "string" && value.trim() !== "" ? Number(value) : typeof value === "number" ? value : NaN;
var valid = (value) => Number.isFinite(value) && value >= 0;
function createPerpetualMetricsReader(fetcher = (url, init) => fetch(url, init), now = Date.now) {
  return async function getPerpetualMetrics2(params) {
    const symbol = (params.get("symbol") ?? "").trim().toUpperCase();
    const interval = params.get("interval");
    if (!/^[A-Z0-9]{2,26}USDT$/.test(symbol) || !(interval === "5m" || interval === "15m"))
      throw new RangeError("\u5408\u7EA6\u884C\u60C5\u53EA\u652F\u6301\u6709\u6548\u7684USDT\u6C38\u7EED\u4EA4\u6613\u5BF9\u53CA5m/15m\u5468\u671F\u3002");
    const warnings = [];
    const request2 = async (url) => {
      const response = await fetcher(url, { method: "GET", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(7e3), headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    };
    const base = "https://fapi.binance.com";
    const [klines, oi, premium] = await Promise.allSettled([
      request2(base + "/fapi/v1/klines?" + new URLSearchParams({ symbol, interval, limit: "30" })),
      request2(base + "/futures/data/openInterestHist?" + new URLSearchParams({ symbol, period: interval, limit: "30" })),
      request2(base + "/fapi/v1/premiumIndex?" + new URLSearchParams({ symbol }))
    ]);
    const flow = [];
    if (klines.status === "fulfilled" && Array.isArray(klines.value)) {
      for (const row of klines.value) {
        if (!Array.isArray(row) || row.length < 12) continue;
        const time = number(row[0]), volume = number(row[5]), buy = number(row[9]), closeTime = number(row[6]);
        if (!Number.isFinite(time) || !valid(volume) || !valid(buy) || buy > volume || !Number.isFinite(closeTime) || closeTime >= now() - 2e3) continue;
        flow.push({ time: time / 1e3, takerBuyBase: buy, takerSellBase: volume - buy });
      }
      if (!flow.length) warnings.push("\u5408\u7EA6K\u7EBF\u672A\u8FD4\u56DE\u53EF\u7528\u7684\u5DF2\u6536\u76D8\u4E3B\u52A8\u4E70\u5356\u6210\u4EA4\u91CF\u3002");
    } else warnings.push("Binance\u5408\u7EA6K\u7EBF\u4E3B\u52A8\u4E70\u5356\u6210\u4EA4\u91CF\u6682\u4E0D\u53EF\u7528\u3002");
    const openInterest = [];
    if (oi.status === "fulfilled" && Array.isArray(oi.value)) {
      for (const row of oi.value) {
        if (!row || typeof row !== "object") continue;
        const r = row, time = number(r.timestamp), value = number(r.sumOpenInterestValue);
        if (r.symbol !== symbol || !Number.isFinite(time) || !Number.isFinite(value) || value <= 0) continue;
        openInterest.push({ time: time / 1e3, openInterestUsd: value, timestampBasis: "candle_close" });
      }
      openInterest.sort((a, b) => a.time - b.time);
      if (openInterest.length < 2) warnings.push("\u5408\u7EA6OI\u5386\u53F2\u6837\u672C\u4E0D\u8DB3\uFF0COI\u4E0D\u53C2\u4E0E\u8BC4\u5206\u3002");
    } else warnings.push("Binance\u5408\u7EA6OI\u5386\u53F2\u6682\u4E0D\u53EF\u7528\u3002");
    const stepSeconds = interval === "5m" ? 300 : 900, nowSeconds = now() / 1e3;
    const uniqueFlow = /* @__PURE__ */ new Map();
    for (const sample of flow) {
      if (sample.time > nowSeconds + 2 || Math.abs(sample.time / stepSeconds - Math.round(sample.time / stepSeconds)) > 1e-6) continue;
      uniqueFlow.set(sample.time, sample);
    }
    flow.splice(0, flow.length, ...[...uniqueFlow.values()].sort((a, b) => a.time - b.time));
    const uniqueOi = /* @__PURE__ */ new Map();
    for (const sample of openInterest) {
      if (sample.time > nowSeconds + 2 || Math.abs(sample.time / stepSeconds - Math.round(sample.time / stepSeconds)) > 1e-6) continue;
      uniqueOi.set(sample.time, sample);
    }
    openInterest.splice(0, openInterest.length, ...[...uniqueOi.values()].sort((a, b) => a.time - b.time));
    const latestFlow = flow.at(-1), latestOi = openInterest.at(-1);
    if (latestFlow && nowSeconds - (latestFlow.time + stepSeconds) > stepSeconds * 2) {
      flow.splice(0);
      warnings.push("Binance\u4E3B\u52A8\u6210\u4EA4\u91CF\u6837\u672C\u5DF2\u8FC7\u671F\uFF0C\u5DF2\u5254\u9664\uFF0C\u4E0D\u53C2\u4E0E\u80FD\u91CF\u8BC4\u5206\u3002");
    }
    if (latestOi && nowSeconds - latestOi.time > stepSeconds * 2) {
      openInterest.splice(0);
      warnings.push("Binance OI\u6837\u672C\u5DF2\u8FC7\u671F\uFF0C\u5DF2\u5254\u9664\uFF0C\u4E0D\u53C2\u4E0E\u80FD\u91CF\u8BC4\u5206\u3002");
    }
    let fundingRate = null, nextFundingTime = null, referencePrice = null, referencePriceAsOf = null;
    if (premium.status === "fulfilled" && premium.value && typeof premium.value === "object") {
      const r = premium.value, rate = number(r.lastFundingRate), next = number(r.nextFundingTime), price = number(r.markPrice), time = number(r.time);
      if (r.symbol === symbol && Number.isFinite(rate) && Number.isFinite(next)) {
        fundingRate = rate;
        nextFundingTime = next;
      } else warnings.push("\u5408\u7EA6\u8D44\u91D1\u8D39\u7387\u54CD\u5E94\u7F3A\u5C11\u5339\u914D\u7684\u4EA4\u6613\u5BF9\u6216\u6709\u6548\u5B57\u6BB5\u3002");
      if (r.symbol === symbol && Number.isFinite(price) && price > 0 && Number.isFinite(time) && time > 0 && time <= now() + 2e3 && now() - time <= 3e4) {
        referencePrice = price;
        referencePriceAsOf = time;
      } else warnings.push("Binance\u5408\u7EA6\u6807\u8BB0\u4EF7\u683C\u7F3A\u5931\u6216\u5DF2\u8FC7\u671F\uFF1B\u4E0D\u7528\u4E8E\u5165\u573A\u533A\u95F4\u786E\u8BA4\u3002");
    } else warnings.push("Binance\u5408\u7EA6\u8D44\u91D1\u8D39\u7387\u6682\u4E0D\u53EF\u7528\u3002");
    const asOf = now();
    const ready = flow.length > 0 && openInterest.length >= 2 && fundingRate !== null;
    return {
      symbol,
      venue: "Binance USD\u24C8-M",
      interval,
      status: ready ? "ready" : flow.length || openInterest.length || fundingRate !== null ? "partial" : "unavailable",
      asOf,
      flow,
      openInterest,
      fundingRate,
      nextFundingTime,
      ...referencePrice !== null ? { referencePrice, referencePriceAsOf } : {},
      warnings
    };
  };
}
var getBinancePerpetualMetrics = createPerpetualMetricsReader();
function createOkxPerpetualMetricsReader(fetcher = (url, init) => fetch(url, init), now = Date.now, liveFlowProvider, liveTradeSnapshotProvider, historyBackfillProvider) {
  return async function getOkxPerpetualMetrics2(params) {
    const symbol = (params.get("symbol") ?? "").trim().toUpperCase();
    const interval = params.get("interval");
    if (!/^[A-Z0-9]{2,26}USDT$/.test(symbol) || !(interval === "5m" || interval === "15m")) {
      throw new RangeError("OKX\u5408\u7EA6\u884C\u60C5\u53EA\u652F\u6301\u6709\u6548\u7684USDT\u6C38\u7EED\u4EA4\u6613\u5BF9\u53CA5m/15m\u5468\u671F\u3002");
    }
    const instId = symbol.slice(0, -4) + "-USDT-SWAP";
    const warnings = [];
    const stepMs = interval === "5m" ? 3e5 : 9e5;
    const stepSeconds = stepMs / 1e3;
    const nowMs = now();
    const request2 = async (path, timeoutMs = 7e3) => {
      const response = await fetcher("https://us.okx.com" + path, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(Math.max(1, Math.min(7e3, Math.floor(timeoutMs)))),
        headers: { Accept: "application/json" }
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const payload = await response.json();
      if (payload.code !== "0" || !Array.isArray(payload.data)) {
        throw new Error("OKX " + (payload.code ?? "invalid") + " " + (payload.msg ?? "invalid response"));
      }
      return payload.data;
    };
    const [candlesResult, instrumentResult, fundingResult, tickerResult] = await Promise.allSettled([
      request2("/api/v5/market/candles?" + new URLSearchParams({ instId, bar: interval, limit: "100" })),
      request2("/api/v5/public/instruments?" + new URLSearchParams({ instType: "SWAP", instId })),
      request2("/api/v5/public/funding-rate?" + new URLSearchParams({ instId })),
      request2("/api/v5/market/ticker?" + new URLSearchParams({ instId }))
    ]);
    const confirmed = /* @__PURE__ */ new Map();
    if (candlesResult.status === "fulfilled") {
      for (const row of candlesResult.value) {
        if (!Array.isArray(row) || row.length < 9 || row[8] !== "1") continue;
        const time = Number(row[0]);
        if (Number.isFinite(time) && time > 0 && time % stepMs === 0 && time + stepMs <= nowMs) {
          confirmed.set(time, row);
        }
      }
    } else {
      warnings.push("OKX\u5408\u7EA6K\u7EBF\u6682\u4E0D\u53EF\u7528\u3002");
    }
    const bars = [...confirmed.keys()].sort((a, b) => a - b).slice(-5);
    if (bars.length < 5) {
      warnings.push("OKX\u5DF2\u6536\u76D8\u4E14\u8FDE\u7EED\u53EF\u7528\u7684K\u7EBF\u4E0D\u8DB35\u6839\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002");
    }
    let ctVal = NaN;
    let ctMult = NaN;
    let instrumentValid = false;
    if (instrumentResult.status === "fulfilled") {
      const meta = instrumentResult.value.find((row) => row.instId === instId);
      ctVal = Number(meta?.ctVal);
      ctMult = Number(meta?.ctMult);
      const baseCcy = instId.split("-")[0];
      instrumentValid = Boolean(meta && meta.state === "live" && meta.settleCcy === "USDT" && meta.ctType === "linear" && meta.ctValCcy === baseCcy && Number.isFinite(ctVal) && ctVal > 0 && Number.isFinite(ctMult) && ctMult > 0);
    }
    if (!instrumentValid) {
      let detail;
      if (instrumentResult.status === "rejected") {
        const reason = instrumentResult.reason;
        detail = "\u5408\u7EA6\u89C4\u683C\u8BF7\u6C42\u5931\u8D25\uFF1A" + (reason instanceof Error ? reason.message : String(reason));
      } else {
        const meta = instrumentResult.value.find((row) => row.instId === instId);
        if (!meta) {
          detail = "\u63A5\u53E3\u6210\u529F\uFF0C\u4F46\u672A\u627E\u5230\u5408\u7EA6 " + instId;
        } else {
          const failed = [];
          if (meta.state !== "live") failed.push("state=" + String(meta.state));
          if (meta.settleCcy !== "USDT") failed.push("settleCcy=" + String(meta.settleCcy));
          if (meta.ctType !== "linear") failed.push("ctType=" + String(meta.ctType));
          if (meta.ctValCcy !== instId.split("-")[0]) {
            failed.push("ctValCcy=" + String(meta.ctValCcy));
          }
          if (!Number.isFinite(Number(meta.ctVal)) || Number(meta.ctVal) <= 0) {
            failed.push("ctVal=" + String(meta.ctVal));
          }
          if (!Number.isFinite(Number(meta.ctMult)) || Number(meta.ctMult) <= 0) {
            failed.push("ctMult=" + String(meta.ctMult));
          }
          detail = "\u5B57\u6BB5\u6821\u9A8C\u5931\u8D25\uFF1A" + (failed.join(", ") || "\u672A\u77E5\u539F\u56E0");
        }
      }
      warnings.push("OKX\u5408\u7EA6\u89C4\u683C\u8BCA\u65AD\uFF1A" + detail);
      warnings.push("OKX\u5408\u7EA6\u89C4\u683C\u7F3A\u5931\u6216\u4E0D\u7B26\u5408\u7EBF\u6027USDT\u57FA\u7840\u5E01\u8BA1\u4EF7\u89C4\u5219\uFF0C\u672A\u8BA1\u7B97\u4E3B\u52A8\u6210\u4EA4\u91CF\u3002");
    }
    const trades = /* @__PURE__ */ new Map();
    let historyComplete = false;
    let flow = [];
    const liveTradeSnapshot = liveTradeSnapshotProvider && instrumentValid ? liveTradeSnapshotProvider(instId, ctVal, ctMult) : void 0;
    if (liveFlowProvider && instrumentValid) {
      flow = liveFlowProvider(instId, interval, ctVal, ctMult, bars);
      if (flow.length !== 5) flow = [];
    }
    if (historyBackfillProvider && bars.length === 5 && instrumentValid) {
      const backfill = await historyBackfillProvider({
        identity: {
          instId,
          interval,
          ctVal,
          ctMult,
          boundary: bars[0],
          subscriptionStartedAt: liveTradeSnapshot?.subscribedAt ?? 0
        },
        fetchPage: async (after, timeoutMs) => {
          const query = new URLSearchParams({ instId, limit: "100", type: "1" });
          if (after) query.set("after", after);
          const page = await request2(
            "/api/v5/market/history-trades?" + query,
            timeoutMs
          );
          const mapped = page.map((trade) => {
            const time = Number(trade.ts);
            const px = Number(trade.px);
            const sz = Number(trade.sz);
            const baseSize = sz * ctVal * ctMult;
            if (!trade.tradeId || !Number.isFinite(time) || time <= 0 || !Number.isFinite(px) || px <= 0 || !Number.isFinite(sz) || sz <= 0 || !Number.isFinite(baseSize) || baseSize <= 0 || trade.side !== "buy" && trade.side !== "sell") {
              throw new Error("OKX\u5386\u53F2\u6210\u4EA4\u5305\u542B\u65E0\u6548\u8BB0\u5F55");
            }
            return {
              tradeId: trade.tradeId,
              time,
              baseSize,
              side: trade.side
            };
          });
          const oldest = oldestOkxTrade(mapped);
          return {
            trades: mapped,
            oldestId: oldest?.tradeId ?? "",
            oldestTime: oldest?.time ?? NaN,
            count: page.length
          };
        }
      });
      historyComplete = backfill.complete && backfill.latestFresh;
      if (historyComplete && liveTradeSnapshot) {
        const latestIds = new Set(backfill.latestTradeIds);
        const liveTrades = liveTradeSnapshot.trades;
        if (latestIds.size === 0 || liveTrades.length === 0 || !liveTrades.some((trade) => latestIds.has(trade.tradeId))) {
          historyComplete = false;
          warnings.push("OKX\u6700\u65B0\u5386\u53F2\u9875\u4E0E\u5B9E\u65F6\u6210\u4EA4\u5FEB\u7167\u6CA1\u6709ID\u4EA4\u96C6\uFF0C\u8BA2\u5355\u6D41\u5B8C\u6574\u6027\u65E0\u6CD5\u786E\u8BA4\u3002");
        }
      }
      if (historyComplete) {
        for (const trade of backfill.trades) {
          trades.set(trade.tradeId, {
            time: trade.time,
            baseSize: trade.baseSize,
            side: trade.side
          });
        }
      } else {
        warnings.push(backfill.error ? "OKX\u540E\u53F0\u5386\u53F2\u6210\u4EA4\u8865\u9F50\u6216\u6700\u65B0\u5237\u65B0\u5931\u8D25\uFF1A" + backfill.error : backfill.complete ? "OKX\u6700\u65B0\u6210\u4EA4\u7F13\u5B58\u5C1A\u672A\u5237\u65B0\uFF0C\u8BA2\u5355\u6D41\u6682\u4E0D\u53EF\u7528\u3002" : "OKX\u540E\u53F0\u5386\u53F2\u6210\u4EA4\u4ECD\u5728\u8865\u9F50\uFF0C\u8BA2\u5355\u6D41\u6682\u4E0D\u53EF\u7528\u3002");
      }
    }
    if (!historyBackfillProvider && bars.length === 5 && instrumentValid && (!liveFlowProvider || flow.length !== 5)) {
      let after;
      let reachedBoundary = false;
      const historyBoundary = bars[0];
      const historyDeadline = now() + 12e3;
      const seenCursors = /* @__PURE__ */ new Set();
      for (let pageNo = 0; pageNo < 100; pageNo++) {
        const remainingMs = historyDeadline - now();
        if (remainingMs <= 0) {
          warnings.push("OKX\u5386\u53F2\u6210\u4EA4\u5206\u9875\u8FBE\u523012\u79D2\u603B\u65F6\u95F4\u9884\u7B97\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002");
          break;
        }
        const query = new URLSearchParams({
          instId,
          limit: "100",
          type: "1"
        });
        if (after) query.set("after", after);
        let page;
        try {
          page = await request2(
            "/api/v5/market/history-trades?" + query,
            remainingMs
          );
        } catch {
          warnings.push(now() >= historyDeadline ? "OKX\u5386\u53F2\u6210\u4EA4\u5206\u9875\u8FBE\u523012\u79D2\u603B\u65F6\u95F4\u9884\u7B97\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002" : "OKX\u5386\u53F2\u6210\u4EA4\u5206\u9875\u8BFB\u53D6\u5931\u8D25\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002");
          break;
        }
        if (!page.length) {
          warnings.push("OKX\u5386\u53F2\u6210\u4EA4\u5206\u9875\u63D0\u524D\u7ED3\u675F\uFF0C\u65E0\u6CD5\u8BC1\u660E\u5B8C\u6574\u8986\u76D6K\u7EBF\u533A\u95F4\u3002");
          break;
        }
        let oldestTime = Infinity;
        let oldestId;
        let pageValid = true;
        for (const trade of page) {
          const time = Number(trade.ts);
          const px = Number(trade.px);
          const sz = Number(trade.sz);
          if (!trade.tradeId || !Number.isFinite(time) || time <= 0 || !Number.isFinite(px) || px <= 0 || !Number.isFinite(sz) || sz <= 0 || trade.side !== "buy" && trade.side !== "sell") {
            pageValid = false;
            continue;
          }
          if (time < oldestTime || time === oldestTime && oldestId !== void 0 && compareOkxTradeAge(
            { time, tradeId: trade.tradeId },
            { time: oldestTime, tradeId: oldestId }
          ) < 0) {
            oldestTime = time;
            oldestId = trade.tradeId;
          }
          const baseSize = sz * ctVal * ctMult;
          if (!Number.isFinite(baseSize) || baseSize <= 0) {
            pageValid = false;
            continue;
          }
          trades.set(trade.tradeId, {
            time,
            baseSize,
            side: trade.side
          });
        }
        if (!pageValid) {
          warnings.push("OKX\u5386\u53F2\u6210\u4EA4\u5305\u542B\u65E0\u6548\u8BB0\u5F55\uFF0C\u8BA2\u5355\u6D41\u5B8C\u6574\u6027\u65E0\u6CD5\u786E\u8BA4\u3002");
          break;
        }
        if (oldestTime <= historyBoundary) {
          reachedBoundary = true;
          historyComplete = true;
          break;
        }
        if (!oldestId || seenCursors.has(oldestId) || page.length < 100) {
          warnings.push("OKX\u5386\u53F2\u6210\u4EA4\u672A\u8986\u76D6\u6700\u65E9\u76EE\u6807K\u7EBF\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002");
          break;
        }
        seenCursors.add(oldestId);
        after = oldestId;
      }
      if (!reachedBoundary && !warnings.some((x) => x.includes("\u5386\u53F2\u6210\u4EA4"))) {
        warnings.push("OKX\u5386\u53F2\u6210\u4EA4\u8FBE\u5230\u5206\u9875\u4E0A\u9650\uFF0C\u8BA2\u5355\u6D41\u4E0D\u5B8C\u6574\u3002");
      }
    }
    if (historyBackfillProvider && historyComplete && !liveTradeSnapshot) {
      historyComplete = false;
      warnings.push("OKX\u5B9E\u65F6\u6210\u4EA4\u5FEB\u7167\u4E0D\u53EF\u7528\uFF0C\u8BA2\u5355\u6D41\u5B8C\u6574\u6027\u65E0\u6CD5\u786E\u8BA4\u3002");
    }
    let finalLiveTradeSnapshot = liveTradeSnapshot;
    if (historyComplete && liveTradeSnapshot && liveTradeSnapshot.subscribedAt <= bars[4] + stepMs) {
      finalLiveTradeSnapshot = liveTradeSnapshotProvider ? liveTradeSnapshotProvider(instId, ctVal, ctMult) : void 0;
      if (!finalLiveTradeSnapshot || finalLiveTradeSnapshot.subscribedAt !== liveTradeSnapshot.subscribedAt) {
        historyComplete = false;
        warnings.push("OKX\u5B9E\u65F6\u6210\u4EA4\u91C7\u96C6\u5728\u5386\u53F2\u5206\u9875\u671F\u95F4\u4E2D\u65AD\u6216\u91CD\u65B0\u8BA2\u9605\uFF0C\u8BA2\u5355\u6D41\u5B8C\u6574\u6027\u65E0\u6CD5\u786E\u8BA4\u3002");
      }
    }
    if (historyComplete && finalLiveTradeSnapshot && liveTradeSnapshot && finalLiveTradeSnapshot.subscribedAt === liveTradeSnapshot.subscribedAt) {
      for (const trade of finalLiveTradeSnapshot.trades) {
        if (trade.time >= liveTradeSnapshot.subscribedAt) {
          trades.set(trade.tradeId, {
            time: trade.time,
            baseSize: trade.baseSize,
            side: trade.side
          });
        }
      }
    }
    if (flow.length !== 5 && historyComplete && bars.length === 5 && instrumentValid) {
      flow = [];
      for (const barTime of bars) {
        let buy = 0;
        let sell = 0;
        for (const trade of trades.values()) {
          if (trade.time < barTime || trade.time >= barTime + stepMs) continue;
          if (trade.side === "buy") buy += trade.baseSize;
          else sell += trade.baseSize;
        }
        flow.push({
          time: barTime / 1e3,
          takerBuyBase: buy,
          takerSellBase: sell
        });
      }
    }
    if (flow.length !== 5 && bars.length === 5 && instrumentValid) {
      warnings.push(liveFlowProvider ? "OKX\u5B9E\u65F6\u6210\u4EA4\u8986\u76D6\u4E0D\u8DB3\uFF0C\u5386\u53F2\u6210\u4EA4\u4E5F\u672A\u80FD\u5B8C\u6574\u8865\u9F505\u6839\u5DF2\u6536\u76D8K\u7EBF\uFF0C\u8BA2\u5355\u6D41\u6682\u4E0D\u53EF\u7528\u3002" : "OKX\u4E3B\u52A8\u4E70\u5356\u91CF\u6CA1\u6709\u5B8C\u6574\u8986\u76D65\u6839\u5DF2\u6536\u76D8K\u7EBF\uFF0C\u5DF2\u5168\u90E8\u820D\u5F03\u3002");
    }
    const openInterest = [];
    let fundingRate = null;
    let nextFundingTime = null;
    if (fundingResult.status === "fulfilled") {
      const row = fundingResult.value.find((item) => item.instId === instId);
      const rate = row ? Number(row.settFundingRate) : NaN;
      const next = row ? Number(row.nextFundingTime) : NaN;
      if (row && Number.isFinite(rate) && Number.isFinite(next) && next > nowMs) {
        fundingRate = rate;
        nextFundingTime = next;
      } else {
        warnings.push("OKX\u672A\u8FD4\u56DE\u5339\u914D\u4EA4\u6613\u5BF9\u7684\u6709\u6548settFundingRate\u3002");
      }
    } else {
      warnings.push("OKX\u5408\u7EA6\u8D44\u91D1\u8D39\u7387\u6682\u4E0D\u53EF\u7528\u3002");
    }
    const tickerNowMs = now();
    let referencePrice = null;
    let referencePriceAsOf = null;
    if (tickerResult.status === "fulfilled") {
      const row = tickerResult.value.find((item) => item.instId === instId);
      const price = row ? Number(row.last) : NaN;
      const time = row ? Number(row.ts) : NaN;
      if (row && Number.isFinite(price) && price > 0 && Number.isFinite(time) && time > 0 && time <= tickerNowMs + 2e3 && tickerNowMs - time <= 3e4) {
        referencePrice = price;
        referencePriceAsOf = time;
      } else {
        warnings.push("OKX\u6700\u65B0\u6210\u4EA4\u4EF7\u7F3A\u5931\u6216\u5DF2\u8FC7\u671F\uFF0C\u4E0D\u7528\u4E8E\u5165\u573A\u533A\u95F4\u786E\u8BA4\u3002");
      }
    } else {
      warnings.push("OKX\u6700\u65B0\u6210\u4EA4\u4EF7\u6682\u4E0D\u53EF\u7528\uFF0C\u4E0D\u7528\u4E8E\u5165\u573A\u533A\u95F4\u786E\u8BA4\u3002");
    }
    const asOf = now();
    const status = flow.length === 5 || fundingRate !== null || referencePrice !== null ? "partial" : "unavailable";
    return {
      symbol,
      venue: "OKX USDT-SWAP",
      interval,
      status,
      asOf,
      flow,
      openInterest,
      fundingRate,
      nextFundingTime,
      ...referencePrice !== null ? { referencePrice, referencePriceAsOf } : {},
      warnings
    };
  };
}
var getOkxPerpetualMetrics = createOkxPerpetualMetricsReader(
  void 0,
  Date.now,
  getOkxPerpetualFlow,
  getOkxPerpetualTradeSnapshot,
  async (input) => {
    if (!okxHistoryBackfill) throw new Error("OKX\u5386\u53F2\u7F13\u5B58\u76EE\u5F55\u5C1A\u672A\u914D\u7F6E");
    return okxHistoryBackfill.get(input);
  }
);
async function getPerpetualMetrics(params) {
  const venue = (params.get("venue") ?? "binance").trim().toLowerCase();
  if (venue === "okx") return getOkxPerpetualMetrics(params);
  if (venue !== "binance") throw new RangeError("\u5408\u7EA6\u884C\u60C5\u4EA4\u6613\u6240\u4EC5\u652F\u6301binance\u6216okx\u3002");
  return getBinancePerpetualMetrics(params);
}

// lib/perpetual-universe.ts
var number2 = (value) => typeof value === "string" && value.trim() !== "" ? Number(value) : typeof value === "number" ? value : NaN;
var positive = (value) => Number.isFinite(value) && value > 0;
function createBinancePerpetualUniverseScanner(fetcher = (url, init) => fetch(url, init), now = Date.now) {
  return async function scan(options = {}) {
    const requestedLimit = options.limit ?? 100;
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 1e3)
      throw new RangeError("\u5408\u7EA6\u626B\u63CF\u6570\u91CF\u9650\u5236\u65E0\u6548\u3002");
    const limit = requestedLimit;
    const minVolume = options.minQuoteVolume24h ?? 1e7;
    const minTrades = options.minTrades24h ?? 500;
    const maxSpreadBps = options.maxSpreadBps ?? 30;
    const maxAbsPriceChangePct24h = options.maxAbsPriceChangePct24h ?? 50;
    if (!Number.isFinite(minVolume) || minVolume < 0 || !Number.isFinite(minTrades) || minTrades < 0 || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 || !Number.isFinite(maxAbsPriceChangePct24h) || maxAbsPriceChangePct24h <= 0) throw new RangeError("\u5408\u7EA6\u626B\u63CF\u95E8\u69DB\u65E0\u6548\u3002");
    const request2 = async (url) => {
      const response = await fetcher(url, { method: "GET", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(7e3), headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error("Binance\u5408\u7EA6\u626B\u63CF\u8BF7\u6C42\u5931\u8D25\uFF1AHTTP " + response.status);
      return response.json();
    };
    const [infoPayload, tickerPayload, bookPayload] = await Promise.all([
      request2("https://fapi.binance.com/fapi/v1/exchangeInfo"),
      request2("https://fapi.binance.com/fapi/v1/ticker/24hr"),
      request2("https://fapi.binance.com/fapi/v1/ticker/bookTicker")
    ]);
    const info = infoPayload;
    if (!Array.isArray(info?.symbols) || !Array.isArray(tickerPayload) || !Array.isArray(bookPayload)) throw new Error("Binance\u5408\u7EA6\u76EE\u5F55\u300124\u5C0F\u65F6\u884C\u60C5\u6216\u76D8\u53E3\u683C\u5F0F\u5F02\u5E38\u3002");
    const eligible = new Set(info.symbols.flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const row = value;
      return row.status === "TRADING" && row.contractType === "PERPETUAL" && row.quoteAsset === "USDT" && typeof row.symbol === "string" && /^[A-Z0-9]{2,26}USDT$/.test(row.symbol) ? [row.symbol] : [];
    }));
    const asOf = now(), seen = /* @__PURE__ */ new Set(), books = /* @__PURE__ */ new Map();
    for (const row of bookPayload) {
      if (typeof row?.symbol === "string" && !books.has(row.symbol)) books.set(row.symbol, row);
    }
    const rows3 = tickerPayload.flatMap((row) => {
      if (typeof row?.symbol !== "string" || !eligible.has(row.symbol) || seen.has(row.symbol)) return [];
      const quoteVolume24h = number2(row.quoteVolume), priceChangePct24h = number2(row.priceChangePercent), tradeCount24h = number2(row.count), closeTime = number2(row.closeTime);
      const book = books.get(row.symbol), bid = number2(book?.bidPrice), bidQty = number2(book?.bidQty), ask = number2(book?.askPrice), askQty = number2(book?.askQty), bookTime = number2(book?.time);
      if (!positive(quoteVolume24h) || !Number.isFinite(priceChangePct24h) || !Number.isFinite(tradeCount24h) || !Number.isFinite(closeTime) || closeTime > asOf + 3e4 || asOf - closeTime > 12e4 || !positive(bid) || !positive(bidQty) || !positive(ask) || !positive(askQty) || ask < bid || !Number.isFinite(bookTime) || bookTime > asOf + 3e4 || asOf - bookTime > 15e3) return [];
      const mid = (bid + ask) / 2, spreadBps = (ask - bid) / mid * 1e4;
      if (!Number.isFinite(spreadBps) || spreadBps > maxSpreadBps) return [];
      seen.add(row.symbol);
      if (tradeCount24h < minTrades || quoteVolume24h < minVolume || Math.abs(priceChangePct24h) > maxAbsPriceChangePct24h) return [];
      return [{ symbol: row.symbol, quoteVolume24h, priceChangePct24h, tradeCount24h, spreadBps, bidNotionalUsdt: bid * bidQty, askNotionalUsdt: ask * askQty, rank: 0, asOf: Math.min(closeTime, bookTime), warnings: [] }];
    }).sort((a, b) => b.quoteVolume24h - a.quoteVolume24h || Math.abs(b.priceChangePct24h) - Math.abs(a.priceChangePct24h) || a.symbol.localeCompare(b.symbol)).slice(0, limit);
    return rows3.map((row, index) => ({ ...row, rank: index + 1 }));
  };
}
var OKX_US_API = "https://us.okx.com/api/v5";
function createOkxPerpetualUniverseScanner(fetcher = (url, init) => fetch(url, init), now = Date.now) {
  return async function scan(options = {}) {
    const requestedLimit = options.limit ?? 100;
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 1e3)
      throw new RangeError("OKX\u5408\u7EA6\u626B\u63CF\u6570\u91CF\u9650\u5236\u65E0\u6548\u3002");
    const minVolume = options.minQuoteVolume24h ?? 1e7;
    const maxSpreadBps = options.maxSpreadBps ?? 30;
    const maxAbsPriceChangePct24h = options.maxAbsPriceChangePct24h ?? 50;
    if (!Number.isFinite(minVolume) || minVolume < 0 || !Number.isFinite(maxSpreadBps) || maxSpreadBps <= 0 || !Number.isFinite(maxAbsPriceChangePct24h) || maxAbsPriceChangePct24h <= 0)
      throw new RangeError("\u5408\u7EA6\u626B\u63CF\u95E8\u69DB\u65E0\u6548\u3002");
    const request2 = async (endpoint) => {
      const response = await fetcher(OKX_US_API + endpoint, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(7e3),
        headers: { Accept: "application/json" }
      });
      if (!response.ok)
        throw new Error("OKX \u7F8E\u56FD\u7AD9\u5408\u7EA6\u626B\u63CF\u8BF7\u6C42\u5931\u8D25\uFF1AHTTP " + response.status);
      const payload = await response.json();
      if (payload?.code !== "0" || !Array.isArray(payload.data))
        throw new Error("OKX \u7F8E\u56FD\u7AD9\u5408\u7EA6\u626B\u63CF\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38\u3002");
      return payload.data;
    };
    const [instrumentPayload, tickerPayload] = await Promise.all([
      request2("/public/instruments?instType=SWAP"),
      request2("/market/tickers?instType=SWAP")
    ]);
    if (!Array.isArray(instrumentPayload) || !Array.isArray(tickerPayload))
      throw new Error("OKX \u7F8E\u56FD\u7AD9\u5408\u7EA6\u76EE\u5F55\u6216\u884C\u60C5\u683C\u5F0F\u5F02\u5E38\u3002");
    const specs = /* @__PURE__ */ new Map();
    for (const value of instrumentPayload) {
      if (!value || typeof value.instId !== "string") continue;
      const match = /^(.+)-USDT-SWAP$/.exec(value.instId);
      if (!match || value.state !== "live" || value.settleCcy !== "USDT" || value.ctType !== "linear")
        continue;
      const base = match[1];
      const ctVal = number2(value.ctVal);
      const ctMult = value.ctMult === void 0 || value.ctMult === null || value.ctMult === "" ? 1 : number2(value.ctMult);
      if (value.ctValCcy !== base || !positive(ctVal) || !positive(ctMult)) continue;
      specs.set(value.instId, { base, ctVal, ctMult });
    }
    const asOf = now();
    const seen = /* @__PURE__ */ new Set();
    const warnings = ["OKX \u7F8E\u56FD\u7AD9\u672A\u63D0\u4F9B\u53EF\u9760\u768424\u5C0F\u65F6\u6210\u4EA4\u7B14\u6570\uFF1B\u8BE5\u6307\u6807\u4E0D\u53C2\u4E0E\u7B5B\u9009\u548C\u8BC4\u5206\u3002"];
    const rows3 = tickerPayload.flatMap((row) => {
      if (!row || typeof row.instId !== "string" || seen.has(row.instId)) return [];
      const spec = specs.get(row.instId);
      if (!spec) return [];
      const last = number2(row.last), open = number2(row.open24h);
      const baseVolume = number2(row.volCcy24h);
      const bid = number2(row.bidPx), bidSz = number2(row.bidSz);
      const ask = number2(row.askPx), askSz = number2(row.askSz);
      const timestamp = number2(row.ts);
      if (!positive(last) || !positive(open) || !positive(baseVolume) || !positive(bid) || !positive(bidSz) || !positive(ask) || !positive(askSz) || !Number.isFinite(timestamp) || timestamp > asOf + 3e4 || asOf - timestamp > 12e4 || ask < bid) return [];
      const quoteVolume24h = baseVolume * last;
      const priceChangePct24h = (last / open - 1) * 100;
      const contractBase = spec.ctVal * spec.ctMult;
      const bidNotionalUsdt = bidSz * contractBase * bid;
      const askNotionalUsdt = askSz * contractBase * ask;
      const mid = (bid + ask) / 2;
      const spreadBps = (ask - bid) / mid * 1e4;
      if (!positive(quoteVolume24h) || !Number.isFinite(priceChangePct24h) || !positive(bidNotionalUsdt) || !positive(askNotionalUsdt) || !Number.isFinite(spreadBps) || spreadBps > maxSpreadBps || quoteVolume24h < minVolume || Math.abs(priceChangePct24h) > maxAbsPriceChangePct24h) return [];
      seen.add(row.instId);
      return [{
        symbol: spec.base + "USDT",
        instId: row.instId,
        settleCcy: "USDT",
        contractType: "linear",
        quoteVolume24h,
        priceChangePct24h,
        tradeCount24h: null,
        spreadBps,
        bidNotionalUsdt,
        askNotionalUsdt,
        rank: 0,
        asOf: Math.min(timestamp, asOf),
        warnings: [...warnings]
      }];
    }).sort(
      (a, b) => b.quoteVolume24h - a.quoteVolume24h || Math.abs(b.priceChangePct24h) - Math.abs(a.priceChangePct24h) || a.symbol.localeCompare(b.symbol)
    ).slice(0, requestedLimit);
    return rows3.map((row, index) => ({ ...row, rank: index + 1 }));
  };
}
var scanOkxUsdtPerpetuals = createCachedPerpetualUniverseScanner(createOkxPerpetualUniverseScanner());
function createCachedPerpetualUniverseScanner(scanner = createBinancePerpetualUniverseScanner(), ttlMs = 15e3, now = Date.now) {
  if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new RangeError("\u5408\u7EA6\u626B\u63CF\u7F13\u5B58\u65F6\u957F\u65E0\u6548\u3002");
  const cache2 = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  return async function scanCached(options = {}) {
    const key = JSON.stringify({
      limit: options.limit ?? 100,
      minQuoteVolume24h: options.minQuoteVolume24h ?? 1e7,
      minTrades24h: options.minTrades24h ?? 500,
      maxSpreadBps: options.maxSpreadBps ?? 30,
      maxAbsPriceChangePct24h: options.maxAbsPriceChangePct24h ?? 50
    });
    const cached2 = cache2.get(key);
    if (cached2 && cached2.expiresAt > now()) return cached2.rows.map((row) => ({ ...row, warnings: [...row.warnings] }));
    let request2 = pending.get(key);
    if (!request2) {
      request2 = scanner(options).then((rows3) => {
        cache2.set(key, { expiresAt: now() + ttlMs, rows: rows3 });
        return rows3;
      }).finally(() => pending.delete(key));
      pending.set(key, request2);
    }
    return (await request2).map((row) => ({ ...row, warnings: [...row.warnings] }));
  };
}
var scanBinanceUsdtPerpetuals = createCachedPerpetualUniverseScanner();

// lib/history-window.ts
var HistoryBoundary = class extends Error {
  status;
  constructor(status) {
    super("\u5386\u53F2\u884C\u60C5\u7A97\u53E3\u5DF2\u5230\u8FB9\u754C\u3002");
    this.status = status;
  }
};
async function loadYahooHistory(url, window, symbol, fetcher = fetch) {
  const options = { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(1e4) };
  const res = await fetcher(url.toString(), options);
  const payload = await res.json();
  const result = payload?.chart?.result?.[0], meta = result?.meta;
  if (!res.ok) {
    const problem = payload?.chart?.error;
    if (res.status !== 400 || problem?.code !== "Bad Request" || !/^Data doesn't exist for startDate\s*=/.test(problem?.description ?? "")) throw new Error("\u5386\u53F2\u884C\u60C5\u8BF7\u6C42\u5931\u8D25\uFF08HTTP " + res.status + "\uFF09\u3002");
  } else {
    if (payload?.chart?.error || !meta || meta.symbol !== symbol) throw new Error("\u5386\u53F2\u884C\u60C5\u5408\u7EA6\u4E0E\u5F53\u524D\u56FE\u8868\u4E0D\u4E00\u81F4\u3002");
    if (Array.isArray(result.timestamp) && result.timestamp.length) return payload;
  }
  if (window.atRetentionStart) throw new HistoryBoundary("end");
  let listing = meta?.firstTradeDate;
  if (!Number.isFinite(listing)) {
    const metadata = new URL(url);
    metadata.search = new URLSearchParams({ range: "5d", interval: "1d" }).toString();
    const check = await fetcher(metadata.toString(), options);
    if (!check.ok) throw new Error("\u5386\u53F2\u884C\u60C5\u8FB9\u754C\u6838\u9A8C\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002");
    const info = (await check.json())?.chart?.result?.[0]?.meta;
    if (info?.symbol !== symbol) throw new Error("\u5386\u53F2\u884C\u60C5\u8FB9\u754C\u7684\u6807\u7684\u4E0D\u4E00\u81F4\u3002");
    listing = info.firstTradeDate;
  }
  throw new HistoryBoundary(typeof listing === "number" && Number.isFinite(listing) && window.end <= listing ? "end" : "unsupported");
}
function yahooHistoryWindow(source, interval, before, count, now) {
  const host = source.endsWith(" \xB7 query1.finance.yahoo.com") ? "query1.finance.yahoo.com" : source.endsWith(" \xB7 query2.finance.yahoo.com") ? "query2.finance.yahoo.com" : null;
  if (!host) return null;
  const day4 = 86400;
  const daysPerBar = { "1m": 1 / 240, "5m": 1 / 48, "15m": 1 / 16, "30m": 1 / 8, "1h": 1 / 4, "4h": 1, "1d": 2, "1w": 7, "1M": 31 }[interval];
  const retention = interval === "1m" ? 30 : ["5m", "15m", "30m"].includes(interval) ? 60 : ["1h", "4h"].includes(interval) ? 730 : Infinity;
  const floor = Math.max(0, Math.ceil(now - retention * day4));
  const span = Math.min(interval === "1m" ? 7 : Infinity, Math.ceil(count * daysPerBar) + 8 + (interval === "1M" ? 31 : 0));
  const start = Math.max(floor, before - span * day4);
  return { host, start, end: before, atRetentionStart: start === floor };
}

// lib/spot-flow.ts
function parseWindow(params) {
  const symbol = params.get("symbol") ?? "", venue = params.get("venue") ?? "";
  const start = Number(params.get("start")), end = Number(params.get("end"));
  const direction = params.get("direction"), price = params.get("boundary"), parent = params.get("parentClose");
  const crossing = direction !== null || price !== null;
  if (!/^[A-Z0-9]{2,30}$/.test(symbol) || !venue || venue.length > 40 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start || end > 864e10 || start % 60 !== 0 || end % 60 !== 0 || end - start > (crossing ? 31 * 86400 : 3600) || end - start > 4 * 3600 && (start % 3600 !== 0 || end % 3600 !== 0)) {
    throw new RangeError("\u6210\u4EA4\u89C2\u5BDF\u533A\u95F4\u6216\u6807\u7684\u65E0\u6548\u3002");
  }
  if (!crossing && parent === null) return { symbol, venue, start, end };
  const boundary = Number(price);
  if (direction !== "up" && direction !== "down" || !Number.isFinite(boundary) || boundary <= 0 || parent !== null && (!Number.isFinite(Number(parent)) || Number(parent) <= 0)) {
    throw new RangeError("\u4E2D\u67A2\u8FB9\u754C\u6216\u7A81\u7834\u65B9\u5411\u65E0\u6548\u3002");
  }
  return { symbol, venue, start, end, crossing: { direction, boundary, parentClose: parent === null ? void 0 : Number(parent) } };
}
function decimal(value) {
  return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}
function readBars(raw, start, end, span) {
  if (!Array.isArray(raw) || raw.length !== (end - start) / span) return "incomplete";
  const bars = [];
  for (const row of raw) {
    const time = start + bars.length * span;
    if (!Array.isArray(row) || row[0] !== time * 1e3 || row[6] !== (time + span) * 1e3 - 1) return "incomplete";
    const volume = decimal(row[5]), takerBuy = decimal(row[9]);
    const [open, high, low, close] = row.slice(1, 5).map(decimal);
    if (!Number.isFinite(volume) || !Number.isFinite(takerBuy) || takerBuy > volume || ![open, high, low, close].every((n) => Number.isFinite(n) && n > 0) || high < Math.max(open, close) || low > Math.min(open, close)) return "incomplete";
    bars.push({ time, open, high, low, close, volume, takerBuy });
  }
  return bars;
}
function beyond(price, crossing) {
  return crossing.direction === "up" ? price > crossing.boundary : price < crossing.boundary;
}
function matchesClose(price, crossing) {
  return beyond(price, crossing) && (crossing.parentClose === void 0 || price === crossing.parentClose);
}
function observe(minutes3, window, crossing) {
  if (crossing) {
    if (!matchesClose(minutes3[minutes3.length - 1].close, crossing)) return { ...window, status: "unavailable", reason: "incomplete" };
    let first = minutes3.length - 1;
    while (first > 0 && beyond(minutes3[first - 1].close, crossing)) first--;
    minutes3 = minutes3.slice(first, first + 5);
  }
  let buyVolume = 0, sellVolume = 0;
  for (const minute of minutes3) {
    buyVolume += minute.takerBuy;
    sellVolume += minute.volume - minute.takerBuy;
  }
  const totalVolume = buyVolume + sellVolume;
  if (!Number.isFinite(totalVolume)) return { ...window, status: "unavailable", reason: "incomplete" };
  if (totalVolume === 0) return { ...window, status: "unavailable", reason: "no-trades" };
  return {
    ...window,
    status: "ready",
    observedStart: minutes3[0].time,
    observedEnd: minutes3[minutes3.length - 1].time + 60,
    minutes: minutes3.length,
    baseAsset: window.symbol === "BTCUSDT" ? "BTC" : "ETH",
    buyVolume,
    sellVolume,
    totalVolume,
    buyShare: buyVolume / totalVolume
  };
}
function createSpotFlowReader(fetcher = fetch, now = Date.now) {
  const cache2 = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  let rateLimitedUntil = 0;
  async function load(window, span) {
    const { start, end, symbol } = window;
    const params = new URLSearchParams({ symbol, interval: span === 60 ? "1m" : "1h", startTime: String(start * 1e3), endTime: String(end * 1e3 - 1), limit: String((end - start) / span) });
    try {
      const response = await fetcher("https://data-api.binance.vision/api/v3/klines?" + params, {
        credentials: "omit",
        signal: AbortSignal.timeout(6500),
        redirect: "error",
        headers: { Accept: "application/json" }
      });
      if (response.status === 429 || response.status === 418) {
        const retry = response.headers.get("retry-after");
        const until = retry && /^\d+$/.test(retry) ? now() + Number(retry) * 1e3 : Date.parse(retry ?? "");
        rateLimitedUntil = Math.max(rateLimitedUntil, Number.isFinite(until) && until > now() ? until : now() + 6e4);
      }
      if (!response.ok) return "upstream";
      return readBars(await response.json(), start, end, span);
    } catch {
      return "upstream";
    }
  }
  async function cached2(window, span) {
    const key = [window.symbol, span, window.start, window.end].join(":");
    const saved = cache2.get(key);
    if (saved && saved.expires > now()) return saved.data;
    let request2 = pending.get(key);
    if (!request2) {
      if (pending.size >= 4 || rateLimitedUntil > now()) return "upstream";
      request2 = load(window, span).then((value) => {
        cache2.delete(key);
        if (cache2.size >= 96) cache2.delete(cache2.keys().next().value);
        cache2.set(key, { data: value, expires: now() + (Array.isArray(value) ? 36e5 : 5e3) });
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key, request2);
    }
    return request2;
  }
  async function observeLong(window, crossing) {
    const hours = await cached2(window, 3600);
    const unavailable = (reason) => ({ ...window, status: "unavailable", reason });
    if (typeof hours === "string") return unavailable(hours);
    if (!matchesClose(hours[hours.length - 1].close, crossing)) return unavailable("incomplete");
    const checked = /* @__PURE__ */ new Map();
    const started = now();
    async function minutesOf(hour) {
      const saved = checked.get(hour.time);
      if (saved) return saved;
      if (checked.size >= 8 || now() - started >= 12e3) return "budget";
      const bars = await cached2({ ...window, start: hour.time, end: hour.time + 3600 }, 60);
      if (typeof bars === "string") return bars;
      if (bars[0].open !== hour.open || bars[59].close !== hour.close || Math.max(...bars.map((b) => b.high)) !== hour.high || Math.min(...bars.map((b) => b.low)) !== hour.low) return "incomplete";
      checked.set(hour.time, bars);
      return bars;
    }
    let first = window.start;
    for (let i = hours.length - 1; i >= 0; i--) {
      const hour = hours[i];
      if (!beyond(hour.close, crossing)) {
        first = hour.time + 3600;
        break;
      }
      if (beyond(crossing.direction === "up" ? hour.low : hour.high, crossing)) continue;
      const bars = await minutesOf(hour);
      if (typeof bars === "string") return unavailable(bars);
      const lastInside = bars.findLast((b) => !beyond(b.close, crossing));
      if (lastInside) {
        first = lastInside.time + 60;
        break;
      }
    }
    const stop = Math.min(first + 300, window.end), observed = [];
    for (let time = first; time < stop; time += 60) {
      const hour = hours[Math.floor((time - window.start) / 3600)];
      const bars = await minutesOf(hour);
      if (typeof bars === "string") return unavailable(bars);
      const b = bars[(time - hour.time) / 60];
      if (!beyond(b.close, crossing)) return unavailable("incomplete");
      observed.push(b);
    }
    return observe(observed, window);
  }
  return async function getSpotFlow2(params) {
    const { crossing, ...window } = parseWindow(params);
    if (!["BTCUSDT", "ETHUSDT"].includes(window.symbol) || window.venue !== "Binance")
      return { ...window, status: "unavailable", reason: "unsupported" };
    if (window.end * 1e3 > now()) return { ...window, status: "unavailable", reason: "incomplete" };
    if (crossing && window.end - window.start > 4 * 3600) return observeLong(window, crossing);
    const data = await cached2(window, 60);
    if (typeof data === "string") return { ...window, status: "unavailable", reason: data };
    return observe(data, window, crossing);
  };
}
var getSpotFlow = createSpotFlowReader();

// lib/okx-open-interest-collector.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { mkdir as mkdir2, readFile as readFile2, rename as rename2, rm, writeFile as writeFile2 } from "node:fs/promises";
import { join as join2 } from "node:path";
var INST_ID = "BTC-USDT-SWAP";
var ENDPOINT = "https://us.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP";
function validDecimal(value) {
  if (typeof value !== "string" && typeof value !== "number") return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0;
}
function validTimestamp(value) {
  if (typeof value !== "string" && typeof value !== "number") return false;
  return /^\d+$/.test(String(value)) && Number.isFinite(Number(value)) && Number(value) > 0;
}
function createOkxOpenInterestCollector(options) {
  if (!options.storageDir?.trim()) {
    throw new Error("storageDir is required; shared cache is not an allowed default");
  }
  const intervalMs = Math.max(1e3, Math.floor(options.intervalMs ?? 6e4));
  const maxSamples = Math.max(1, Math.floor(options.maxSamples ?? 1e4));
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const timers = options.timers ?? {
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) => clearInterval(handle)
  };
  const file = join2(options.storageDir, "BTC-USDT-SWAP.json");
  let samples = [];
  let timer = null;
  let polling = false;
  let loaded = false;
  let lastError = null;
  let polls = 0;
  let successes = 0;
  let errors = 0;
  let duplicates = 0;
  let lastPollAt = null;
  async function load() {
    if (loaded) return;
    await mkdir2(options.storageDir, { recursive: true, mode: 448 });
    try {
      const parsed = JSON.parse(await readFile2(file, "utf8"));
      if (parsed.version === 1 && parsed.instId === INST_ID && Array.isArray(parsed.samples)) {
        samples = parsed.samples.filter(
          (item) => item?.instId === INST_ID && validDecimal(item.oi) && validDecimal(item.oiCcy) && validDecimal(item.oiUsd) && validTimestamp(item.ts) && item.time === Number(item.ts) && item.timestampBasis === "unknown"
        );
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    loaded = true;
  }
  async function persist(nextSamples = samples) {
    const state = {
      version: 1,
      instId: INST_ID,
      timestampBasis: "unknown",
      samples: nextSamples.slice(-maxSamples)
    };
    const temp = `${file}.${randomUUID2()}.tmp`;
    try {
      await writeFile2(temp, JSON.stringify(state), { mode: 384 });
      await rename2(temp, file);
    } finally {
      await rm(temp, { force: true }).catch(() => void 0);
    }
  }
  async function poll() {
    if (polling) return;
    polling = true;
    polls += 1;
    lastPollAt = now();
    try {
      await load();
      const response = await fetcher(ENDPOINT, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(7e3)
      });
      if (!response.ok) throw new Error(`OKX HTTP ${response.status}`);
      const payload = await response.json();
      if (payload.code !== "0" || !Array.isArray(payload.data)) {
        throw new Error(`OKX response error: ${String(payload.code ?? "invalid")} ${String(payload.msg ?? "")}`);
      }
      const row = payload.data.find((item) => item?.instId === INST_ID);
      if (!row || !validDecimal(row.oi) || !validDecimal(row.oiCcy) || !validDecimal(row.oiUsd) || !validTimestamp(row.ts)) {
        throw new Error("OKX open-interest payload is missing valid oi/oiCcy/oiUsd/ts");
      }
      const ts = String(row.ts);
      if (samples.some((item) => item.ts === ts)) {
        duplicates += 1;
        successes += 1;
        lastError = null;
        return;
      }
      const sample = {
        instId: INST_ID,
        oi: String(row.oi),
        oiCcy: String(row.oiCcy),
        oiUsd: String(row.oiUsd),
        ts,
        time: Number(ts),
        timestampBasis: "unknown"
      };
      const nextSamples = [...samples, sample].sort((a, b) => a.time - b.time).slice(-maxSamples);
      await persist(nextSamples);
      samples = nextSamples;
      successes += 1;
      lastError = null;
    } catch (error) {
      errors += 1;
      lastError = error instanceof Error ? error.message : String(error);
    } finally {
      polling = false;
    }
  }
  async function start() {
    if (timer !== null) return;
    await load();
    timer = timers.setInterval(() => {
      void poll();
    }, intervalMs);
    void poll();
  }
  function stop() {
    if (timer !== null) {
      timers.clearInterval(timer);
      timer = null;
    }
  }
  async function getSamples() {
    await load();
    return samples.map((sample) => ({ ...sample }));
  }
  function getDiagnostics() {
    return {
      running: timer !== null,
      polling,
      polls,
      successes,
      errors,
      duplicates,
      lastError,
      lastSampleTs: samples.length ? samples[samples.length - 1].ts : null,
      lastPollAt,
      sampleCount: samples.length
    };
  }
  return { poll, start, stop, getSamples, getDiagnostics };
}

// lib/battle-deployment.ts
var battleDeployments = [
  { tier: "infantry", min: 0, zh: "\u6B65\u5175", en: "Infantry" },
  { tier: "grenade", min: 1e4, zh: "\u624B\u69B4\u5F39", en: "Grenade" },
  { tier: "armor", min: 5e4, zh: "\u70AE\u51FB", en: "Cannon" },
  { tier: "artillery", min: 25e4, zh: "\u91CD\u70AE", en: "Heavy artillery" },
  { tier: "air", min: 1e6, zh: "\u7A7A\u88AD", en: "Airstrike" }
];

// lib/battle-tape.ts
function compareIds(left, right) {
  const a = BigInt(left), b = BigInt(right);
  return a > b ? 1 : a < b ? -1 : 0;
}
var depthLimit = 100;
var venues = ["Binance", "OKX"];
var object = (x) => x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
function positive2(x) {
  if (typeof x !== "string" || !/^\d+(?:\.\d+)?$/.test(x)) return NaN;
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}
function dataRows(raw) {
  const body = object(raw);
  return body.code === "0" && Array.isArray(body.data) ? body.data : null;
}
function pairId(symbol) {
  return symbol.slice(0, -4) + "-USDT";
}
function recentPrints(trades, key, end) {
  const fresh = trades.filter((t) => t.ms >= (end - 12) * 1e3);
  const top = fresh.filter((t) => t.amount >= battleDeployments[1].min).sort((a, b) => b.amount - a.amount).slice(0, 6);
  const chosen = new Set(top);
  for (const side of ["buy", "sell"]) {
    const last = fresh.findLast((t) => t.side === side);
    if (last) chosen.add(last);
  }
  for (let i = fresh.length - 1; i >= 0 && chosen.size < 24; i--) chosen.add(fresh[i]);
  const sample = fresh.filter((t) => chosen.has(t));
  return sample.map((t) => ({ id: key + "/" + t.id, time: t.ms / 1e3, side: t.side, notional: t.amount }));
}
function readFlow(raw, venue, symbol, asOfMs, limit, tails) {
  const rows3 = venue === "Binance" ? raw : dataRows(raw);
  if (!Array.isArray(rows3) || !rows3.length || rows3.length > limit) return null;
  let trades = [];
  const ids = /* @__PURE__ */ new Set();
  const end = Math.floor(asOfMs / 1e3), start = end - 60;
  for (const row of rows3) {
    const r = object(row);
    let trade;
    if (venue === "Binance") {
      if (typeof r.isBuyerMaker !== "boolean" || typeof r.id !== "number" || !Number.isSafeInteger(r.id) || r.id < 0 || typeof r.time !== "number" || !Number.isFinite(positive2(r.qty))) return null;
      trade = { id: String(r.id), ms: r.time, price: positive2(r.price), amount: positive2(r.quoteQty), side: r.isBuyerMaker ? "sell" : "buy" };
    } else {
      if (r.instId !== pairId(symbol) || r.side !== "buy" && r.side !== "sell" || typeof r.tradeId !== "string" || !/^\d{1,32}$/.test(r.tradeId) || typeof r.ts !== "string" || !/^\d+$/.test(r.ts)) return null;
      const price = positive2(r.px);
      trade = { id: r.tradeId, ms: Number(r.ts), price, amount: price * positive2(r.sz), side: r.side };
    }
    if (!Number.isSafeInteger(trade.ms) || trade.ms <= 0 || trade.ms > asOfMs + 1500 || !Number.isFinite(trade.price) || !Number.isFinite(trade.amount) || trade.amount <= 0 || ids.has(trade.id)) return null;
    ids.add(trade.id);
    trades.push(trade);
  }
  const chronological = (a, b) => a.ms - b.ms || compareIds(a.id, b.id);
  trades.sort(chronological);
  const key = venue + "/" + symbol, tail = tails.get(key);
  if (tail && tail.trades.at(-1).ms <= asOfMs && trades.at(-1).ms < tail.trades.at(-1).ms) return null;
  let knownFrom = trades.length === limit ? trades[0].ms : 0;
  if (tail && tail.trades.at(-1).ms >= start * 1e3 && tail.trades.at(-1).ms <= trades.at(-1).ms) {
    const previous = new Map(tail.trades.map((t) => [t.id, t]));
    const overlap = trades.filter((t) => previous.has(t.id));
    if (overlap.length && overlap.every((t) => {
      const old = previous.get(t.id);
      return old.ms === t.ms && old.side === t.side && old.price === t.price && old.amount === t.amount;
    })) {
      knownFrom = Math.min(knownFrom, tail.knownFrom);
      for (const t of trades) previous.set(t.id, t);
      trades = [...previous.values()].sort(chronological);
    }
  }
  trades = trades.filter((t) => t.ms >= start * 1e3);
  if (!trades.length) return null;
  if (trades.length > 12e3) {
    trades = trades.slice(-12e3);
    knownFrom = Math.max(knownFrom, trades[0].ms);
  }
  if (tails.size >= 16 && !tails.has(key)) tails.delete(tails.keys().next().value);
  tails.delete(key);
  tails.set(key, { trades, knownFrom });
  const latest = trades.findLast((t) => t.ms <= asOfMs);
  const lastTrade = latest ? { id: latest.id, time: latest.ms / 1e3, price: latest.price } : null;
  const observed = trades.filter((t) => t.ms >= start * 1e3 && t.ms < end * 1e3);
  if (!observed.length) return { flow: null, lastTrade };
  const buckets = Array.from({ length: 6 }, (_, i) => ({ start: start + i * 10, buy: 0, sell: 0 }));
  let buy = 0, sell = 0, largest = observed[0];
  for (const t of observed) {
    if (t.side === "buy") buy += t.amount;
    else sell += t.amount;
    const index = Math.floor((t.ms / 1e3 - start) / 10);
    buckets[index][t.side] += t.amount;
    if (t.amount > largest.amount) largest = t;
  }
  if (!Number.isFinite(buy + sell)) return null;
  return { lastTrade, flow: {
    buy,
    sell,
    count: observed.length,
    firstTime: observed[0].ms / 1e3,
    lastTime: observed.at(-1).ms / 1e3,
    windowSeconds: 60,
    limited: knownFrom >= start * 1e3,
    buckets,
    recentTrades: recentPrints(observed, key, end),
    largest: { time: largest.ms / 1e3, side: largest.side, amount: largest.amount, price: largest.price }
  } };
}
function levels(raw, buy, maxLevels) {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxLevels) return null;
  const list = [];
  for (const row of raw) {
    if (!Array.isArray(row)) return null;
    const price = positive2(row[0]), size = positive2(row[1]), prior = list.at(-1);
    if (!Number.isFinite(price * size) || prior && (buy ? prior.price <= price : prior.price >= price)) return null;
    list.push({ price, size });
  }
  return list;
}
function readBattleBook(raw, venue, dateMs, nowMs, maxLevels = depthLimit) {
  const packet = venue === "OKX" ? dataRows(raw) : null;
  const book = venue === "Binance" ? object(raw) : object(packet?.length === 1 ? packet[0] : null);
  if (venue === "Binance" && (!Number.isSafeInteger(book.lastUpdateId) || Number(book.lastUpdateId) <= 0)) return null;
  const ms = venue === "Binance" ? dateMs : Number(book.ts);
  if (!Number.isFinite(ms) || ms < nowMs - 15e3 || ms > nowMs + 1500) return null;
  const bids = levels(book.bids, true, maxLevels), asks = levels(book.asks, false, maxLevels);
  if (!bids || !asks || bids[0].price >= asks[0].price) return null;
  const bestBid = bids[0].price, bestAsk = asks[0].price, mid = (bestBid + bestAsk) / 2;
  const lower = mid * (1 - 25e-4), upper = mid * (1 + 25e-4);
  const buy = bids.filter((l) => l.price >= lower), sell = asks.filter((l) => l.price <= upper);
  if (!buy.length || !sell.length) return null;
  const bid = buy.reduce((n, l) => n + l.price * l.size, 0), ask = sell.reduce((n, l) => n + l.price * l.size, 0);
  if (!Number.isFinite(bid + ask)) return null;
  const limited = bids.length === maxLevels && bids.at(-1).price > lower || asks.length === maxLevels && asks.at(-1).price < upper;
  return { bid, ask, bids: buy.length, asks: sell.length, bestBid, bestAsk, bandBps: 25, limited, observedAt: ms / 1e3 };
}
function createBattleReader(fetcher = fetch, now = Date.now) {
  const pending = /* @__PURE__ */ new Map();
  const recent = /* @__PURE__ */ new Map();
  const cooldowns = /* @__PURE__ */ new Map();
  const tails = /* @__PURE__ */ new Map();
  async function request2(venue, url) {
    try {
      const res = await fetcher(url, { credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3500), headers: { Accept: "application/json" } });
      if (res.status === 429 || res.status === 418) {
        const retry = res.headers.get("retry-after");
        const until = retry && /^\d+$/.test(retry) ? now() + Number(retry) * 1e3 : Date.parse(retry ?? "");
        cooldowns.set(venue, Number.isFinite(until) && until > now() ? until : now() + 6e4);
      }
      if (!res.ok) return null;
      return { raw: await res.json(), dateMs: Date.parse(res.headers.get("date") ?? "") };
    } catch {
      return null;
    }
  }
  async function venueSnapshot(venue, symbol) {
    const limit = venue === "Binance" ? 1e3 : 500;
    const urls = venue === "Binance" ? [
      "https://data-api.binance.vision/api/v3/trades?symbol=" + symbol + "&limit=" + limit,
      "https://data-api.binance.vision/api/v3/depth?symbol=" + symbol + "&limit=" + depthLimit
    ] : [
      "https://www.okx.com/api/v5/market/trades?instId=" + pairId(symbol) + "&limit=" + limit,
      "https://www.okx.com/api/v5/market/books?instId=" + pairId(symbol) + "&sz=" + depthLimit
    ];
    const [trades, depth] = await Promise.all(urls.map((url) => request2(venue, url)));
    const ms = now();
    const fresh = trades && (!Number.isFinite(trades.dateMs) || trades.dateMs >= ms - 15e3 && trades.dateMs <= ms + 1500);
    const tape = fresh ? readFlow(trades.raw, venue, symbol, ms, limit, tails) : null;
    const book = depth ? readBattleBook(depth.raw, venue, depth.dateMs, ms) : null;
    return { symbol, currency: "USDT", source: venue, asOf: ms / 1e3, flow: tape?.flow ?? null, lastTrade: tape?.lastTrade ?? null, book };
  }
  async function read(symbol, selected) {
    let partial;
    for (const venue of selected ? [selected] : venues) {
      if ((cooldowns.get(venue) ?? 0) > now()) continue;
      const snap = await venueSnapshot(venue, symbol);
      if (snap.flow && snap.book) return snap;
      if (!partial && (snap.lastTrade || snap.book) || snap.flow && !partial?.flow) partial = snap;
    }
    if (partial) return partial;
    throw new Error("\u6682\u672A\u53D6\u5F97\u6B64\u4EA4\u6613\u5BF9\u7684\u73B0\u8D27\u6210\u4EA4\u6216\u76D8\u53E3\u6570\u636E\u3002");
  }
  return async function load(params) {
    const symbol = (params.get("symbol") ?? "").toUpperCase();
    if (!/^[A-Z0-9]{1,22}USDT$/.test(symbol) || params.has("market") && params.get("market") !== "crypto")
      throw new RangeError("\u8BF7\u9009\u62E9\u4EE5 USDT \u8BA1\u4EF7\u7684\u52A0\u5BC6\u73B0\u8D27\u4EA4\u6613\u5BF9\u3002");
    const requested = params.get("venue");
    const selected = venues.find((v) => v === requested);
    if (requested && !selected) throw new RangeError("\u65E0\u6548\u7684\u73B0\u8D27\u6765\u6E90\u3002");
    const key = (selected ?? "auto") + "/" + symbol;
    const cached2 = recent.get(key);
    if (cached2 && cached2.asOf <= now() / 1e3 && now() / 1e3 - cached2.asOf < 3) return cached2;
    const existing = pending.get(key);
    if (existing) return existing;
    const task = read(symbol, selected).then((snap) => {
      if (recent.size >= 64) recent.delete(recent.keys().next().value);
      recent.set(key, snap);
      return snap;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
  };
}
var getBattleTape = createBattleReader();

// lib/equity-calendar-data.ts
var equityCalendarData = {
  "cn": {
    "start": "2000-01-01",
    "end": "2026-12-31",
    "layouts": [
      [],
      [
        {
          "start": 570,
          "end": 690
        },
        {
          "start": 780,
          "end": 900
        }
      ]
    ],
    "years": {
      "2000": "000111100111110011111001111100000000000000001111100111110011111001111100111110011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100",
      "2001": "01111001111100111110000000000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100100000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111001",
      "2002": "00010011111001111100111110011111001111100000000000000001111100111110011111001111100111110011111001111100111110011111001100000001110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100000000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011",
      "2003": "01100111110011111001111100111000000000001111100111110011111001111100111110011111001111100111110011111001111100111110011100000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001100000001110011111001111100111110011111001111100111110011111001111100111110011111001111100111",
      "2004": "010011111001111100000000000011001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111100000001001111100111110011111001111100111110011111001111100111110011111001111100111110011111",
      "2005": "00011110011111001111100111110011111000000000001110011111001111100111110011111001111100111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110",
      "2006": "00011100111110011111001110000000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100",
      "2007": "00011001111100111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100100000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111000",
      "2008": "011100111110011111001111100111110011000000011100111110011111001111100111110011111001111100111100011111001111100111110011100001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100011110011111000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100111",
      "2009": "00001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100011110011111001111100111100011111001111100111110011100001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011100000000100111110011111001111100111110011111001111100111110011111001111100111110011111001111",
      "2010": "00011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111000111100111110011111001111100011110011111001111100111110011111001111100000110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001100000111100000001001111100111110011111001111100111110011111001111100111110011111001111100111110011111",
      "2011": "00011110011111001111100111110011000000011100111110011111001111100111110011111001111100111110000111001111100111110011111000111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100011110011111001111100000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110",
      "2012": "000111001111100111110000000001111100111110011111001111100111110011111001111100111110011111000001100111110011111001111100001110011111001111100111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111001",
      "2013": "00010011111001111100111110011111001111100000000011111001111100111110011111001111100111110011100001111100111110011111000001100111110011111001111100111110011111000001100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011100001111100100000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011",
      "2014": "01100111110011111001111100111100000001001111100111110011111001111100111110011111001111100111110001111001111100111110011100001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111000111100111110011111001100000001110011111001111100111110011111001111100111110011111001111100111110011111001111100111",
      "2015": "00001111100111110011111001111100111110011111001100000001110011111001111100111110011111001111100011110011111001111100111100011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111000011111001111100111110011100000001100111110011111001111100111110011111001111100111110011111001111100111110011111001111",
      "2016": "000111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110001111001111100111110011111000111100111110011111001111100111110011100001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111000011111001111100000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110",
      "2017": "00111100111110011111001111000000010011111001111100111110011111001111100111110011111001111100001110011111001111100111110001111001111100111110011111000011100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100",
      "2018": "01111001111100111110011111001111100111110011100000001100111110011111001111100111110011111001110000111110011111001111100001110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100011110000000001111100111110011111001111100111110011111001111100111110011111001111100111110011111000",
      "2019": "01110011111001111100111110011111000000000111110011111001111100111110011111001111100111110011110001111100111110011111001100000111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111100011111001111100100000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011",
      "2020": "011001111100111110011110000000000111110011111001111100111110011111001111100111110011111001111100011110011111001111100111100000111001111100111110011111001111100111110011111001110000111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011100000000100111110011111001111100111110011111001111100111110011111001111100111110011111001111",
      "2021": "00011111001111100111110011111001111100111000000011001111100111110011111001111100111110011111000111100111110011111001111100000110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111000011100111100000001001111100111110011111001111100111110011111001111100111110011111001111100111110011111",
      "2022": "00011110011111001111100111110000000001111100111110011111001111100111110011111001111100111110000111001111100111110011111000001100111110011111001111100111100011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100011110011111001111100000000011111001111100111110011111001111100111110011111001111100111110011111001111100111110",
      "2023": "00111100111110011111000000000111110011111001111100111110011111001111100111110011111001111100110110011111001111100111110000011001111100111110011111001111100111110011111001110000111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011110000000000111110011111001111100111110011111001111100111110011111001111100111110011111001111100",
      "2024": "011110011111001111100111110011111001111000000000011111001111100111110011111001111100111110011100001111100111110011111001100000111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110000111001111100100000001111001111100111110011111001111100111110011111001111100111110011111001111100111110011",
      "2025": "01100111110011111001111100100000000111001111100111110011111001111100111110011111001111100111100011111001111100111110011100000111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111110011111001100000000110011111001111100111110011111001111100111110011111001111100111110011111001111100111",
      "2026": "00001111100111110011111001111100111110011111000000000011110011111001111100111110011111001111100011110011111001111100111100000111001111100111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110011111001111100111110011111001111100111100011100000001100111110011111001111100111110011111001111100111110011111001111100111110011111001111"
    }
  },
  "us": {
    "start": "2000-01-01",
    "end": "2028-12-31",
    "layouts": [
      [],
      [
        {
          "start": 570,
          "end": 960
        }
      ],
      [
        {
          "start": 570,
          "end": 780
        }
      ]
    ],
    "years": {
      "2000": "001111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111000111110011111001111100111110011111000111100111110011111001111100111110020111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011111000111100",
      "2001": "01111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111100111100011111001111100111110011111001111100111110001111001111100111110011111001111100120110011111001111100111110011111001111100111110011111001111100011110010000001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111110020111001",
      "2002": "01110011111001111100011110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001110200111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100120110011",
      "2003": "01100111110011111000111100111110011111001111100011110011111001111100111110011111001111100111110011111001111000111110011111001111100111110011111000111100111110011111001111100111110011120001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001120200111",
      "2004": "010011111001111100011110011111001111100111110001111001111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100111110001111001111000111110011111001111100011110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111100011111",
      "2005": "00111110011111000111100111110011111001111100111110001111001111100111110011111001111000111110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001111100011110",
      "2006": "00111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011110001111100111110011111001111100111110011111000111100111110011111001111100111110020111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011111000111100",
      "2007": "00111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100111110001111001111100111110011111001111100120110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111110020111001",
      "2008": "011100111110011111000111100111110011111001111100011110011111001111100111110011110001111100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011120001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001120100111",
      "2009": "01001111100111110001111001111100111110011111000111100111110011111001111100111110011111001111100111100011111001111100111110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011120001111",
      "2010": "00011111001111100011110011111001111100111110001111001111100111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111100011111",
      "2011": "00111110011111000111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111100011111001111100111110011111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001111100011110",
      "2012": "001111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100111110001111001111100111110011111001111100120110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111000011100111110011111001110200111110011111001111100111110020111001",
      "2013": "01110011111001111100011110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001120100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100120110011",
      "2014": "01100111110011111000111100111110011111001111100011110011111001111100111110011111001111100111110011111001111000111110011111001111100111110011111000111100111110011111001111100111110011120001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001120100111",
      "2015": "01001111100111110001111001111100111110011111000111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011120001111",
      "2016": "000111110011111000111100111110011111001111100011110011111001111100111110011111001111000111110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001111100011110",
      "2017": "00111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011110001111100111110011111001111100111110011111000111100111110011111001111100111110020111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011111000111100",
      "2018": "01111001111100011110011111001111100111110011111000111100111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100120110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011011001111100111110020111001",
      "2019": "01110011111001111100011110011111001111100111110001111001111100111110011111001111100111110011111001111100111100011111001111100111110011111001111100011110011111001111100111110011111001120100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100120110011",
      "2020": "011001111100111110001111001111100111110011111000111100111110011111001111100111110011111001111100111100011111001111100111110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011120001111",
      "2021": "00011111001111100011110011111001111100111110001111001111100111110011111001111100111110011110001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111100011111",
      "2022": "00111110011111000111100111110011111001111100111110001111001111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100011110011111001111100011110011111000111100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001111100011110",
      "2023": "00111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111100011111001111100111110011111001111100111110011111000111100111110011111000111100111110020111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011111000111100",
      "2024": "011110011111000111100111110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100011110011111001111100110110011111001120100111110011111001111100111110011111001111100111110011111000111100111110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100120110011",
      "2025": "01100111010011111000111100111110011111001111100011110011111001111100111110011111001111100111110011111001111000111110011111001111100111110011111000111100111110011111001110100111110011120001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111110011102001111100111110011111001120100111",
      "2026": "01001111100111110001111001111100111110011111000111100111110011111001111100111110011111001111000111110011111001111100111110011111001111100111110001111001111100111110011110001111100111100011111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011120001111",
      "2027": "00011111001111100011110011111001111100111110001111001111100111110011111001111100111100011111001111100111110011111001111100111110011111001111100111110001111001111100111100011111001111100011110011111001111100111110011111001111100111110011111001111100011110011111001111100111110011111001111100111110011111001111100111110011111001110200111110011111001111100111100011111",
      "2028": "001111100111110001111001111100111110011111001111100011110011111001111100111110011111001111100111110011110001111100111110011111001111100111110011111000111100111110011111000111100111110020111001111100111110011111001111100111110011111001111100111110001111001111100111110011111001111100111110011111001111100111110011111001111100111020011111001111100111110011111000111100"
    }
  }
};

// lib/equity-calendar.ts
var unknown = { status: "unknown", segments: [] };
var closed = { status: "closed", segments: [] };
var dayMillis = 864e5;
function equitySessionOn(market, date) {
  const table = equityCalendarData[market];
  if (date < table.start || date > table.end || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return unknown;
  const ms = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return unknown;
  const year = date.slice(0, 4), years = table.years;
  const ordinal = (ms - Date.UTC(Number(year), 0, 1)) / dayMillis;
  const code = years[year]?.[ordinal];
  if (code === void 0) return unknown;
  return code === "0" ? closed : { status: "open", segments: table.layouts[Number(code)] };
}
var clocks = Object.fromEntries(Object.entries({ cn: "Asia/Shanghai", us: "America/New_York" }).map(
  ([market, timeZone]) => [market, new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })]
));
function equityExchangeClock(market, time) {
  const clock = new Date(time * 1e3);
  if (!Number.isFinite(clock.getTime())) return { date: "", minute: NaN };
  const parts = Object.fromEntries(clocks[market].formatToParts(clock).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}
function equityWeekLastSession(market, date) {
  const day4 = Date.parse(date + "T00:00:00Z");
  if (!Number.isFinite(day4)) return;
  const monday = day4 - (new Date(day4).getUTCDay() + 6) % 7 * dayMillis;
  let last;
  for (let i = 0; i < 5; i++) {
    const key = new Date(monday + i * dayMillis).toISOString().slice(0, 10);
    const session = equitySessionOn(market, key);
    if (session.status === "unknown") return;
    if (session.status === "open") last = { date: key, end: session.segments.at(-1).end };
  }
  return last;
}
function equityFourHourWindows(market, date) {
  const windows = [];
  let remaining = 0;
  for (const segment of equitySessionOn(market, date).segments) {
    for (let cursor = segment.start; cursor < segment.end; ) {
      if (remaining === 0) {
        windows.push({ start: cursor, end: cursor });
        remaining = 240;
      }
      const used = Math.min(remaining, segment.end - cursor);
      cursor += used;
      remaining -= used;
      windows[windows.length - 1].end = cursor;
    }
  }
  return windows;
}

// lib/commodity-session.ts
var COMMODITY_DELAY_SECONDS = 900;
var specialWindows = {
  "2026": [
    ["01-01", "01-02"],
    ["01-18", "01-20"],
    ["02-15", "02-17"],
    ["04-02", "04-04"],
    ["05-24", "05-26"],
    ["06-18", "06-19"],
    ["07-03", "07-05"],
    ["09-06", "09-08"],
    ["11-26", "11-28"],
    ["12-24", "12-26"],
    ["12-31", "12-31"]
  ],
  // CME's 2027 settlement notices include a broader window around some
  // holidays. Treat these as exceptions without assuming identical hours.
  "2027": [
    ["01-01", "01-01"],
    ["01-15", "01-19"],
    ["02-12", "02-16"],
    ["03-25", "03-30"],
    ["05-28", "06-01"],
    ["06-17", "06-21"],
    ["07-02", "07-06"],
    ["09-03", "09-07"],
    ["10-11", "10-11"],
    ["11-11", "11-11"],
    ["11-24", "11-26"],
    ["12-23", "12-27"],
    ["12-31", "12-31"]
  ]
};
function commodityRegularDate(tradeDate2) {
  const md = tradeDate2.slice(5);
  const windows = specialWindows[tradeDate2.slice(0, 4)];
  return !!windows && !windows.some(([start, end]) => md >= start && md <= end);
}
var minutes2 = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240 };
var day = 864e5;
var chicago = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
var nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
var offsets = /* @__PURE__ */ new Map();
var shift = (date, n) => new Date(Date.parse(date + "T00:00:00Z") + n * day).toISOString().slice(0, 10);
var weekday = (date) => (/* @__PURE__ */ new Date(date + "T00:00:00Z")).getUTCDay();
function businessDay(date, direction) {
  const w = weekday(date);
  return w === 0 ? shift(date, direction === 1 ? 1 : -2) : w === 6 ? shift(date, direction === 1 ? 2 : -1) : date;
}
function commodityClock(time) {
  if (!Number.isFinite(new Date(time * 1e3).getTime())) return { date: "", minute: NaN };
  const p = Object.fromEntries(chicago.formatToParts(time * 1e3).map((x) => [x.type, x.value]));
  return { date: p.year + "-" + p.month + "-" + p.day, minute: 60 * Number(p.hour) + Number(p.minute) };
}
function commodityLocalEpoch(date, minute) {
  const base = Date.parse(date + "T00:00:00Z") / 1e3;
  if (!Number.isFinite(base)) return NaN;
  let offset = offsets.get(date);
  if (offset === void 0) {
    offset = (720 - commodityClock(base + 43200).minute) * 60;
    if (offsets.size >= 8192) offsets.clear();
    offsets.set(date, offset);
  }
  return base + minute * 60 + offset;
}
function commodityTradeDate(time) {
  const { minute, date } = commodityClock(time);
  return date && minute >= 1020 ? shift(date, 1) : date;
}
function commoditySessionStart(time) {
  const { date, minute } = commodityClock(time);
  if (!date || minute >= 960 && minute < 1020) return null;
  const trade = minute >= 1020 ? shift(date, 1) : date, w = weekday(trade);
  return w === 6 || w === 0 ? null : commodityLocalEpoch(shift(trade, -1), 1020);
}
function commoditySessionOpen(time) {
  return commoditySessionStart(time) !== null;
}
function commodityPeriodStart(tradeDate2, interval) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate2)) return NaN;
  let first = tradeDate2;
  if (interval === "1w") first = shift(first, -((weekday(first) + 6) % 7));
  if (interval === "1M") first = businessDay(first.slice(0, 7) + "-01", 1);
  return commodityLocalEpoch(shift(first, -1), 1020);
}
function commodityCalendarStart(time, interval) {
  return Number.isFinite(new Date(time * 1e3).getTime()) ? commodityPeriodStart(nyDate.format(time * 1e3), interval) : NaN;
}
function commodityBarEnd(time, interval) {
  const tradeDate2 = commodityTradeDate(time);
  if (!tradeDate2) return Infinity;
  let last = tradeDate2;
  if (interval === "1M") {
    const d = /* @__PURE__ */ new Date(tradeDate2 + "T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + 1, 0);
    last = businessDay(d.toISOString().slice(0, 10), -1);
  } else if (interval === "1w") {
    last = shift(tradeDate2, 4 - (weekday(tradeDate2) + 6) % 7);
  }
  const close = commodityLocalEpoch(last, 960);
  return interval === "1d" || interval === "1w" || interval === "1M" ? close : Math.min(close, time + minutes2[interval] * 60);
}

// lib/history-gaps.ts
function latestHistoryGap(data) {
  const minutes3 = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080, "1M": 0 };
  const { market } = data.instrument, step = minutes3[data.interval] * 60;
  if (!step || market !== "crypto" && step >= 86400) return;
  const endLabel = market === "cn" || market === "us" && /东方财富|周期结束/.test(data.source);
  for (let i = data.candles.length - 1; i > 0; i--) {
    const previous = data.candles[i - 1], next = data.candles[i], diff = next.time - previous.time;
    if (previous.closed !== true || next.closed !== true || diff <= step || diff % step !== 0) continue;
    if (market === "commodity") {
      const start = commoditySessionStart(previous.time);
      if (start === null || start !== commoditySessionStart(next.time) || !commodityRegularDate(commodityTradeDate(next.time))) continue;
    } else if (market !== "crypto") {
      const adjust = endLabel && data.interval !== "4h" ? 1 : 0;
      const a = equityExchangeClock(market, previous.time - adjust), b = equityExchangeClock(market, next.time - adjust);
      if (a.date !== b.date || !equitySessionOn(market, a.date).segments.some((s) => a.minute >= s.start && b.minute < s.end)) continue;
    }
    return { before: next.time, after: previous.time, limit: Math.min(500, diff / step) };
  }
}

// lib/historical-minutes.ts
var pageLimits = { Binance: 1e3, Bitget: 200, Bybit: 1e3, OKX: 100 };
function identify(feed) {
  const { instrument: instrument4, source, adjustment } = feed;
  const venue = instrument4.exchange;
  if (instrument4.market !== "crypto" || instrument4.id !== `crypto:${instrument4.symbol}` || !Object.hasOwn(pageLimits, venue) || !/^[A-Z0-9]{2,40}$/.test(instrument4.symbol) || !/^[A-Z0-9]{1,12}$/.test(instrument4.currency) || !instrument4.symbol.endsWith(instrument4.currency) || instrument4.symbol.length <= instrument4.currency.length || adjustment !== "\u539F\u59CB\u6210\u4EA4\u4EF7\u683C\uFF0C\u4E0D\u590D\u6743")
    throw new Error("Exact-source minute history is unavailable for this feed.");
  const pair = venue === "OKX" ? instrument4.symbol.slice(0, -instrument4.currency.length) + "-" + instrument4.currency : instrument4.symbol;
  if (source !== `${venue} \u516C\u5171\u73B0\u8D27\u884C\u60C5 \xB7 ${pair}` && !(venue === "Bitget" && source === `Bitget saved spot monthly response \xB7 ${pair}`))
    throw new Error("Spot source and trading pair do not match.");
  return { venue, pair };
}
function pageUrl(venue, pair, start, end, limit) {
  const first = start * 1e3, last = end * 1e3;
  switch (venue) {
    case "Binance":
      return `https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=1m&startTime=${first}&endTime=${last - 1}&limit=${limit}`;
    case "Bybit":
      return `https://api.bybit.com/v5/market/kline?category=spot&symbol=${pair}&interval=1&start=${first}&end=${last - 1}&limit=${limit}`;
    case "Bitget":
      return `https://api.bitget.com/api/v2/spot/market/history-candles?symbol=${pair}&granularity=1min&endTime=${last}&limit=${limit}`;
    case "OKX":
      return `https://www.okx.com/api/v5/market/history-candles?instId=${pair}&bar=1m&after=${last}&limit=${limit}`;
  }
}
function pageRows(payload, venue, pair) {
  if (venue === "Binance" && Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    if (venue === "Bybit" && "retCode" in payload && payload.retCode === 0 && "result" in payload) {
      const r = payload.result;
      if (r && typeof r === "object" && "category" in r && r.category === "spot" && "symbol" in r && r.symbol === pair && "list" in r && Array.isArray(r.list)) return r.list;
    }
    if ((venue === "OKX" || venue === "Bitget") && "code" in payload && payload.code === (venue === "OKX" ? "0" : "00000") && "data" in payload && Array.isArray(payload.data)) return payload.data;
  }
  throw new Error("Minute feed returned an unrecognized response.");
}
async function fetchHistoricalMinutes(feed, start, end, options = {}) {
  const { venue, pair } = identify(feed);
  if (![start, end].every((t) => Number.isSafeInteger(t) && t > 0 && t % 60 === 0) || end <= start || end - start > 31 * 86400 || end * 1e3 > Date.now())
    throw new Error("Expected one closed interval of at most 31 days.");
  const deadline = AbortSignal.timeout(45e3), signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const candles = [];
  for (let cursor = start; cursor < end; ) {
    const count = Math.min((end - cursor) / 60, pageLimits[venue]), next = cursor + count * 60;
    const response = await (options.fetcher ?? fetch)(pageUrl(venue, pair, cursor, next, count), { signal, credentials: "omit", redirect: "error", headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`Historical minute request returned HTTP ${response.status}.`);
    const rows3 = pageRows(await response.json(), venue, pair);
    const bars = rows3.map((row) => {
      if (!Array.isArray(row) || row.length < 6 || row.slice(0, 6).some((v) => !(typeof v === "number" || typeof v === "string" && v.trim().length)))
        throw new Error("Malformed minute candle.");
      const [ms, open, high, low, close, volume] = row.slice(0, 6).map(Number);
      if (![ms, open, high, low, close, volume].every(Number.isFinite) || !Number.isSafeInteger(ms) || ms % 6e4 || low <= 0 || low > Math.min(open, close) || high < Math.max(open, close) || volume < 0 || venue === "OKX" && row[8] !== "1" || venue === "Binance" && Number(row[6]) !== ms + 59999)
        throw new Error("Unconfirmed or invalid minute candle.");
      return { time: ms / 1e3, open, high, low, close, volume, closed: true };
    }).sort((a, b) => a.time - b.time);
    if (bars.length !== count || bars.some((bar, i) => bar.time !== cursor + i * 60)) throw new Error("Historical minute coverage is incomplete.");
    candles.push(...bars);
    cursor = next;
  }
  return { ...feed, interval: "1m", candles, asOf: (/* @__PURE__ */ new Date()).toISOString(), availableIntervals: ["1m"], warnings: [], delayNotice: "Historical one-minute spot candles." };
}

// lib/journal-minute-feed.ts
function createJournalMinuteFeed(load = fetchHistoricalMinutes) {
  const pending = /* @__PURE__ */ new Map();
  const cache2 = /* @__PURE__ */ new Map();
  return async function read(params) {
    const symbol = params.get("symbol") ?? "", venue = params.get("venue") ?? "", currency = params.get("currency") ?? "";
    const source = params.get("source") ?? "", adjustment = params.get("adjustment") ?? "";
    const start = Number(params.get("start")), end = Number(params.get("end"));
    if (!/^[A-Z0-9]{2,40}$/.test(symbol) || !/^[A-Z0-9]{1,12}$/.test(currency) || !["Binance", "Bitget", "Bybit", "OKX"].includes(venue) || source.length > 100 || adjustment.length > 64 || ![start, end].every((t) => Number.isSafeInteger(t) && t > 0 && t % 60 === 0) || end <= start || end - start > 86400 || end * 1e3 > Date.now()) throw new RangeError("\u5206\u949F\u6838\u5BF9\u53C2\u6570\u65E0\u6548\u3002");
    const key = JSON.stringify([symbol, venue, currency, source, adjustment, start, end]);
    const saved = cache2.get(key);
    if (saved) return saved;
    const active = pending.get(key);
    if (active) return active;
    if (pending.size >= 3) throw new Error("\u5206\u949F\u884C\u60C5\u6B63\u5FD9\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
    const instrument4 = { id: "crypto:" + symbol, symbol, name: symbol, market: "crypto", currency, exchange: venue };
    const result = load({ instrument: instrument4, source, adjustment }, start, end).then((data) => {
      if (cache2.size >= 16) cache2.delete(cache2.keys().next().value);
      cache2.set(key, data);
      return data;
    }).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}
var getJournalMinutes = createJournalMinuteFeed();

// lib/equity-four-hour.ts
function scheduledBuckets(market, date, step) {
  const session = equitySessionOn(market, date);
  return equityFourHourWindows(market, date).map((window) => {
    const slots = [];
    for (const segment of session.segments) {
      const limit = Math.min(segment.end, window.end);
      for (let start = Math.max(segment.start, window.start); start < limit; start += step) {
        slots.push({ start, end: Math.min(start + step, limit) });
      }
    }
    return { ...window, slots, rows: /* @__PURE__ */ new Map() };
  });
}
function aggregateEquityFourHour(input, options) {
  const { market, sourceInterval, timestamp } = options;
  const now = options.now ?? Date.now() / 1e3;
  const step = sourceInterval === "1h" ? 60 : 30;
  const delay = market === "us" ? 900 : 120;
  const unique2 = [...new Map(input.map((row) => [row.time, row])).values()].sort((a, b) => a.time - b.time);
  const sessions = /* @__PURE__ */ new Map();
  let discardedBuckets = 0, excludedRows = 0, missingSessions = 0;
  for (const row of unique2) {
    if (![row.time, row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite) || row.time <= 0 || row.time % 60 !== 0 || row.low <= 0 || row.volume < 0 || row.high < Math.max(row.open, row.close) || row.low > Math.min(row.open, row.close)) {
      excludedRows++;
      continue;
    }
    const clock = equityExchangeClock(market, row.time);
    const session = sessions.get(clock.date) ?? { midnight: row.time - clock.minute * 60, buckets: scheduledBuckets(market, clock.date, step) };
    const bucket = session.buckets.find((b) => b.slots.some((s) => s[timestamp] === clock.minute));
    const index = bucket?.slots.findIndex((slot) => slot[timestamp] === clock.minute);
    if (!bucket || index === void 0 || session.midnight + bucket.slots[index].start * 60 > now) {
      excludedRows++;
      continue;
    }
    bucket.rows.set(index, row);
    sessions.set(clock.date, session);
  }
  const candles = [];
  const dates = [...sessions.keys()];
  const first = dates[0], last = dates.at(-1);
  for (const [date, { midnight, buckets }] of sessions) {
    for (const bucket of buckets) {
      const end = midnight + bucket.end * 60;
      const parts = [...bucket.rows.entries()];
      if (!parts.length) {
        if ((date !== first || buckets.some((b) => b.end <= bucket.start && b.rows.size)) && (date !== last || buckets.some((b) => b.start >= bucket.end && b.rows.size))) discardedBuckets++;
        continue;
      }
      const complete = parts.length === bucket.slots.length;
      if (!parts.every(([index], i) => index === i) || !complete && now >= end + delay) {
        discardedBuckets++;
        continue;
      }
      const values = parts.map(([, row]) => row);
      candles.push({
        time: midnight + bucket.start * 60,
        open: values[0].open,
        high: Math.max(...values.map((c) => c.high)),
        low: Math.min(...values.map((c) => c.low)),
        close: values.at(-1).close,
        volume: values.reduce((sum, c) => sum + c.volume, 0),
        closed: complete && now >= end + delay && values.every((c) => c.closed === true)
      });
    }
  }
  if (first && last) {
    const dayMs = 864e5, end = Date.parse(last);
    for (let day4 = Date.parse(first) + dayMs; day4 < end; day4 += dayMs) {
      const date = new Date(day4).toISOString().slice(0, 10);
      if (sessions.has(date)) continue;
      const count = equityFourHourWindows(market, date).length;
      if (count) {
        missingSessions++;
        discardedBuckets += count;
      }
    }
  }
  return { candles, discardedBuckets, excludedRows, missingSessions };
}

// lib/timeframe-context.ts
var seconds = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800
};
function exchangeClock(time, market) {
  return market === "commodity" ? commodityClock(time) : equityExchangeClock(market, time);
}
function localEpoch(date, minute, market) {
  const wall = Date.parse(`${date}T00:00:00Z`) / 1e3 + minute * 60;
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const c = exchangeClock(guess, market);
    const observed = Date.parse(`${c.date}T00:00:00Z`) / 1e3 + c.minute * 60;
    const delta = wall - observed;
    guess += delta;
    if (!delta) break;
  }
  return guess;
}
function candleAvailableAt(candle, market, interval, source = "") {
  if (!Number.isFinite(candle.time)) return Infinity;
  if (market === "commodity") return commodityBarEnd(candle.time, interval) + COMMODITY_DELAY_SECONDS;
  if (market === "crypto") {
    if (interval !== "1M") return candle.time + seconds[interval];
    const d = new Date(candle.time * 1e3);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1e3;
  }
  const c = exchangeClock(candle.time, market), delay = market === "cn" ? 120 : 900;
  const day4 = /* @__PURE__ */ new Date(`${c.date}T00:00:00Z`);
  if (interval === "1M") {
    day4.setUTCMonth(day4.getUTCMonth() + 1, 1);
    return localEpoch(day4.toISOString().slice(0, 10), 0, market);
  }
  if (interval === "1w") {
    const last = equityWeekLastSession(market, c.date);
    if (last) return localEpoch(last.date, last.end, market) + delay;
    day4.setUTCDate(day4.getUTCDate() + (5 - day4.getUTCDay() + 7) % 7);
    return localEpoch(day4.toISOString().slice(0, 10), market === "cn" ? 900 : 960, market) + delay;
  }
  const close = equitySessionOn(market, c.date).segments.at(-1)?.end ?? (market === "cn" ? 900 : 960);
  if (interval === "1d") return localEpoch(c.date, close, market) + delay;
  if (interval === "4h") return localEpoch(c.date, market === "us" && c.minute < 810 ? Math.min(810, close) : close, market) + delay;
  if (market === "cn" || /东方财富|Eastmoney|周期结束/i.test(source)) return candle.time + delay;
  return Math.min(candle.time + seconds[interval], localEpoch(c.date, close, market)) + delay;
}

// lib/equity-history.ts
function validCandle(c) {
  return [c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) && c.time > 0 && Number.isFinite(new Date(c.time * 1e3).getTime()) && c.low > 0 && c.volume >= 0 && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close);
}
function coveredThrough(data) {
  const last = data.candles.at(-1);
  const available = candleAvailableAt(last, data.instrument.market, data.interval, data.source);
  const delay = data.interval === "1M" ? 0 : data.instrument.market === "cn" ? 120 : 900;
  return available - delay;
}
function chooseEquityHistory(candidates) {
  const first = candidates[0];
  if (!first) return void 0;
  if (!["cn", "us"].includes(first.instrument.market)) throw new Error("Equity history selection requires a stock market.");
  const identity = (data) => `${data.instrument.market}:${data.instrument.symbol.toUpperCase()}:${data.interval}`;
  const expected = identity(first);
  for (const candidate of candidates) if (identity(candidate) !== expected) throw new Error("Equity history candidates must share market, symbol and interval.");
  let selected, coverage = -Infinity, completed = -1, total = -1;
  for (const candidate of candidates) {
    const rows3 = candidate.candles;
    if (!rows3.length || rows3.some((c, i) => !validCandle(c) || i > 0 && c.time <= rows3[i - 1].time)) continue;
    const through = coveredThrough(candidate), closed2 = rows3.filter((c) => c.closed !== false).length;
    if (!Number.isFinite(through)) continue;
    if (through > coverage || through === coverage && (closed2 > completed || closed2 === completed && rows3.length > total)) {
      selected = candidate;
      coverage = through;
      completed = closed2;
      total = rows3.length;
    }
  }
  return selected;
}

// lib/history-coverage.ts
function withHistoryCoverage(data, requested) {
  const received = data.candles.length;
  const closed2 = data.candles.filter((candle) => candle.closed !== false).length;
  return { ...data, history: {
    requested,
    received,
    closed: closed2,
    firstTime: data.candles[0]?.time ?? null,
    lastTime: data.candles.at(-1)?.time ?? null,
    status: closed2 < 35 ? "insufficient" : received < requested ? "limited" : "target-met"
  } };
}

// lib/commodity-catalog.ts
var listings = [
  { symbol: "GC=F", name: "\u9EC4\u91D1\u671F\u8D27", exchange: "COMEX", terms: ["\u9EC4\u91D1", "\u91D1\u4EF7", "\u7EBD\u7EA6\u91D1", "\u9EC4\u91D1\u671F\u8D27", "gold", "GC", "COMEX gold"] },
  { symbol: "SI=F", name: "\u767D\u94F6\u671F\u8D27", exchange: "COMEX", terms: ["\u767D\u94F6", "\u94F6\u4EF7", "\u7EBD\u7EA6\u94F6", "\u767D\u94F6\u671F\u8D27", "silver", "SI", "COMEX silver"] },
  { symbol: "CL=F", name: "WTI\u539F\u6CB9\u671F\u8D27", exchange: "NYMEX", terms: ["\u539F\u6CB9", "\u6CB9\u4EF7", "\u7F8E\u539F\u6CB9", "\u7F8E\u56FD\u539F\u6CB9", "\u77F3\u6CB9", "WTI", "crude oil", "oil", "CL", "NYMEX crude"] }
];
var COMMODITY_INSTRUMENTS = listings.map(({ symbol, name, exchange }) => ({
  id: "commodity:" + symbol,
  market: "commodity",
  symbol,
  name,
  exchange,
  currency: "USD"
}));
function searchCommodities(query) {
  const term = query.trim().toLowerCase();
  if (!term) return COMMODITY_INSTRUMENTS.slice();
  return COMMODITY_INSTRUMENTS.filter((instrument4, i) => [instrument4.symbol, instrument4.name, instrument4.exchange, ...listings[i].terms].some((alias2) => alias2.toLowerCase().includes(term)));
}

// lib/future-contract.ts
var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var monthCodes = "FGHJKMNQUVXZ";
var products = {
  GC: { name: "Gold", exchange: "CMX" },
  SI: { name: "Silver", exchange: "CMX" },
  CL: { name: "Crude Oil", exchange: "NYM" }
};
function yahooFutureContract(symbol, metadata) {
  if (!metadata || typeof metadata !== "object") return;
  const meta = metadata, root = symbol.split("=")[0], product = products[root];
  if (!product || symbol !== root + "=F" || meta.symbol !== symbol || meta.currency !== "USD" || meta.instrumentType !== "FUTURE" || meta.exchangeName !== product.exchange || typeof meta.shortName !== "string") return;
  const parts = meta.shortName.trim().match(/^(.+) ([A-Z][a-z]{2}) (\d{2}|20\d{2})$/);
  if (!parts || parts[1] !== product.name || !months.includes(parts[2])) return;
  return root + monthCodes[months.indexOf(parts[2])] + parts[3].slice(-2);
}

// lib/commodity-data.ts
var intervals2 = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
var seconds2 = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600 };
var ranges = { "1m": "5d", "5m": "1mo", "15m": "1mo", "30m": "1mo", "1h": "3mo", "4h": "1y", "1d": "5y" };
var day2 = 86400;
var nyClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
var nyDate2 = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
var finite = (v) => typeof v === "number" && Number.isFinite(v);
function dailyLabel(sec2) {
  const text = nyClock.format(sec2 * 1e3);
  return text.includes("00:00:00") && !text.startsWith("Sat") && !text.startsWith("Sun");
}
function queryFor(interval, limit, nowSec) {
  const calendar3 = interval === "1w" || interval === "1M";
  const native = calendar3 ? "1d" : interval === "4h" || interval === "1h" ? "60m" : interval;
  const params = new URLSearchParams({ interval: native, includePrePost: "true" });
  if (calendar3) {
    const days = interval === "1w" ? 7 * (limit + 5) : 32 * (limit + 2);
    params.set("period1", String(Math.max(0, nowSec - days * day2)));
    params.set("period2", String(nowSec + 1));
  } else params.set("range", ranges[interval]);
  return { native, params };
}
function merge(rows3, time, end, asOf) {
  return {
    time,
    open: rows3[0].open,
    high: Math.max(...rows3.map((c) => c.high)),
    low: Math.min(...rows3.map((c) => c.low)),
    close: rows3[rows3.length - 1].close,
    volume: rows3.reduce((n, c) => n + c.volume, 0),
    closed: end <= asOf
  };
}
function hourlyBuckets(rows3, asOf) {
  const buckets = /* @__PURE__ */ new Map();
  for (const { bar } of rows3) {
    const start = commoditySessionStart(bar.time);
    if (start === null) continue;
    const key = start + Math.floor((bar.time - start) / 14400) * 14400;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(bar);
  }
  const result = [];
  for (const [key, children] of buckets) {
    const end = commodityBarEnd(key, "4h");
    if (children.some((c, i) => c.time !== key + i * 3600)) continue;
    if (end <= asOf && children.length * 3600 !== end - key) continue;
    result.push(merge(children, key, end, asOf));
  }
  return result;
}
function calendarBuckets(rows3, interval, asOf, missing) {
  const groups = /* @__PURE__ */ new Map();
  for (const row of rows3) {
    const key = commodityCalendarStart(row.label, interval);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row.bar);
  }
  const result = [];
  for (const [key, children] of groups) {
    const end = commodityBarEnd(key, interval);
    const first = Date.parse(commodityTradeDate(key) + "T00:00:00Z");
    const through = Date.parse(commodityTradeDate(Math.min(asOf, end)) + "T00:00:00Z");
    let expected = 0;
    for (let ms = first; ms <= through; ms += day2 * 1e3) {
      const weekday2 = new Date(ms).getUTCDay();
      if (weekday2 !== 0 && weekday2 !== 6) expected++;
    }
    if (children.length < expected) missing.add(key);
    result.push(merge(children, key, end, asOf));
  }
  return result;
}
function readBars2(payload, instrument4, interval, native, nowSec, missing = /* @__PURE__ */ new Set()) {
  const chart = payload?.chart, data = chart?.result?.[0], meta = data?.meta, q = data?.indicators?.quote?.[0], times = data?.timestamp;
  const venue = instrument4.symbol === "CL=F" ? "NYM" : "CMX";
  if (chart?.error || !meta || meta.symbol !== instrument4.symbol || meta.instrumentType !== "FUTURE" || meta.currency !== "USD" || meta.exchangeName !== venue)
    throw new Error("\u671F\u8D27\u884C\u60C5\u672A\u901A\u8FC7\u5408\u7EA6\u3001\u4EA4\u6613\u6240\u6216\u8BA1\u4EF7\u5E01\u79CD\u6838\u9A8C\u3002");
  if (meta.dataGranularity !== native && !(native === "60m" && meta.dataGranularity === "1h"))
    throw new Error("\u671F\u8D27\u884C\u60C5\u8FD4\u56DE\u7684\u5468\u671F\u4E0E\u8BF7\u6C42\u4E0D\u7B26\u3002");
  if (!Array.isArray(times) || !q || ![q.open, q.high, q.low, q.close, q.volume].every(Array.isArray)) throw new Error("\u671F\u8D27\u884C\u60C5\u7F3A\u5C11\u5B8C\u6574\u7684\u4EF7\u683C\u548C\u6210\u4EA4\u91CF\u3002");
  const asOf = nowSec - COMMODITY_DELAY_SECONDS;
  const rows3 = /* @__PURE__ */ new Map();
  const nativePeriod = native === "1wk" ? "1w" : native === "1mo" ? "1M" : null;
  const calendar3 = native === "1d" || nativePeriod !== null;
  const unit = interval === "4h" ? "1h" : interval;
  for (let i = 0; i < times.length; i++) {
    const label = times[i], open = q.open[i], high = q.high[i], low = q.low[i], close = q.close[i], volume = q.volume[i];
    if (!finite(label) || !Number.isSafeInteger(label) || label <= 0 || label > nowSec + day2 || !finite(open) || !finite(high) || !finite(low) || !finite(close) || !finite(volume) || low > Math.min(open, close) || high < Math.max(open, close) || volume < 0) continue;
    let time = label;
    if (calendar3) {
      if (nativePeriod) {
        const stamp = nyClock.format(label * 1e3);
        if (!stamp.includes("00:00:00") || (nativePeriod === "1w" ? !stamp.startsWith("Mon") : !nyDate2.format(label * 1e3).endsWith("-01"))) continue;
      } else if (!dailyLabel(label)) continue;
      time = commodityCalendarStart(label, nativePeriod ?? "1d");
    } else {
      const size = seconds2[unit];
      if (label % size !== 0 || commoditySessionStart(label) === null) continue;
    }
    if (time > nowSec || rows3.has(time)) continue;
    if (i === times.length - 1 && label === meta.regularMarketTime && volume === 0 && open === high && open === low && open === close) continue;
    rows3.set(time, { label, bar: { time, open, high, low, close, volume, closed: commodityBarEnd(time, nativePeriod ?? (calendar3 ? "1d" : unit)) <= asOf } });
  }
  const ordered = [...rows3.values()].sort((a, b) => a.bar.time - b.bar.time);
  if (nativePeriod) return ordered.map((r) => r.bar);
  return interval === "4h" ? hourlyBuckets(ordered, asOf) : interval === "1w" || interval === "1M" ? calendarBuckets(ordered, interval, asOf, missing) : ordered.map((r) => r.bar);
}
async function loadChart(fetcher, url) {
  const res = await fetcher(url.toString(), { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" }, signal: AbortSignal.timeout(1e4) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return await res.json();
}
async function getCommodityCandles(symbol, interval, limit = 800, fetcher = fetch, nowMs = Date.now(), history) {
  const instrument4 = COMMODITY_INSTRUMENTS.find((i) => i.symbol === symbol);
  if (!instrument4 || !intervals2.includes(interval)) throw new Error("\u6682\u672A\u63A5\u5165\u6B64\u671F\u8D27\u5408\u7EA6\u6216\u5468\u671F\u3002");
  const count = Math.max(1, Math.min(1e3, Number.isFinite(limit) ? Math.floor(limit) : 800));
  const nowSec = Math.floor(nowMs / 1e3), { native, params } = queryFor(interval, count, nowSec);
  if (history) {
    params.delete("range");
    params.set("period1", String(history.start));
    params.set("period2", String(history.end));
  }
  let failure;
  for (const host of history ? [history.host] : ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    try {
      const url = new URL("https://" + host + "/v8/finance/chart/" + encodeURIComponent(symbol) + "?" + params);
      const gaps = /* @__PURE__ */ new Set();
      const payload = history ? await loadYahooHistory(url, history, symbol, fetcher) : await loadChart(fetcher, url);
      let raw = readBars2(payload, instrument4, interval, native, nowSec, gaps);
      let incomplete = false;
      if ((interval === "1w" || interval === "1M") && gaps.size) {
        const period = interval === "1w" ? "1wk" : "1mo";
        url.searchParams.set("interval", period);
        let verified = [];
        try {
          verified = readBars2(await loadChart(fetcher, url), instrument4, interval, period, nowSec);
        } catch (error) {
          if (history) throw error;
        }
        const complete = new Map(verified.map((bar) => [bar.time, bar]));
        for (const bar of raw) {
          if (!gaps.has(bar.time)) complete.set(bar.time, bar);
          else if (!complete.has(bar.time)) incomplete = true;
        }
        raw = [...complete.values()].sort((a, b) => a.time - b.time);
      }
      const candles = (history ? raw.filter((c) => c.time >= history.start && c.time < history.end && c.closed && commodityBarEnd(c.time, interval) <= history.end) : raw).slice(-count);
      if (!candles.length) throw new Error("\u8BE5\u5408\u7EA6\u6682\u65E0\u6B64\u5468\u671F\u7684\u6709\u6548K\u7EBF\u3002");
      const contract = yahooFutureContract(symbol, payload.chart?.result?.[0]?.meta);
      return {
        instrument: contract ? { ...instrument4, contract } : instrument4,
        interval,
        candles,
        asOf: new Date(nowMs).toISOString(),
        source: "Yahoo Finance \u671F\u8D27\u884C\u60C5 \xB7 " + host,
        adjustment: "\u6765\u6E90\u539F\u59CBOHLC\uFF1B\u6362\u6708\u8854\u63A5\u53E3\u5F84\u672A\u6838\u9A8C",
        delayNotice: "\u516C\u5F00\u671F\u8D27\u884C\u60C5\u53EF\u80FD\u5EF6\u8FDF \xB7 \u829D\u52A0\u54E5\u4EA4\u6613\u65F6\u6BB5 \xB7 \u6362\u6708\u53EF\u80FD\u4EA7\u751F\u8DF3\u7A7A",
        warnings: [
          ...candles.some((c) => c.low <= 0) ? ["\u5386\u53F2\u542B\u975E\u6B63\u6CB9\u4EF7\uFF0C\u7ED3\u6784\u5206\u6790\u4ECE\u6700\u8FD1\u4E00\u6B21\u975E\u6B63\u4EF7\u683C\u4E4B\u540E\u5F00\u59CB\u3002"] : [],
          ...incomplete ? ["\u90E8\u5206\u5468\u671F\u7F3A\u5C11\u6765\u6E90\u4EA4\u6613\u65E5\uFF0C\u4EA6\u65E0\u540C\u671F\u539F\u751FK\u7EBF\uFF0C\u5DF2\u8DF3\u8FC7\u3002"] : []
        ],
        availableIntervals: intervals2.slice()
      };
    } catch (error) {
      if (error instanceof HistoryBoundary) throw error;
      failure = error;
    }
  }
  throw new Error("\u672A\u80FD\u53D6\u5F97\u8BE5\u5408\u7EA6\u7684\u671F\u8D27\u884C\u60C5\uFF1A" + (failure instanceof Error ? failure.message : "\u6570\u636E\u6E90\u4E0D\u53EF\u7528"));
}

// lib/quote-overlay.ts
var minuteSpans = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240 };
var day3 = 86400;
var calendar = (period) => period === "1d" || period === "1w" || period === "1M";
var dateAt = (utcDay) => new Date(utcDay * 1e3).toISOString().slice(0, 10);
function exchangeEpoch(market, date, minute) {
  const utcNoon = Date.parse(date + "T12:00:00Z") / 1e3;
  return utcNoon + 60 * (minute - equityExchangeClock(market, utcNoon).minute);
}
function equityCalendarBounds(market, period, date) {
  let first = Date.parse(date + "T00:00:00Z") / 1e3;
  let last;
  if (period === "1w") {
    first -= day3 * ((new Date(first * 1e3).getUTCDay() + 6) % 7);
    last = first + 4 * day3;
  } else {
    const month = new Date(first * 1e3);
    first = Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1) / 1e3;
    last = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0) / 1e3;
  }
  let start, end;
  for (let i = first; i <= last; i += day3) {
    const tradingDate = dateAt(i), session = equitySessionOn(market, tradingDate);
    if (session.status === "unknown") return null;
    if (session.status === "open") {
      start ??= exchangeEpoch(market, tradingDate, session.segments[0].start);
      end = exchangeEpoch(market, tradingDate, session.segments[session.segments.length - 1].end);
    }
  }
  return start !== void 0 && end !== void 0 ? { start, end } : null;
}
function quotePeriodBounds(market, interval, time) {
  if (!Number.isSafeInteger(time) || time <= 0 || time > 253402300799) return null;
  if (market !== "cn" && market !== "us" && market !== "commodity") return null;
  if (!calendar(interval) && !Object.hasOwn(minuteSpans, interval)) return null;
  if (market === "commodity") {
    const sessionStart = commoditySessionStart(time);
    if (sessionStart === null) return null;
    const start = calendar(interval) ? commodityPeriodStart(commodityTradeDate(time), interval) : sessionStart + Math.floor((time - sessionStart) / (60 * minuteSpans[interval])) * 60 * minuteSpans[interval];
    return { start, end: commodityBarEnd(start, interval) };
  }
  const { date, minute } = equityExchangeClock(market, time);
  const session = equitySessionOn(market, date), segments = session.segments;
  const segment = segments.find((s) => minute >= s.start && minute < s.end);
  if (!segment) return null;
  if (interval === "1w" || interval === "1M") return equityCalendarBounds(market, interval, date);
  let from, to;
  if (interval === "1d") {
    from = segments[0].start;
    to = segments[segments.length - 1].end;
  } else if (interval === "4h") {
    const window = equityFourHourWindows(market, date).find((w) => minute >= w.start && minute < w.end);
    if (!window) return null;
    from = window.start;
    to = window.end;
  } else {
    const span = minuteSpans[interval];
    from = segment.start + Math.floor((minute - segment.start) / span) * span;
    to = Math.min(segment.end, from + span);
  }
  const midnight = time - time % 60 - minute * 60;
  return { start: midnight + from * 60, end: midnight + to * 60 };
}

// lib/cn-live-quote.ts
var venues2 = { SH: "XSHG", SZ: "XSHE", BJ: "BJSE" };
var intradayMinutes = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60 };
function instrument2(symbol) {
  const match = /^(\d{6})\.(SH|SZ|BJ)$/.exec(symbol);
  if (!match) return null;
  const [, code, exchange] = match;
  const eligible = exchange === "SH" ? /^(?:6|5[0168])/.test(code) : exchange === "SZ" ? /^(?:0[023]|30|1[568])/.test(code) : /^(?:4|8|92)/.test(code);
  if (!eligible) return null;
  return {
    code,
    ticker: exchange.toLowerCase() + code,
    secid: (exchange === "SH" ? "1." : "0.") + code,
    venue: venues2[exchange]
  };
}
function shanghaiTime(digits) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(digits);
  if (!match) return NaN;
  const [, y, m, d, hh, mm, ss] = match;
  return Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`) / 1e3;
}
function validPrices(p) {
  return Object.values(p).every(Number.isFinite) && Number.isSafeInteger(p.volume) && p.volume > 0 && p.low > 0 && p.low <= Math.min(p.open, p.close) && Math.max(p.open, p.close) <= p.high;
}
async function request(fetcher, url) {
  const response = await fetcher(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(3500),
    headers: { Accept: "application/json,text/plain,*/*" }
  });
  if (!response.ok) throw new Error(`\u884C\u60C5\u6E90 HTTP ${response.status}`);
  return response;
}
async function readSnapshot(id, provider, fetcher) {
  if (provider === "tencent") {
    const response2 = await request(fetcher, `https://qt.gtimg.cn/q=${id.ticker}`);
    const text = new TextDecoder("gbk").decode(await response2.arrayBuffer());
    const match = /^\s*v_(\w+)="([^"]*)";?\s*$/.exec(text);
    const r2 = match?.[2].split("~");
    if (match?.[1] !== id.ticker || !r2 || r2[2] !== id.code) return null;
    return { time: shanghaiTime(r2[30]), prices: {
      open: Number(r2[5]),
      high: Number(r2[33]),
      low: Number(r2[34]),
      close: Number(r2[3]),
      volume: Number(r2[6]) * 100
    } };
  }
  const query = new URLSearchParams({ secid: id.secid, fields: "f43,f44,f45,f46,f47,f57,f59,f86" });
  const response = await request(fetcher, `https://push2.eastmoney.com/api/qt/stock/get?${query}`);
  const payload = await response.json();
  const r = payload?.data;
  if (payload?.rc !== 0 || !r || r.f57 !== id.code || !Number.isInteger(r.f59) || r.f59 < 0 || r.f59 > 4) return null;
  const scale = 10 ** r.f59;
  return { time: Number(r.f86), prices: {
    open: r.f46 / scale,
    high: r.f44 / scale,
    low: r.f45 / scale,
    close: r.f43 / scale,
    volume: r.f47 * 100
  } };
}
function nativeTime(stamp, daily) {
  const digits = String(stamp).replace(/[- :]/g, "");
  if (daily && /^\d{8}(?:000000|150000|093000)?$/.test(digits)) return shanghaiTime(digits.slice(0, 8) + "093000");
  return shanghaiTime(digits.length === 12 ? digits + "00" : digits);
}
async function readNativeBars(id, series, fetcher) {
  const minutes3 = intradayMinutes[series.interval];
  const daily = series.interval === "1w" || series.interval === "1M";
  if (!daily && !minutes3 || !series.adjustment.includes("\u80A1")) return null;
  const count = daily ? "32" : "2";
  let batch;
  const tuple = (r) => ({ time: nativeTime(r[0], daily), prices: {
    open: Number(r[1]),
    close: Number(r[2]),
    high: Number(r[3]),
    low: Number(r[4]),
    volume: Number(r[5]) * 100
  } });
  if (series.source.includes("push2his.eastmoney.com")) {
    const query = new URLSearchParams({
      secid: id.secid,
      klt: daily ? "101" : String(minutes3),
      fqt: "0",
      lmt: count,
      end: "20500101",
      fields1: "f1,f2,f3,f4,f5,f6",
      fields2: "f51,f52,f53,f54,f55,f56"
    });
    const response = await request(fetcher, `https://push2his.eastmoney.com/api/qt/stock/kline/get?${query}`);
    const result = (await response.json())?.data;
    if (result?.code !== id.code || result.market !== Number(id.secid[0]) || !Array.isArray(result.klines)) return null;
    batch = { provider: "eastmoney", rows: result.klines.map((r) => tuple(r.split(","))) };
  } else if (series.source.includes("ifzq.gtimg.cn")) {
    const period = daily ? "day" : "m" + minutes3;
    const url = daily ? `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${id.ticker},day,,,${count},` : `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${id.ticker},${period},,${count}`;
    const response = await request(fetcher, url);
    const payload = await response.json();
    const rows3 = payload?.code === 0 && payload.data?.[id.ticker]?.[period];
    if (!Array.isArray(rows3)) return null;
    batch = { provider: "tencent", rows: rows3.map(tuple) };
  } else if (series.source.includes("quotes.sina.cn")) {
    const query = new URLSearchParams({ symbol: id.ticker, scale: daily ? "240" : String(minutes3), ma: "no", datalen: count });
    const response = await request(fetcher, `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_data=/CN_MarketDataService.getKLineData?${query}`);
    const body = (await response.text()).match(/\b_data\s*=\s*\(([\s\S]*)\);?\s*$/)?.[1];
    if (!body) return null;
    const rows3 = JSON.parse(body);
    if (!Array.isArray(rows3)) return null;
    batch = { provider: "sina", rows: rows3.map((r) => ({
      time: nativeTime(r.day, daily),
      prices: { open: +r.open, close: +r.close, high: +r.high, low: +r.low, volume: +r.volume }
    })) };
  } else return null;
  return { provider: batch.provider, rows: batch.rows.filter((r) => validPrices(r.prices) && Number.isFinite(r.time)) };
}
function selectedBar(batch, interval, time, today) {
  const bounds = quotePeriodBounds("cn", interval, time);
  if (!bounds) return;
  if (interval !== "1w" && interval !== "1M") {
    const row = batch.rows.at(-1);
    if (!row || row.time !== bounds.end || row.prices.close !== today.close || row.prices.low < today.low || row.prices.high > today.high || row.prices.volume > today.volume) return;
    return {
      ...row.prices,
      ...bounds,
      interval,
      provider: batch.provider,
      ...batch.provider === "tencent" && { priceBasis: "tencent-minute-native" }
    };
  }
  const daily = new Map(batch.rows.map((r) => [r.time, r.prices]));
  const todayStart = quotePeriodBounds("cn", "1d", time).start;
  let previous;
  for (let day4 = bounds.start; day4 < todayStart; day4 += 86400) {
    if (equitySessionOn("cn", equityExchangeClock("cn", day4).date).status !== "open") continue;
    const p2 = daily.get(day4);
    if (!p2) return;
    previous = previous ? {
      open: previous.open,
      high: Math.max(previous.high, p2.high),
      low: Math.min(previous.low, p2.low),
      close: p2.close,
      volume: previous.volume + p2.volume
    } : p2;
  }
  const p = previous ? {
    open: previous.open,
    high: Math.max(previous.high, today.high),
    low: Math.min(previous.low, today.low),
    close: today.close,
    volume: previous.volume + today.volume
  } : today;
  return { ...p, ...bounds, interval, provider: batch.provider };
}
function tradingSegment(time) {
  const { date, minute } = equityExchangeClock("cn", time);
  const segment = equitySessionOn("cn", date).segments.find((s) => minute >= s.start && minute < s.end);
  return segment ? date + "/" + segment.start : null;
}
async function getChinaLiveQuote(symbol, fetcher = fetch, nowMs = Date.now(), series) {
  const id = instrument2(symbol);
  const started = Date.now();
  const now = () => Math.floor((nowMs + Date.now() - started) / 1e3);
  if (!id || !tradingSegment(now())) return null;
  const sources = series?.source.includes("push2his.eastmoney.com") ? ["eastmoney", "tencent"] : ["tencent", "eastmoney"];
  const native = series ? readNativeBars(id, series, fetcher).catch(() => null) : null;
  let receivedResponse = false;
  for (const provider of sources) {
    let snapshot;
    try {
      snapshot = await readSnapshot(id, provider, fetcher);
      receivedResponse = true;
    } catch {
      continue;
    }
    if (!snapshot || !validPrices(snapshot.prices)) continue;
    const { time, prices: sessionBar } = snapshot;
    const bar = await native;
    const current = now();
    if (!Number.isSafeInteger(time) || time > current || current - time > 30 || !tradingSegment(time) || tradingSegment(time) !== tradingSegment(current)) continue;
    const quote = {
      symbol,
      market: "cn",
      currency: "CNY",
      venue: id.venue,
      provider,
      price: sessionBar.close,
      time,
      sessionBar
    };
    if (series && bar) {
      const selected = selectedBar(bar, series.interval, time, sessionBar);
      if (selected) quote.bar = selected;
    }
    return quote;
  }
  if (!receivedResponse) throw new Error("A\u80A1\u62A5\u4EF7\u6E90\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u3002");
  return null;
}

// lib/licensed-live-quote.ts
var object2 = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var rows2 = (value) => Array.isArray(value) ? value : [];
var finite2 = (v) => typeof v === "number" && Number.isFinite(v);
var calendar2 = (interval) => interval === "1d" || interval === "1w" || interval === "1M";
var sec = (t) => typeof t === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(t) ? Math.floor(Date.parse(t) / 1e3) : NaN;
var tradeDate = (market, t) => market === "us" ? equityExchangeClock("us", t).date : commodityTradeDate(t);
function readPrices(r, signed) {
  const { open, high, low, close, volume } = r;
  if (!finite2(open) || !finite2(high) || !finite2(low) || !finite2(close) || !finite2(volume) || !Number.isSafeInteger(volume) || volume <= 0 || !signed && low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) return;
  return { open, high, low, close, volume };
}
function fold(bars) {
  return {
    open: bars[0].open,
    high: Math.max(...bars.map((b) => b.high)),
    low: Math.min(...bars.map((b) => b.low)),
    close: bars[bars.length - 1].close,
    volume: bars.reduce((n, b) => n + b.volume, 0)
  };
}
function fromMinutes(bars, bounds, time, price) {
  const last = time - time % 60;
  const selected = bars.filter((b) => b.time >= bounds.start && b.time <= last).sort((a, b) => a.time - b.time);
  if (selected.length !== (last - bounds.start) / 60 + 1 || selected.some((b, i) => b.time !== bounds.start + i * 60) || selected.at(-1)?.close !== price) return;
  return fold(selected);
}
function fromDays(days, market, bounds, time, price) {
  const first = tradeDate(market, bounds.start), last = tradeDate(market, time);
  const ordered = [];
  for (let d = Date.parse(first + "T00:00:00Z"); d <= Date.parse(last + "T00:00:00Z"); d += 864e5) {
    const date = new Date(d), key = date.toISOString().slice(0, 10);
    if (market === "us") {
      const session = equitySessionOn("us", key);
      if (session.status === "unknown") return;
      if (session.status === "closed") continue;
    } else if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
    const bar = days.get(key);
    if (!bar) return;
    ordered.push(bar);
  }
  return ordered.length && ordered.at(-1)?.close === price ? fold(ordered) : void 0;
}
var SourceFailure = class extends Error {
  status;
  constructor(status) {
    super(status);
    this.status = status;
  }
};
async function json(fetcher, url, init = {}) {
  const r = await fetcher(url.toString(), { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3500), ...init });
  if (!r.ok) throw new SourceFailure(r.status === 401 || r.status === 403 ? "denied" : "unavailable");
  return object2(await r.json());
}
function confirm(market, time, price, nowMs, signed) {
  if (!finite2(time) || !Number.isSafeInteger(time) || !finite2(price) || !signed && price <= 0) throw new SourceFailure("unverified");
  if (time > nowMs / 1e3 + 2 || time < nowMs / 1e3 - 60 || !quotePeriodBounds(market, "1d", time) || !quotePeriodBounds(market, "1d", Math.floor(nowMs / 1e3))) throw new SourceFailure("stale");
  return { time, price };
}
async function yahooChart(fetcher, symbol, unit, range) {
  const url = new URL("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(symbol));
  url.search = new URLSearchParams({ interval: unit, range, includePrePost: "false" }).toString();
  const body = await json(fetcher, url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } });
  const chart = object2(body.chart);
  if (chart.error) throw new SourceFailure("unavailable");
  return object2(rows2(chart.result)[0]);
}
async function publicStock(symbol, interval, fetcher, nowMs) {
  const name = symbol.replace(".", "-"), daily = calendar2(interval), unit = daily ? "1d" : "1m";
  const chart = await yahooChart(fetcher, name, unit, daily ? "3mo" : "1d"), m = object2(chart.meta);
  const instrumentType = String(m.instrumentType);
  if (m.symbol !== name || !(symbol.startsWith("^") ? instrumentType === "INDEX" : ["EQUITY", "ETF"].includes(instrumentType)) || m.currency !== "USD" || m.exchangeTimezoneName !== "America/New_York" || m.dataGranularity !== unit) throw new SourceFailure("unverified");
  if (finite2(m.exchangeDataDelayedBy) && m.exchangeDataDelayedBy > 0) throw new SourceFailure("delayed");
  const { time, price } = confirm("us", m.regularMarketTime, m.regularMarketPrice, nowMs, false);
  const quote = { market: "us", symbol, currency: "USD", time, price, venue: "Yahoo Finance", provider: "yahoo", quality: "observed" };
  const bounds = quotePeriodBounds("us", interval, time);
  if (!bounds) return quote;
  const series = object2(rows2(object2(chart.indicators).quote)[0]), timestamps = rows2(chart.timestamp);
  const bars = [], days = /* @__PURE__ */ new Map();
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    if (!finite2(t) || !Number.isSafeInteger(t) || t > time || !daily && t % 60 !== 0) continue;
    const bar = readPrices(Object.fromEntries(["open", "high", "low", "close", "volume"].map((k) => [k, rows2(series[k])[i]])), false);
    if (!bar) continue;
    if (daily) days.set(tradeDate("us", t), bar);
    else bars.push({ ...bar, time: t });
  }
  const native = daily ? fromDays(days, "us", bounds, time, price) : fromMinutes(bars, bounds, time, price);
  if (native) quote.bar = { ...native, ...bounds, interval };
  const sessionBar = days.get(tradeDate("us", time));
  if (sessionBar?.close === price) quote.sessionBar = sessionBar;
  return quote;
}
async function barchart(fetcher, api, key, params) {
  const body = await json(fetcher, new URL("https://ondemand.websol.barchart.com/" + api + ".json"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, apikey: key }).toString()
  });
  const code = object2(body.status).code;
  if (code !== 200) throw new SourceFailure(code === 401 || code === 403 ? "denied" : "unavailable");
  return rows2(body.results).map(object2);
}
async function barchartQuote(market, symbol, interval, options, fetcher, nowMs, key) {
  let contract;
  if (market === "commodity") {
    contract = options.contract ?? yahooFutureContract(symbol, (await yahooChart(fetcher, symbol, "1d", "5d")).meta);
    if (!contract || !new RegExp("^" + symbol.slice(0, 2) + "[FGHJKMNQUVXZ]\\d{2}$").test(contract)) throw new SourceFailure("unverified");
  }
  const instrument4 = contract ?? symbol, signed = symbol === "CL=F";
  const [r] = await barchart(fetcher, "getQuote", key, { symbols: instrument4, fields: "tradeDate" });
  if (!r || r.symbol !== instrument4) throw new SourceFailure("unverified");
  if (r.mode !== "R") throw new SourceFailure(r.mode === "I" || r.mode === "D" ? "delayed" : "unverified");
  const { price, time } = confirm(market, sec(r.tradeTimestamp), r.lastPrice, nowMs, signed);
  const date = tradeDate(market, time);
  if (r.tradeDate && r.tradeDate !== date) throw new SourceFailure("unverified");
  const sessionBar = readPrices({ ...r, close: price }, signed);
  const quote = {
    market,
    symbol,
    currency: "USD",
    price,
    time,
    quality: "realtime",
    venue: contract ? symbol === "CL=F" ? "NYMEX" : "COMEX" : "Barchart US",
    provider: "barchart",
    ...contract && { contract },
    ...sessionBar && { sessionBar }
  };
  const bounds = quotePeriodBounds(market, interval, time);
  if (!bounds) return quote;
  if (interval === "1d") {
    if (sessionBar) quote.bar = { ...sessionBar, ...bounds, interval };
    return quote;
  }
  try {
    const daily = calendar2(interval);
    const params = {
      symbol: instrument4,
      type: daily ? "daily" : "minutes",
      order: "desc",
      splits: "false",
      dividends: "false",
      startDate: tradeDate(market, bounds.start).replaceAll("-", ""),
      maxRecords: daily ? "35" : String(Math.floor((time - bounds.start) / 60) + 3)
    };
    if (!daily) params.interval = "1";
    const history = await barchart(fetcher, "getHistory", key, params);
    const bars = [], days = /* @__PURE__ */ new Map();
    for (const row of history) {
      if (row.symbol !== instrument4) continue;
      const bar = readPrices(row, signed);
      if (!bar || typeof row.tradingDay !== "string") continue;
      if (daily) {
        days.set(row.tradingDay, bar);
        continue;
      }
      const timestamp = sec(row.timestamp);
      if (row.tradingDay === date && Number.isSafeInteger(timestamp) && timestamp % 60 === 0) bars.push({ ...bar, time: timestamp });
    }
    if (daily && sessionBar) days.set(date, sessionBar);
    const native = daily ? fromDays(days, market, bounds, time, price) : fromMinutes(bars, bounds, time, price);
    if (native) quote.bar = { ...native, ...bounds, interval };
  } catch {
  }
  return quote;
}
async function alpaca(symbol, fetcher, nowMs, env) {
  const feed = env.APCA_DATA_FEED || "iex";
  if (feed !== "sip" && feed !== "iex") throw new SourceFailure("unverified");
  const instrument4 = symbol.replace("-", "."), url = new URL("https://data.alpaca.markets/v2/stocks/trades/latest");
  url.search = new URLSearchParams({ symbols: instrument4, feed }).toString();
  const r = await json(fetcher, url, { headers: { "APCA-API-KEY-ID": env.APCA_API_KEY_ID, "APCA-API-SECRET-KEY": env.APCA_API_SECRET_KEY } });
  const trade = object2(object2(r.trades)[instrument4]);
  const { time, price } = confirm("us", sec(trade.t), trade.p, nowMs, false);
  return { market: "us", symbol, currency: "USD", provider: "alpaca", quality: "realtime", venue: feed === "iex" ? "IEX" : "US SIP", time, price };
}
async function getLicensedLiveQuote(market, symbol, interval, options = {}) {
  if (market === "commodity" ? !["GC=F", "SI=F", "CL=F"].includes(symbol) : market !== "us" || !/^(?:\^[A-Z][A-Z0-9-]{0,14}|[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z]{1,2})?)$/.test(symbol)) return { status: "unverified" };
  const env = options.env ?? process.env, nowMs = options.nowMs ?? Date.now(), fetcher = options.fetcher ?? fetch;
  const sources = [];
  if (env.BARCHART_API_KEY && !symbol.startsWith("^")) sources.push(() => barchartQuote(market, symbol, interval, options, fetcher, nowMs, env.BARCHART_API_KEY));
  if (market === "us") {
    if (!symbol.startsWith("^") && env.APCA_API_KEY_ID && env.APCA_API_SECRET_KEY) sources.push(() => alpaca(symbol, fetcher, nowMs, env));
    sources.push(() => publicStock(symbol, interval, fetcher, nowMs));
  }
  let failure = "unconfigured";
  for (const getQuote of sources) {
    try {
      return { status: "quote", quote: await getQuote() };
    } catch (e) {
      failure = e instanceof SourceFailure ? e.status : "unavailable";
    }
  }
  return { status: failure };
}

// lib/market-data.ts
var MarketError = class extends Error {
  status;
  upstreamStatus;
  constructor(message, status = 502, upstreamStatus) {
    super(message);
    this.name = "MarketError";
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
};
var ALL_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];
var AVAILABLE_INTERVALS = {
  crypto: ALL_INTERVALS,
  us: ALL_INTERVALS,
  cn: ALL_INTERVALS,
  commodity: ALL_INTERVALS
};
var MINUTES = { "1m": 1, "5m": 5, "15m": 15, "30m": 30, "1h": 60, "4h": 240, "1d": 1440, "1w": 10080 };
var isCalendarBar = (interval) => ["1d", "1w", "1M"].includes(interval);
var eastmoneyPeriod = (interval) => interval === "1M" ? "103" : interval === "1w" ? "102" : interval === "1d" ? "101" : String(MINUTES[interval]);
var US_EXCHANGES = /* @__PURE__ */ new Set(["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS", "BATS", "PNK", "OQB", "OQX", "OBB", "CXI", "DJI", "SNP", "WCB"]);
var yahooUnavailableUntil = 0;
var yahooSearchUnavailableUntil = 0;
var cnEastmoneyUnavailableUntil = 0;
var cache = /* @__PURE__ */ new Map();
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (cache.size > 160) {
    for (const [k, v] of cache) if (v.expires < Date.now()) cache.delete(k);
    if (cache.size > 160) cache.delete(cache.keys().next().value);
  }
  const value = fn().catch((error) => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, { expires: Date.now() + ttl, value });
  return value;
}
async function upstream(url, encoding = "utf-8") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12e3);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; ChanObservatory/1.0)", Accept: "application/json,text/plain,*/*" } });
    if (!response.ok) throw new MarketError(response.status === 429 ? "\u884C\u60C5\u6E90\u9650\u6D41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002" : `\u884C\u60C5\u6E90\u8FD4\u56DE HTTP ${response.status}\u3002`, response.status === 404 ? 404 : 502, response.status);
    return new TextDecoder(encoding).decode(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof MarketError) throw error;
    throw new MarketError("\u884C\u60C5\u6E90\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u6216\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u3002");
  } finally {
    clearTimeout(timer);
  }
}
async function json2(url) {
  try {
    return JSON.parse(await upstream(url));
  } catch (error) {
    if (error instanceof MarketError) throw error;
    throw new MarketError("\u884C\u60C5\u6E90\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38\uFF0C\u672A\u4F7F\u7528\u66FF\u4EE3\u4EF7\u683C\u3002");
  }
}
function instrument3(market, symbol, name, exchange, currency) {
  return { id: `${market}:${symbol}`, market, symbol, name, exchange, currency };
}
var popularRows = {
  crypto: [["BTCUSDT", "\u6BD4\u7279\u5E01 Bitcoin", "Binance", "USDT"], ["ETHUSDT", "\u4EE5\u592A\u574A Ethereum", "Binance", "USDT"], ["SOLUSDT", "Solana", "Binance", "USDT"], ["BNBUSDT", "BNB", "Binance", "USDT"], ["XRPUSDT", "XRP", "Binance", "USDT"], ["DOGEUSDT", "Dogecoin", "Binance", "USDT"], ["ADAUSDT", "Cardano", "Binance", "USDT"], ["AVAXUSDT", "Avalanche", "Binance", "USDT"], ["LINKUSDT", "Chainlink", "Binance", "USDT"], ["SUIUSDT", "Sui", "Binance", "USDT"], ["LTCUSDT", "Litecoin", "Binance", "USDT"], ["DOTUSDT", "Polkadot", "Binance", "USDT"]],
  us: [["AAPL", "\u82F9\u679C Apple", "NASDAQ", "USD"], ["MSFT", "\u5FAE\u8F6F Microsoft", "NASDAQ", "USD"], ["NVDA", "\u82F1\u4F1F\u8FBE NVIDIA", "NASDAQ", "USD"], ["TSLA", "\u7279\u65AF\u62C9 Tesla", "NASDAQ", "USD"], ["AMZN", "\u4E9A\u9A6C\u900A Amazon", "NASDAQ", "USD"], ["GOOGL", "\u8C37\u6B4C Alphabet", "NASDAQ", "USD"], ["META", "Meta Platforms", "NASDAQ", "USD"], ["AMD", "AMD", "NASDAQ", "USD"], ["COIN", "Coinbase", "NASDAQ", "USD"], ["MSTR", "Strategy", "NASDAQ", "USD"], ["SPY", "\u6807\u666E500 ETF", "NYSE Arca", "USD"], ["QQQ", "\u7EB3\u65AF\u8FBE\u514B100 ETF", "NASDAQ", "USD"]],
  cn: [["600519.SH", "\u8D35\u5DDE\u8305\u53F0 guizhoumaotai gzmt", "\u4E0A\u4EA4\u6240", "CNY"], ["300750.SZ", "\u5B81\u5FB7\u65F6\u4EE3 ningdeshidai ndsd", "\u6DF1\u4EA4\u6240", "CNY"], ["002594.SZ", "\u6BD4\u4E9A\u8FEA biyadi byd", "\u6DF1\u4EA4\u6240", "CNY"], ["000001.SZ", "\u5E73\u5B89\u94F6\u884C pinganyinhang payh", "\u6DF1\u4EA4\u6240", "CNY"], ["600036.SH", "\u62DB\u5546\u94F6\u884C zhaoshangyinhang zsyh", "\u4E0A\u4EA4\u6240", "CNY"], ["601318.SH", "\u4E2D\u56FD\u5E73\u5B89 zhongguopingan zgpa", "\u4E0A\u4EA4\u6240", "CNY"], ["600900.SH", "\u957F\u6C5F\u7535\u529B changjiangdianli cjdl", "\u4E0A\u4EA4\u6240", "CNY"], ["000858.SZ", "\u4E94\u7CAE\u6DB2 wuliangye wly", "\u6DF1\u4EA4\u6240", "CNY"], ["000333.SZ", "\u7F8E\u7684\u96C6\u56E2 meidijituan mdjt", "\u6DF1\u4EA4\u6240", "CNY"], ["688981.SH", "\u4E2D\u82AF\u56FD\u9645 zhongxinguoji zxgj", "\u4E0A\u4EA4\u6240", "CNY"], ["300059.SZ", "\u4E1C\u65B9\u8D22\u5BCC dongfangcaifu dfcf", "\u6DF1\u4EA4\u6240", "CNY"], ["920599.BJ", "\u540C\u529B\u80A1\u4EFD tongligufen tlgf", "\u5317\u4EA4\u6240", "CNY"]]
};
function popular(market, q) {
  if (market === "commodity") return searchCommodities(q);
  const key = q.toLowerCase().replace(/[\s/]/g, "");
  return popularRows[market].filter((row) => !key || row.slice(0, 2).join("").toLowerCase().replace(/\s/g, "").includes(key)).map((row) => instrument3(market, row[0], market === "cn" ? row[1].split(" ")[0] : row[1], row[2], row[3]));
}
function unique(rows3) {
  const found = /* @__PURE__ */ new Map();
  for (const row of rows3) if (!found.has(row.id)) found.set(row.id, row);
  return [...found.values()].slice(0, 30);
}
var SEARCH_MARKETS = ["crypto", "commodity", "us", "cn"];
var MARKET_NAMES = { crypto: "\u52A0\u5BC6\u8D27\u5E01", commodity: "\u5927\u5B97\u5546\u54C1", us: "\u7F8E\u80A1", cn: "A\u80A1" };
function parseSearchMarket(value) {
  return !value || value === "all" ? "all" : parseMarket(value);
}
function parseMarket(value) {
  if (value === "crypto" || value === "us" || value === "cn" || value === "commodity") return value;
  throw new MarketError("\u8BF7\u9009\u62E9\u6709\u6548\u7684\u5E02\u573A\u3002", 400);
}
function parseInterval(value, market) {
  if (!value || !ALL_INTERVALS.includes(value)) throw new MarketError("\u4E0D\u652F\u6301\u7684K\u7EBF\u5468\u671F\u3002", 400);
  if (!AVAILABLE_INTERVALS[market].includes(value)) throw new MarketError("\u8BE5\u5E02\u573A\u4E0D\u63D0\u4F9B\u6240\u9009K\u7EBF\u5468\u671F\u3002", 422);
  return value;
}
function normalizeSymbol(market, input) {
  const value = input.trim().toUpperCase();
  if (market === "commodity") {
    const contract = COMMODITY_INSTRUMENTS.find((item) => item.symbol === value);
    if (!contract) throw new MarketError("\u8BF7\u9009\u62E9\u9EC4\u91D1\u3001\u767D\u94F6\u6216WTI\u539F\u6CB9\u671F\u8D27\u3002", 400);
    return contract.symbol;
  }
  if (market === "crypto") {
    const symbol = value.replace(/\//g, "");
    if (!/^[A-Z0-9]{4,30}$/.test(symbol)) throw new MarketError("\u8BF7\u8F93\u5165\u6709\u6548\u7684\u73B0\u8D27\u4EA4\u6613\u5BF9\uFF0C\u4F8B\u5982 BTCUSDT\u3002", 400);
    return symbol;
  }
  if (market === "us") {
    if (!/^[A-Z^][A-Z0-9.^-]{0,19}$/.test(value) || /\.(SS|SZ|HK|L|TO|AX|DE|PA|T)$/.test(value)) throw new MarketError("\u8BF7\u8F93\u5165\u7F8E\u80A1\u4EE3\u7801\uFF0C\u4F8B\u5982 AAPL\u3001BRK-B\u3002", 400);
    return value.replace(/\./g, "-");
  }
  const match = value.match(/^(?:(SH|SZ|BJ))?(\d{6})(?:\.(SH|SZ|BJ|SS))?$/);
  if (!match || match[1] && match[3] && match[1] !== match[3]) throw new MarketError("\u8BF7\u8F93\u5165\u516D\u4F4DA\u80A1\u4EE3\u7801\uFF0C\u6216 600519.SH\u3001000001.SZ\u3001920599.BJ\u3002", 400);
  const code = match[2];
  const exchange = (match[1] || match[3] || (/^(4|8|92)/.test(code) ? "BJ" : /^[569]/.test(code) ? "SH" : "SZ")).replace("SS", "SH");
  if (exchange === "BJ" && !/^(4|8|92)/.test(code) || exchange !== "BJ" && /^(4|8|92)/.test(code) || exchange === "SZ" && /^[569]/.test(code) || exchange === "SH" && /^[123]/.test(code)) throw new MarketError("\u4EE3\u7801\u4E0E\u6CAA\u3001\u6DF1\u3001\u5317\u4EA4\u6613\u6240\u540E\u7F00\u4E0D\u5339\u914D\u3002", 400);
  return `${code}.${exchange}`;
}
function sanitizeCandles(rows3) {
  const valid2 = rows3.filter((c) => [c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) && c.time > 0 && c.low > 0 && c.volume >= 0 && c.high >= c.low && c.high >= Math.max(c.open, c.close) - 1e-7 && c.low <= Math.min(c.open, c.close) + 1e-7);
  return [...new Map(valid2.map((c) => [c.time, c])).values()].sort((a, b) => a.time - b.time);
}
async function getWorkbenchLiveQuote(params) {
  const market = parseMarket(params.get("market")), interval = parseInterval(params.get("interval"), market);
  if (market === "crypto") throw new MarketError("\u52A0\u5BC6\u8D27\u5E01\u4F7F\u7528\u72EC\u7ACB\u63A8\u9001\u901A\u9053\u3002", 400);
  const symbol = normalizeSymbol(market, params.get("symbol") ?? "");
  const source = params.get("source") ?? "", adjustment = params.get("adjustment") ?? "";
  const contract = params.get("contract") || void 0;
  if (source.length > 200 || adjustment.length > 200 || contract && (market !== "commodity" || !/^(?:GC|CL|SI)[FGHJKMNQUVXZ]\d{2}$/.test(contract) || !contract.startsWith(symbol.split("=")[0])))
    throw new MarketError("\u62A5\u4EF7\u53C2\u6570\u6709\u8BEF\u3002", 400);
  const seconds3 = Math.floor(Date.now() / 1e3);
  let open;
  if (market === "commodity") open = commoditySessionOpen(seconds3);
  else {
    const clock = equityExchangeClock(market, seconds3);
    open = equitySessionOn(market, clock.date).segments.some((s) => clock.minute >= s.start && clock.minute < s.end);
  }
  const identity = { market, symbol, interval };
  if (!open) return { ...identity, status: "closed" };
  const key = JSON.stringify(["live-quote", market, symbol, interval, source, adjustment, contract]);
  return cached(key, 3e3, async () => {
    if (market === "cn") {
      const quote = await getChinaLiveQuote(symbol, fetch, Date.now(), { interval, source, adjustment });
      return quote ? { ...identity, status: "quote", quote } : { ...identity, status: "stale" };
    }
    return { ...identity, ...await getLicensedLiveQuote(market, symbol, interval, { contract }) };
  });
}
async function getOlderHistory(params) {
  const market = parseMarket(params.get("market")), interval = parseInterval(params.get("interval"), market);
  const symbol = normalizeSymbol(market, params.get("symbol") ?? "");
  const source = params.get("source") ?? "", adjustment = params.get("adjustment") ?? "";
  const before = Number(params.get("before")), limit = Number(params.get("limit") ?? 500), now = Date.now() / 1e3;
  const contract = params.get("contract");
  if (contract && (market !== "commodity" || !/^(?:GC|SI|CL)[FGHJKMNQUVXZ]\d{2}$/.test(contract) || !contract.startsWith(symbol.split("=")[0])))
    throw new MarketError("\u5386\u53F2\u5408\u7EA6\u6708\u4EFD\u65E0\u6548\u3002", 400);
  if (!Number.isSafeInteger(before) || before <= 0 || before > now + 86400 || !Number.isInteger(limit) || limit < 1 || limit > 1e3 || !source || source.length > 200 || !adjustment || adjustment.length > 200) throw new MarketError("\u5386\u53F2K\u7EBF\u6E38\u6807\u3001\u6765\u6E90\u6216\u6570\u91CF\u65E0\u6548\u3002", 400);
  const response = (status, candles2 = []) => ({ market, symbol, interval, source, adjustment, ...contract && { contract }, status, candles: candles2 });
  if (market === "crypto") {
    try {
      const page = await getCryptoHistory(symbol, interval, limit, before, source, adjustment);
      return page === null ? response("unsupported") : page.length ? response("more", page) : response("end");
    } catch (error) {
      if (error instanceof CryptoDataError) throw new MarketError(error.message, error.status, error.upstreamStatus);
      throw error;
    }
  }
  const aggregate = interval === "4h" && market !== "commodity";
  const child = aggregate ? source.endsWith(" \xB7 1\u5C0F\u65F6\u805A\u54084\u5C0F\u65F6") ? "1h" : source.endsWith(" \xB7 30\u5206\u949F\u805A\u54084\u5C0F\u65F6") ? "30m" : null : interval;
  if (!child) return response("unsupported");
  const venue = aggregate ? source.slice(0, source.lastIndexOf(" \xB7 ")) : source;
  const sinaWindow = market === "cn" && venue === "\u65B0\u6D6A\u8D22\u7ECF OHLC\uFF08\u72EC\u7ACB\u5907\u7528\uFF09 \xB7 quotes.sina.cn";
  const count = Math.min(2e3, aggregate ? limit * (child === "1h" ? 4 : 8) + 8 : limit);
  let data;
  const isYahoo = market === "commodity" && /^Yahoo Finance 期货行情 · query[12]\.finance\.yahoo\.com$/.test(venue) || market === "us" && /^Yahoo Finance 网页行情 · query[12]\.finance\.yahoo\.com$/.test(venue);
  if (isYahoo) {
    const window = yahooHistoryWindow(venue, child, before, count, now);
    if (window.start >= before) return response("end");
    try {
      data = market === "commodity" ? await getCommodityCandles(symbol, interval, limit, fetch, Date.now(), window) : await yahooCandles(symbol, child, count, window);
    } catch (error) {
      if (error instanceof HistoryBoundary) return response(error.status);
      throw error;
    }
  } else {
    if (market === "commodity") return response("unsupported");
    const calendar3 = isCalendarBar(child);
    const zone = market === "cn" || !calendar3 ? "Asia/Shanghai" : "America/New_York";
    const endDate = localClock(before, zone).date;
    const padding = calendar3 ? 2 : Math.ceil(390 / MINUTES[child]) + 2;
    if (market === "cn" && venue === "\u4E1C\u65B9\u8D22\u5BCC \u7F51\u9875\u884C\u60C5 \xB7 push2his.eastmoney.com") data = await cnEastmoneyCandles(symbol, child, count + padding, endDate);
    else if (market === "us" && venue === "\u4E1C\u65B9\u8D22\u5BCC \u7F8E\u80A1\u7F51\u9875\u884C\u60C5\uFF08\u5907\u7528\uFF09 \xB7 push2his.eastmoney.com") data = await usEastmoneyCandles(symbol, child, count + padding, endDate);
    else if (market === "cn" && calendar3 && venue === "\u817E\u8BAF\u8BC1\u5238 K\u7EBF\uFF08\u72EC\u7ACB\u5907\u7528\uFF09 \xB7 ifzq.gtimg.cn") data = await cnTencentCandles(symbol, child, Math.min(640, count + padding), endDate);
    else if (market === "us" && (child === "1w" || child === "1M") && venue === `\u817E\u8BAF\u8BC1\u5238 \u539F\u751F\u7F8E\u80A1${child === "1w" ? "\u5468" : "\u6708"}K \xB7 ifzq.gtimg.cn`) data = await usTencentCalendar(symbol, child, Math.min(640, count + padding), endDate);
    else if (sinaWindow) data = await cached(`sina-archive:${symbol}:${child}`, 6e4, () => cnSinaCandles(symbol, child, limit, true));
    else if (market === "cn" && !calendar3 && venue === "\u817E\u8BAF\u8BC1\u5238 K\u7EBF\uFF08\u72EC\u7ACB\u5907\u7528\uFF09 \xB7 ifzq.gtimg.cn") data = await cnTencentCandles(symbol, child, 800);
    else return response("unsupported");
  }
  if (data.instrument.symbol !== symbol || data.instrument.market !== market || data.source !== venue || data.interval !== child || data.adjustment !== adjustment || contract && data.instrument.contract !== contract)
    throw new MarketError("\u5386\u53F2\u884C\u60C5\u7684\u6807\u7684\u3001\u5468\u671F\u3001\u6765\u6E90\u6216\u590D\u6743\u53E3\u5F84\u4E0E\u5F53\u524D\u56FE\u8868\u4E0D\u4E00\u81F4\u3002");
  const rows3 = aggregate ? aggregateEquityFourHour(data.candles, { market, sourceInterval: child, timestamp: isYahoo ? "start" : "end" }).candles : data.candles;
  const candles = rows3.filter((c) => c.time < before && c.closed !== false).slice(-limit);
  if (candles.length) return response("more", candles);
  if (sinaWindow) return response("unsupported");
  if (!rows3.length && data.candles.length) return response("unsupported");
  if (rows3.length && rows3[0].time > before) return response("unsupported");
  return response("end");
}
function localClock(time, zone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date(time * 1e3));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
function usDateStamp(date) {
  const guess = Date.parse(`${date}T14:30:00Z`) / 1e3;
  if (!Number.isFinite(guess)) return NaN;
  const clock = localClock(guess, "America/New_York");
  return guess + (570 - clock.hour * 60 - clock.minute) * 60;
}
async function tencentHints(q, market) {
  const text = await upstream(`https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(q)}&t=${market}`, "gbk");
  const body = text.match(/v_hint\s*=\s*"([\s\S]*?)"/)?.[1];
  if (body === void 0) throw new MarketError("\u5728\u7EBF\u6807\u7684\u641C\u7D22\u6682\u4E0D\u53EF\u7528\u3002");
  return body.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).split("^").map((s) => s.split("~"));
}
function usHint(row) {
  if (row[0] !== "us") return;
  const match = row[1]?.toUpperCase().match(/^([A-Z][A-Z0-9.\-]*)\.(OQ|N|AM)$/);
  if (!match) return;
  const markets = { OQ: ["105", "NASDAQ"], N: ["106", "NYSE"], AM: ["107", "NYSE Arca / AMEX"] };
  const [id, exchange] = markets[match[2]];
  return { symbol: match[1].replace(/\./g, "-"), name: row[2], exchange, secid: `${id}.${match[1].replace(/\./g, "_")}` };
}
async function usHints(q) {
  return cached(`tencent-us:${q.toUpperCase()}`, 30 * 6e4, async () => (await tencentHints(q.replace(/-/g, "."), "us")).map(usHint).filter((x) => !!x));
}
function stockBarClosed(time, interval, market, now = Date.now() / 1e3, sessionEnd) {
  if (!Number.isFinite(time) || !Number.isFinite(now)) return false;
  let available = candleAvailableAt({ time }, market, interval);
  if (market === "us" && !isCalendarBar(interval) && sessionEnd && sessionEnd > time && equityExchangeClock("us", sessionEnd).date === equityExchangeClock("us", time).date) {
    available = Math.min(available, sessionEnd + 900);
  }
  return now >= available;
}
function searchRank(row, query) {
  const key = query.toLowerCase().replace(/[\s/]/g, "");
  const symbol = row.symbol.toLowerCase(), name = row.name.toLowerCase();
  if (row.name.startsWith("\u4EE3\u7801\u67E5\u8BE2 ")) return -1;
  if (symbol === key || row.market === "cn" && symbol.split(".")[0] === key) return 100;
  if (row.market === "cn") {
    try {
      if (normalizeSymbol("cn", query) === row.symbol) return 100;
    } catch {
    }
  }
  if (name.replace(/\s/g, "") === key || name.split(/\s+/).includes(key)) return 90;
  if (row.market === "crypto" && symbol === key + row.currency.toLowerCase()) return 85;
  if (symbol.startsWith(key) || name.startsWith(key)) return 70;
  if (symbol.includes(key) || name.includes(key)) return 50;
  return 10;
}
function rankSearch(rows3, query) {
  return unique([...rows3].sort((a, b) => searchRank(b, query) - searchRank(a, query)));
}
async function boundedMarketSearch(market, query) {
  let timer;
  try {
    return await Promise.race([
      searchSingleMarket(market, query),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ results: popular(market, query), warning: "\u641C\u7D22\u54CD\u5E94\u8F83\u6162\uFF0C\u5DF2\u663E\u793A\u5F53\u524D\u53EF\u7528\u7ED3\u679C\uFF1B\u53EF\u9009\u62E9\u8BE5\u5E02\u573A\u91CD\u8BD5\u3002" }), 5e3);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function searchInstruments(market, query) {
  const q = query.trim().slice(0, 60);
  if (market !== "all") {
    const result = await searchSingleMarket(market, q);
    return { ...result, results: rankSearch(result.results, q) };
  }
  if (!q) return { results: unique(SEARCH_MARKETS.flatMap((m) => popular(m, ""))) };
  const replies = await Promise.allSettled(SEARCH_MARKETS.map((m) => boundedMarketSearch(m, q)));
  const rows3 = [], warnings = [];
  replies.forEach((reply, index) => {
    if (reply.status === "fulfilled") {
      rows3.push(...reply.value.results);
      if (reply.value.warning) warnings.push(`${MARKET_NAMES[SEARCH_MARKETS[index]]}\uFF1A${reply.value.warning}`);
    } else warnings.push(`${MARKET_NAMES[SEARCH_MARKETS[index]]}\u641C\u7D22\u6682\u4E0D\u53EF\u7528\u3002`);
  });
  const verified = rows3.filter((row) => !row.name.startsWith("\u4EE3\u7801\u67E5\u8BE2 "));
  const results = rankSearch(verified.length ? verified : rows3, q);
  return { results, ...warnings.length ? { warning: warnings.join("\uFF1B") } : {} };
}
async function searchSingleMarket(market, query) {
  const q = query.trim().slice(0, 60);
  if (market === "commodity") return { results: searchCommodities(q) };
  if (!q) return { results: popular(market, ""), warning: "\u5E38\u7528\u6807\u7684\uFF1B\u8F93\u5165\u4EE3\u7801\u6216\u540D\u79F0\u641C\u7D22\u66F4\u591A\u3002" };
  const local = popular(market, q);
  try {
    return await cached(`search:${market}:${q.toLowerCase()}`, 5 * 6e4, async () => {
      if (market === "crypto") {
        return { results: await searchCrypto(q) };
      }
      if (market === "us") {
        const key = local[0]?.symbol && /[^\x00-\x7F]/.test(q) ? local[0].symbol : q;
        try {
          if (yahooSearchUnavailableUntil > Date.now()) throw new MarketError("Yahoo\u641C\u7D22\u6682\u4E0D\u53EF\u7528\u3002");
          const data = await json2(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(key)}&quotesCount=20&newsCount=0&enableFuzzyQuery=false`);
          if (!Array.isArray(data.quotes)) throw new MarketError("\u7F8E\u80A1\u641C\u7D22\u6682\u4E0D\u53EF\u7528\u3002");
          const rows4 = data.quotes.filter((x) => US_EXCHANGES.has(x.exchange) && ["EQUITY", "ETF", "INDEX"].includes(x.quoteType)).map((x) => instrument3("us", normalizeSymbol("us", x.symbol), x.shortname || x.longname || x.symbol, x.exchDisp || x.exchange, "USD"));
          return { results: unique([...rows4, ...local]) };
        } catch {
          if (yahooSearchUnavailableUntil <= Date.now()) yahooSearchUnavailableUntil = Date.now() + 5 * 6e4;
          const rows4 = (await usHints(key)).map((x) => instrument3("us", x.symbol, x.name, x.exchange, "USD"));
          return { results: unique([...rows4, ...local]), warning: "Yahoo\u641C\u7D22\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u5207\u6362\u817E\u8BAF\u7F8E\u80A1\u641C\u7D22\uFF1B\u652F\u6301\u8303\u56F4\u53D6\u51B3\u4E8E\u5907\u7528\u6E90\u6536\u5F55\u3002" };
        }
      }
      const directCode = /^(?:(SH|SZ|BJ))?\d{6}(?:\.(SH|SZ|BJ|SS))?$/i.test(q) ? normalizeSymbol("cn", q) : void 0;
      const rows3 = (await tencentHints(directCode ? directCode.slice(0, 6) : q, "gp")).filter((x) => ["sh", "sz", "bj"].includes(x[0]) && /^\d{6}$/.test(x[1])).map((x) => instrument3("cn", `${x[1]}.${x[0].toUpperCase()}`, x[2], x[0] === "sh" ? "\u4E0A\u4EA4\u6240" : x[0] === "bj" ? "\u5317\u4EA4\u6240" : "\u6DF1\u4EA4\u6240", "CNY"));
      if (directCode) {
        const symbol = directCode;
        if (!rows3.some((r) => r.symbol === symbol)) rows3.push(instrument3("cn", symbol, `\u4EE3\u7801\u67E5\u8BE2 ${symbol.slice(0, 6)}`, symbol.endsWith("SH") ? "\u4E0A\u4EA4\u6240" : symbol.endsWith("BJ") ? "\u5317\u4EA4\u6240" : "\u6DF1\u4EA4\u6240", "CNY"));
      }
      return { results: unique([...rows3, ...local]) };
    });
  } catch {
    const results = [...local];
    try {
      if (market === "cn" && /\d{6}/.test(q)) {
        const symbol = normalizeSymbol(market, q);
        results.push(instrument3(market, symbol, `\u4EE3\u7801\u67E5\u8BE2 ${symbol}`, symbol.endsWith("SH") ? "\u4E0A\u4EA4\u6240" : symbol.endsWith("BJ") ? "\u5317\u4EA4\u6240" : "\u6DF1\u4EA4\u6240", "CNY"));
      }
      if (market === "us" && /^[A-Za-z^][A-Za-z0-9.^-]{0,19}$/.test(q)) {
        const symbol = normalizeSymbol(market, q);
        results.push(instrument3(market, symbol, `\u4EE3\u7801\u67E5\u8BE2 ${symbol}`, "\u5F85\u884C\u60C5\u6E90\u786E\u8BA4", "USD"));
      }
    } catch {
    }
    return { results: unique(results), warning: "\u5728\u7EBF\u641C\u7D22\u6682\u65F6\u4E0D\u53EF\u7528\uFF1B\u4EC5\u663E\u793A\u5339\u914D\u7684\u5E38\u7528\u6807\u7684\u6216\u5F85\u884C\u60C5\u6838\u9A8C\u7684\u4EE3\u7801\u3002" };
  }
}
async function getCandles(market, rawSymbol, interval, requestedLimit = 800) {
  const symbol = normalizeSymbol(market, rawSymbol);
  parseInterval(interval, market);
  const limit = Math.min(1e3, Math.max(100, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 800));
  const withinMinute = Date.now() % 6e4;
  const ttl = market === "crypto" ? Math.min(3e4, (withinMinute < 3e3 ? 3e3 : 6e4) - withinMinute) : 3e4;
  return cached(`candles:${market}:${symbol}:${interval}:${limit}`, ttl, async () => {
    const data = market === "crypto" ? await cryptoCandles(symbol, interval, limit) : market === "commodity" ? await getCommodityCandles(symbol, interval, limit) : interval === "4h" ? await equityFourHourCandles(market, symbol, limit) : market === "us" ? await usCandles(symbol, interval, limit) : await cnCandles(symbol, interval, limit);
    return withHistoryCoverage(data, limit);
  });
}
async function equityFourHourCandles(market, symbol, limit) {
  const sourceLimit = Math.min(8200, limit * (market === "cn" ? 4 : 7) + 16);
  const candidates = market === "cn" ? [() => cnSinaCandles(symbol, "1h", sourceLimit), () => cnEastmoneyCandles(symbol, "1h", sourceLimit), () => cnTencentCandles(symbol, "1h", sourceLimit)] : [
    ...yahooUnavailableUntil > Date.now() ? [] : [async () => {
      try {
        return await yahooCandles(symbol, "1h", sourceLimit);
      } catch (error) {
        if (error instanceof MarketError && [403, 429].includes(error.upstreamStatus || 0)) yahooUnavailableUntil = Date.now() + 5 * 6e4;
        throw error;
      }
    }],
    () => usEastmoneyCandles(symbol, "30m", sourceLimit)
  ];
  let lastError;
  const aggregate = async (candidate) => {
    try {
      const data = await candidate();
      const result = aggregateEquityFourHour(data.candles, { market, sourceInterval: data.interval, timestamp: data.source.startsWith("Yahoo") ? "start" : "end" });
      const candles = ensure(result.candles, 1).slice(-limit);
      const childPeriod = data.interval === "1h" ? "1\u5C0F\u65F6" : "30\u5206\u949F";
      const rule = market === "cn" ? "A\u80A14\u5C0F\u65F6\u630909:30\u201311:30\u300113:00\u201315:00\u7D2F\u8BA14\u4E2A\u4EA4\u6613\u5C0F\u65F6\uFF0C\u6BCF\u4E2A\u4EA4\u6613\u65E5\u4E00\u6839\uFF0C\u5348\u4F11\u4E0D\u8BA1\u5165\u3002" : "\u7F8E\u80A14\u5C0F\u65F6\u6309\u7EBD\u7EA6\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5\u805A\u5408\uFF1A09:30\u201313:30\u4E3A4\u5C0F\u65F6\uFF0C13:30\u201316:00\u5C3E\u6BB5\u4E3A2.5\u5C0F\u65F6\uFF0C\u5206\u522B\u4FDD\u7559\uFF1B\u4E0D\u8DE8\u4EA4\u6613\u65E5\uFF0C\u81EA\u52A8\u5904\u7406\u590F\u4EE4\u65F6\u3002";
      const warnings = data.warnings.filter((w) => !/本次仅返回|仅有\d+根|备用源返回\d+根|东方财富连接失败|分钟K线保留源|免费分钟K线历史窗口有限/.test(w));
      warnings.push(rule, "\u805A\u5408K\u7EBF\u6807\u8BB0\u5468\u671F\u8D77\u70B9\uFF1B\u4EC5\u4F7F\u7528\u540C\u4E00\u6765\u6E90\u771F\u5B9E\u5B50K\u7EBF\uFF0C\u5168\u90E8\u5B50K\u6536\u76D8\u4E14\u8986\u76D6\u5B8C\u6574\u540E\u624D\u786E\u8BA4\uFF0C\u672A\u5B8C\u6210\u5C3E\u90E8\u4E0D\u53C2\u4E0E\u6536\u76D8\u4FE1\u53F7\u3002");
      if (market === "us") warnings.push("\u9047\u4EA4\u6613\u6240\u63D0\u524D\u6536\u5E02\uFF0C\u6309\u5F53\u65E5\u5B9E\u9645\u4EA4\u6613\u65F6\u6BB5\u805A\u5408\uFF1B\u7F3A\u5C11\u5B50K\u7EBF\u7684\u5386\u53F2\u533A\u95F4\u4F1A\u8DF3\u8FC7\u3002");
      if (result.discardedBuckets) warnings.push(`\u5DF2\u8DF3\u8FC7${result.discardedBuckets}\u4E2A\u8986\u76D6\u4E0D\u5B8C\u6574\u7684\u5386\u53F2\u533A\u95F4\u6216\u7F3A\u53E3\u533A\u95F4\u3002`);
      if (candles.length < 200) warnings.push(`4\u5C0F\u65F6\u6709\u6548K\u7EBF\u4EC5${candles.length}\u6839\uFF0C\u53D7\u6765\u6E90\u5206\u949F\u5386\u53F2\u7A97\u53E3\u9650\u5236\uFF0C\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
      return { ...data, interval: "4h", candles, source: `${data.source} \xB7 ${childPeriod}\u805A\u54084\u5C0F\u65F6`, delayNotice: `${data.delayNotice.split(" \xB7 ")[0]} \xB7 ${market === "cn" ? "Asia/Shanghai" : "America/New_York"} \xB7 \u805A\u5408K\u7EBF\u4E3A\u5468\u671F\u8D77\u70B9`, warnings, availableIntervals: AVAILABLE_INTERVALS[market] };
    } catch (error) {
      lastError = error;
      return void 0;
    }
  };
  const alternatives = await Promise.all(candidates.map(aggregate));
  const best = chooseEquityHistory(alternatives.filter((data) => !!data));
  if (best) return best;
  if (lastError instanceof MarketError) throw lastError;
  throw new MarketError("4\u5C0F\u65F6\u6240\u9700\u7684\u771F\u5B9E\u5B50K\u7EBF\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
}
function ensure(rows3, minimum = 10) {
  const data = sanitizeCandles(rows3);
  if (!data.length) throw new MarketError("\u672A\u627E\u5230\u6709\u6548OHLC\u884C\u60C5\uFF0C\u8BF7\u6838\u5BF9\u6807\u7684\u6216\u66F4\u6362\u5468\u671F\u3002", 404);
  if (data.length < minimum) throw new MarketError(`\u5386\u53F2K\u7EBF\u4E0D\u8DB3${minimum}\u6839\uFF0C\u6682\u4E0D\u80FD\u8FDB\u884C\u7ED3\u6784\u5206\u6790\u3002`, 422);
  return data;
}
async function cryptoCandles(symbol, interval, limit) {
  try {
    return await getCryptoCandles(symbol, interval, limit);
  } catch (error) {
    if (error instanceof CryptoDataError) throw new MarketError(error.message, error.status, error.upstreamStatus);
    throw error;
  }
}
async function usCandles(symbol, interval, limit) {
  const calendar3 = interval === "1M" || interval === "1w";
  const candidates = [
    ...calendar3 ? [() => usTencentCalendar(symbol, interval, limit)] : [],
    ...yahooUnavailableUntil > Date.now() ? [] : [async () => {
      try {
        return await yahooCandles(symbol, interval, limit);
      } catch (error) {
        if (error instanceof MarketError && [403, 429].includes(error.upstreamStatus || 0)) yahooUnavailableUntil = Date.now() + 5 * 6e4;
        throw error;
      }
    }],
    () => usEastmoneyCandles(symbol, interval, limit)
  ];
  return selectStockHistory(candidates);
}
async function selectStockHistory(candidates) {
  const results = await Promise.allSettled(candidates.map((candidate) => candidate()));
  const data = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const best = chooseEquityHistory(data);
  if (best) return best;
  const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  const error = errors.find((error2) => error2 instanceof MarketError && error2.status === 404) ?? errors[0];
  if (error instanceof MarketError) throw error;
  throw new MarketError("\u8BE5\u6807\u7684\u5728\u5F53\u524D\u5468\u671F\u6682\u65F6\u6CA1\u6709\u53EF\u7528\u5386\u53F2\u884C\u60C5\u3002");
}
async function yahooCandles(symbol, interval, limit, history) {
  const providerInterval = interval === "1h" ? "60m" : interval === "1w" ? "1wk" : interval === "1M" ? "1mo" : interval;
  const range = interval === "1m" ? "7d" : interval === "1d" ? "5y" : interval === "1h" ? "2y" : "60d";
  const window = history ? `period1=${history.start}&period2=${history.end}` : interval === "1w" || interval === "1M" ? `period1=${Date.UTC(1900, 0, 1) / 1e3}&period2=${Math.floor(Date.now() / 1e3) + 86400}` : `range=${range}`;
  const query = `interval=${providerInterval}&${window}&includePrePost=false&events=div%2Csplits`;
  let data, host = history?.host ?? "query1.finance.yahoo.com";
  try {
    const url = new URL(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`);
    data = history ? await loadYahooHistory(url, history, symbol) : await json2(url.toString());
  } catch (error) {
    if (history) throw error;
    if (error instanceof MarketError && error.status === 404) throw new MarketError("\u672A\u627E\u5230\u8BE5\u7F8E\u80A1\u6807\u7684\u3002", 404);
    if (error instanceof MarketError && [403, 429].includes(error.upstreamStatus || 0)) throw error;
    host = "query2.finance.yahoo.com";
    data = await json2(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`);
  }
  const result = data?.chart?.result?.[0];
  if (!result || data.chart?.error) throw new MarketError("\u672A\u627E\u5230\u8BE5\u7F8E\u80A1\u6807\u7684\u6216\u8BE5\u5468\u671F\u6682\u65E0\u6570\u636E\u3002", 404);
  const meta = result.meta || {};
  if (history && meta.symbol !== symbol) throw new MarketError("\u5386\u53F2\u884C\u60C5\u6807\u7684\u4E0E\u5F53\u524D\u56FE\u8868\u4E0D\u4E00\u81F4\u3002");
  if (meta.exchangeTimezoneName && meta.exchangeTimezoneName !== "America/New_York") throw new MarketError("\u8BE5\u4EE3\u7801\u4E0D\u5C5E\u4E8E\u7F8E\u80A1\u5E02\u573A\uFF0C\u8BF7\u91CD\u65B0\u9009\u62E9\u3002", 422);
  validateYahooGranularity(interval, meta.dataGranularity);
  const q = result.indicators?.quote?.[0];
  if (!q || !Array.isArray(result.timestamp) || ![q.open, q.high, q.low, q.close, q.volume].every(Array.isArray)) throw new MarketError("\u884C\u60C5\u6E90\u7F3A\u5C11\u5B8C\u6574K\u7EBF\u3002");
  const now = Date.now() / 1e3;
  const adjust = result.indicators?.adjclose?.[0]?.adjclose;
  const useAdjusted = isCalendarBar(interval) && Array.isArray(adjust);
  const rows3 = result.timestamp.map((time, i) => {
    const ratio = useAdjusted && Number(q.close[i]) > 0 && Number(adjust?.[i]) > 0 ? Number(adjust?.[i]) / Number(q.close[i]) : 1;
    return { time, open: q.open[i] == null ? NaN : Number(q.open[i]) * ratio, high: q.high[i] == null ? NaN : Number(q.high[i]) * ratio, low: q.low[i] == null ? NaN : Number(q.low[i]) * ratio, close: q.close[i] == null ? NaN : Number(q.close[i]) * ratio, volume: q.volume[i] == null ? 0 : Number(q.volume[i]), closed: stockBarClosed(time, interval, "us", now, meta.currentTradingPeriod?.regular?.end) };
  });
  const regularRows = isCalendarBar(interval) ? rows3 : rows3.filter((c) => {
    if (!Number.isFinite(c.time) || c.time % 60 !== 0) return false;
    const { date, minute } = equityExchangeClock("us", c.time);
    return equitySessionOn("us", date).segments.some((s) => minute >= s.start && minute < s.end && (minute - s.start) % MINUTES[interval] === 0);
  });
  const prepared = interval === "1M" ? normalizeYahooMonthlyCandles(rows3, meta.dataGranularity) : interval === "1w" ? normalizeYahooWeeklyCandles(rows3, meta.dataGranularity) : regularRows;
  const candles = ensure(prepared, 1).slice(-limit);
  const warnings = ["\u7F8E\u80A1\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5\u6570\u636E\uFF0C\u4E0D\u542B\u76D8\u524D\u76D8\u540E\uFF1B\u516C\u5F00\u7F51\u9875\u63A5\u53E3\u53EF\u80FD\u9650\u6D41\u6216\u5EF6\u8FDF\u3002", "\u7F8E\u80A1K\u7EBF\u5728\u8BE5\u5468\u671F\u7ED3\u675F15\u5206\u949F\u540E\u786E\u8BA4\uFF0C\u8986\u76D6\u8303\u56F4\u5185\u4F7F\u7528\u4EA4\u6613\u65E5\u5386\u7684\u5B9E\u9645\u6536\u5E02\u65F6\u95F4\u3002"];
  if (interval === "1m") warnings.push("1\u5206\u949FK\u7EBF\u7531\u771F\u5B9E\u5206\u949FOHLC\u6784\u6210\uFF1BYahoo\u6700\u591A\u8BF7\u6C42\u6700\u8FD17\u5929\uFF0C\u9875\u9762\u4ECD\u53D7\u8FD4\u56DE\u6570\u91CF\u9650\u5236\u3002");
  if (interval === "1M") warnings.push("\u6708\u7EBF\u6309\u7EBD\u7EA6\u81EA\u7136\u6708\u805A\u5408\uFF1B\u5F53\u524D\u6708\u5728\u8FDB\u5165\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002");
  if (interval === "1M" && rows3.length !== prepared.length) warnings.push("\u5DF2\u6392\u9664\u884C\u60C5\u6E90\u8FFD\u52A0\u7684\u65E5\u5185\u62A5\u4EF7\u6216\u91CD\u590D\u6708\u4EFD\uFF0C\u6708\u7EBF\u4EC5\u4F7F\u7528\u5DF2\u6838\u9A8C\u7C92\u5EA6\u7684\u6708\u9996OHLC\u6761\u76EE\u3002");
  if (interval === "1w" && rows3.length !== prepared.length) warnings.push("\u5DF2\u6392\u9664\u884C\u60C5\u6E90\u8FFD\u52A0\u7684\u5F53\u65E5\u62A5\u4EF7\u6216\u91CD\u590D\u5468\uFF0C\u5468\u7EBF\u4EC5\u4F7F\u7528\u5DF2\u6838\u9A8C\u5468\u7C92\u5EA6\u7684OHLC\u6761\u76EE\u3002");
  if (candles.length < 200) warnings.push(`\u8BE5\u5468\u671F\u4EC5\u6709${candles.length}\u6839\u6709\u6548K\u7EBF\uFF0C\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: instrument3("us", symbol, meta.longName || meta.shortName || symbol, meta.fullExchangeName || meta.exchangeName || "US", meta.currency || "USD"), interval, candles, source: `Yahoo Finance \u7F51\u9875\u884C\u60C5 \xB7 ${host}`, asOf: new Date(now * 1e3).toISOString(), delayNotice: "\u53EF\u80FD\u5EF6\u8FDF\uFF0C\u975E\u4EA4\u6613\u6240\u76F4\u8FDE \xB7 America/New_York\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5 \xB7 K\u7EBF\u4E3A\u5468\u671F\u8D77\u70B9", adjustment: useAdjusted ? "\u6309\u8C03\u6574\u540E\u6536\u76D8\u4EF7\u7B49\u6BD4\u4F8B\u8C03\u6574OHLC\uFF08\u5206\u7EA2\u3001\u62C6\u80A1\uFF09\uFF0C\u6210\u4EA4\u91CF\u672A\u8C03\u6574" : "\u6765\u6E90\u539F\u59CBOHLC\uFF1B\u62C6\u80A1\u6216\u5176\u4ED6\u516C\u53F8\u884C\u52A8\u53EF\u80FD\u5F71\u54CD\u5386\u53F2\u6BD4\u8F83", warnings, availableIntervals: AVAILABLE_INTERVALS.us };
}
function validateYahooGranularity(interval, granularity) {
  const allowed = { "1m": ["1m"], "5m": ["5m"], "15m": ["15m"], "30m": ["30m"], "1h": ["60m", "1h"], "4h": ["4h"], "1d": ["1d"], "1w": ["1wk"], "1M": ["1mo"] };
  if (!granularity || !allowed[interval].includes(granularity)) throw new MarketError(`Yahoo\u5B9E\u9645\u5468\u671F${granularity || "\u672A\u77E5"}\u4E0E\u8BF7\u6C42\u7684${interval}\u4E0D\u4E00\u81F4\uFF0C\u5DF2\u62D2\u7EDD\u9519\u5468\u671F\u6570\u636E\u3002`);
}
function usWeekKey(time) {
  const date = localClock(time, "America/New_York").date;
  const d = /* @__PURE__ */ new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}
function normalizeYahooWeeklyCandles(rows3, granularity) {
  validateYahooGranularity("1w", granularity);
  const weeks = /* @__PURE__ */ new Map();
  for (const row of sanitizeCandles(rows3)) {
    const key = usWeekKey(row.time);
    if (!weeks.has(key)) weeks.set(key, row);
  }
  return [...weeks.values()];
}
function normalizeYahooMonthlyCandles(rows3, granularity) {
  if (granularity !== "1mo") throw new MarketError("Yahoo\u8FD4\u56DE\u5468\u671F\u4E0E\u6708\u7EBF\u4E0D\u4E00\u81F4\uFF0C\u672A\u5C06\u5B63\u5EA6\u6570\u636E\u4F5C\u4E3A\u6708\u7EBF\u4F7F\u7528\u3002");
  const months2 = /* @__PURE__ */ new Map();
  for (const row of sanitizeCandles(rows3)) {
    const date = localClock(row.time, "America/New_York").date;
    if (!date.endsWith("-01")) continue;
    const key = date.slice(0, 7);
    if (!months2.has(key)) months2.set(key, row);
  }
  return [...months2.values()];
}
async function usTencentCalendar(symbol, interval, limit, endDate = "") {
  const period = interval === "1w" ? "week" : "month", label = interval === "1w" ? "\u5468" : "\u6708";
  const metadata = (await usHints(symbol)).find((x) => x.symbol === symbol);
  if (!metadata) throw new MarketError(`\u817E\u8BAF${label}\u7EBF\u6E90\u672A\u6536\u5F55\u8BE5\u7F8E\u80A1\u4EE3\u7801\u3002`, 404);
  const [market, code] = metadata.secid.split(".");
  const suffix = { "105": "OQ", "106": "N", "107": "AM" };
  if (!suffix[market]) throw new MarketError(`\u817E\u8BAF${label}\u7EBF\u6E90\u4E0D\u652F\u6301\u8BE5\u4EA4\u6613\u6240\u3002`);
  const ticker = `us${code.replace(/_/g, ".")}.${suffix[market]}`;
  const payload = await json2(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${ticker},${period},,${endDate},${limit},`);
  const rows3 = payload.data?.[ticker]?.[period];
  if (payload.code !== 0 || !Array.isArray(rows3)) throw new MarketError(`\u817E\u8BAF${label}\u7EBF\u6E90\u672A\u8FD4\u56DE\u5B8C\u6574${label}OHLC\u3002`);
  const now = Date.now() / 1e3;
  const candles = endDate && !rows3.length ? [] : ensure(rows3.map((r) => {
    const time = usDateStamp(String(r[0]));
    return { time, open: Number(r[1]), close: Number(r[2]), high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]), closed: stockBarClosed(time, interval, "us", now) };
  }), 1).slice(-limit);
  const keys = candles.map((c) => interval === "1w" ? usWeekKey(c.time) : localClock(c.time, "America/New_York").date.slice(0, 7));
  if (new Set(keys).size !== keys.length) throw new MarketError(`\u817E\u8BAF${label}\u7EBF\u6E90\u8FD4\u56DE\u91CD\u590D\u5468\u671F\uFF0C\u672A\u7528\u4E8E\u7ED3\u6784\u5206\u6790\u3002`);
  const warnings = [`\u7F8E\u80A1${label}\u7EBF\u4F7F\u7528\u817E\u8BAF\u539F\u751F${label}OHLC\uFF1B\u4E0D\u590D\u6743\u5386\u53F2\u7684\u62C6\u80A1\u548C\u5206\u7EA2\u53EF\u80FD\u5F71\u54CD\u7ED3\u6784\uFF0C\u8BF7\u4E0E\u5176\u4ED6\u5468\u671F\u7684\u590D\u6743\u53E3\u5F84\u5BF9\u7167\u3002`, interval === "1M" ? "\u6708\u4EFD\u6309America/New_York\u4EA4\u6613\u65E5\u671F\uFF0C\u5F53\u524D\u6708\u8FDB\u5165\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002" : "\u5468\u7EBF\u6309\u7EBD\u7EA6\u4EA4\u6613\u65E5\u671F\uFF0C\u5728\u8BE5\u5468\u6700\u540E\u4E00\u4E2A\u4EA4\u6613\u65E5\u6536\u5E0215\u5206\u949F\u540E\u786E\u8BA4\u3002", `\u516C\u5F00\u7F51\u9875\u884C\u60C5\u53EF\u80FD\u5EF6\u8FDF\uFF0C${label}\u7EBF\u65F6\u95F4\u6807\u8BB0\u4E3A\u6E90\u6700\u540E\u4EA4\u6613\u65E5\u3002`];
  if (candles.length < 200) warnings.push(`${label}\u7EBF\u6E90\u672C\u6B21\u8FD4\u56DE${candles.length}\u6839\uFF0C\u5386\u53F2\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: instrument3("us", symbol, metadata.name, metadata.exchange, "USD"), interval, candles, source: `\u817E\u8BAF\u8BC1\u5238 \u539F\u751F\u7F8E\u80A1${label}K \xB7 ifzq.gtimg.cn`, asOf: new Date(now * 1e3).toISOString(), delayNotice: `\u516C\u5F00${label}OHLC\u884C\u60C5\u53EF\u80FD\u5EF6\u8FDF \xB7 America/New_York \xB7 \u5468\u671F\u5185\u6700\u540E\u4EA4\u6613\u65E5\u65F6\u95F4\u6807\u8BB0`, adjustment: `\u4E0D\u590D\u6743\uFF08${label}\u5EA6\u539F\u59CBOHLC\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1`, warnings, availableIntervals: AVAILABLE_INTERVALS.us };
}
async function usEastmoneyCandles(symbol, interval, limit, endDate) {
  const metadata = (await usHints(symbol)).find((x) => x.symbol === symbol);
  if (!metadata) throw new MarketError("Yahoo\u884C\u60C5\u4E0D\u53EF\u7528\uFF0C\u5907\u7528\u6E90\u672A\u6536\u5F55\u8BE5\u7F8E\u80A1\u4EE3\u7801\uFF1B\u8BF7\u6838\u5BF9\u4EE3\u7801\u6216\u7A0D\u540E\u91CD\u8BD5\u3002", 404);
  const klt = eastmoneyPeriod(interval);
  const params = new URLSearchParams({ secid: metadata.secid, klt, fqt: "0", lmt: String(limit + 1), end: endDate?.replaceAll("-", "") ?? "20500101", fields1: "f1,f2,f3,f4,f5,f6", fields2: "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61" });
  const payload = await json2(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`);
  const result = payload?.data;
  if (!result || !Array.isArray(result.klines) || `${result.market}.${result.code}` !== metadata.secid) throw new MarketError("\u5907\u7528\u884C\u60C5\u6E90\u672A\u8FD4\u56DE\u8BE5\u7F8E\u80A1\u6807\u7684\u7684\u6709\u6548\u6570\u636E\u3002", 404);
  const now = Date.now() / 1e3, intraday = !isCalendarBar(interval);
  const rows3 = result.klines.filter((raw) => typeof raw === "string").map((raw) => {
    const r = raw.split(",");
    const time = intraday ? Date.parse(r[0].replace(" ", "T") + ":00+08:00") / 1e3 : usDateStamp(r[0]);
    return { time, open: Number(r[1]), close: Number(r[2]), high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]), closed: intraday ? now >= time + 900 : stockBarClosed(time, interval, "us", now) };
  }).filter((c) => {
    if (!Number.isFinite(c.time)) return false;
    if (!intraday) return true;
    const { date, minute } = equityExchangeClock("us", c.time);
    return equitySessionOn("us", date).segments.some((s) => minute > s.start && minute <= s.end);
  });
  const candles = endDate && !result.klines.length ? [] : ensure(intraday && interval !== "1m" ? rows3.slice(1) : rows3, 1).slice(-limit);
  const warnings = ["\u5DF2\u4F7F\u7528\u4E1C\u65B9\u8D22\u5BCC\u7F8E\u80A1\u516C\u5F00\u884C\u60C5\u6E90\uFF1B\u516C\u5F00\u7F51\u9875\u63A5\u53E3\u53EF\u80FD\u9650\u6D41\u6216\u5EF6\u8FDF\u3002", "\u5907\u7528\u6E90\u91C7\u7528\u4E0D\u590D\u6743\u4EF7\u683C\uFF0C\u9664\u6743\u9664\u606F\u548C\u62C6\u80A1\u53EF\u80FD\u5F71\u54CD\u7ED3\u6784\uFF1B\u4E0D\u540C\u6765\u6E90\u7ED3\u679C\u53EF\u80FD\u4E0D\u540C\u3002", "\u4EC5\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5\uFF1B\u6700\u8FD1K\u7EBF\u5EF6\u540E15\u5206\u949F\u786E\u8BA4\u3002"];
  if (intraday) warnings.push("\u5206\u949FK\u7EBF\u4FDD\u7559\u6E90\u65F6\u95F4\u6807\u8BB0\uFF08\u5468\u671F\u7ED3\u675F\uFF09\uFF0C\u5DF2\u8F6C\u6362\u4E3AUTC\uFF1B\u7EBD\u7EA6\u65F6\u533A\u7B5B\u9009\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5\uFF0C\u514D\u8D39\u5386\u53F2\u7A97\u53E3\u6709\u9650\u3002");
  if (interval === "1m") warnings.push("\u5907\u7528\u6E901\u5206\u949F\u771F\u5B9EOHLC\u4EC5\u8986\u76D6\u6700\u8FD1\u4E00\u4E2A\u4EA4\u6613\u65E5\uFF1B\u4E0D\u4F1A\u628A\u53EA\u6709\u6536\u76D8\u4EF7\u7684\u5206\u65F6\u6570\u636E\u4F2A\u9020\u6210K\u7EBF\u3002");
  if (interval === "1M") warnings.push("\u6708\u7EBF\u6309\u7EBD\u7EA6\u81EA\u7136\u6708\u805A\u5408\uFF1B\u5F53\u524D\u6708\u5728\u8FDB\u5165\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002");
  if (candles.length < 200) warnings.push(`\u884C\u60C5\u6E90\u672C\u6B21\u4EC5\u8FD4\u56DE${candles.length}\u6839K\u7EBF\uFF0C\u5386\u53F2\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: instrument3("us", symbol, result.name || metadata.name, metadata.exchange, "USD"), interval, candles, source: "\u4E1C\u65B9\u8D22\u5BCC \u7F8E\u80A1\u7F51\u9875\u884C\u60C5\uFF08\u5907\u7528\uFF09 \xB7 push2his.eastmoney.com", asOf: new Date(now * 1e3).toISOString(), delayNotice: "\u5EF6\u8FDF\u884C\u60C5\uFF0C\u975E\u4EA4\u6613\u6240\u76F4\u8FDE \xB7 America/New_York\u6B63\u5E38\u4EA4\u6613\u65F6\u6BB5 \xB7 \u5206\u949FK\u7EBF\u4E3A\u5468\u671F\u7ED3\u675F", adjustment: "\u4E0D\u590D\u6743\uFF08\u539F\u59CB\u4EF7\u683C\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1", warnings, availableIntervals: AVAILABLE_INTERVALS.us };
}
async function cnCandles(symbol, interval, limit) {
  const fallbacks = isCalendarBar(interval) && !symbol.endsWith(".BJ") ? [cnTencentCandles, cnSinaCandles] : [cnSinaCandles, cnTencentCandles];
  return selectStockHistory([
    ...cnEastmoneyUnavailableUntil > Date.now() ? [] : [async () => {
      try {
        return await cnEastmoneyCandles(symbol, interval, limit);
      } catch (error) {
        if (error instanceof MarketError && [403, 429].includes(error.upstreamStatus || 0)) cnEastmoneyUnavailableUntil = Date.now() + 5 * 6e4;
        throw error;
      }
    }],
    ...fallbacks.map((fallback) => () => fallback(symbol, interval, limit))
  ]);
}
async function cnEastmoneyCandles(symbol, interval, limit, endDate) {
  const [code, exchange] = symbol.split(".");
  const secid = `${exchange === "SH" ? "1" : "0"}.${code}`;
  const klt = eastmoneyPeriod(interval);
  const params = new URLSearchParams({ secid, klt, fqt: "0", lmt: String(limit), end: endDate?.replaceAll("-", "") ?? "20500101", fields1: "f1,f2,f3,f4,f5,f6", fields2: "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61" });
  const payload = await json2(`https://push2his.eastmoney.com/api/qt/stock/kline/get?${params}`);
  const result = payload?.data;
  if (!result || !Array.isArray(result.klines) || result.code !== code || Number(result.market) !== (exchange === "SH" ? 1 : 0)) throw new MarketError("\u672A\u627E\u5230\u8BE5A\u80A1\u6807\u7684\u6216\u8BE5\u5468\u671F\u6682\u65E0\u884C\u60C5\u3002", 404);
  const now = Date.now() / 1e3;
  const rows3 = result.klines.filter((raw) => typeof raw === "string").map((raw) => {
    const r = raw.split(",");
    const stamp = r[0].includes(" ") ? r[0].replace(" ", "T") + ":00+08:00" : r[0] + "T09:30:00+08:00";
    const time = Date.parse(stamp) / 1e3;
    return { time, open: Number(r[1]), close: Number(r[2]), high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]) * 100, closed: stockBarClosed(time, interval, "cn", now) };
  });
  const candles = endDate && !result.klines.length ? [] : ensure(rows3, 1).slice(-limit);
  const warnings = ["A\u80A1\u5C55\u793A\u770B\u591A/\u770B\u7A7A\u503E\u5411\uFF1B\u770B\u7A7A\u4FE1\u53F7\u4E0D\u4EE3\u8868\u8BE5\u6807\u7684\u53EF\u4EE5\u76F4\u63A5\u5356\u7A7A\u3002", "\u4E0D\u590D\u6743\u5386\u53F2\u5305\u542B\u9664\u6743\u9664\u606F\u8DF3\u7A7A\uFF0C\u53EF\u80FD\u5F71\u54CD\u5206\u578B\u548C\u80CC\u9A70\u6BD4\u8F83\u3002"];
  if (!isCalendarBar(interval)) warnings.push("\u514D\u8D39\u5206\u949FK\u7EBF\u5386\u53F2\u7A97\u53E3\u6709\u9650\uFF1B\u65F6\u95F4\u6807\u8BB0\u4E3A\u5468\u671F\u7ED3\u675F\uFF0C\u6210\u4EA4\u91CF\u5DF2\u7531\u624B\u6362\u7B97\u4E3A\u80A1\u3002");
  if (interval === "1m") warnings.push("1\u5206\u949F\u771F\u5B9EOHLC\u4EC5\u8986\u76D6\u6700\u8FD1\u4E00\u4E2A\u4EA4\u6613\u65E5\uFF1B\u521A\u5F00\u76D8\u65F6\u7ED3\u6784\u6837\u672C\u8F83\u5C11\u3002");
  if (interval === "1M") warnings.push("\u6708\u7EBF\u6309\u4E0A\u6D77\u81EA\u7136\u6708\u805A\u5408\uFF1B\u5F53\u524D\u6708\u5728\u8FDB\u5165\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002");
  if (candles.length < 200) warnings.push(`\u884C\u60C5\u6E90\u672C\u6B21\u4EC5\u8FD4\u56DE${candles.length}\u6839K\u7EBF\uFF0C\u5386\u53F2\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: instrument3("cn", symbol, result.name || code, exchange === "SH" ? "\u4E0A\u4EA4\u6240" : exchange === "BJ" ? "\u5317\u4EA4\u6240" : "\u6DF1\u4EA4\u6240", "CNY"), interval, candles, source: "\u4E1C\u65B9\u8D22\u5BCC \u7F51\u9875\u884C\u60C5 \xB7 push2his.eastmoney.com", asOf: new Date(now * 1e3).toISOString(), delayNotice: "\u53EF\u80FD\u5EF6\u8FDF\uFF0C\u975E\u4EA4\u6613\u6240\u76F4\u8FDE \xB7 Asia/Shanghai \xB7 \u4EC5\u4EA4\u6613\u65F6\u6BB5", adjustment: "\u4E0D\u590D\u6743\uFF08\u539F\u59CB\u4EF7\u683C\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1", warnings, availableIntervals: AVAILABLE_INTERVALS.cn };
}
function cnInstrument(symbol, name) {
  const [code, exchange] = symbol.split(".");
  return instrument3("cn", symbol, name || popular("cn", symbol)[0]?.name || code, exchange === "SH" ? "\u4E0A\u4EA4\u6240" : exchange === "BJ" ? "\u5317\u4EA4\u6240" : "\u6DF1\u4EA4\u6240", "CNY");
}
function cnPrefix(symbol) {
  const [code, exchange] = symbol.split(".");
  return `${exchange.toLowerCase()}${code}`;
}
async function cnTencentCandles(symbol, interval, limit, endDate = "") {
  const ticker = cnPrefix(symbol), calendar3 = isCalendarBar(interval);
  const period = interval === "1M" ? "month" : interval === "1w" ? "week" : interval === "1d" ? "day" : interval === "1h" ? "m60" : `m${MINUTES[interval]}`;
  const url = calendar3 ? `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${ticker},${period},,${endDate},${limit},` : `https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${ticker},${period},,${limit}`;
  const payload = await json2(url), data = payload.data?.[ticker];
  const rows3 = data?.[period];
  if (payload.code !== 0 || !data || !Array.isArray(rows3)) throw new MarketError("\u817E\u8BAF\u5907\u7528\u6E90\u6682\u65E0\u8BE5\u6807\u7684K\u7EBF\u3002");
  const now = Date.now() / 1e3;
  const parsed = rows3.map((r) => {
    const raw = String(r[0]);
    const stamp = calendar3 ? `${raw}T09:30:00+08:00` : /^\d{12}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(8, 10)}:${raw.slice(10, 12)}:00+08:00` : "";
    const time = Date.parse(stamp) / 1e3;
    return { time, open: Number(r[1]), close: Number(r[2]), high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]) * 100, closed: stockBarClosed(time, interval, "cn", now) };
  });
  const candles = endDate && !rows3.length ? [] : ensure(parsed, 1).slice(-limit);
  const warnings = ["\u5DF2\u4F7F\u7528\u72EC\u7ACB\u817E\u8BAFK\u7EBF\u6E90\uFF1B\u4E0D\u540C\u6765\u6E90\u7684\u5386\u53F2\u548C\u590D\u6743\u53E3\u5F84\u53EF\u80FD\u4E0D\u540C\u3002", "A\u80A1\u770B\u7A7A\u4E0D\u4EE3\u8868\u53EF\u4EE5\u76F4\u63A5\u5356\u7A7A\u3002"];
  if (!calendar3) warnings.push("\u817E\u8BAF\u5206\u949FK\u7EBF\u4FDD\u7559\u6E90\u5468\u671F\u7ED3\u675F\u65F6\u95F4\uFF1B\u5206\u949F\u5386\u53F2\u7684\u590D\u6743\u53E3\u5F84\u672A\u72EC\u7ACB\u6838\u9A8C\u3002");
  if (interval === "1M") warnings.push("\u5F53\u524D\u6708\u5728\u8FDB\u5165\u4E0A\u6D77\u65F6\u533A\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002");
  if (candles.length < 200) warnings.push(`\u5907\u7528\u6E90\u8FD4\u56DE${candles.length}\u6839K\u7EBF\uFF0C\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: cnInstrument(symbol, data.qt?.[ticker]?.[1]), interval, candles, source: "\u817E\u8BAF\u8BC1\u5238 K\u7EBF\uFF08\u72EC\u7ACB\u5907\u7528\uFF09 \xB7 ifzq.gtimg.cn", asOf: new Date(now * 1e3).toISOString(), delayNotice: "\u516C\u5F00\u7F51\u9875\u884C\u60C5\u53EF\u80FD\u5EF6\u8FDF \xB7 Asia/Shanghai \xB7 \u5206\u949FK\u7EBF\u6807\u8BB0\u5468\u671F\u7ED3\u675F", adjustment: calendar3 ? "\u4E0D\u590D\u6743\uFF08\u65E5/\u5468/\u6708\u539F\u59CB\u4EF7\u683C\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1" : "\u6765\u6E90\u5206\u949FOHLC\uFF08\u590D\u6743\u53E3\u5F84\u672A\u72EC\u7ACB\u6838\u9A8C\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1", warnings, availableIntervals: AVAILABLE_INTERVALS.cn };
}
function aggregateChinaCalendar(daily, interval, now = Date.now() / 1e3) {
  const groups = /* @__PURE__ */ new Map();
  for (const c of sanitizeCandles(daily)) {
    const date = localClock(c.time, "Asia/Shanghai").date;
    let key = date.slice(0, 7);
    if (interval === "1w") {
      const d = /* @__PURE__ */ new Date(`${date}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
      key = d.toISOString().slice(0, 10);
    }
    const prior = groups.get(key);
    if (prior) {
      prior.high = Math.max(prior.high, c.high);
      prior.low = Math.min(prior.low, c.low);
      prior.close = c.close;
      prior.volume += c.volume;
    } else groups.set(key, { ...c });
  }
  return [...groups.values()].slice(1).map((c) => ({ ...c, closed: stockBarClosed(c.time, interval, "cn", now) }));
}
async function cnSinaCandles(symbol, interval, limit, archive = false) {
  const ticker = cnPrefix(symbol), calendar3 = isCalendarBar(interval);
  const scale = calendar3 ? 240 : MINUTES[interval];
  const count = archive ? 1970 : interval === "1M" || interval === "1w" ? 1023 : Math.min(1023, limit);
  const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_data=/CN_MarketDataService.getKLineData?symbol=${ticker}&scale=${scale}&ma=no&datalen=${count}`;
  const text = await upstream(url), body = text.match(/\b_data\s*=\s*\(([\s\S]*)\);?\s*$/)?.[1];
  if (!body) throw new MarketError("\u65B0\u6D6A\u5907\u7528\u6E90\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38\u3002");
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new MarketError("\u65B0\u6D6A\u5907\u7528\u6E90\u8FD4\u56DE\u683C\u5F0F\u5F02\u5E38\u3002");
  }
  if (!Array.isArray(raw)) throw new MarketError("\u65B0\u6D6A\u5907\u7528\u6E90\u6682\u65E0\u8BE5\u6807\u7684\u6570\u636E\u3002");
  const now = Date.now() / 1e3;
  const rows3 = raw.filter((r) => r && typeof r.day === "string").map((r) => {
    const stamp = r.day.includes(" ") ? `${r.day.replace(" ", "T")}+08:00` : `${r.day}T09:30:00+08:00`;
    const time = Date.parse(stamp) / 1e3;
    return { time, open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: Number(r.volume), closed: stockBarClosed(time, calendar3 ? "1d" : interval, "cn", now) };
  });
  const aggregated = interval === "1M" || interval === "1w";
  const complete = ensure(aggregated ? aggregateChinaCalendar(rows3, interval, now) : rows3, 1);
  const candles = archive ? complete : complete.slice(-limit);
  const warnings = ["\u5DF2\u4F7F\u7528\u72EC\u7ACB\u65B0\u6D6AOHLC\u884C\u60C5\u6E90\uFF1B\u5386\u53F2\u957F\u5EA6\u53D6\u51B3\u4E8E\u6765\u6E90\u4FDD\u7559\u7A97\u53E3\u3002", "A\u80A1\u770B\u7A7A\u4E0D\u4EE3\u8868\u53EF\u4EE5\u76F4\u63A5\u5356\u7A7A\u3002"];
  if (aggregated) warnings.push("\u6309\u65B0\u6D6A\u771F\u5B9E\u65E5OHLC\u805A\u5408\uFF0C\u5DF2\u4E22\u5F03\u8D77\u59CB\u4E0D\u5B8C\u6574\u5468\u671F\uFF1B\u65E5\u7EBF\u5165\u5E93\u53EF\u80FD\u6EDE\u540E\uFF0C\u6700\u65B0\u4EA4\u6613\u65E5\u53EF\u80FD\u5C1A\u672A\u5305\u542B\u3002");
  if (calendar3) warnings.push("\u65B0\u6D6A\u65E5\u7EBF\u53EF\u80FD\u53EA\u66F4\u65B0\u5230\u4E0A\u4E00\u4E2A\u5DF2\u5B8C\u6210\u4EA4\u6613\u65E5\uFF0C\u8BF7\u6838\u5BF9\u56FE\u8868\u672B\u7AEF\u65F6\u95F4\u3002");
  if (interval === "1M") warnings.push("\u5F53\u524D\u6708\u5728\u8FDB\u5165\u4E0A\u6D77\u65F6\u533A\u4E0B\u6708\u540E\u624D\u6807\u8BB0\u5DF2\u6536\u76D8\u3002");
  if (candles.length < 200) warnings.push(`\u5907\u7528\u6E90\u8FD4\u56DE${candles.length}\u6839K\u7EBF\uFF0C\u7EDF\u8BA1\u6837\u672C\u53EF\u80FD\u4E0D\u8DB3\u3002`);
  return { instrument: cnInstrument(symbol), interval, candles, source: "\u65B0\u6D6A\u8D22\u7ECF OHLC\uFF08\u72EC\u7ACB\u5907\u7528\uFF09 \xB7 quotes.sina.cn", asOf: new Date(now * 1e3).toISOString(), delayNotice: "\u516C\u5F00\u7F51\u9875\u884C\u60C5\u53EF\u80FD\u5EF6\u8FDF \xB7 Asia/Shanghai \xB7 \u5206\u949FK\u7EBF\u6807\u8BB0\u5468\u671F\u7ED3\u675F", adjustment: "\u6765\u6E90\u539F\u59CBOHLC\uFF08\u672A\u8BF7\u6C42\u590D\u6743\uFF09\uFF1B\u6210\u4EA4\u91CF\u5355\u4F4D\uFF1A\u80A1", warnings, availableIntervals: AVAILABLE_INTERVALS.cn };
}
export {
  AVAILABLE_INTERVALS,
  MarketError,
  aggregateChinaCalendar,
  configureOkxPerpetualHistoryCache,
  createOkxOpenInterestCollector,
  getBattleTape,
  getCandles,
  getJournalMinutes,
  getOkxPerpetualTradeDiagnostics,
  getOlderHistory,
  getPerpetualMetrics,
  getSpotFlow,
  getWorkbenchLiveQuote,
  latestHistoryGap,
  localClock,
  normalizeSymbol,
  normalizeYahooMonthlyCandles,
  normalizeYahooWeeklyCandles,
  parseInterval,
  parseMarket,
  parseSearchMarket,
  prewarmOkxPerpetualTrades,
  resetMarketNetworkFailures,
  sanitizeCandles,
  scanBinanceUsdtPerpetuals,
  scanOkxUsdtPerpetuals,
  searchInstruments,
  stockBarClosed,
  stopOkxPerpetualTradeCollector,
  validateYahooGranularity
};
