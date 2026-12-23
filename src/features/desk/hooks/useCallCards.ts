import { useCallback, useEffect, useMemo, useState } from 'react';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import type { DeskArtifact, OrderProposalArtifact } from '../api/deskTypes';
import { useDeskLive } from './useDeskLive';

const PLACEMENT_STORAGE_KEY = 'verdaxis_velaCards';

type CardPlacement = 'call' | 'chat';

/** Where the order cards of a call wait for the user. */
export interface CallCards {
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
export function useCallCards(liveArtifacts: DeskArtifact[]): CallCards {
  const { proposals } = useDeskLive();
  const [placement, setPlacementState] = useState(readPlacement);
  const short = useMediaQuery(SHORT_SCREEN);
  const orders = useMemo(() => liveArtifacts.filter(isOrder), [liveArtifacts]);
  const now = useNowUntil(orders.map(expiryOf));

  const setPlacement = useCallback((next: CardPlacement) => {
    setPlacementState(next);
    try {
      localStorage.setItem(PLACEMENT_STORAGE_KEY, next);
    } catch {
      // Without storage the choice lasts until the Desk closes.
    }
  }, []);

  return useMemo(() => {
    const waiting = orders.filter((artifact) => (
      artifact.status === 'pending'
      && (proposals.get(artifact.proposal_id)?.status ?? 'pending') === 'pending'
      && !(expiryOf(artifact) <= now)
    )).reverse();
    const newestId = waiting[0]?.artifact_id ?? null;
    if (short) return { ...NO_CALL_CARDS, newestId, setPlacement };
    const ids = new Set(waiting.map((artifact) => artifact.artifact_id));
    return placement === 'call'
      ? { pinned: waiting, pinnedIds: ids, movableIds: NO_IDS, newestId, setPlacement }
      : { pinned: [], pinnedIds: NO_IDS, movableIds: ids, newestId, setPlacement };
  }, [orders, proposals, placement, short, now, setPlacement]);
}
