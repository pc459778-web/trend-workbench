import { rankShortTermCandidates, type SignalCandidate } from './short-term-candidate-scan.ts';

/** Suppresses startup snapshots and emits each newly qualified candle once per monitor session. */
export function createShortTermSignalNotificationGate() {
  const baselinedScopes = new Set<string>();
  const seenCandidateIds = new Set<string>();

  return {
    resetBaselines() {
      baselinedScopes.clear();
    },
    observe(scope: string, candidates: SignalCandidate[], nowMs = Date.now()) {
      if (!baselinedScopes.has(scope)) {
        baselinedScopes.add(scope);
        for (const candidate of candidates) if(candidate.entryStatus==='ready') seenCandidateIds.add(candidate.id);
        return [];
      }

      const fresh = rankShortTermCandidates(candidates, nowMs)
        .filter(candidate => candidate.status === 'watch' && candidate.entryStatus === 'ready' && candidate.freshness === 'fresh');
      const newlyQualified = fresh.filter(candidate => !seenCandidateIds.has(candidate.id));
      for (const candidate of candidates) if(candidate.entryStatus==='ready') seenCandidateIds.add(candidate.id);
      return newlyQualified;
    },
  };
}
