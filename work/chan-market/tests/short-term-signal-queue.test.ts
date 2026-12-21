import test from 'node:test';
import assert from 'node:assert/strict';

import {
  restoreQueue,
  persistQueue,
  mutateQueueAndPersist,
  type QueueStorage,
} from '../lib/short-term-signal-queue.ts';

interface Entry {
  id: string;
  status: 'watch';
}

class MemoryStorage implements QueueStorage {
  data = new Map<string, string>();
  failRead = false;
  failWrite = false;

  getItem(key: string): string | null {
    if (this.failRead) throw new Error('read failed');
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrite) throw new Error('write failed');
    this.data.set(key, value);
  }
}

const validEntry = (value: unknown): value is Entry =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as Entry).id === 'string' && (value as Entry).id.length > 0 &&
  (value as Entry).status === 'watch';

test('restores valid entries and ignores malformed entries', () => {
  const storage = new MemoryStorage();
  storage.data.set('q', JSON.stringify([
    { id: 'a', status: 'watch' },
    { id: '', status: 'watch' },
    { id: 'b', status: 'filtered' },
    null,
  ]));

  const result = restoreQueue(storage, 'q', validEntry);

  assert.equal(result.queue.size, 1);
  assert.equal(result.queue.get('a')?.id, 'a');
  assert.equal(result.ignored, 3);
  assert.equal(result.error, null);
});

test('empty storage restores an empty queue', () => {
  const result = restoreQueue(
    new MemoryStorage(),
    'q',
    validEntry,
  );

  assert.equal(result.queue.size, 0);
  assert.equal(result.error, null);
});

test('malformed JSON does not crash queue recovery', () => {
  const storage = new MemoryStorage();
  storage.data.set('q', '{broken');

  const result = restoreQueue(storage, 'q', validEntry);

  assert.equal(result.queue.size, 0);
  assert.match(result.error ?? '', /JSON|position|property/i);
});

test('non-array storage data is rejected', () => {
  const storage = new MemoryStorage();
  storage.data.set('q', JSON.stringify({ id: 'a' }));

  const result = restoreQueue(storage, 'q', validEntry);

  assert.equal(result.queue.size, 0);
  assert.equal(result.error, '队列数据不是数组');
});

test('storage read failure is reported without throwing', () => {
  const storage = new MemoryStorage();
  storage.failRead = true;

  const result = restoreQueue(storage, 'q', validEntry);

  assert.equal(result.queue.size, 0);
  assert.equal(result.error, 'read failed');
});

test('persists queue entries successfully', () => {
  const storage = new MemoryStorage();
  const queue = new Map<string, Entry>([
    ['a', { id: 'a', status: 'watch' }],
  ]);

  const result = persistQueue(storage, 'q', queue);

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(JSON.parse(storage.data.get('q')!), [
    { id: 'a', status: 'watch' },
  ]);
});

test('reports storage write failure', () => {
  const storage = new MemoryStorage();
  storage.failWrite = true;

  const result = persistQueue(
    storage,
    'q',
    new Map([['a', { id: 'a', status: 'watch' as const }]]),
  );

  assert.deepEqual(result, {
    ok: false,
    error: 'write failed',
  });
});

test('rolls back in-memory mutation when persistence fails', () => {
  const storage = new MemoryStorage();
  const original: Entry = { id: 'a', status: 'watch' };
  const queue = new Map([['a', original]]);
  storage.failWrite = true;

  const result = mutateQueueAndPersist(
    queue,
    storage,
    'q',
    current => {
      current.delete('a');
      current.set('b', { id: 'b', status: 'watch' });
    },
  );

  assert.equal(result.ok, false);
  assert.deepEqual([...queue.entries()], [['a', original]]);
});

test('keeps mutation when persistence succeeds', () => {
  const storage = new MemoryStorage();
  const queue = new Map<string, Entry>([
    ['a', { id: 'a', status: 'watch' }],
  ]);

  const result = mutateQueueAndPersist(
    queue,
    storage,
    'q',
    current => current.delete('a'),
  );

  assert.deepEqual(result, { ok: true });
  assert.equal(queue.size, 0);
  assert.deepEqual(JSON.parse(storage.data.get('q')!), []);
});

test('restored duplicate IDs resolve to the latest valid entry', () => {
  const storage = new MemoryStorage();
  storage.data.set('q', JSON.stringify([
    { id: 'a', status: 'watch' },
    { id: 'a', status: 'watch' },
  ]));

  const result = restoreQueue(storage, 'q', validEntry);

  assert.equal(result.queue.size, 1);
  assert.equal(result.ignored, 0);
});
