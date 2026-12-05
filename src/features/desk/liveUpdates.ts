// What the live feed stream has told the Desk since it opened.
//
// The stream runs in the Desk shell, but its news is shown by views that a tab
// switch mounts and unmounts: the feed of the Desk tab, the proposal cards and
// the Mandates panel. This store keeps the news for them. It holds:
// - the proactive feed events, newest page first loaded from `GET /feed` and
//   then added from the stream;
// - the latest stored state of each proposal that the stream reported or that
//   a read after a gap or a receipt brought, so a proposal card in the thread
//   shows a confirmation made elsewhere, also after it mounts again;
// - a revision number per resource, which increases when the server may have
//   changed the proposals or the mandates, so a panel that shows them reloads;
// - the recovery checkpoint of the feed: whether a feed read has completed,
//   and the newest event of the last complete one (none for an empty feed).
//   A read after a gap goes back to it. Before the first complete read, it
//   holds where a gap started: a stream that had opened closed, or the stream
//   view unmounted because the drawer closed, also when its stream never
//   opened, and the oldest event that the stream delivered before then. The
//   stream view unmounts with the drawer, so this mark stays here;
// - the single-order proposals that a mounted card shows as pending, so a
//   read after a gap can ask for one that the newest page of proposals misses,
//   and so the feed stream can ask for a card that mounts after that read.
// It holds one signed-in user's data, so it forgets the data on sign-out and
// on an identity change. The proposals that cards show belong to the mounted
// cards, which remove them when they unmount.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskEvent, DeskProposal } from './api/deskTypes';

export type LiveResource = 'proposals' | 'mandates';

/**
 * A stream that had opened closed, or the stream view unmounted, before the
 * first complete feed read. It holds the oldest event that the stream
 * delivered before then, or nothing when it delivered none, so nothing marks
 * where the gap starts.
 */
export interface FeedGapBeforeFirstRead {
  oldestStreamed: DeskEvent | undefined;
}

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
  /**
   * Records the stored states of a read of the proposals. A read can be older
   * than a state the store holds, and only a pending proposal changes, so a
   * proposal that is no longer pending never goes back to pending.
   */
  applyProposals: (proposals: readonly DeskProposal[]) => void;
  /** True after a feed read completed, also one of an empty feed. */
  isFeedInitialized: () => boolean;
  /** The newest event of the last complete feed read, or null before one ended or for an empty feed. */
  getFeedCheckpoint: () => string | null;
  /** Records a complete feed read and its newest event, or null for an empty feed. */
  setFeedCheckpoint: (eventId: string | null) => void;
  /** The gap before the first complete feed read, or null when none was recorded. */
  getFeedGapBeforeFirstRead: () => FeedGapBeforeFirstRead | null;
  /**
   * Records that a stream that had opened closed, or that the stream view
   * unmounted, with the oldest feed event that the store holds. Does nothing
   * after a complete feed read, or when a gap is recorded already: an event
   * that the stream delivers later is newer than that gap, so it does not
   * mark its start.
   */
  recordFeedGapBeforeFirstRead: () => void;
  /**
   * Records that a card shows a proposal as pending. Returns the function
   * that removes the record; a proposal stays recorded while any card shows it.
   */
  watchProposal: (proposalId: string) => () => void;
  /** The proposals that a mounted card shows as pending. */
  watchedProposalIds: () => string[];
  /**
   * Calls `listener` with each proposal that a card starts to show as pending
   * when no other card shows it. Returns the function that removes the listener.
   */
  subscribeWatches: (listener: (proposalId: string) => void) => () => void;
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
 * Puts the events of one thread in order, oldest first, by `seq`. The server
 * gives `seq` in commit order while it holds the thread lock; `created_at` is
 * the start of the writing transaction, so a late commit can have an older
 * time than an event before it. The feed is one thread, and `GET /feed` pages
 * it in this order.
 *
 * Events of different threads are ordered by `thread_id`. That has no meaning
 * for a reader, but it keeps this a strict weak ordering: comparing by `seq`
 * within a thread and by time across threads can make a cycle, which breaks
 * `Array.prototype.sort`. Use `mergeFeedEvents` to show threads together in
 * time order.
 */
export function compareEvents(left: DeskEvent, right: DeskEvent): number {
  if (left.thread_id !== right.thread_id) return left.thread_id < right.thread_id ? -1 : 1;
  return left.seq - right.seq;
}

/**
 * True when the next event of one thread comes before the next event of
 * another thread: the older time first, and the lower `thread_id` on a tie.
 */
const isEarlierHead = (left: DeskEvent, right: DeskEvent): boolean => {
  const timeDifference = timeOf(left) - timeOf(right);
  if (timeDifference !== 0) return timeDifference < 0;
  return left.thread_id < right.thread_id;
};

/**
 * Puts events of one or more threads in one timeline, oldest first. Each
 * thread stays in `seq` order. The threads are interleaved by a merge that
 * takes, at each step, the earliest next event of all threads (see
 * `isEarlierHead`). The result does not depend on the order of `events`.
 */
function orderTimeline(events: readonly DeskEvent[]): DeskEvent[] {
  const threads = new Map<string, DeskEvent[]>();
  for (const event of events) {
    const thread = threads.get(event.thread_id);
    if (thread) thread.push(event);
    else threads.set(event.thread_id, [event]);
  }
  const queues = [...threads.values()].map((thread) => thread.sort(compareEvents));
  if (queues.length === 1) return queues[0];

  // The index of the next event that each thread has not yet put in the timeline.
  const nextIndexes = queues.map(() => 0);
  const timeline: DeskEvent[] = [];
  while (timeline.length < events.length) {
    let earliest = -1;
    queues.forEach((queue, queueIndex) => {
      const head = queue[nextIndexes[queueIndex]];
      if (head === undefined) return;
      if (earliest === -1 || isEarlierHead(head, queues[earliest][nextIndexes[earliest]])) earliest = queueIndex;
    });
    timeline.push(queues[earliest][nextIndexes[earliest]]);
    nextIndexes[earliest] += 1;
  }
  return timeline;
}

/** The events of both lists without repeats, in the order of `orderTimeline`. The first list wins a repeat. */
export function mergeFeedEvents(current: DeskEvent[], incoming: DeskEvent[]): DeskEvent[] {
  const known = new Set(current.map((event) => event.id));
  const added = incoming.filter((event) => {
    if (known.has(event.id)) return false;
    known.add(event.id);
    return true;
  });
  if (added.length === 0) return current;
  return orderTimeline([...current, ...added]);
}

const EMPTY_SNAPSHOT: DeskLiveSnapshot = {
  feedEvents: [],
  proposals: new Map(),
  revisions: { proposals: 0, mandates: 0 },
};

/** True when a read of `incoming` tells something new about the `known` state of the same proposal. */
const isNewerState = (known: DeskProposal | undefined, incoming: DeskProposal) => {
  if (!known) return true;
  if (known.status !== 'pending' && incoming.status === 'pending') return false;
  return known.status !== incoming.status || (known.order_id ?? null) !== (incoming.order_id ?? null);
};

export function createDeskLiveStore(): DeskLiveStore {
  let snapshot = EMPTY_SNAPSHOT;
  // Not part of the snapshot: no view renders them.
  let feedInitialized = false;
  let feedCheckpoint: string | null = null;
  let feedGapBeforeFirstRead: FeedGapBeforeFirstRead | null = null;
  // The number of mounted cards that show each proposal as pending.
  const watchCounts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const watchListeners = new Set<(proposalId: string) => void>();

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
    applyProposals: (incoming) => {
      const changed = incoming.filter((proposal) => isNewerState(snapshot.proposals.get(proposal.id), proposal));
      if (changed.length === 0) return;
      const proposals = new Map(snapshot.proposals);
      for (const proposal of changed) proposals.set(proposal.id, proposal);
      write({ ...snapshot, proposals });
    },
    isFeedInitialized: () => feedInitialized,
    getFeedCheckpoint: () => feedCheckpoint,
    setFeedCheckpoint: (eventId) => {
      feedInitialized = true;
      feedCheckpoint = eventId;
      feedGapBeforeFirstRead = null;
    },
    getFeedGapBeforeFirstRead: () => feedGapBeforeFirstRead,
    recordFeedGapBeforeFirstRead: () => {
      if (feedInitialized || feedGapBeforeFirstRead !== null) return;
      feedGapBeforeFirstRead = { oldestStreamed: snapshot.feedEvents[0] };
    },
    watchProposal: (proposalId) => {
      const count = watchCounts.get(proposalId) ?? 0;
      watchCounts.set(proposalId, count + 1);
      if (count === 0) {
        for (const listener of watchListeners) listener(proposalId);
      }
      let watching = true;
      return () => {
        if (!watching) return;
        watching = false;
        const count = (watchCounts.get(proposalId) ?? 1) - 1;
        if (count > 0) watchCounts.set(proposalId, count);
        else watchCounts.delete(proposalId);
      };
    },
    watchedProposalIds: () => [...watchCounts.keys()],
    subscribeWatches: (listener) => {
      watchListeners.add(listener);
      return () => watchListeners.delete(listener);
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
      feedInitialized = false;
      feedCheckpoint = null;
      feedGapBeforeFirstRead = null;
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
