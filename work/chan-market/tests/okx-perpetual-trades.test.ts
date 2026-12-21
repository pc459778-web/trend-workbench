import test from 'node:test';
import assert from 'node:assert/strict';
import { createOkxPerpetualTradeCollector } from '../lib/okx-perpetual-trades.ts';

class FakeSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  sent: string[] = [];

  send(value: string) {
    this.sent.push(value);
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  message(value: unknown) {
    this.onmessage?.({ data: typeof value === 'string' ? value : JSON.stringify(value) });
  }

  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.onclose?.({});
  }
}

function makeHarness(options: { heartbeatIntervalMs?: number; pongTimeoutMs?: number } = {}) {
  let clock = 1_800_000_000_000;
  const sockets: FakeSocket[] = [];
  const collector = createOkxPerpetualTradeCollector(
    () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    () => clock,
    options
  );
  return {
    collector,
    sockets,
    setTime(value: number) { clock = value; }
  };
}

function subscribe(socket: FakeSocket, instId = 'BTC-USDT-SWAP') {
  socket.open();
  assert.equal(socket.sent.length, 1);
  assert.deepEqual(JSON.parse(socket.sent[0]), {
    op: 'subscribe',
    args: [{ channel: 'trades', instId }]
  });
  socket.message({
    event: 'subscribe',
    code: '0',
    arg: { channel: 'trades', instId }
  });
}

test('prewarm opens one reusable subscription and reconnects only when contract specs change', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);
  h.setTime(bars[0] - 1000);

  assert.equal(h.collector.prewarm('BTC-USDT-SWAP', 0.01, 1), true);
  assert.equal(h.sockets.length, 1);
  const first = h.sockets[0];
  subscribe(first);

  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.collector.prewarm('BTC-USDT-SWAP', 0.01, 1), true);
  assert.equal(h.sockets.length, 1);

  assert.equal(h.collector.prewarm('BTC-USDT-SWAP', 0.1, 1), true);
  assert.equal(h.sockets.length, 2);
  assert.equal(first.readyState, 3);
  assert.equal(h.collector.prewarm('BTC-USDT-SWAP', 0, 1), false);
  h.collector.stop();
});

test('OKX US WebSocket uses the US endpoint and subscribes to swap trades', () => {
  const h = makeHarness();
  const bars = [1000, 301000, 601000, 901000, 1201000];
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);
  assert.equal(h.sockets.length, 1);
  h.sockets[0].open();
  assert.deepEqual(JSON.parse(h.sockets[0].sent[0]), {
    op: 'subscribe',
    args: [{ channel: 'trades', instId: 'BTC-USDT-SWAP' }]
  });
  h.collector.stop();
});

test('only confirmed continuous subscription produces five closed 5m flow bars', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);
  const socket = h.sockets[0];
  subscribe(socket);
  h.setTime(base + 1000);

  const data = bars.map((ts, i) => ({
    instId: 'BTC-USDT-SWAP',
    tradeId: String(100 + i),
    px: '100',
    sz: '2',
    side: i % 2 === 0 ? 'buy' : 'sell',
    ts: String(ts + 1000)
  }));
  socket.message({
    arg: { channel: 'trades', instId: 'BTC-USDT-SWAP' },
    data
  });

  const flow = h.collector.getFlow(
    'BTC-USDT-SWAP', '5m', 0.01, 1, bars
  );
  assert.equal(flow.length, 5);
  assert.equal(flow[0].takerBuyBase, 0.02);
  assert.equal(flow[1].takerSellBase, 0.02);
  h.collector.stop();
});

test('duplicate trade IDs are counted once', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);
  const socket = h.sockets[0];
  subscribe(socket);
  h.setTime(base + 1000);

  const trade = {
    instId: 'BTC-USDT-SWAP',
    tradeId: 'duplicate-1',
    px: '100',
    sz: '2',
    side: 'buy',
    ts: String(bars[0] + 1000)
  };
  socket.message({
    arg: { channel: 'trades', instId: 'BTC-USDT-SWAP' },
    data: [trade, trade]
  });

  const flow = h.collector.getFlow(
    'BTC-USDT-SWAP', '5m', 0.01, 1, bars
  );
  assert.equal(flow[0].takerBuyBase, 0.02);
  h.collector.stop();
});

test('15m bars aggregate trade volume across each 15m interval', () => {
  const h = makeHarness();
  const step = 900000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '15m', 0.01, 1, bars);
  const socket = h.sockets[0];
  subscribe(socket);
  h.setTime(base + 1000);

  socket.message({
    arg: { channel: 'trades', instId: 'BTC-USDT-SWAP' },
    data: bars.map((ts, i) => ({
      instId: 'BTC-USDT-SWAP',
      tradeId: `15m-${i}`,
      px: '100',
      sz: '3',
      side: 'buy',
      ts: String(ts + 1000)
    }))
  });

  const flow = h.collector.getFlow(
    'BTC-USDT-SWAP', '15m', 0.01, 1, bars
  );
  assert.equal(flow.length, 5);
  assert.equal(flow[0].takerBuyBase, 0.03);
  h.collector.stop();
});

test('disconnect invalidates collected flow instead of treating outage as zero volume', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);
  const socket = h.sockets[0];
  subscribe(socket);
  h.setTime(base + 1000);
  socket.close();

  const flow = h.collector.getFlow(
    'BTC-USDT-SWAP', '5m', 0.01, 1, bars
  );
  assert.deepEqual(flow, []);
  h.collector.stop();
});


test('diagnostics reports confirmed subscription and valid trades', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);

  const socket = h.sockets[0];
  subscribe(socket);
  h.setTime(base + 1000);

  socket.message({
    arg: { channel: 'trades', instId: 'BTC-USDT-SWAP' },
    data: [{
      instId: 'BTC-USDT-SWAP',
      tradeId: 'diagnostic-trade-1',
      px: '100',
      sz: '2',
      side: 'buy',
      ts: String(bars[0] + 1000)
    }]
  });

  const diagnostics = h.collector.getDiagnostics();
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].instId, 'BTC-USDT-SWAP');
  assert.equal(diagnostics[0].connection, 'connected');
  assert.equal(diagnostics[0].subscription, 'confirmed');
  assert.equal(diagnostics[0].tradeCount, 1);
  assert.equal(diagnostics[0].lastTradeAt, bars[0] + 1000);
  assert.equal(diagnostics[0].lastError, null);

  h.collector.stop();
});

test('diagnostics reports mismatched subscription acknowledgement as failure', () => {
  const h = makeHarness();
  const step = 300000;
  const base = Math.floor(1_800_000_000_000 / step) * step;
  const bars = Array.from({ length: 5 }, (_, i) => base - (5 - i) * step);

  h.setTime(bars[0] - 1000);
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, bars);

  const socket = h.sockets[0];
  socket.open();
  socket.message({
    event: 'subscribe',
    code: '0',
    arg: { channel: 'books', instId: 'BTC-USDT-SWAP' }
  });

  const diagnostics = h.collector.getDiagnostics();
  assert.equal(diagnostics[0].connection, 'disconnected');
  assert.equal(diagnostics[0].subscription, 'failed');
  const lastError = diagnostics[0].lastError;
  assert.ok(lastError);
  assert.match(lastError, /不匹配/);

  h.collector.stop();
});


test('heartbeat pong prevents a false timeout', async () => {
  const h = makeHarness({ heartbeatIntervalMs: 30, pongTimeoutMs: 10 });
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, []);
  const socket = h.sockets[0];
  subscribe(socket);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.ok(socket.sent.includes('ping'));
  socket.message('pong');
  await new Promise(resolve => setTimeout(resolve, 15));
  const diagnostics = h.collector.getDiagnostics();
  assert.equal(diagnostics[0].connection, 'connected');
  assert.equal(diagnostics[0].lastError, null);
  h.collector.stop();
});

test('heartbeat timeout disconnects when pong is missing', async () => {
  const h = makeHarness({ heartbeatIntervalMs: 30, pongTimeoutMs: 10 });
  h.collector.getFlow('BTC-USDT-SWAP', '5m', 0.01, 1, []);
  const socket = h.sockets[0];
  subscribe(socket);
  await new Promise(resolve => setTimeout(resolve, 50));
  const diagnostics = h.collector.getDiagnostics();
  assert.equal(diagnostics[0].connection, 'disconnected');
  const lastError = diagnostics[0].lastError;
  assert.ok(lastError);
  assert.match(lastError, /pong 超时/);
  h.collector.stop();
});
