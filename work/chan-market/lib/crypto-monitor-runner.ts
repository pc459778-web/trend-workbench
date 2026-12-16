import { MAX_CRYPTO_MONITOR_STATE_IDS } from './crypto-monitor-state.ts';

export interface CryptoMonitorCandidate {
  id: string;
  title: string;
  message: string;
  priority?: 'min' | 'low' | 'default' | 'high' | 'urgent';
}

export interface CryptoMonitorResult {
  symbol: string;
  status: 'pushed' | 'confirmed-no-topic' | 'duplicate' | 'no-signal' | 'paused';
  reason?: string;
  /** Wall-clock time from evaluation start through delivery and persistence. */
  durationMs?: number;
}

export class MonitorPersistenceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : '监测状态保存失败');
    this.name = 'MonitorPersistenceError';
  }
}

/** Keep exchange pressure bounded while reducing the worst-case scan duration. */
export const CRYPTO_MONITOR_EVALUATION_CONCURRENCY = 2;

/**
 * Evaluate small batches concurrently, then deliver and persist serially in
 * configured symbol order. A persistence failure stops delivery and prevents
 * any later batch from starting; already evaluated peers in the current batch
 * are deliberately not delivered after that failure.
 */
export async function runCryptoMonitor(input: {
  symbols: string[];
  sent: Set<string>;
  topic: string;
  evaluate: (symbol: string) => Promise<CryptoMonitorCandidate | null>;
  send: (topic: string, candidate: CryptoMonitorCandidate) => Promise<unknown>;
  persist: (sent: string[]) => Promise<void>;
}): Promise<CryptoMonitorResult[]> {
  const results: CryptoMonitorResult[] = [];
  for (let offset = 0; offset < input.symbols.length; offset += CRYPTO_MONITOR_EVALUATION_CONCURRENCY) {
    const batch = input.symbols.slice(offset, offset + CRYPTO_MONITOR_EVALUATION_CONCURRENCY);
    const evaluated = await Promise.all(batch.map(async symbol => {
      const startedAt = Date.now();
      try {
        return { symbol, candidate: await input.evaluate(symbol), startedAt } as const;
      } catch (error) {
        return { symbol, error, startedAt } as const;
      }
    }));
    for (const item of evaluated) {
      try {
        if ('error' in item) throw item.error;
        const candidate = item.candidate;
        if (!candidate) {
          results.push({ symbol: item.symbol, status: 'no-signal', durationMs: Date.now() - item.startedAt });
          continue;
        }
        if (input.sent.has(candidate.id)) {
          results.push({ symbol: item.symbol, status: 'duplicate', durationMs: Date.now() - item.startedAt });
          continue;
        }
        if (!input.topic) {
          results.push({ symbol: item.symbol, status: 'confirmed-no-topic', durationMs: Date.now() - item.startedAt });
          continue;
        }
        const delivery = await input.send(input.topic, candidate);
        if (delivery && typeof delivery === 'object' && 'ok' in delivery && delivery.ok !== true) {
          throw new Error('通知服务未确认接收消息');
        }
        input.sent.add(candidate.id);
        try {
          await input.persist([...input.sent].slice(-MAX_CRYPTO_MONITOR_STATE_IDS));
        } catch (error) {
          throw new MonitorPersistenceError(error);
        }
        results.push({ symbol: item.symbol, status: 'pushed', durationMs: Date.now() - item.startedAt });
      } catch (error) {
        if (error instanceof MonitorPersistenceError) throw error;
        results.push({ symbol: item.symbol, status: 'paused', reason: error instanceof Error ? error.message : '未知错误', durationMs: Date.now() - item.startedAt });
      }
    }
  }
  return results;
}
