import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import type { DeskArtifact, DeskEvent, OrderProposalArtifact } from '../api/deskTypes';
import { sameTerms } from '../api/proposalTerms';
import { useDeskLive } from './useDeskLive';

const PLACEMENT_STORAGE_KEY = 'verdaxis_velaCards';

type CardPlacement = 'call' | 'chat';

interface CallOrder {
  artifact: OrderProposalArtifact;
  event?: DeskEvent;
}

/** Where the order cards of a call wait for the user. */
export interface CallCards {
  /** The same order and saved origin must be used in both locations. */
  orders: ReadonlyMap<string, CallOrder>;
  conflictingOrders: ReadonlySet<string>;
  /** The cards that wait below the conversation, newest first. The feed shows a short line in their place. */
  pinned: OrderProposalArtifact[];
  /** The artifact IDs of `pinned`. */
  pinnedIds: ReadonlySet<string>;
  /** The artifact IDs of cards that wait in the conversation and can move below it. */
  movableIds: ReadonlySet<string>;
  /** The newest card that waits, in either place. */
  newestId: string | null;
  setPlacement: (placement: CardPlacement) => void;
}

const NO_IDS: ReadonlySet<string> = new Set();
export const NO_CALL_CARDS: CallCards = {
  orders: new Map(),
  conflictingOrders: NO_IDS,
  pinned: [],
  pinnedIds: NO_IDS,
  movableIds: NO_IDS,
  newestId: null,
  setPlacement: () => undefined,
};

function readPlacement(): CardPlacement {
  try {
    return localStorage.getItem(PLACEMENT_STORAGE_KEY) === 'chat' ? 'chat' : 'call';
  } catch {
    return 'call';
  }
}

/** A timer takes at most this delay; a later expiry is checked again then. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The current time, updated when the next of `times` passes. */
function useNowUntil(times: number[]): number {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(...times.filter((time) => time > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(next - Date.now(), 0) + 1, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [next, now]);
  return now;
}

/** On a screen this short, for example a phone on its side, a card below the conversation would cover it. */
const SHORT_SCREEN = '(max-height: 500px)';

const isOrder = (artifact: DeskArtifact): artifact is OrderProposalArtifact => (
  artifact.artifact_type === 'order_proposal'
);

/** When an order expires, or never. */
const expiryOf = (artifact: OrderProposalArtifact) => (
  artifact.expires_at ? Date.parse(artifact.expires_at) : Number.POSITIVE_INFINITY
);

/**
 * The order proposals of the newest call that still wait for the user. They
 * stay below the conversation, also after the call ends, until the user
 * settles them or they expire; or, when the user prefers it, in the
 * conversation. A settled card is only in the conversation, as its record.
 */
export function useCallCards(
  liveArtifacts: DeskArtifact[],
  events: DeskEvent[],
  enabled: boolean,
  priorOrders?: ReadonlyMap<string, OrderProposalArtifact>,
): CallCards {
  const { proposals } = useDeskLive();
  const [placement, setPlacementState] = useState(readPlacement);
  const short = useMediaQuery(SHORT_SCREEN);
  const live = useMemo(() => new Map(liveArtifacts.filter(isOrder).map(card => [card.artifact_id, card])), [liveArtifacts]);
  const { matched, conflictingOrders } = useMemo(() => {
    const matched = new Map<string, CallOrder>();
    for (const [id, artifact] of live) matched.set(id, { artifact });
    const conflictingOrders = new Set<string>();
    if (!live.size && !priorOrders?.size) return { matched, conflictingOrders };
    for (const event of events) {
      if (event.mode !== 'call') continue;
      for (const saved of event.artifacts) {
        if (!isOrder(saved)) continue;
        const current = live.get(saved.artifact_id) ?? priorOrders?.get(saved.artifact_id);
        if (!current) continue;
        // A saved withdrawal must remove a pending pin. Conversely, a delayed
        // pending read must not reopen an order that the gateway withdrew.
        const matches = saved.proposal_id === current.proposal_id && sameTerms(current, saved);
        if (!matches && saved.status === 'pending') conflictingOrders.add(saved.proposal_id);
        const withdrawn = matches && saved.status === 'pending' && current.status !== 'pending';
        matched.set(saved.artifact_id, { artifact: withdrawn ? current : saved, event });
      }
    }
    return { matched, conflictingOrders };
  }, [events, live, priorOrders]);
  const now = useNowUntil(Array.from(matched.values(), ({ artifact }) => expiryOf(artifact)));

  const setPlacement = useCallback((next: CardPlacement) => {
    setPlacementState(next);
    try {
      localStorage.setItem(PLACEMENT_STORAGE_KEY, next);
    } catch {
      // Without storage the choice lasts until the Desk closes.
    }
  }, []);

  return useMemo(() => {
    if (!matched.size) return NO_CALL_CARDS;
    const orders = new Map(matched);
    const waiting: OrderProposalArtifact[] = [];
    for (const [id, order] of matched) {
      const { artifact } = order;
      if (artifact.status !== 'pending') continue;
      if (expiryOf(artifact) <= now) {
        orders.set(id, { ...order, artifact: { ...artifact, status: 'expired' } });
      } else if (enabled && live.has(id) && !conflictingOrders.has(artifact.proposal_id)
        && (proposals.get(artifact.proposal_id)?.status ?? 'pending') === 'pending') {
        waiting.push(artifact);
      }
    }
    waiting.reverse();
    const newestId = waiting[0]?.artifact_id ?? null;
    const common = { orders, conflictingOrders, newestId, setPlacement };
    if (short) return { ...NO_CALL_CARDS, ...common };
    const ids = new Set(waiting.map((artifact) => artifact.artifact_id));
    return placement === 'call'
      ? { ...common, pinned: waiting, pinnedIds: ids, movableIds: NO_IDS }
      : { ...common, pinned: [], pinnedIds: NO_IDS, movableIds: ids };
  }, [live, matched, conflictingOrders, proposals, placement, enabled, short, now, setPlacement]);
}
