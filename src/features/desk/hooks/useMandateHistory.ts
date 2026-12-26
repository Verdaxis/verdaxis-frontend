import { useCallback, useEffect, useEffectEvent, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import type { DeskEvent } from '../api/deskTypes';
import { mergeMandateUpdates } from './mergeEvents';
import { useLiveReload } from './useDeskLive';

// Combine nearby cards without walking through the intervening conversation.
// Rotate through sparse histories so one receipt cannot cause a request storm.
const MAX_SPAN = 16;
const MAX_READS = 8;

function mandateRanges(threadId: string | null, events: DeskEvent[]) {
  const ranges: { first: number; last: number }[] = [];
  if (!threadId) return ranges;
  for (const event of events) {
    if (event.thread_id !== threadId || !event.artifacts.some((card) => card.artifact_type === 'mandate_proposal'
      && (card.status === 'proposed' || card.status === 'active' || card.status === 'paused'))) continue;
    const range = ranges.at(-1);
    if (range && event.seq - range.first < MAX_SPAN) range.last = event.seq;
    else ranges.push({ first: event.seq, last: event.seq });
  }
  return ranges;
}

/** The server projects a rule's current status onto its original chat event.
 * A read after the latest message would never see a pause or revocation. */
export function useMandateHistory(
  api: DeskApi, threadId: string | null, generation: number,
  events: DeskEvent[], setEvents: Dispatch<SetStateAction<DeskEvent[]>>,
) {
  const ranges = useMemo(() => mandateRanges(threadId, events), [threadId, events]);
  const watching = ranges.length > 0;
  const start = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const refresh = useCallback(async (artifactId?: string) => {
    clearTimeout(timer.current);
    if (!threadId || !ranges.length || document.hidden || !navigator.onLine) return;
    // A lost confirmation needs only its own event, even if this thread has
    // more rule cards than the background refresh budget can visit.
    const target = artifactId === undefined ? undefined : events.find((event) =>
      event.thread_id === threadId && event.artifacts.some((card) =>
        card.artifact_type === 'mandate_proposal' && card.artifact_id === artifactId));
    if (artifactId !== undefined && !target) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const current = () => !controller.signal.aborted && generation === getAuthGeneration() && !getMarketSupportContextId();
    const updates = new Map<string, DeskEvent>();
    const reads = target ? 1 : Math.min(MAX_READS, ranges.length);
    for (let i = 0; i < reads; i++) {
      if (!current()) return;
      const { first, last } = target ? { first: target.seq, last: target.seq } : ranges[start.current % ranges.length];
      if (!target) start.current = (start.current + 1) % ranges.length;
      // A stalled verification must release the review controls.
      const timeout = target ? setTimeout(() => controller.abort(), 4_000) : undefined;
      try {
        const page = await api.threads.eventRange(threadId, first, last, controller.signal);
        for (const event of page) updates.set(event.id, event);
      } catch {
        // Keep the existing cards. The next stream or tab update will retry.
      } finally {
        clearTimeout(timeout);
      }
    }
    if (current() && updates.size) setEvents((known) => current() ? mergeMandateUpdates(known, updates) : known);
  }, [api, events, generation, ranges, setEvents, threadId]);

  useLiveReload('mandates', refresh);
  const checkAfterReturn = useEffectEvent(() => void refresh());
  useEffect(() => {
    if (!watching) return;
    // A normal stream reconnect invalidates mandates on open, cancelling
    // this fallback. There is no dedicated stream event for rule changes.
    const returned = () => {
      clearTimeout(timer.current);
      if (!document.hidden && navigator.onLine) timer.current = setTimeout(checkAfterReturn, 1_500);
    };
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('online', returned);
    return () => {
      pending.current?.abort();
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('online', returned);
    };
  }, [api, generation, threadId, watching]);
  return refresh;
}
