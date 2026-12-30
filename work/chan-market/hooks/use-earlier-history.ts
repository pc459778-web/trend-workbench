"use client";

import {useEffect, useMemo, useSyncExternalStore} from 'react';
import type {MarketData} from '@/lib/market-types';
import {createHistorySession, emptyBars, historySeriesKey, joinSnapshot} from '@/lib/earlier-history';

export function useEarlierHistory(data: MarketData | null, online: boolean) {
  const key = data && online ? historySeriesKey(data) : '';
  const session = useMemo(() => createHistorySession(undefined, key), [key]);
  const state = useSyncExternalStore(session.subscribe, session.read, session.read);
  const snapshot = data?.candles ?? emptyBars;
  useEffect(() => {
    session.refresh(snapshot);
    if (!key || !data) return;
    // Paint the recent snapshot first. A Strict Mode cleanup or a quick
    // selection change can cancel this scheduled start before it issues I/O.
    const start = window.setTimeout(() => { void session.load(data, true); }, 0);
    return () => window.clearTimeout(start);
  }, [session, key, data, snapshot]);
  useEffect(() => () => session.cancel(), [session]);
  const candles = useMemo(() => joinSnapshot(state.bars, snapshot), [state.bars, snapshot]);
  const referencePending = Boolean(key && data && session.referencePending(data, candles.length));
  const paging = useMemo(() => key && data ? {status: state.status, onLoad: () => {void session.load(data);}} : undefined,
    [key, data, session, state.status]);
  return {candles, paging, key, referencePending};
}
