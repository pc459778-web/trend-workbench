import type { ForecastRecord } from './forecast-journal';

export type EntryReadinessState =
  | 'paused' | 'unconfirmed' | 'waiting' | 'in-zone' | 'ready'
  | 'left-zone' | 'missed' | 'invalidated' | 'expired'
  | 'ambiguous' | 'data-gap' | 'target-reached';

/** Entry is never ready from a directional forecast alone: the journal must
 * confirm a zone touch and a completed-bar close, and price must remain in-zone. */
export function evaluateEntryReadiness(
  record: ForecastRecord | undefined,
  currentPrice: number | null,
  dataFresh: boolean,
): EntryReadinessState {
  if (!dataFresh) return 'paused';
  if (!record) return 'unconfirmed';
  if (record.status === 'invalidated') return 'invalidated';
  if (record.status === 'expired') return 'expired';
  if (record.status === 'missed') return 'missed';
  if (record.status === 'ambiguous') return 'ambiguous';
  if (record.status === 'data-gap') return 'data-gap';
  if (record.status === 'target2' || record.events.some(e => e.type === 'target1' || e.type === 'target2')) return 'target-reached';
  if (!Number.isFinite(currentPrice)) return record.status === 'condition-met' ? 'left-zone' : 'waiting';

  const price = currentPrice as number;
  const { side } = record.outlook;
  const inside = price >= record.outlook.zoneLow && price <= record.outlook.zoneHigh;
  if (record.status === 'condition-met') return inside ? 'ready' : 'left-zone';
  if (inside) return 'in-zone';
  if (side === 'long' ? price > record.outlook.zoneHigh : price < record.outlook.zoneLow) return 'missed';
  return 'waiting';
}
