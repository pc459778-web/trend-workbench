import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCryptoMonitorState, MAX_CRYPTO_MONITOR_STATE_IDS, MAX_CRYPTO_MONITOR_ID_LENGTH } from '../lib/crypto-monitor-state.ts';

test('missing de-duplication state fails closed by default', () => {
  assert.throws(() => loadCryptoMonitorState(null), /缓存未恢复/);
});

test('valid legacy de-duplication state is restored', () => {
  assert.deepEqual(loadCryptoMonitorState(JSON.stringify({ sent: ['signal-a', 'signal-b'] })), {
    sent: ['signal-a', 'signal-b'],
  });
});

test('explicit reset generation survives state loading', () => {
  assert.deepEqual(loadCryptoMonitorState(JSON.stringify({ sent: [], generation: 'run-12345' })), {
    sent: [],
    generation: 'run-12345',
  });
});

test('malformed JSON and invalid state shape fail closed', () => {
  assert.throws(() => loadCryptoMonitorState('{'), /不是有效 JSON/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: ['ok', 1] })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: 'signal-a' })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: [], generation: 1 })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: [], generation: '' })), /格式无效/);
});

test('duplicate, empty, oversized IDs and oversized histories fail closed', () => {
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: ['same', 'same'] })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: [''] })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: ['x'.repeat(MAX_CRYPTO_MONITOR_ID_LENGTH + 1)] })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: Array.from({ length: MAX_CRYPTO_MONITOR_STATE_IDS + 1 }, (_, i) => String(i)) })), /格式无效/);
});
