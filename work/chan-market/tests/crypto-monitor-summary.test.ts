import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCryptoMonitorSummary } from '../lib/crypto-monitor-summary.ts';

test('summary counts every outcome and clearly distinguishes paused from no-signal', () => {
  const output = formatCryptoMonitorSummary([
    { symbol: 'BTCUSDT', status: 'pushed', durationMs: 1250 },
    { symbol: 'ETHUSDT', status: 'no-signal' },
    { symbol: 'SOLUSDT', status: 'duplicate' },
    { symbol: 'BNBUSDT', status: 'confirmed-no-topic' },
    { symbol: 'XRPUSDT', status: 'paused', reason: '行情源不一致|暂停扫描\n请检查', durationMs: 350 },
  ], '2026-12-16T12:00:00.000Z');
  assert.match(output, /已推送：1 · 无信号：1 · 重复跳过：1 · 通知未配置：1 · 暂停：1/);
  assert.match(output, /\| XRPUSDT \| 暂停 \| 350 ms \| 行情源不一致\\\|暂停扫描 请检查 \|/);
  assert.match(output, /\| BTCUSDT \| 已推送 \| 1250 ms \|/);
  assert.match(output, /\| XRPUSDT \| 暂停 \| 350 ms \| 行情源不一致\\\|暂停扫描 请检查 \|/);
  assert.match(output, /存在暂停币种/);
  assert.doesNotMatch(output, /\| XRPUSDT \| 无信号/);
});

test('summary warns when a signal is confirmed but phone notifications are not configured', () => {
  const output = formatCryptoMonitorSummary([
    { symbol: 'BTCUSDT', status: 'confirmed-no-topic' },
  ], 'now');
  assert.match(output, /尚未配置 NTFY_TOPIC/);
  assert.match(output, /通知尚未配置/);
});
