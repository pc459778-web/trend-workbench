import type { PerpetualFlowSample } from './perpetual-metrics.ts';

type Trade = {
  instId?: string;
  tradeId?: string;
  px?: string;
  sz?: string;
  side?: string;
  ts?: string;
};

export type OkxPerpetualTradeSnapshot = {
  subscribedAt: number;
  trades: Array<{
    tradeId: string;
    time: number;
    baseSize: number;
    side: 'buy' | 'sell';
  }>;
};

type StoredTrade = {
  time: number;
  baseSize: number;
  side: 'buy' | 'sell';
};

type State = {
  instId: string;
  ctVal: number;
  ctMult: number;
  socket?: WebSocket;
  subscribedAt?: number;
  reconnect?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  pongTimeout?: ReturnType<typeof setTimeout>;
  failures: number;
  stopped: boolean;
  trades: Map<string, StoredTrade>;
  tradeCount: number;
  lastTradeAt?: number;
  reconnectCount: number;
  lastError?: string;
  lastCloseCode?: number;
  lastCloseReason?: string;
  lastDisconnectAt?: number;
};

export function createOkxPerpetualTradeCollector(
  openSocket: (url: string) => WebSocket = url => new WebSocket(url),
  now: () => number = Date.now,
  options: { heartbeatIntervalMs?: number; pongTimeoutMs?: number } = {}
) {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 20_000;
  const pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
  const states = new Map<string, State>();

  function clearConnection(state: State) {
    if (state.heartbeat) clearInterval(state.heartbeat);
    if (state.pongTimeout) clearTimeout(state.pongTimeout);
    state.heartbeat = undefined;
    state.pongTimeout = undefined;
    state.subscribedAt = undefined;
    state.trades.clear();
  }

  function connect(state: State) {
    if (state.stopped) return;

    let socket: WebSocket;
    try {
      socket = openSocket('wss://wsus.okx.com/ws/v5/public');
      state.socket = socket;
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : 'WebSocket 创建失败';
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
          op: 'subscribe',
          args: [{ channel: 'trades', instId: state.instId }]
        }));
      } catch {
        state.lastError = 'WebSocket 订阅请求发送失败';
        socket.close();
      }
    };

    socket.onmessage = event => {
      if (state.stopped || state.socket !== socket) return;
      const raw = typeof event.data === 'string' ? event.data : '';
      if (raw === 'pong') {
        if (state.pongTimeout) clearTimeout(state.pongTimeout);
        state.pongTimeout = undefined;
        return;
      }

      let message: {
        event?: string;
        code?: string;
        msg?: string;
        arg?: { channel?: string; instId?: string };
        data?: Trade[];
      };
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }

      if (message.event === 'subscribe') {
        if ((message.code && message.code !== '0') ||
            message.arg?.channel !== 'trades' ||
            message.arg.instId !== state.instId) {
          state.lastError = message.msg || 'OKX 订阅确认与请求的频道或合约不匹配';
          socket.close();
          return;
        }
        state.lastError = undefined;
        state.failures = 0;
        state.subscribedAt = now();
        state.heartbeat = setInterval(() => {
          if (state.stopped || state.socket !== socket) return;
          if (state.pongTimeout) {
            state.lastError = 'OKX WebSocket 心跳 pong 超时';
            socket.close();
            return;
          }
          try {
            socket.send('ping');
            state.pongTimeout = setTimeout(() => {
              state.lastError = 'OKX WebSocket 心跳 pong 超时';
              socket.close();
            }, pongTimeoutMs);
          } catch {
            socket.close();
          }
        }, heartbeatIntervalMs);
        return;
      }

      if (message.event === 'error') {
        state.lastError = message.msg || 'OKX WebSocket 返回错误事件';
        socket.close();
        return;
      }

      if (message.arg?.channel !== 'trades' ||
          message.arg.instId !== state.instId ||
          !Array.isArray(message.data) ||
          state.subscribedAt === undefined) return;

      for (const trade of message.data) {
        const time = Number(trade.ts);
        const size = Number(trade.sz);
        const price = Number(trade.px);
        if (!trade.tradeId || state.trades.has(trade.tradeId) ||
            !Number.isFinite(time) || time < state.subscribedAt ||
            time > now() + 2000 ||
            !Number.isFinite(size) || size <= 0 ||
            !Number.isFinite(price) || price <= 0 ||
            (trade.side !== 'buy' && trade.side !== 'sell')) continue;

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

      const cutoff = now() - 2 * 60 * 60 * 1000;
      for (const [id, trade] of state.trades) {
        if (trade.time < cutoff) state.trades.delete(id);
      }
    };

    socket.onerror = () => {
      state.lastError = 'WebSocket 网络错误';
      try { socket.close(); } catch { /* reconnect on close */ }
    };

    socket.onclose = event => {
      if (state.socket !== socket) return;
      state.lastCloseCode = event.code;
      state.lastCloseReason = event.reason || '';
      state.lastDisconnectAt = now();
      state.socket = undefined;
      clearConnection(state);
      scheduleReconnect(state);
    };
  }

  function scheduleReconnect(state: State) {
    if (state.stopped || state.reconnect) return;
    state.reconnectCount++;
    const delay = Math.min(30000, 1500 * 2 ** Math.min(state.failures++, 5));
    state.reconnect = setTimeout(() => {
      state.reconnect = undefined;
      connect(state);
    }, delay);
  }

  function prewarm(instId: string, ctVal: number, ctMult: number): boolean {
    if (!/^[A-Z0-9]+-USDT-SWAP$/.test(instId) ||
        !Number.isFinite(ctVal) || ctVal <= 0 ||
        !Number.isFinite(ctMult) || ctMult <= 0) return false;
    let state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult) {
      if (state) stopState(state);
      state = {
        instId, ctVal, ctMult, failures: 0, stopped: false,
        trades: new Map(), tradeCount: 0, reconnectCount: 0
      };
      states.set(instId, state);
      connect(state);
    }
    return true;
  }

  function getSnapshot(instId: string, ctVal: number, ctMult: number): OkxPerpetualTradeSnapshot | undefined {
    const state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult ||
        !state.socket || state.socket.readyState !== 1 ||
        state.subscribedAt === undefined) return undefined;
    return {
      subscribedAt: state.subscribedAt,
      trades: [...state.trades.entries()].map(([tradeId, trade]) => ({
        tradeId, ...trade
      }))
    };
  }

  function getFlow(
    instId: string,
    interval: '5m' | '15m',
    ctVal: number,
    ctMult: number,
    bars: number[]
  ): PerpetualFlowSample[] {
    let state = states.get(instId);
    if (!state || state.ctVal !== ctVal || state.ctMult !== ctMult) {
      if (state) stopState(state);
      state = {
        instId,
        ctVal,
        ctMult,
        failures: 0,
        stopped: false,
        trades: new Map(),
        tradeCount: 0,
        reconnectCount: 0
      };
      states.set(instId, state);
      connect(state);
    }

    const stepMs = interval === '5m' ? 300000 : 900000;
    if (bars.length !== 5 ||
        bars.some((bar, i) =>
          !Number.isFinite(bar) ||
          bar % stepMs !== 0 ||
          (i > 0 && bar - bars[i - 1] !== stepMs)
        )) return [];

    if (!state.socket || state.socket.readyState !== 1 ||
        state.subscribedAt === undefined ||
        state.subscribedAt > bars[0] ||
        bars[4] + stepMs > now()) return [];

    return bars.map(barTime => {
      let buy = 0;
      let sell = 0;
      for (const trade of state!.trades.values()) {
        if (trade.time < barTime || trade.time >= barTime + stepMs) continue;
        if (trade.side === 'buy') buy += trade.baseSize;
        else sell += trade.baseSize;
      }
      return {
        time: barTime / 1000,
        takerBuyBase: buy,
        takerSellBase: sell
      };
    });
  }

  function stopState(state: State) {
    state.stopped = true;
    if (state.reconnect) clearTimeout(state.reconnect);
    state.reconnect = undefined;
    clearConnection(state);
    const socket = state.socket;
    state.socket = undefined;
    if (socket && socket.readyState < 2) {
      try { socket.close(); } catch { /* shutdown continues */ }
    }
  }

  function getDiagnostics() {
    return [...states.values()].map(state => {
      const readyState = state.socket?.readyState;
      const connection =
        readyState === 0 ? 'connecting' :
        readyState === 1 ? 'connected' :
        'disconnected';
      const subscription =
        state.subscribedAt !== undefined && readyState === 1 ? 'confirmed' :
        state.lastError ? 'failed' :
        'waiting';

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

const collector = createOkxPerpetualTradeCollector();

export function getOkxPerpetualFlow(
  instId: string,
  interval: '5m' | '15m',
  ctVal: number,
  ctMult: number,
  bars: number[]
) {
  return collector.getFlow(instId, interval, ctVal, ctMult, bars);
}

export function getOkxPerpetualTradeSnapshot(instId: string, ctVal: number, ctMult: number) {
  return collector.getSnapshot(instId, ctVal, ctMult);
}

export function prewarmOkxPerpetualTrades(instId: string, ctVal: number, ctMult: number) {
  return collector.prewarm(instId, ctVal, ctMult);
}

export function getOkxPerpetualTradeDiagnostics() {
  return collector.getDiagnostics();
}

export function stopOkxPerpetualTradeCollector() {
  collector.stop();
}
