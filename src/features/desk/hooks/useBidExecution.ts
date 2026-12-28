import { useEffect, useRef, useState, type RefObject } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { subscribeToExecutionChanges } from '../../../services/orderStreamEvents';
import { bidExecution } from '../api/bidExecution';
import type { BidExecution, OrderProposalArtifact } from '../api/deskTypes';
import type { DeskActions } from '../components/DeskActionsContext';

type Snapshot = { value?: BidExecution; busy?: boolean; failed?: boolean };

/** Only visible receipts follow the book. Stream events invalidate the read,
 * never the approval, and supply none of the numbers shown to the buyer. */
export function useBidExecution(
  ref: RefObject<HTMLDetailsElement | null>, read: DeskActions['readBid'],
  card: OrderProposalArtifact, thread: string, event: string, order: string, placedHere: boolean,
) {
  const [snapshot, setSnapshot] = useState<Snapshot>({});
  const refresh = useRef<(() => void) | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || !read || !thread || !event || !order || card.side !== 'BID') return;
    const generation = getAuthGeneration();
    let visible = placedHere;
    let invalidated = false;
    let request: AbortController | undefined;
    let lastRead = 0;
    let active = true;
    const current = () => active && generation === getAuthGeneration() && !getMarketSupportContextId();
    const load = async () => {
      if (!current() || document.hidden) return;
      // Never interrupt a slow read just because another update arrived.
      // Coalesce all invalidations during this read into one follow-up.
      if (request) {
        invalidated = true;
        return;
      }
      invalidated = false;
      const controller = new AbortController();
      request = controller;
      const { signal } = controller;
      setSnapshot(previous => ({ ...previous, busy: true }));
      try {
        const proposal = await read(card.proposal_id, thread, event, signal);
        if (current() && !signal.aborted) {
          const value = bidExecution(card, order, proposal);
          lastRead = Date.now();
          setSnapshot(previous => previous.value && value &&
            (value.order_version < previous.value.order_version || Date.parse(value.as_of) < Date.parse(previous.value.as_of))
            ? { value: previous.value, failed: true } : { value });
        }
      } catch {
        if (current() && !signal.aborted) setSnapshot(previous => ({ value: previous.value, failed: true }));
      } finally {
        request = undefined;
        if (invalidated && visible && current()) void load();
      }
    };
    const reveal = () => {
      if (visible && !request && (invalidated || !lastRead || Date.now() - lastRead >= 1_000)) void load();
    };
    const unsubscribe = subscribeToExecutionChanges(() => {
      invalidated = true;
      reveal();
    });
    // Defer the initial request past a synchronous StrictMode remount. If
    // visibility is unavailable, opening the record still checks the order.
    void Promise.resolve().then(reveal);
    // A neighboring approval can collapse into a receipt, momentarily
    // pushing an already-read row out of view. Measure time *off screen*,
    // not how long the buyer spent reading it before that layout change.
    let leftAt: number | undefined;
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      for (const entry of entries) {
        visible = entry.isIntersecting;
        if (!visible) {
          leftAt ??= entry.time;
          continue;
        }
        const brief = leftAt !== undefined && entry.time - leftAt < 1_000;
        leftAt = undefined;
        if (!brief || invalidated || !lastRead) reveal();
      }
    });
    observer?.observe(element);
    const onToggle = () => {
      if (element.open) {
        visible = true;
        reveal();
      } else if (!observer) visible = false;
    };
    element.addEventListener('toggle', onToggle);
    document.addEventListener('visibilitychange', reveal);
    window.addEventListener('pageshow', reveal);
    refresh.current = () => { void load(); };
    return () => {
      active = false;
      refresh.current = null;
      request?.abort();
      observer?.disconnect();
      unsubscribe();
      element.removeEventListener('toggle', onToggle);
      document.removeEventListener('visibilitychange', reveal);
      window.removeEventListener('pageshow', reveal);
    };
  }, [ref, read, card, thread, event, order, placedHere]);
  return { ...snapshot, refresh: () => refresh.current?.() };
}
