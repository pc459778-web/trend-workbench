export interface QueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface QueueRestoreResult<T> {
  queue: Map<string, T>;
  error: string | null;
  ignored: number;
}

export type QueuePersistResult =
  | { ok: true }
  | { ok: false; error: string };

export function restoreQueue<T extends { id: string }>(
  storage: QueueStorage,
  key: string,
  validate: (value: unknown) => value is T,
): QueueRestoreResult<T> {
  const queue = new Map<string, T>();

  try {
    const raw = storage.getItem(key);
    if (raw === null) return { queue, error: null, ignored: 0 };

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return {
        queue,
        error: '队列数据不是数组',
        ignored: 0,
      };
    }

    let ignored = 0;
    for (const entry of parsed) {
      if (!validate(entry)) {
        ignored++;
        continue;
      }
      queue.set(entry.id, entry);
    }

    return { queue, error: null, ignored };
  } catch (error) {
    return {
      queue,
      error: error instanceof Error ? error.message : '队列恢复失败',
      ignored: 0,
    };
  }
}

export function persistQueue<T>(
  storage: QueueStorage,
  key: string,
  queue: Map<string, T>,
): QueuePersistResult {
  try {
    storage.setItem(key, JSON.stringify([...queue.values()]));
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : '队列持久化失败',
    };
  }
}

/**
 * Apply a queue mutation only if its new state can be persisted.
 * On storage failure, restore the previous in-memory state.
 */
export function mutateQueueAndPersist<T>(
  queue: Map<string, T>,
  storage: QueueStorage,
  key: string,
  mutate: (queue: Map<string, T>) => void,
): QueuePersistResult {
  const previous = new Map(queue);

  try {
    mutate(queue);
  } catch (error) {
    queue.clear();
    for (const [id, entry] of previous) queue.set(id, entry);
    return {
      ok: false,
      error: error instanceof Error ? error.message : '队列修改失败',
    };
  }

  const result = persistQueue(storage, key, queue);
  if (!result.ok) {
    queue.clear();
    for (const [id, entry] of previous) queue.set(id, entry);
  }

  return result;
}
