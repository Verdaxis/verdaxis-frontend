// What the closed desktop launcher needs to know about the proactive feed.
//
// The launcher is on every workspace page, so this module imports only the
// transport, not the whole Desk client.

import type { DeskArtifact, DeskEvent } from './deskTypes';
import { DESK_BASE_PATH, deskFetch } from './deskTransport';

/** More unread updates than this show as the same dot. */
const RECENT_UPDATES = 20;

export type DeskUpdate = Pick<DeskEvent, 'id' | 'seq' | 'artifacts'>;

/** The newest updates of the user's feed, newest first. */
export async function fetchDeskUpdates(signal: AbortSignal): Promise<DeskUpdate[]> {
  const page = await deskFetch<{ items?: DeskUpdate[] }>(`${DESK_BASE_PATH}/feed?limit=${RECENT_UPDATES}`, {
    signal, cache: 'no-store',
  });
  return (page.items ?? []).filter(item => typeof item.id === 'string' && Number.isSafeInteger(item.seq)
    && Array.isArray(item.artifacts));
}

/** Updates that lose their value if the user sees them late. Every other one gives only a dot. */
export type UrgentUpdate = 'match' | 'booking' | 'price' | 'spread' | 'order';

function urgencyOf(card: DeskArtifact): UrgentUpdate | undefined {
  switch (card.artifact_type) {
    case 'booking_reminder': return 'booking';
    case 'execution_receipt': return 'order';
    case 'spread_monitor': return card.kind === 'crossing' || card.kind === 'book_crossing' ? 'spread' : undefined;
    case 'proactive_opportunity':
      if (card.trigger_kind === 'match_approval') return 'match';
      return card.trigger_kind === 'price_below' || card.trigger_kind === 'price_above' ? 'price' : undefined;
    default: return undefined;
  }
}

export function urgentUpdate(update: DeskUpdate): UrgentUpdate | undefined {
  for (const card of update.artifacts) {
    const urgency = urgencyOf(card);
    if (urgency) return urgency;
  }
  return undefined;
}
