import { useEffect, useState } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { subscribeVoyageChanges, voyagesApi } from '../api/voyages';
import { CLOSING_WINDOW_MS, type LinkedDeadline } from '../api/voyageAttention';
import { useDeadlinePassed } from './useDeadlinePassed';

interface Closing {
  owner: string;
  generation: number;
  item: LinkedDeadline;
  until: number;
}

function eligible(generation: number) {
  return generation === getAuthGeneration() && !getMarketSupportContextId()
    && document.visibilityState !== 'hidden' && navigator.onLine !== false;
}

// Only the private, current owner view supplies a return prompt. Historical
// chat snapshots may have been paused, amended or stopped on another device.
export function useClosingBooking(owner: string) {
  const generation = getAuthGeneration();
  const [closing, setClosing] = useState<Closing>();
  const expired = useDeadlinePassed(closing?.until);

  useEffect(() => {
    let active = true;
    let read: AbortController | undefined;
    let wake: number | undefined;
    let queued = false;

    function refresh() {
      window.clearTimeout(wake);
      read?.abort();
      setClosing(undefined);
      if (!active || queued || !eligible(generation)) return;
      queued = true;
      // A returning tab may get pageshow, focus and visibility in one task.
      queueMicrotask(async () => {
        queued = false;
        if (!active || !eligible(generation)) return;
        const controller = new AbortController();
        read = controller;
        const started = Date.now();
        try {
          const view = await voyagesApi.attention(controller.signal);
          if (controller.signal.aborted || !active || !eligible(generation)) return;
          // Anchor the server's remaining interval to the start of the read.
          // A slow response can only shorten a prompt, never extend a cutoff.
          const asOf = Date.parse(view.as_of);
          const localCutoff = (row: LinkedDeadline) => started + Date.parse(row.cutoff_at) - asOf;
          const now = Date.now();
          const next = view.items.find(row => row.priority === 'urgent' && localCutoff(row) > now);
          if (next) setClosing({ owner, generation, item: next, until: localCutoff(next) });
          // Recheck a known transition once. Never promote a saved answer
          // when a tab resumes, a read fails or a voyage changes.
          const due = next ? localCutoff(next) : Math.min(...view.items
            .filter(row => row.priority === 'today' && localCutoff(row) - CLOSING_WINDOW_MS > started)
            .map(row => localCutoff(row) - CLOSING_WINDOW_MS));
          if (Number.isFinite(due)) wake = window.setTimeout(refresh, Math.max(1_000, due - now + 100));
        } catch {
          // A failed optional read must leave the conversation usable.
        }
      });
    }

    const unsubscribe = subscribeVoyageChanges(refresh);
    const events = ['focus', 'pageshow', 'online', 'offline'] as const;
    for (const event of events) window.addEventListener(event, refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      active = false;
      read?.abort();
      window.clearTimeout(wake);
      unsubscribe();
      for (const event of events) window.removeEventListener(event, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [generation, owner]);

  return closing && closing.owner === owner && closing.generation === generation && eligible(generation) && !expired
    ? closing : undefined;
}
