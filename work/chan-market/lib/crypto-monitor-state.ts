export interface CryptoMonitorState {
  sent: string[];
  /** Unique generation marker used only for an explicit state reset. */
  generation?: string;
}

export const MAX_CRYPTO_MONITOR_STATE_IDS = 20_000;
export const MAX_CRYPTO_MONITOR_ID_LENGTH = 512;

/**
 * A missing state file is not equivalent to an empty history. Only an
 * explicitly approved initialization may start with no de-duplication IDs.
 */
export function loadCryptoMonitorState(raw: string | null): CryptoMonitorState {
  if (raw === null) {
    throw new Error('去重状态缓存未恢复；为避免重复提醒，本轮停止扫描。请在 Actions 手动运行并明确勾选 initialize_state 后再初始化。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('监测去重状态文件不是有效 JSON；为避免重复提醒，本轮停止扫描。');
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { sent?: unknown }).sent)) {
    throw new Error('监测去重状态文件格式无效；为避免重复提醒，本轮停止扫描。');
  }
  const value = parsed as { sent: unknown[]; generation?: unknown };
  const ids = value.sent;
  if (ids.length > MAX_CRYPTO_MONITOR_STATE_IDS
    || !ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= MAX_CRYPTO_MONITOR_ID_LENGTH)
    || new Set(ids).size !== ids.length
    || (value.generation !== undefined && (typeof value.generation !== 'string' || value.generation.length === 0 || value.generation.length > 128))) {
    throw new Error('监测去重状态文件格式无效；为避免重复提醒，本轮停止扫描。');
  }
  return { sent: ids as string[], ...(value.generation === undefined ? {} : { generation: value.generation as string }) };
}
