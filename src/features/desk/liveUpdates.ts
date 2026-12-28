// Proposal outcomes and feed events shared by the Desk tabs.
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
// The feed and its watches belong to one account, organization and role.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskEvent, DeskProposal, OrderProposalArtifact } from './api/deskTypes';
import { sameTerms } from './api/proposalTerms';
import type { LadderStatusStore } from './ladderStatus';
import { onDeskLiveOwnerChange } from './liveOwner';

export type LiveResource = 'proposals' | 'mandates';

/** A Desk notification names an event, or an artifact inside that event. */
export function deepLinkedEventId(search: string): string | null {
  return new URLSearchParams(search).get('event')?.trim() || null;
}

export const matchesDeepLink = (event: DeskEvent, linkedId: string | null): boolean => (
  linkedId !== null
  && (event.id === linkedId || event.artifacts.some((artifact) => artifact.artifact_id === linkedId))
);

/**
 * A stream that had opened closed, or the stream view unmounted, before the
 * first complete feed read. It holds the oldest event that the stream
 * delivered before then, or nothing when it delivered none, so nothing marks
 * where the gap starts.
 */
export interface FeedGapBeforeFirstRead {
  oldestStreamed: DeskEvent | undefined;
}

/** The oldest end of the continuous feed. A notification can add a
 * separate, much older event without changing this position. */
export interface FeedBoundary {
  anchor: DeskEvent;
  before: string;
  request?: AbortController;
  error: boolean;
}

export type PendingOrderAction = 'confirm' | 'discard';

/** A write may have committed even while the proposal still appears pending. */
export interface UnresolvedOrder {
  action: PendingOrderAction;
  status: 'unavailable' | 'pending' | 'has_order' | 'unlinked';
  /** Bind a restored chat card to the exact event that carried the signal. */
  origin?: { thread: string; event: string };
  checking: boolean;
  /** Preserve the exact review across tab changes, including a failed verification. */
  reviewed?: OrderProposalArtifact | DeskProposal;
  changed?: boolean;
  /** A same-key order rejected by the server's exact request-hash comparison. */
  orderMismatch?: boolean;
  reconcileRefusal?: 'missing' | 'refused';
  /** Only supplied by the latest successful check of a pending proposal. */
  proposal?: DeskProposal;
}

/** A restored approval has a stronger identity than a proposal ID alone.
 * A stale list or stream must never clear it with another event's receipt. */
export function matchesOrderOrigin(row: DeskProposal, origin?: UnresolvedOrder['origin']): boolean {
  return !origin || (row.thread_id === origin.thread && row.event_id === origin.event && row.kind === 'single_order');
}

interface OrderAction {
  action: PendingOrderAction;
  origin?: UnresolvedOrder['origin'];
  /** A signed review must see even a same-status change that the outcome cache skips. */
  observe?: (proposal: DeskProposal) => void;
}

export interface DeskLiveSnapshot {
  unresolvedOrders: ReadonlyMap<string, UnresolvedOrder>;
  orderActions: ReadonlyMap<string, OrderAction>;
  /** Proactive feed events, without repeats, oldest first. */
  feedEvents: DeskEvent[];
  earlierFeed?: FeedBoundary;
  /** The notification that could not be retrieved by ID, if any. */
  unavailableLinkedId: string | null;
  proposals: ReadonlyMap<string, DeskProposal>;
  revisions: Readonly<Record<LiveResource, number>>;
}

export interface DeskLiveStore {
  getSnapshot: () => DeskLiveSnapshot;
  setUnresolvedOrder: (id: string, state?: UnresolvedOrder) => void;
  /** Reserve all the targeted proposals together, including individual ladder legs. */
  beginOrderAction: (ids: string[], action: PendingOrderAction, observe?: OrderAction['observe'], origin?: OrderAction['origin']) => (() => void) | null;
  /** Adds feed events that the store does not hold yet. */
  addFeedEvents: (events: DeskEvent[], source?: 'link') => void;
  /** Commit only if this is still the same account and read. */
  replaceEarlierFeed: (expected: FeedBoundary, next: FeedBoundary | undefined, merged?: DeskEvent[]) => boolean;
  getColdFeedAnchor: () => DeskEvent | undefined;
  setUnavailableLinkedId: (id: string | null) => void;
  /** True if an action response or stream update changed the known outcome. */
  applyProposal: (proposal: DeskProposal) => boolean;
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
  setFeedCheckpoint: (eventId: string | null, earlier?: FeedBoundary) => void;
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
const isEarlierHead = (left: DeskEvent, right: DeskEvent, leftTime = timeOf(left), rightTime = timeOf(right)): boolean => {
  if (leftTime !== rightTime) return leftTime < rightTime;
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

function orderedThread(events: DeskEvent[]): boolean {
  return events.every((event, i) => event.thread_id === events[0].thread_id
    && Number.isSafeInteger(event.seq) && (!i || event.seq > events[i - 1].seq));
}

/** The open chat stays put as alerts arrive. Index that snapshot once, and
 * merge the two ordered threads without reparsing the whole chat per alert. */
export function prepareChatTimeline(chat: DeskEvent[]) {
  const fallback = (feed: DeskEvent[]) => mergeFeedEvents(chat, feed);
  if (!chat.length || !orderedThread(chat)) return fallback;
  const ids = new Set(chat.map(event => event.id));
  const times = chat.map(timeOf);

  return (feed: DeskEvent[]): DeskEvent[] => {
    if (!feed.length) return chat;
    if (feed[0].thread_id === chat[0].thread_id || !orderedThread(feed)) return fallback(feed);
    const seen = new Set<string>();
    const timeline: DeskEvent[] = [];
    let next = 0;
    for (const alert of feed) {
      if (ids.has(alert.id) || seen.has(alert.id)) continue;
      seen.add(alert.id);
      const time = timeOf(alert);
      while (next < chat.length && isEarlierHead(chat[next], alert, times[next], time)) timeline.push(chat[next++]);
      timeline.push(alert);
    }
    if (!seen.size) return chat;
    while (next < chat.length) timeline.push(chat[next++]);
    return timeline;
  };
}

const EMPTY_SNAPSHOT: DeskLiveSnapshot = {
  feedEvents: [],
  unavailableLinkedId: null,
  proposals: new Map(),
  orderActions: new Map(),
  unresolvedOrders: new Map(),
  revisions: { proposals: 0, mandates: 0 },
};

const placed = (p: DeskProposal) => p.status === 'confirmed' || p.status === 'auto_executed';

// A key collision alone is not proof that this particular draft was placed.
export function needsOrderRecovery(row: DeskProposal | OrderProposalArtifact): boolean {
  return row.order_recovery_required === true && row.order_id == null
    && (row.status === 'pending' || row.status === 'expired' || row.status === 'rejected');
}

// A history overlap can race a confirmation that was admitted before
// expiry. Keep the actual receipt or a recovery warning in either order
// of arrival. A stale pending row cannot reactivate an expired proposal.
export function displayedOrder(current: DeskProposal | OrderProposalArtifact, live?: DeskProposal) {
  if (!live) return current;
  if (current.status === 'pending') return live;
  if (current.order_id || (current.status !== 'expired' && current.status !== 'rejected')) return current;
  if (placed(live) && live.order_id && (needsOrderRecovery(current) || sameTerms(current, live))) return live;
  if (needsOrderRecovery(live) && !needsOrderRecovery(current) && sameTerms(current, live)) {
    return { ...current, order_recovery_required: true };
  }
  return current;
}

// Expiry is derived from a pending row. Only an actual placement or a
// committed discard can resolve uncertainty about an interrupted write.
export function settledOrder(proposal: DeskProposal): boolean {
  if (proposal.status === 'rejected') return proposal.order_id == null && !needsOrderRecovery(proposal);
  return placed(proposal) && typeof proposal.order_id === 'string' && !!proposal.order_id.trim();
}

// A late message cannot undo a placement or a discard. A reconciled order
// can still supply its ID. Expiry is derived, so a current stream update
// can correct it even when an older list could not.
function isNewerState(known: DeskProposal | undefined, incoming: DeskProposal, current = false) {
  if (!known) return true;
  if (known.status === incoming.status && needsOrderRecovery(incoming) && !needsOrderRecovery(known)) return true;
  if (known.status === incoming.status) return placed(incoming) && !known.order_id && Boolean(incoming.order_id);
  if (placed(known)) return false;
  if (known.status === 'rejected') return placed(incoming) && Boolean(incoming.order_id);
  return incoming.status !== 'pending' || (current && known.status === 'expired');
}

/** The same settlement can arrive by both POST and stream, in either order. */
export function publishProposalUpdate(proposal: DeskProposal, live: DeskLiveStore, ladders: LadderStatusStore) {
  const changed = live.applyProposal(proposal);
  // The status can stay pending while a quantity or limit changes. The
  // ladder must still compare those terms against the reviewed rows.
  if (proposal.ladder_group_id && (changed || (proposal.status === 'pending'
    && live.getSnapshot().proposals.get(proposal.id)?.status === 'pending'))) {
    ladders.applyProposals([proposal], ladders.beginRead());
  }
  if (changed) live.invalidate('proposals');
}

export function createDeskLiveStore(): DeskLiveStore {
  let snapshot = EMPTY_SNAPSHOT;
  // Not part of the snapshot: no view renders them.
  let feedInitialized = false;
  let feedCheckpoint: string | null = null;
  let feedGapBeforeFirstRead: FeedGapBeforeFirstRead | null = null;
  let coldAnchor: DeskEvent | undefined;
  // The number of mounted cards that show each proposal as pending.
  let watchCounts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const watchListeners = new Set<(proposalId: string) => void>();

  /** Replaces the snapshot with a new object, so React sees the change. */
  const write = (next: DeskLiveSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const writeFeed = (feedEvents: DeskEvent[], earlierFeed: FeedBoundary | undefined) => {
    if (feedEvents === snapshot.feedEvents && earlierFeed === snapshot.earlierFeed) return;
    const missing = snapshot.unavailableLinkedId;
    const recovered = missing && feedEvents.some((event) => matchesDeepLink(event, missing));
    write({ ...snapshot, feedEvents, earlierFeed, unavailableLinkedId: recovered ? null : missing });
  };

  const belongsToApproval = (row: DeskProposal) => {
    const check = snapshot.unresolvedOrders.get(row.id);
    if (check?.origin) return matchesOrderOrigin(row, check.origin);
    // Older direct responses can omit the event ID. Recovery always needs it.
    const origin = snapshot.orderActions.get(row.id)?.origin;
    return !origin || (row.event_id == null ? row.thread_id === origin.thread : matchesOrderOrigin(row, origin));
  };

  const writeProposals = (proposals: Map<string, DeskProposal>) => {
    let unresolved: Map<string, UnresolvedOrder> | undefined;
    for (const id of snapshot.unresolvedOrders.keys()) {
      const proposal = proposals.get(id);
      if (proposal && settledOrder(proposal)) {
        unresolved ??= new Map(snapshot.unresolvedOrders);
        unresolved.delete(id);
      }
    }
    write({ ...snapshot, proposals, unresolvedOrders: unresolved ?? snapshot.unresolvedOrders });
  };

  return {
    getSnapshot: () => snapshot,
    setUnresolvedOrder: (id, state) => {
      const unresolvedOrders = new Map(snapshot.unresolvedOrders);
      if (state) unresolvedOrders.set(id, state);
      else unresolvedOrders.delete(id);
      let proposals = snapshot.proposals;
      const known = proposals.get(id);
      if (known && !matchesOrderOrigin(known, state?.origin)) {
        // The list can win the initial race with history. A foreign receipt
        // would otherwise hide the warning and outrank the next exact read.
        const filtered = new Map(proposals);
        filtered.delete(id);
        proposals = filtered;
      }
      write({ ...snapshot, proposals, unresolvedOrders });
    },
    beginOrderAction: (ids, action, observe, origin) => {
      if (ids.some(id => {
        const check = snapshot.unresolvedOrders.get(id);
        if (snapshot.orderActions.has(id)) return true;
        if (!check) return false;
        // A pending read permits only the same explicit action. A discard
        // refused because an order exists can only be reconciled by confirm.
        const allowed = check.status === 'has_order' || check.status === 'unlinked' ? 'confirm' : check.action;
        return check.checking || check.orderMismatch || !check.proposal || check.status === 'unavailable' || action !== allowed;
      })) return null;
      const claim = { action, observe, origin };
      const pending = new Map(snapshot.orderActions);
      for (const id of ids) pending.set(id, claim);
      if (ids.length) write({ ...snapshot, orderActions: pending });
      return () => {
        // A response from before sign-out must never release a new claim.
        if (!ids.length || snapshot.orderActions.get(ids[0]) !== claim) return;
        const rest = new Map(snapshot.orderActions);
        for (const id of ids) rest.delete(id);
        write({ ...snapshot, orderActions: rest });
      };
    },
    addFeedEvents: (events, source) => {
      if (!feedInitialized && source !== 'link') {
        for (const event of events) {
          if (!coldAnchor || compareEvents(event, coldAnchor) < 0) coldAnchor = event;
        }
      }
      writeFeed(mergeFeedEvents(snapshot.feedEvents, events), snapshot.earlierFeed);
    },
    getColdFeedAnchor: () => coldAnchor,
    replaceEarlierFeed: (expected, next, merged = snapshot.feedEvents) => {
      if (snapshot.earlierFeed !== expected) return false;
      writeFeed(merged, next);
      return true;
    },
    setUnavailableLinkedId: (unavailableLinkedId) => {
      if (unavailableLinkedId !== snapshot.unavailableLinkedId) write({ ...snapshot, unavailableLinkedId });
    },
    applyProposal: (proposal) => {
      if (!belongsToApproval(proposal)) return false;
      snapshot.orderActions.get(proposal.id)?.observe?.(proposal);
      if (!isNewerState(snapshot.proposals.get(proposal.id), proposal, true)) return false;
      const proposals = new Map(snapshot.proposals);
      proposals.set(proposal.id, proposal);
      writeProposals(proposals);
      return true;
    },
    applyProposals: (incoming) => {
      // Compare against earlier rows from this response as well as the
      // snapshot, so an overlapping page cannot undo its own settlement.
      let updates: Map<string, DeskProposal> | undefined;
      for (const proposal of incoming) {
        if (!belongsToApproval(proposal)) continue;
        snapshot.orderActions.get(proposal.id)?.observe?.(proposal);
        if (!isNewerState((updates ?? snapshot.proposals).get(proposal.id), proposal)) continue;
        updates ??= new Map(snapshot.proposals);
        updates.set(proposal.id, proposal);
      }
      if (updates) writeProposals(updates);
    },
    isFeedInitialized: () => feedInitialized,
    getFeedCheckpoint: () => feedCheckpoint,
    setFeedCheckpoint: (eventId, earlier) => {
      const first = !feedInitialized;
      feedInitialized = true;
      feedCheckpoint = eventId;
      feedGapBeforeFirstRead = null;
      coldAnchor = undefined;
      // Reconnects move only the newest checkpoint. Their overlapping page
      // must never rewind or erase a reader's older cursor.
      if (first && earlier) writeFeed(snapshot.feedEvents, earlier);
    },
    getFeedGapBeforeFirstRead: () => feedGapBeforeFirstRead,
    recordFeedGapBeforeFirstRead: () => {
      if (feedInitialized || feedGapBeforeFirstRead !== null) return;
      feedGapBeforeFirstRead = { oldestStreamed: coldAnchor };
    },
    watchProposal: (proposalId) => {
      const watches = watchCounts;
      const count = watchCounts.get(proposalId) ?? 0;
      watchCounts.set(proposalId, count + 1);
      if (count === 0) {
        for (const listener of watchListeners) listener(proposalId);
      }
      let watching = true;
      return () => {
        if (!watching || watches !== watchCounts) return;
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
      snapshot.earlierFeed?.request?.abort();
      // Cleanup of old cards can run after the next account has subscribed.
      watchCounts = new Map();
      feedInitialized = false;
      feedCheckpoint = null;
      feedGapBeforeFirstRead = null;
      coldAnchor = undefined;
      if (snapshot === EMPTY_SNAPSHOT) return;
      write(EMPTY_SNAPSHOT);
    },
  };
}

/** The store that the Desk shares across its tabs for the signed-in user. */
export const deskLiveStore = createDeskLiveStore();
onDeskLiveOwnerChange(deskLiveStore.clear);

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, deskLiveStore.clear);
  }
}
