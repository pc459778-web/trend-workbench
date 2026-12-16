import type { CryptoMonitorResult } from './crypto-monitor-runner.ts';

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function formatCryptoMonitorSummary(results: CryptoMonitorResult[], checkedAt: string): string {
  const counts = {
    pushed: results.filter(x => x.status === 'pushed').length,
    noSignal: results.filter(x => x.status === 'no-signal').length,
    duplicate: results.filter(x => x.status === 'duplicate').length,
    noTopic: results.filter(x => x.status === 'confirmed-no-topic').length,
    paused: results.filter(x => x.status === 'paused').length,
  };
  const durations = results.flatMap(result => result.durationMs === undefined || !Number.isFinite(result.durationMs) ? [] : [Math.max(0, result.durationMs)]);
  const averageDuration = durations.length ? `${Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)} ms` : '—';
  const maxDuration = durations.length ? `${Math.round(Math.max(...durations))} ms` : '—';
  const lines = [
    '## Trend Workbench 自动监测摘要',
    '',
    `- 检查时间：${cell(checkedAt)}`,
    `- 扫描币种：${results.length}`,
    `- 单币种耗时：平均 ${averageDuration} · 最慢 ${maxDuration}`,
    `- 已推送：${counts.pushed} · 无信号：${counts.noSignal} · 重复跳过：${counts.duplicate} · 通知未配置：${counts.noTopic} · 暂停：${counts.paused}`,
    '',
    '| 币种 | 结果 | 耗时 | 说明 |',
    '|---|---:|---|---|',
    ...results.map(result => {
      const labels = {
        pushed: '已推送',
        'no-signal': '无信号',
        duplicate: '重复跳过',
        'confirmed-no-topic': '已确认但未通知',
        paused: '暂停',
      } as const;
      const duration = result.durationMs === undefined ? '—' : `${Math.max(0, Math.round(result.durationMs))} ms`;
      return `| ${cell(result.symbol)} | ${labels[result.status]} | ${duration} | ${cell(result.reason ?? (result.status === 'confirmed-no-topic' ? '尚未配置 NTFY_TOPIC' : '—'))} |`;
    }),
    '',
    counts.paused > 0
      ? '> **注意：存在暂停币种。** 暂停表示行情或分析条件未通过，不能视为“无信号”，也不能据此判断市场安全。'
      : counts.noTopic > 0
        ? '> **注意：通知尚未配置。** 即使规则确认信号，也不会发送手机提醒。'
        : '> 本摘要仅记录规则扫描结果，不代表交易建议或收益保证。',
    '',
  ];
  return lines.join('\n');
}
