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
}

export class MonitorPersistenceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : '监测状态保存失败');
    this.name = 'MonitorPersistenceError';
  }
}

/**
 * Sequential, injectable scan orchestration. Signal evaluation stays in the
 * production adapter; this runner owns delivery, de-duplication and durable
 * state ordering so those failure paths can be tested without live markets.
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
  for (const symbol of input.symbols) {
    try {
      const candidate = await input.evaluate(symbol);
      if (!candidate) {
        results.push({ symbol, status: 'no-signal' });
        continue;
      }
      if (input.sent.has(candidate.id)) {
        results.push({ symbol, status: 'duplicate' });
        continue;
      }
      if (!input.topic) {
        results.push({ symbol, status: 'confirmed-no-topic' });
        continue;
      }
      const delivery = await input.send(input.topic, candidate);
      if (delivery && typeof delivery === 'object' && 'ok' in delivery && delivery.ok !== true) {
        throw new Error('通知服务未确认接收消息');
      }
      input.sent.add(candidate.id);
      try {
        await input.persist([...input.sent].slice(-2000));
      } catch (error) {
        throw new MonitorPersistenceError(error);
      }
      results.push({ symbol, status: 'pushed' });
    } catch (error) {
      if (error instanceof MonitorPersistenceError) throw error;
      results.push({ symbol, status: 'paused', reason: error instanceof Error ? error.message : '未知错误' });
    }
  }
  return results;
}
