import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCryptoMonitorState } from '../lib/crypto-monitor-state.ts';

test('missing de-duplication state fails closed by default', () => {
  assert.throws(() => loadCryptoMonitorState(null), /缓存未恢复/);
});

test('missing de-duplication state can only be initialized explicitly', () => {
  assert.deepEqual(loadCryptoMonitorState(null, true), { sent: [] });
});

test('valid de-duplication state is restored', () => {
  assert.deepEqual(loadCryptoMonitorState(JSON.stringify({ sent: ['signal-a', 'signal-b'] })), {
    sent: ['signal-a', 'signal-b'],
  });
});

test('malformed JSON and invalid state shape fail closed', () => {
  assert.throws(() => loadCryptoMonitorState('{'), /不是有效 JSON/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: ['ok', 1] })), /格式无效/);
  assert.throws(() => loadCryptoMonitorState(JSON.stringify({ sent: 'signal-a' })), /格式无效/);
});
