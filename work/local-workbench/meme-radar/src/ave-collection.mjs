import { normalizeTokenAddress } from './address.mjs';

// AVE Pro's public token-page warningStatus checks !token.logo_url &&
// !tokenInfo.is_audited. A negative risk_level displays a separate warning.
// This mirrors that admission policy, not an endorsement or security audit.
// Verified 2026-10-10 against the public token-page/store bundles and REST docs.
// https://pro.ave.ai/_nuxt/CSBS3IgU.js (warningStatus)
// https://pro.ave.ai/_nuxt/uQvj8eBZ.js (alertNotice rendering)
// https://ave-cloud.gitbook.io/data-api/rest/tokens (data.is_audited)
export function parseAveCollectionFacts(token, audited = token?.is_audited) {
  const value = token?.logo_url;
  let hasLogo = value == null || value === '' ? false : null;
  if (typeof value === 'string' && value.length <= 2000 && value.trim() === value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password) hasLogo = true;
    } catch { /* A malformed logo is not positive listing evidence. */ }
  }
  const rawRisk = token?.risk_level;
  const riskLevel = (typeof rawRisk === 'number' || typeof rawRisk === 'string' && /^-?\d+$/.test(rawRisk))
    && Number.isSafeInteger(Number(rawRisk)) && Math.abs(Number(rawRisk)) <= 100 ? Number(rawRisk) : null;
  return { isAudited: typeof audited === 'boolean' ? audited : null, hasLogo, riskLevel };
}

export function aveCollectionVerdict(facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) return 'UNKNOWN';
  if (typeof facts.riskLevel === 'number' && Number.isFinite(facts.riskLevel) && facts.riskLevel < 0) return 'RISK';
  if (facts.isAudited === true || facts.hasLogo === true) return 'LISTED';
  if (facts.isAudited === false && facts.hasLogo === false) return 'UNLISTED';
  return 'UNKNOWN';
}

// A receipt is first-party collection evidence only for its exact token,
// chain and credential generation. Neither cached approval booleans nor a
// fresh price can renew this independent collection clock.
function boundReceipt(row, { now, credentialEpoch, maxAgeMs }) {
  const facts = row?.aveCollection, chain = row?.chain;
  const address = normalizeTokenAddress(chain, row?.address);
  if (row?.marketProvider !== 'AVE' || row?.collectionNeedsRecheck === true
    || typeof chain !== 'string' || !chain || !address || !facts || typeof facts !== 'object' || Array.isArray(facts)
    || facts.source !== 'AVE' || !['trending', 'details'].includes(facts.endpoint)
    || facts.chain !== chain || normalizeTokenAddress(chain, facts.address) !== address
    || !Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(facts.capturedAt)
    || facts.capturedAt <= 0 || facts.capturedAt > now || now - facts.capturedAt > maxAgeMs
    || credentialEpoch !== undefined && (!Number.isSafeInteger(credentialEpoch) || credentialEpoch < 0
      || facts.credentialEpoch !== credentialEpoch)) return null;
  return facts;
}

export function boundAveCollectionVerdict(row, { now = Date.now(), credentialEpoch } = {}) {
  return aveCollectionVerdict(boundReceipt(row, { now, credentialEpoch, maxAgeMs: 60_000 }));
}

// A runtime-only permission cache decouples official collection metadata from
// one-minute market quotes and the community scanner's five-minute cadence.
// Only trusted adapter reads may observe positives; public projections merely
// consult this cache. Nothing is hydrated from persisted approvals on startup.
export function createAveListingGate({ now = Date.now } = {}) {
  const ttlMs = 15 * 60_000, entries = new Map();
  let epoch;
  const keyOf = row => {
    const address = normalizeTokenAddress(row?.chain, row?.address);
    return row?.marketProvider === 'AVE' && typeof row.chain === 'string' && row.chain && address
      ? row.chain + ':' + address : null;
  };
  function sync(credentialEpoch) {
    if (!Number.isSafeInteger(credentialEpoch) || credentialEpoch < 0) return false;
    if (epoch !== credentialEpoch) { entries.clear(); epoch = credentialEpoch; }
    return true;
  }
  function observe(rows, { now: at = now(), credentialEpoch, allowPositive = true } = {}) {
    if (!sync(credentialEpoch)) return;
    if (allowPositive) for (const [key, entry] of entries) if (entry.expiresAt <= at) entries.delete(key);
    const input = Array.isArray(rows) ? rows : [rows], negatives = new Set();
    // Consume all explicit adverse evidence before any positive in this batch.
    // A duplicate pool or an older cached pass cannot hide a current warning.
    for (const row of input) {
      const key = keyOf(row), facts = boundReceipt(row, { now: at, credentialEpoch, maxAgeMs: ttlMs });
      const verdict = aveCollectionVerdict(facts);
      if (!key || !['UNLISTED', 'RISK'].includes(verdict)) continue;
      negatives.add(key);
      const prior = entries.get(key);
      if (!prior || facts.capturedAt >= prior.capturedAt) entries.set(key,
        { verdict, facts: structuredClone(facts), capturedAt: facts.capturedAt, expiresAt: facts.capturedAt + ttlMs });
    }
    if (!allowPositive) return;
    for (const row of input) {
      const key = keyOf(row), facts = boundReceipt(row, { now: at, credentialEpoch, maxAgeMs: 60_000 });
      if (!key || negatives.has(key) || aveCollectionVerdict(facts) !== 'LISTED') continue;
      const prior = entries.get(key);
      if (!prior || facts.capturedAt > prior.capturedAt) entries.set(key,
        { verdict: 'LISTED', facts: structuredClone(facts), capturedAt: facts.capturedAt, expiresAt: facts.capturedAt + ttlMs });
    }
  }
  function verdict(row, { now: at = now(), credentialEpoch } = {}) {
    if (!sync(credentialEpoch) || !Number.isSafeInteger(at) || at <= 0 || row?.collectionNeedsRecheck === true) return 'UNKNOWN';
    const key = keyOf(row);
    if (!key) return 'UNKNOWN';
    // Even a read-only projection may revoke a permission on a new warning;
    // it can never establish or renew a positive permission by reading a row.
    observe(row, { now: at, credentialEpoch, allowPositive: false });
    const entry = entries.get(key);
    return entry?.expiresAt > at ? entry.verdict : 'UNKNOWN';
  }
  return { observe, verdict,
    receipt(row, options) { return verdict(row, options) === 'LISTED' ? structuredClone(entries.get(keyOf(row)).facts) : null; },
    reset() { entries.clear(); epoch = undefined; }
  };
}

export function aveListingVerdict(row, { listingGate, ...options } = {}) {
  return listingGate ? listingGate.verdict(row, options) : boundAveCollectionVerdict(row, options);
}
