export interface CryptoMonitorState {
  sent: string[];
}

/**
 * A missing state file is not equivalent to an empty history. Only an
 * explicitly approved initialization may start with no de-duplication IDs.
 */
export function loadCryptoMonitorState(raw: string | null, allowEmptyInitialization = false): CryptoMonitorState {
  if (raw === null) {
    if (!allowEmptyInitialization) {
      throw new Error('去重状态缓存未恢复；为避免重复提醒，本轮停止扫描。请在 Actions 手动运行并明确勾选 initialize_state 后再初始化。');
    }
    return { sent: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('监测去重状态文件不是有效 JSON；为避免重复提醒，本轮停止扫描。');
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { sent?: unknown }).sent)
    || !(parsed as { sent: unknown[] }).sent.every(id => typeof id === 'string')) {
    throw new Error('监测去重状态文件格式无效；为避免重复提醒，本轮停止扫描。');
  }
  return { sent: (parsed as { sent: string[] }).sent };
}
