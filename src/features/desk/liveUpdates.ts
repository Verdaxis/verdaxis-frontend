// What the live feed stream has told the Desk since it opened.
//
// The stream runs in the Desk shell, but its news is shown by views that a tab
// switch mounts and unmounts: the feed of the Desk tab, the proposal cards and
// the Mandates panel. This store keeps the news for them. It holds:
// - the proactive feed events, newest page first loaded from `GET /feed` and
//   then added from the stream;
// - the latest stored state of each proposal that the stream reported;
// - a revision number per resource, which increases when the server may have
//   changed the proposals or the mandates, so a panel that shows them reloads.
// It holds one signed-in user's data, so it forgets everything on sign-out
// and on an identity change.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskEvent, DeskProposal } from './api/deskTypes';

export type LiveResource = 'proposals' | 'mandates';

export interface DeskLiveSnapshot {
  /** Proactive feed events, without repeats, oldest first. */
  feedEvents: DeskEvent[];
  proposals: ReadonlyMap<string, DeskProposal>;
  revisions: Readonly<Record<LiveResource, number>>;
}

export interface DeskLiveStore {
  getSnapshot: () => DeskLiveSnapshot;
  /** Adds feed events that the store does not hold yet. */
  addFeedEvents: (events: DeskEvent[]) => void;
  /** Records the stored state of a proposal that the server reported. */
  applyProposal: (proposal: DeskProposal) => void;
  /** Marks a resource as possibly changed on the server. */
  invalidate: (resource: LiveResource) => void;
  subscribe: (listener: () => void) => () => void;
  clear: () => void;
}

const timeOf = (event: DeskEvent) => {
  const time = Date.parse(event.created_at);
  return Number.isNaN(time) ? 0 : time;
};

/**
 * Puts events in time order. Events of one thread keep their sequence order
 * when two of them have the same time.
 */
export function compareEvents(left: DeskEvent, right: DeskEvent): number {
  const byTime = timeOf(left) - timeOf(right);
  if (byTime !== 0) return byTime;
  if (left.thread_id === right.thread_id) return left.seq - right.seq;
  return 0;
}

/** The events of both lists without repeats, in time order. The first list wins a repeat. */
export function mergeFeedEvents(current: DeskEvent[], incoming: DeskEvent[]): DeskEvent[] {
  const known = new Set(current.map((event) => event.id));
  const added = incoming.filter((event) => {
    if (known.has(event.id)) return false;
    known.add(event.id);
    return true;
  });
  if (added.length === 0) return current;
  return [...current, ...added].sort(compareEvents);
}

const EMPTY_SNAPSHOT: DeskLiveSnapshot = {
  feedEvents: [],
  proposals: new Map(),
  revisions: { proposals: 0, mandates: 0 },
};

export function createDeskLiveStore(): DeskLiveStore {
  let snapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();

  /** Replaces the snapshot with a new object, so React sees the change. */
  const write = (next: DeskLiveSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => snapshot,
    addFeedEvents: (events) => {
      const feedEvents = mergeFeedEvents(snapshot.feedEvents, events);
      if (feedEvents !== snapshot.feedEvents) write({ ...snapshot, feedEvents });
    },
    applyProposal: (proposal) => {
      const proposals = new Map(snapshot.proposals);
      proposals.set(proposal.id, proposal);
      write({ ...snapshot, proposals });
    },
    invalidate: (resource) => {
      const revisions = { ...snapshot.revisions, [resource]: snapshot.revisions[resource] + 1 };
      write({ ...snapshot, revisions });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => {
      if (snapshot === EMPTY_SNAPSHOT) return;
      write(EMPTY_SNAPSHOT);
    },
  };
}

/** The store that the Desk shares across its tabs for the signed-in user. */
export const deskLiveStore = createDeskLiveStore();

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, deskLiveStore.clear);
  }
}
