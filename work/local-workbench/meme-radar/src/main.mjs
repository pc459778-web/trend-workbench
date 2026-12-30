#!/usr/bin/env node
import { config } from './config.mjs';
import http from 'node:http';
import { lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { configureLocalNetwork } from '../../network-bootstrap.mjs';
import { AveClient } from './ave.mjs';
import { createAveSettings } from './ave-settings.mjs';
import { RadarState } from './state.mjs';
import { Scanner } from './scanner.mjs';
import { DexBatchMarketOverlay, SecondaryValidator } from './secondary.mjs';
import { createServer } from './server.mjs';
import { RadarControls } from './local-store.mjs';
import { LiveDiscovery } from './live-discovery.mjs';
import { TokenCharts } from './token-charts.mjs';
import { GeckoOhlcv } from './gecko-ohlcv.mjs';
import { createAveListingGate } from './ave-collection.mjs';
import { runtimeAccess } from './runtime-access.mjs';

// The community edition starts without a membership or an activation file.
runtimeAccess.assertAllowed();
await configureLocalNetwork();

for (const directory of [dirname(config.stateDir), config.stateDir]) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw new Error('Invalid public radar data directory');
}
const state = new RadarState(config.stateDir);
let scanner;
const listingGate = createAveListingGate();
// Production discovery deliberately performs one hot-list read per turn. The
// current AVE head response already carries the card fields; pagination and
// automatic per-token completion must not amplify a shared-key rate limit.
const sharedRequestIntervalMs = 5 * 60_000;
const market = new AveClient({ directory: config.stateDir, apiKeyProvider: () => ave.getKey(), enrichLimit: 0,
  // Discovery retains its five-minute schedule. Explicit chart reads share
  // the existing conservative one-minute free transport floor, never L1 TPS.
  maxTrendingPages: 1, rotateTrendingPages: true, minimumGapMs: 60_000 });
const ave = createAveSettings({ directory: config.stateDir,
  verifyData: (key, options) => market.verifyApiKey(key, options),
  onChange: () => { market.resetCredentials(); listingGate.reset(); scanner?.requestCycle(); }
});
// Never reuse a previous provider's pass or an unlabelled baseline as current AVE evidence.
if (state.value.scanProvider !== 'AVE') {
  for (const scope of [state.value, ...Object.values(state.value.chainStates || {})]) {
    for (const row of scope.outcomes || []) row.baselineProvider ||= 'LEGACY_UNKNOWN';
    for (const row of scope.candidates || []) {
      row.marketProvider ||= 'LEGACY_UNKNOWN';
      if (row.status === 'X_REVIEW') {
        row.status = 'WAIT_RECHECK'; row.staleAt = 0;
        row.deep = { ...row.deep, chainPass: false };
        row.decisionReason = '已切换 AVE，等待新来源核验';
      }
    }
    scope.sourceHealth = {}; scope.retryAt = 0;
  }
  state.value.scanProvider = 'AVE'; state.save();
}
const controls = new RadarControls(config.stateDir, config.supportedChains, state.value.activeChain || config.chain, { singleChain: true });
const secondary = new SecondaryValidator();
scanner = new Scanner({ provider: market, secondary, state, controls, listingGate, sharedRequestIntervalMs });
const liveDiscovery = new LiveDiscovery({ provider: market, cacheOnly: true, marketOverlay: new DexBatchMarketOverlay(), listingGate });
const version = '2.1.9';

const settings = { ...config, version };
const server = createServer({
  listingGate,
  getCredentialEpoch: () => market.keyEpoch,
  tokenCharts: new TokenCharts({ market, fallback: new GeckoOhlcv(), chains: config.supportedChains }),
  ave,
  state,
  controls,
  liveDiscovery,
  enqueueReview: (chain, row) => scanner.enqueueReview(chain, row),
  settings,
  supportedChains: config.supportedChains,
  switchChain: chain => scanner.switchChain(chain),
  refreshScan: chain => scanner.refreshSelectedChain(chain),
  getAveConnection: () => ave.snapshot(),
  getSchedulerStatus: chain => scanner.scheduleSnapshot(chain),
  getMarketStatus: () => market.snapshot()
});
server.requestTimeout = 10_000;
server.headersTimeout = 12_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 100;

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(config.port, '127.0.0.1', resolve);
});
settings.port = server.address().port;
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true; clearInterval(parentHeartbeat); scanner.stop(); liveDiscovery.stop();
  market.resetCredentials({ disabled: true });
  // A stalled active HTTP response must not hold the process/launcher lock
  // indefinitely. Give normal responses time to finish before forced closure.
  const deadline = setTimeout(() => {
    server.closeAllConnections();
    process.exit(0);
  }, 3000);
  deadline.unref();
  server.close(() => { clearTimeout(deadline); process.exit(0); });
  server.closeIdleConnections();
  server.closeAllConnections();
}
// The workspace window owns the scanner. Minimized windows keep their lease;
// a brief gap during a refresh must not interrupt the scan.
let lastWindow = Date.now();
let checking = false;
function checkWorkbench() {
  if (closing || checking) return;
  checking = true;
  let settled = false;
  function finish(open) {
    if (settled) return;
    settled = true;
    checking = false;
    if (open) lastWindow = Date.now();
    else if (Date.now() - lastWindow >= 8000) shutdown();
  }
  const request = http.get(config.parentOrigin + '/health', { timeout: 2000, agent: false }, response => {
    let body = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { if (body.length < 16384) body += chunk; });
    response.on('end', () => {
      let valid = false;
      try {
        const health = JSON.parse(body);
        valid = response.statusCode === 200 && health.app === 'trend-workbench' && health.activeWindows > 0
          && (!process.send || health.pid === process.ppid);
      } catch {}
      finish(valid);
    });
    response.on('error', () => finish(false));
  });
  request.on('timeout', () => request.destroy());
  request.on('error', () => finish(false));
}
const parentHeartbeat = setInterval(checkWorkbench, 2000);
parentHeartbeat.unref();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, shutdown);
if (process.send) {
  process.once('disconnect', shutdown);
  if (!process.connected) shutdown();
  else process.send({ port: settings.port }, error => { if (error) shutdown(); });
} else console.log(`MEME_RADAR_READY ${settings.port}`);
if (!closing) await scanner.start();
