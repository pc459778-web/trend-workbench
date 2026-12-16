import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCryptoMonitorMessage } from '../lib/crypto-monitor-format.ts';

test('crypto phone alerts contain real line breaks, not literal slash-n text',()=>{
  const message=formatCryptoMonitorMessage(['BTCUSDT · 1h','方向：做多','确认收盘价：100','触发价：101']);
  assert.equal(message,'BTCUSDT · 1h\n方向：做多\n确认收盘价：100\n触发价：101');
  assert.equal(message.split('\n').length,4);
  assert.equal(message.includes('\\n'),false);
});
