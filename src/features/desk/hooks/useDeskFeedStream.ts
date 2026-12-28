// The live proactive feed: `GET /api/desk/feed/stream?stream_token=...`.
//
// An `EventSource` cannot send an `Authorization` header, so each connection
// first gets a short-lived token from the shared `/api/auth/stream-token`
// route, as the voice socket and the market streams do. The stream sends:
// - `proactive_card`   `{ "event": DeskEvent }`, a card the Desk found;
// - `execution_receipt` `{ "event": DeskEvent }`, an order placed for the user;
// - `proposal_updated` `{ "proposal": DeskProposal }`, a proposal whose status changed.
// - `spread_unavailable` `{ "watch_id": UUID }`, an ephemeral signal to discard prices.
// - `spread_changed` `{ "watch_id": UUID }`, a hint to refresh a visible firm comparison.
//
// The connection closes when the view unmounts, when the user signs out or
// changes identity, while the tab is hidden, and while the Desk is paused or
// its proactive features are off. A dropped connection opens again after a
// delay that doubles from 1 s up to 30 s, with a new token each time.
//
// The feed snapshot (`GET /api/desk/feed`) normally starts when the stream
// opens. An event that happens while the snapshot is on its way then arrives
// on the stream, and the store drops the copy that is in both, so no event
// falls between the snapshot and the stream. A complete read records its
// newest event as the recovery checkpoint; a read of an empty feed records
// that the feed is known and empty. After a gap (a dropped stream or a hidden
// tab), the read goes back page by page to that checkpoint, or to the last
// page when the feed was empty. The feed reads run one at a time, so a late
// first snapshot cannot overwrite the checkpoint of a later read. A read that
// fails part way leaves the checkpoint as it was, so the next read goes back
// past the pages that this one added. A read that stops at the page limit
// before the checkpoint keeps the cursor where it stopped and continues from
// it after a short delay; the checkpoint moves only when the whole gap is read.
// Before the first complete read (the first snapshot failed), the store holds
// only the events that the stream delivered; a read then goes back to the
// oldest of them, so a gap after them is not cut to the newest page. When the
// stream closed before the first complete read and before it delivered an
// event, nothing marks where that gap starts, so a read then goes back to the
// last page. An event that the stream delivers after such a gap does not mark
// its start. The mark of such a gap is kept in the live store with the
// checkpoint, so it stays when the drawer closes and this view unmounts; the
// read after the drawer opens again then goes back as far as a read after a
// reconnect does. A view that unmounts before the first complete read marks
// such a gap also when its stream never opened, for example because the token
// request and the read without a stream both failed. A read that is on its way
// when a gap is marked does not end at the newest page: it goes back as far
// as the mark says.
// A stalled handshake falls back to HTTP. Visible sessions finish pending
// pages even without a stream. Opening the stream always checks for a gap.
//
// Each time the stream opens, also the first time (the Desk was closed, so the
// stream did not report anything), the proposals, the mandates and the shown
// ladders are read again: the newest page of proposals updates the proposal
// cards and the ladders, a shown ladder whose pending rows that page misses is
// read by its group, and a single order that a card shows as pending and that
// page misses is read by its ID. When the read of the page fails, each single
// order that a card shows as pending is read by its ID. A card that mounts
// after that read, and that the page missed, is read by its ID at once. A card
// that mounts while the newest read of the page is on its way is read when
// that read ends, also when it fails. At most PROPOSAL_LOOKUP_LIMIT reads by
// ID are on their way at one time; the others wait. A read by ID that is on
// its way when a receipt arrives can hold the state from before the receipt,
// so a pending answer to it is not used and the order is read again.
//
// Each artifact of a streamed or read event must pass the same shape check as
// a voice artifact; one that fails is dropped before it reaches a store.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useDeskLive } from './useDeskLive';
import { mergeEvents } from './mergeEvents';
import type { DeskVisit } from './useDeskNotification';
import { API_URL } from '../../../services/config';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../services/authToken';
import {
  DESK_FEED_STREAM_PATH,
  DeskApiError,
  MARKET_SUPPORT_ACTIVE_CODE,
  isIdentityChangeAbort,
  withDeskDeadline,
  type DeskApi,
} from '../api/deskApi';
import type {
  DeskArtifact,
  DeskCapabilities,
  DeskEvent,
  DeskFeedPage,
  DeskFeedStreamMessage,
  DeskProposal,
} from '../api/deskTypes';
import { withValidArtifacts } from '../api/artifactValidation';
import { notifyMonitorChange, signalledWatch } from '../api/spreadMonitor';
import { PROPOSAL_PAGE_LIMIT, deskLadderStatus, readLadderProposals, type LadderStatusStore } from '../ladderStatus';
import { onDeskLiveOwnerChange } from '../liveOwner';
import {
  compareEvents,
  deepLinkedEventId,
  deskLiveStore,
  matchesDeepLink,
  mergeFeedEvents,
  publishProposalUpdate,
  type DeskLiveStore,
  type FeedBoundary,
  type FeedGapBeforeFirstRead,
} from '../liveUpdates';

/** The first delay before a dropped stream opens again. */
export const FEED_RECONNECT_BASE_MS = 1_000;

/** The longest delay before a dropped stream opens again. */
export const FEED_RECONNECT_MAX_MS = 30_000;

/** How many feed events one page of a resynchronization reads. */
export const FEED_SYNC_PAGE_SIZE = 50;

const FEED_READ_MS = 10_000;
const MONITOR_FEED_INTERVAL_MS = 30_000;
const MONITOR_FOCUS_DEDUP_MS = 2_000;
const MONITOR_FEED_PAGE_SIZE = 10;

/**
 * The most pages that one pass of a resynchronization reads, so one gap does
 * not send a long series of requests at once. A pass that reaches this limit
 * before the checkpoint is not complete: the checkpoint stays, and the next
 * pass continues from the page where this one stopped.
 */
export const FEED_SYNC_MAX_PAGES = 10;

/** The delay before the next pass of a resynchronization that the page limit stopped. */
export const FEED_SYNC_CONTINUE_MS = 1_000;

/** The delay before a failed feed read runs again while the view is visible. */
export const FEED_SYNC_RETRY_MS = 2_000;

/** The most times that a failed feed read runs again before the next open of the stream. */
export const FEED_SYNC_MAX_RETRIES = 5;

/**
 * The most single orders that one refresh reads by their ID, and the most
 * reads by ID that are on their way at one time. A card shows each, so more
 * than this would mean a very long thread; the next refresh reads first the
 * ones that this one left out, and a card that mounts when the limit is
 * reached waits until a read ends.
 */
export const PROPOSAL_LOOKUP_LIMIT = 20;

const STREAM_EVENT_TYPES = [
  'proactive_card', 'execution_receipt', 'proposal_updated', 'spread_unavailable', 'spread_changed',
] as const;

/** Server events that end the stream's authorization; a new token opens it again. */
const AUTH_CONTROL_EVENTS = ['auth_expired', 'auth_revoked'];

const SIGN_OUT_EVENTS = [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout'];

export type FeedStreamStatus = 'off' | 'connecting' | 'open' | 'retrying';

type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** True when the live proactive feed may run: the Desk is on, not paused, and offers proactive features. */
export const feedStreamAllowed = (capabilities: DeskCapabilities | null | undefined): boolean => (
  Boolean(capabilities?.enabled && !capabilities.paused
    && (capabilities.proactive_enabled || (capabilities.role === 'BUYER' && capabilities.watch_mode === 'manual')))
);

// A manually tracked voyage can receive a booking reminder without any
// price monitoring. The shell cannot see watches created in another tab.
export const monitorFeedAllowed = (capabilities: DeskCapabilities | null | undefined) =>
  feedStreamAllowed(capabilities) && capabilities?.role === 'BUYER' && capabilities.watch_mode === 'manual';

/** The delay before reconnect attempt `attempt` (0 for the first). */
export function reconnectDelay(attempt: number): number {
  return Math.min(FEED_RECONNECT_BASE_MS * 2 ** attempt, FEED_RECONNECT_MAX_MS);
}

/** The absolute stream URL for an API base that can be relative, such as `/api`. */
export function feedStreamUrl(apiBase: string, pageUrl: string, streamToken: string): string {
  const url = new URL(`${apiBase}${DESK_FEED_STREAM_PATH}`, pageUrl);
  url.searchParams.set('stream_token', streamToken);
  return url.href;
}

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

/**
 * The event with only its artifacts that a card can render, or null when the
 * event lacks a field that the feed reads.
 */
export function readDeskEvent(value: unknown): DeskEvent | null {
  const valid = isRecord(value)
    && typeof value.id === 'string'
    && typeof value.thread_id === 'string'
    && typeof value.seq === 'number'
    && typeof value.kind === 'string'
    && typeof value.created_at === 'string'
    && isRecord(value.content)
    && Array.isArray(value.artifacts);
  return valid ? withValidArtifacts(value as unknown as DeskEvent) : null;
}

/** The events of a feed page that pass `readDeskEvent`. */
const readDeskEvents = (values: readonly unknown[]): DeskEvent[] => (
  values.flatMap((value) => readDeskEvent(value) ?? [])
);

function earlierBoundary(events: DeskEvent[], before: string | null): FeedBoundary | undefined {
  // Feed pages are newest first. Never use the oldest row of the merged
  // timeline: a targeted read can put an isolated alert much further back.
  const anchor = events.at(-1);
  return before && anchor ? { before, anchor, error: false } : undefined;
}

/** A targeted row can precede the page. Match its identity in both
 * directions before projecting any status onto the original card. */
function mergeEarlierFeed(current: DeskEvent[], events: DeskEvent[], anchor: DeskEvent) {
  const ids = new Map<string, DeskEvent>();
  const positions = new Map<number, string>();
  let previous = anchor.seq;
  for (const event of events) {
    if (!event.id.trim() || ids.has(event.id) || !Number.isSafeInteger(event.seq) || event.seq < 1
      || event.seq >= previous || event.thread_id !== anchor.thread_id || event.mode !== 'proactive'
      || (event.kind !== 'proactive_card' && event.kind !== 'system_event')) return;
    previous = event.seq;
    ids.set(event.id, event);
    positions.set(event.seq, event.id);
  }
  const overlap: DeskEvent[] = [];
  for (const row of current) {
    if (row.thread_id === anchor.thread_id && positions.has(row.seq) && positions.get(row.seq) !== row.id) return;
    const incoming = ids.get(row.id);
    if (!incoming) continue;
    if (row.thread_id !== incoming.thread_id || row.seq !== incoming.seq
      || row.kind !== incoming.kind || row.mode !== incoming.mode) return;
    overlap.push(row);
  }
  if (!overlap.length) return mergeFeedEvents(current, events);
  // The ordinary history merge retains immutable terms and terminal
  // outcomes. Only its reconciled copy may win an ID tie in the timeline.
  return mergeFeedEvents(mergeEvents(overlap, events.slice().reverse()), current);
}

export interface EarlierFeed {
  anchorId: string;
  loading: boolean;
  error: boolean;
  load: () => Promise<void>;
}

/** Explicit backward reads share the owner-scoped feed, never the stream
 * recovery cursor. A click in a second view joins the same pending page. */
export function useEarlierFeed(
  api: Pick<DeskApi, 'feed'>, enabled: boolean, live: DeskLiveStore = deskLiveStore,
): EarlierFeed | undefined {
  const cursor = useDeskLive(live).earlierFeed;
  return useMemo(() => {
    if (!enabled || !cursor) return;
    const { before, anchor, error } = cursor;
    const loading = Boolean(cursor.request);
    const load = async () => {
      // Feed state belongs to this sign-in, not the open chat. Clearing
      // the store aborts the request even if its original view has closed.
      const pending = { ...cursor, request: new AbortController(), error: false };
      if (loading || !live.replaceEarlierFeed(cursor, pending)) return;
      try {
        const page = await withDeskDeadline(FEED_READ_MS,
          signal => api.feed({ limit: FEED_SYNC_PAGE_SIZE, before }, signal), pending.request.signal);
        const snapshot = live.getSnapshot();
        if (snapshot.earlierFeed !== pending) return;
        const events = readDeskEvents(page.items);
        // The previous page promised another event. Keep the same cursor
        // for retry if the server ignored it or returned a broken page.
        if (!events.length || events.length !== page.items.length || events.length > FEED_SYNC_PAGE_SIZE
          || page.next_cursor === before || (page.next_cursor !== null && !page.next_cursor.trim())) {
          throw new Error('Invalid feed page');
        }
        const merged = mergeEarlierFeed(snapshot.feedEvents, events, anchor);
        if (!merged) throw new Error('Conflicting earlier update');
        live.replaceEarlierFeed(pending, earlierBoundary(events, page.next_cursor), merged);
      } catch (failure) {
        live.replaceEarlierFeed(pending, { ...cursor, error: !isStopError(failure) });
      }
    };
    return { anchorId: anchor.id, loading, error, load };
  }, [api, enabled, live, cursor]);
}

/** The ID of the newest event, or null for no events. */
const newestEventId = (events: readonly DeskEvent[]): string | null => (
  events.reduce<DeskEvent | null>((newest, event) => (
    newest === null || compareEvents(event, newest) > 0 ? event : newest
  ), null)?.id ?? null
);

function isDeskProposal(value: unknown): value is DeskProposal {
  return isRecord(value) && typeof value.id === 'string' && typeof value.status === 'string';
}

/** Reads one stream message. A message without the documented shape is dropped. */
export function parseFeedMessage(type: StreamEventType, data: string): DeskFeedStreamMessage | null {
  let body: unknown;
  try {
    body = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(body)) return null;
  if (type === 'spread_unavailable' || type === 'spread_changed') {
    const watchId = signalledWatch(body);
    return watchId ? { type, watch_id: watchId } : null;
  }
  if (type === 'proposal_updated') {
    return isDeskProposal(body.proposal) ? { type, proposal: body.proposal } : null;
  }
  const event = readDeskEvent(body.event);
  return event ? { type, event } : null;
}

const PROPOSAL_ARTIFACTS: ReadonlySet<DeskArtifact['artifact_type']> = new Set(['order_proposal', 'ladder_proposal']);

/** True when a card offers a proposal that the Orders tab lists. */
const offersProposal = (artifact: DeskArtifact) => (
  PROPOSAL_ARTIFACTS.has(artifact.artifact_type)
  || (artifact.artifact_type === 'proactive_opportunity' && Boolean(artifact.recommended_proposal_id))
);

/** Applies one stream message to the stores that the Desk views read. */
export function applyFeedMessage(
  message: DeskFeedStreamMessage,
  live: DeskLiveStore,
  ladderStatus: LadderStatusStore,
): void {
  switch (message.type) {
    case 'spread_unavailable':
    case 'spread_changed':
      notifyMonitorChange(message.watch_id, message.type === 'spread_changed' ? 'changed' : 'unavailable');
      return;
    case 'proactive_card': {
      // The dated crossing carries the same signal for an already open
      // voyage panel. Its replacement in chat will fetch on mount.
      for (const artifact of message.event.artifacts) {
        if (artifact.artifact_type === 'spread_monitor' && artifact.kind === 'crossing'
          && !live.getSnapshot().feedEvents.some(event => event.id === message.event.id)) {
          notifyMonitorChange(artifact.watch_id, 'changed');
        }
      }
      live.addFeedEvents([message.event]);
      if (message.event.artifacts.some(offersProposal)) live.invalidate('proposals');
      if (message.event.artifacts.some((artifact) => artifact.artifact_type === 'mandate_proposal')) {
        live.invalidate('mandates');
      }
      return;
    }
    case 'execution_receipt':
      // An order placed by a mandate uses its daily limit and settles its proposal.
      live.addFeedEvents([message.event]);
      live.invalidate('proposals');
      live.invalidate('mandates');
      return;
    case 'proposal_updated':
      publishProposalUpdate(message.proposal, live, ladderStatus);
      return;
    default:
      return;
  }
}

const isStopError = (error: unknown) => (
  isIdentityChangeAbort(error)
  || (error instanceof DeskApiError && error.code === MARKET_SUPPORT_ACTIVE_CODE)
);

/**
 * A resynchronization that a pass stopped at the page limit before it reached
 * the checkpoint. The next pass continues from `before`.
 */
interface FeedRecovery {
  /** The cursor of the next older page to read. */
  before: string;
  /** The newest event of the pass that started the recovery; the checkpoint when it ends. */
  newestId: string | null;
}

/**
 * How a feed pass ended: it read the whole gap, it stopped at the page limit,
 * a request failed, or the view unmounted.
 */
type FeedPassResult = 'complete' | 'limited' | 'failed' | 'stopped';

/**
 * Where a feed pass is complete before the last page of the feed:
 * - `checkpoint`: on the page with the newest event of the last complete read;
 * - `streamedEvent`: before a complete read, on the page that reaches back to
 *   the oldest event that the stream delivered before the gap;
 * - `newestPage`: on the newest page, which is the first snapshot;
 * - `lastPage`: only on the last page, because nothing marks where the gap starts.
 */
type FeedPassEnd =
  | { kind: 'checkpoint'; eventId: string }
  | { kind: 'streamedEvent'; event: DeskEvent }
  | { kind: 'newestPage' }
  | { kind: 'lastPage' };

/** True when a page of a feed pass reaches `end`. `events` are the page items that passed `readDeskEvent`. */
function pageReachesEnd(end: FeedPassEnd, page: DeskFeedPage, events: readonly DeskEvent[]): boolean {
  switch (end.kind) {
    case 'checkpoint':
      return page.items.some((event) => event.id === end.eventId);
    case 'streamedEvent':
      return events.some((event) => event.id === end.event.id || compareEvents(event, end.event) < 0);
    case 'newestPage':
      return true;
    case 'lastPage':
      return false;
  }
}

/**
 * Where a feed pass is complete after a gap before the first complete read:
 * at the oldest event that the stream delivered before the gap, or at the
 * last page when it delivered none.
 */
const gapPassEnd = (gap: FeedGapBeforeFirstRead): FeedPassEnd => (
  gap.oldestStreamed ? { kind: 'streamedEvent', event: gap.oldestStreamed } : { kind: 'lastPage' }
);

const defaultEventSource = (url: string): EventSource => new EventSource(url);

const eventSourceAvailable = () => typeof EventSource !== 'undefined';

interface DeskFeedStreamOptions {
  api: DeskApi;
  visit?: DeskVisit;
  /** False while the Desk is paused or its proactive features are off. */
  enabled: boolean;
  monitoring?: boolean;
  live?: DeskLiveStore;
  ladderStatus?: LadderStatusStore;
  /** Opens the stream; tests replace it. */
  createEventSource?: (url: string) => EventSource;
}

/**
 * Keeps the live feed stream open while `enabled` and the tab is visible, and
 * applies its messages to the shared Desk stores. Each time the stream opens,
 * it reads the feed, and it asks for the proposals, the mandates and the
 * shown ladders and single orders again.
 */
export function useDeskFeedStream({
  api,
  visit,
  enabled,
  monitoring = false,
  live = deskLiveStore,
  ladderStatus = deskLadderStatus,
  createEventSource,
}: DeskFeedStreamOptions): FeedStreamStatus {
  const [status, setStatus] = useState<FeedStreamStatus>('off');
  const checkMonitorFeed = useRef<((focused: boolean) => void) | undefined>(undefined);
  const openLink = useRef<((id: string | null) => void) | undefined>(undefined);

  useEffect(() => {
    if (!enabled) {
      setStatus('off');
      return undefined;
    }
    const openSource = createEventSource ?? (eventSourceAvailable() ? defaultEventSource : null);
    let disposed = false;
    let suspended = false;
    const available = () => !disposed && !suspended && navigator.onLine && document.visibilityState !== 'hidden';
    const session = new AbortController();
    let tokenRequest: AbortController | undefined;
    let openingTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | null = null;
    let sourceOpened = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    // Increases on each new attempt and on each stop, so an attempt that was
    // waiting for its token knows that it is no longer the current one.
    let attemptSeq = 0;
    // True after the first feed read started, so a stream that cannot open
    // still shows the feed once.
    let feedReadStarted = false;
    let lastOpenOrFocusRead = -Infinity;
    // True while a feed pass runs. The passes run one at a time, so two of
    // them never start from the same checkpoint.
    let feedSyncRunning = false;
    // True when a gap asked for a pass from the newest page that has not started yet.
    let feedGapPending = false;
    // A resynchronization that the page limit stopped; the next pass continues it.
    let feedRecovery: FeedRecovery | null = null;
    let pendingLink: string | null = null;
    let visitNumber = 0;
    let recoveryNumber = 0;
    // True after the user signed out or changed identity. The store has then
    // forgotten this user's feed, so the stream that closes marks no gap in it.
    let signedOut = false;
    // The next feed pass after a failure or a page limit.
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    // The failed feed reads that ran again since the stream opened.
    let syncRetryCount = 0;
    // The single orders whose read by ID is on its way, so a second refresh does not ask again.
    const proposalLookups = new Set<string>();
    // The single orders that wait for a read by ID because PROPOSAL_LOOKUP_LIMIT
    // reads are on their way. Each starts when one of those reads ends.
    const waitingLookups = new Set<string>();
    // The reads by ID that were on their way when a refresh started. The server
    // can have answered them before the change that the refresh is for, so a
    // pending answer is not used and the order is read again.
    const staleLookups = new Set<string>();
    // The single orders that a refresh read by ID in this round. A refresh
    // reads first the ones that are not in it, so each shown order is read
    // also when there are more than PROPOSAL_LOOKUP_LIMIT.
    const lookupRound = new Set<string>();
    // The IDs on the newest page of proposals of the newest refresh, or null
    // before one ended. Empty when that refresh failed, so a card that mounts
    // is then read by its ID.
    let lastListedIds: ReadonlySet<string> | null = null;
    // The number of the newest refresh. Only that refresh sets `lastListedIds`,
    // so the answer of an older refresh cannot replace the newer page.
    let proposalListSeq = 0;
    // True while the newest refresh reads the newest page of proposals.
    let newestListRunning = false;
    // The proposals that a card started to show while the newest refresh read
    // the page. That refresh reads them when it ends, also when it fails.
    const deferredWatches = new Set<string>();

    // Only the opening link waits for the normal snapshot. Later visits use
    // the existing feed without reconnecting or moving its checkpoint.
    const loadLinkedEvent = async () => {
      if (!available()) return;
      const id = pendingLink;
      const requested = visitNumber;
      const started = recoveryNumber;
      pendingLink = null;
      if (!id) return;
      const inFeed = () => live.getSnapshot().feedEvents.some((event) => matchesDeepLink(event, id));
      if (inFeed()) return;
      live.setUnavailableLinkedId(null);
      let event: DeskEvent | undefined;
      try {
        const page = await withDeskDeadline(FEED_READ_MS,
          signal => api.feed({ event_id: id }, signal), session.signal);
        event = readDeskEvents(page.items).find((item) => item.id === id);
      } catch (error) {
        if (disposed || requested !== visitNumber || inFeed() || isStopError(error)) return;
        // Defer a transient failure to the next successful feed pass or
        // reconnect. A successful empty lookup stays terminal for this visit.
        if (!(error instanceof DeskApiError) || error.status === 408 || error.status === 429 || error.status >= 500) {
          pendingLink = id;
          // An online event or successful snapshot can beat a late network
          // failure. Consume that opportunity once, without overlapping reads.
          if (started !== recoveryNumber && available()) return void loadLinkedEvent();
        }
      }
      if (disposed || requested !== visitNumber || inFeed()) return;
      if (event) live.addFeedEvents([event], 'link');
      else live.setUnavailableLinkedId(id);
    };
    const recoverLink = () => {
      recoveryNumber++;
      if (pendingLink) void loadLinkedEvent();
    };
    openLink.current = id => {
      if (disposed) return;
      pendingLink = id;
      visitNumber++;
      if (id && visitNumber > 1) void loadLinkedEvent();
    };

    /**
     * Where the next feed pass is complete. After a complete read, at its
     * checkpoint, or at the last page when the feed was empty. Before one, the
     * store holds only the events that the stream delivered: the pass goes
     * back to the oldest of them, so a gap after them is not skipped. When the
     * stream delivered none and never closed, the newest page is the snapshot,
     * also after a failed read: the open stream delivered each event after it
     * opened, and the newest page holds the ones before. When it closed before
     * it delivered one, the pass goes to the last page, because the newest
     * page can miss the start of that gap. The store keeps that mark, so a
     * stream that closed in an earlier mount of this view counts too.
     */
    const nextFeedPassEnd = (): FeedPassEnd => {
      if (live.isFeedInitialized()) {
        const checkpoint = live.getFeedCheckpoint();
        return checkpoint === null ? { kind: 'lastPage' } : { kind: 'checkpoint', eventId: checkpoint };
      }
      const gap = live.getFeedGapBeforeFirstRead();
      if (gap !== null) return gapPassEnd(gap);
      // The feed events are oldest first. A failed or limited pass adds only
      // events newer than this one, so the next pass keeps the same end.
      const oldestStreamed = live.getColdFeedAnchor();
      return oldestStreamed ? { kind: 'streamedEvent', event: oldestStreamed } : { kind: 'newestPage' };
    };

    /**
     * Reads one pass of at most FEED_SYNC_MAX_PAGES pages: a new pass from the
     * newest page, or the next pass of a recovery from its cursor. The pass is
     * complete when it reaches the end that `nextFeedPassEnd` gives or the
     * last page. Only a complete pass moves the checkpoint, to the newest
     * event of the pass that started the recovery. A pass that stops at the
     * page limit records where it stopped.
     *
     * A gap before the first complete read can be marked while a page is on
     * its way, for example when the stream drops during the first snapshot.
     * The pass then ends where that mark says, not where it said at the start.
     */
    const readFeedPass = async (monitorCheck: boolean): Promise<FeedPassResult> => {
      const gapAtStart = live.getFeedGapBeforeFirstRead();
      let end = nextFeedPassEnd();
      const continued = feedRecovery;
      if (!continued && !monitorCheck) lastOpenOrFocusRead = Date.now();
      let before = continued?.before;
      let newestId = continued?.newestId ?? null;
      try {
        for (let pageCount = 0; pageCount < FEED_SYNC_MAX_PAGES; pageCount += 1) {
          // In the common case only a few events have arrived. A larger
          // gap resumes normal page sizes without moving the older cursor.
          const limit = monitorCheck && pageCount === 0 ? MONITOR_FEED_PAGE_SIZE : FEED_SYNC_PAGE_SIZE;
          const page = await withDeskDeadline(FEED_READ_MS,
            signal => api.feed({ limit, before }, signal), session.signal);
          if (disposed) return 'stopped';
          const gap = live.getFeedGapBeforeFirstRead();
          if (gap !== null && gap !== gapAtStart) end = gapPassEnd(gap);
          const events = readDeskEvents(page.items);
          live.addFeedEvents(events);
          if (!continued && pageCount === 0) newestId = newestEventId(events);
          if (pageReachesEnd(end, page, events) || !page.next_cursor) {
            feedRecovery = null;
            live.setFeedCheckpoint(newestId, earlierBoundary(events, page.next_cursor));
            recoverLink();
            return 'complete';
          }
          before = page.next_cursor;
          // Preserve the exact next page if the tab hid during this read.
          if (!available()) break;
        }
      } catch (error) {
        if (disposed || isStopError(error)) return 'stopped';
        // The checkpoint and a recovery's cursor stay, so the next pass reads these pages again.
        return 'failed';
      }
      if (before !== undefined) feedRecovery = { before, newestId };
      return 'limited';
    };

    /**
     * Runs the feed passes that are due, one at a time: first the rest of a
     * recovery that the page limit stopped, then a new pass when a gap asked
     * for one while a pass ran. A pass that stops at the page limit continues
     * after a short delay; a failed pass runs again after a short delay.
     */
    const runFeedSync = async (monitorCheck = false) => {
      if (feedSyncRunning) return;
      feedSyncRunning = true;
      clearTimeout(syncTimer);
      try {
        while (available()
          && (monitorCheck || feedRecovery !== null || feedGapPending)) {
          const isNewPass = feedRecovery === null;
          if (isNewPass) feedGapPending = false;
          const passive = monitorCheck;
          monitorCheck = false;
          const result = await readFeedPass(passive);
          // A missed probe waits for the next tick. A reconnect that was
          // requested while reading still runs immediately, even on failure.
          if (passive && result === 'failed') continue;
          if (result === 'stopped') return;
          if (result === 'failed') {
            if (isNewPass) feedGapPending = true;
            scheduleSyncRetry();
            return;
          }
          syncRetryCount = 0;
          if (result === 'limited') {
            scheduleSync(FEED_SYNC_CONTINUE_MS);
            return;
          }
        }
      } finally {
        feedSyncRunning = false;
      }
    };

    /** Asks for a feed pass from the newest page, after a pass that runs now. */
    const requestFeedSync = () => {
      feedReadStarted = true;
      feedGapPending = true;
      void runFeedSync();
    };

    // SSE fan-out can be local to the replica that committed the crossing.
    // Reuse the same checkpoint and single reader. A pending reconnect,
    // limited page or failed read retains its existing retry policy.
    checkMonitorFeed.current = (focused) => {
      if (!available() || !feedReadStarted || tokenRequest || (source && !sourceOpened) || feedSyncRunning
        || Date.now() - lastOpenOrFocusRead < MONITOR_FOCUS_DEDUP_MS) return;
      if (feedRecovery || feedGapPending) {
        // After bounded retries, one probe per normal tick can still recover
        // a browser that has no stream to trigger another full read.
        if (syncRetryCount >= FEED_SYNC_MAX_RETRIES) {
          if (focused) lastOpenOrFocusRead = Date.now();
          void runFeedSync();
        }
        return;
      }
      // Coalesce the focus burst with a fresh handshake or another focus.
      // A background timer tick may have preceded the missed event.
      if (focused) lastOpenOrFocusRead = Date.now();
      void runFeedSync(true);
    };

    // HTTP recovery can outlast the stream attempt that started it. Neither
    // a handshake failure nor its reconnect timer should cancel page 11.
    const scheduleSync = (delay: number) => {
      if (!available()) return;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => void runFeedSync(), delay);
    };

    /** Runs a failed feed pass again after a short delay, a limited number of times. */
    const scheduleSyncRetry = () => {
      if (syncRetryCount >= FEED_SYNC_MAX_RETRIES) return;
      syncRetryCount += 1;
      scheduleSync(FEED_SYNC_RETRY_MS);
    };

    /**
     * Reads the stored proposals of one ladder by its group and applies them.
     * The read starts immediately before the request, so the ladder store
     * ignores this list for a ladder that changed while it was on its way.
     */
    const refreshLadder = async (ladderGroupId: string) => {
      const read = ladderStatus.beginRead();
      try {
        const proposals = await readLadderProposals(api, ladderGroupId);
        if (disposed) return;
        ladderStatus.applyProposals(proposals, read);
        live.applyProposals(proposals);
      } catch {
        // The next gap, receipt or card refresh reads it again.
      }
    };

    /** True when the store holds no settled state of a proposal that a card shows. */
    const isPendingOrUnknown = (proposalId: string) => (
      (live.getSnapshot().proposals.get(proposalId)?.status ?? 'pending') === 'pending'
    );

    /**
     * Reads one single order that a card shows by its ID and applies it. A
     * read of the same order that is on its way is not repeated. When a
     * refresh started while this read was on its way, a pending or failed
     * answer can be older than the change that the refresh is for, so the
     * order is read again. A settled answer is final and is applied. When the
     * read ends, a waiting read can start.
     */
    const lookUpProposal = async (proposalId: string): Promise<void> => {
      proposalLookups.add(proposalId);
      let proposal: DeskProposal | null = null;
      try {
        proposal = await api.proposals.get(proposalId);
      } catch {
        // The next gap, receipt or card refresh reads it again.
      } finally {
        proposalLookups.delete(proposalId);
      }
      if (disposed) return;
      const stale = staleLookups.delete(proposalId);
      if (stale && (proposal === null || proposal.status === 'pending')) {
        // The read again takes the place that this read had, so the limit holds.
        await lookUpProposal(proposalId);
        return;
      }
      if (proposal) live.applyProposals([proposal]);
      startWaitingLookups();
    };

    /**
     * Reads a single order by its ID now, or keeps it waiting while
     * PROPOSAL_LOOKUP_LIMIT reads are on their way. An order whose read is
     * on its way is not read twice.
     */
    const queueLookup = (proposalId: string) => {
      if (proposalLookups.has(proposalId)) return;
      if (proposalLookups.size >= PROPOSAL_LOOKUP_LIMIT) {
        waitingLookups.add(proposalId);
        return;
      }
      waitingLookups.delete(proposalId);
      void lookUpProposal(proposalId);
    };

    /**
     * Starts the waiting reads by ID, oldest first, while fewer than
     * PROPOSAL_LOOKUP_LIMIT are on their way. A read is dropped when no card
     * shows its order as pending now.
     */
    const startWaitingLookups = () => {
      const watched = new Set(live.watchedProposalIds());
      for (const proposalId of waitingLookups) {
        if (proposalLookups.size >= PROPOSAL_LOOKUP_LIMIT) return;
        waitingLookups.delete(proposalId);
        if (watched.has(proposalId) && isPendingOrUnknown(proposalId)) queueLookup(proposalId);
      }
    };

    /**
     * At most PROPOSAL_LOOKUP_LIMIT of `candidates`: first the ones that this
     * round did not read, then the others. When the round has read every
     * candidate, the next round starts.
     */
    const pickLookups = (candidates: readonly string[]): string[] => {
      const notRead = candidates.filter((proposalId) => !lookupRound.has(proposalId));
      const read = candidates.filter((proposalId) => lookupRound.has(proposalId));
      const picked = [...notRead, ...read].slice(0, PROPOSAL_LOOKUP_LIMIT);
      for (const proposalId of picked) lookupRound.add(proposalId);
      if (candidates.every((proposalId) => lookupRound.has(proposalId))) lookupRound.clear();
      return picked;
    };

    /**
     * Reads the newest page of stored proposals again, for the proposal cards
     * and the ladders that the thread shows. A shown ladder with a pending row
     * that the page misses, such as a ladder older than the page, is then read
     * by its group. A single order that a card shows as pending and that the
     * page misses is read by its ID. A read of the page that fails lists
     * nothing, so then each of them is read by its ID, at most
     * PROPOSAL_LOOKUP_LIMIT in one refresh.
     *
     * Only the newest refresh records its page for the cards that mount later,
     * and only it reads the cards that mounted while its page was on its way,
     * also when its read of the page fails.
     */
    const refreshProposalStatus = async () => {
      for (const proposalId of proposalLookups) staleLookups.add(proposalId);
      const read = ladderStatus.beginRead();
      proposalListSeq += 1;
      const listSeq = proposalListSeq;
      newestListRunning = true;
      let proposals: DeskProposal[] | null = null;
      try {
        proposals = await api.proposals.list({ limit: PROPOSAL_PAGE_LIMIT });
      } catch {
        // The next gap, receipt or card refresh reads the page again.
      }
      if (disposed) return;
      const listed = new Set((proposals ?? []).map((proposal) => proposal.id));
      const isNewest = listSeq === proposalListSeq;
      if (isNewest) {
        newestListRunning = false;
        lastListedIds = listed;
      }
      let missedLadders: string[] = [];
      if (proposals) {
        ladderStatus.applyProposals(proposals, read);
        live.applyProposals(proposals);
        missedLadders = ladderStatus.ladderIds().filter((ladderGroupId) => (
          ladderStatus.get(ladderGroupId)?.rows.some((row) => row.status === 'pending' && !listed.has(row.proposal_id))
        ));
      }
      const missedProposals = live.watchedProposalIds().filter((proposalId) => (
        !listed.has(proposalId)
        && !proposalLookups.has(proposalId)
        && !waitingLookups.has(proposalId)
        && isPendingOrUnknown(proposalId)
      ));
      for (const proposalId of pickLookups(missedProposals)) queueLookup(proposalId);
      if (isNewest) readDeferredWatches();
      await Promise.all(missedLadders.map(refreshLadder));
    };

    /**
     * Reads a single order by its ID when a card starts to show it as pending
     * and the newest page of proposals missed it. While the newest refresh
     * reads the page, the card waits for that refresh to end. Before the first
     * refresh, the one that the stream starts when it opens reads it.
     */
    const handleProposalWatched = (proposalId: string) => {
      if (disposed) return;
      if (newestListRunning) {
        deferredWatches.add(proposalId);
        return;
      }
      if (lastListedIds === null || lastListedIds.has(proposalId)) return;
      if (isPendingOrUnknown(proposalId)) queueLookup(proposalId);
    };

    /** Handles the cards that mounted while the newest refresh read the page and still show their order. */
    const readDeferredWatches = () => {
      const watched = new Set(live.watchedProposalIds());
      const deferred = [...deferredWatches];
      deferredWatches.clear();
      for (const proposalId of deferred) {
        if (watched.has(proposalId)) handleProposalWatched(proposalId);
      }
    };

    /**
     * Asks every view of the proposals and the mandates to read them again,
     * and reads the shown proposals and ladders, because the stream did not
     * report what changed before it opened.
     */
    const refreshProposalsAndMandates = () => {
      live.invalidate('proposals');
      live.invalidate('mandates');
      void refreshProposalStatus();
    };

    /**
     * Closes the stream. A stream that had opened marks a gap in the store
     * when no feed read has completed yet.
     */
    const closeSource = () => {
      if (sourceOpened && !signedOut) live.recordFeedGapBeforeFirstRead();
      source?.close();
      source = null;
      sourceOpened = false;
    };

    const stop = () => {
      attemptSeq += 1;
      clearTimeout(retryTimer);
      clearTimeout(openingTimer);
      tokenRequest?.abort();
      tokenRequest = undefined;
      closeSource();
    };

    const scheduleRetry = () => {
      stop();
      if (disposed) return;
      setStatus('retrying');
      // Until the stream opens, the feed still shows what the server has.
      if (!feedReadStarted) requestFeedSync();
      const delay = reconnectDelay(attempt);
      attempt += 1;
      retryTimer = setTimeout(() => void connect(), delay);
    };

    const handleMessage = (stream: EventSource, type: StreamEventType, event: MessageEvent<string>) => {
      if (source !== stream) return;
      const message = parseFeedMessage(type, event.data);
      if (!message) return;
      applyFeedMessage(message, live, ladderStatus);
      // A receipt does not name the proposal that it placed; read the shown proposals again.
      if (message.type === 'execution_receipt') void refreshProposalStatus();
    };

    const connect = async () => {
      stop();
      const thisAttempt = attemptSeq;
      if (!available()) return;
      if (!openSource) {
        requestFeedSync();
        return;
      }
      setStatus('connecting');
      let token: string;
      tokenRequest = new AbortController();
      try {
        token = await withDeskDeadline(FEED_READ_MS, signal => api.streamToken(signal), tokenRequest.signal);
      } catch (error) {
        if (disposed || thisAttempt !== attemptSeq) return;
        if (isStopError(error)) {
          dispose();
          setStatus('off');
          return;
        }
        scheduleRetry();
        return;
      }
      if (disposed || thisAttempt !== attemptSeq) return;
      tokenRequest = undefined;
      let stream: EventSource;
      try {
        stream = openSource(feedStreamUrl(API_URL, window.location.href, token));
      } catch {
        scheduleRetry();
        return;
      }
      source = stream;
      openingTimer = setTimeout(() => {
        if (source === stream && !sourceOpened) scheduleRetry();
      }, FEED_READ_MS);
      // The listeners are added before the stream can open, so the first
      // event after the snapshot read starts is never missed.
      for (const type of STREAM_EVENT_TYPES) {
        stream.addEventListener(type, (event) => handleMessage(stream, type, event as MessageEvent<string>));
      }
      for (const type of AUTH_CONTROL_EVENTS) {
        stream.addEventListener(type, () => {
          if (source === stream) scheduleRetry();
        });
      }
      stream.onopen = () => {
        if (source !== stream) return;
        clearTimeout(openingTimer);
        sourceOpened = true;
        attempt = 0;
        syncRetryCount = 0;
        setStatus('open');
        requestFeedSync();
        refreshProposalsAndMandates();
      };
      stream.onerror = () => {
        if (source === stream) scheduleRetry();
      };
    };

    const suspend = () => {
      suspended = true;
      clearTimeout(syncTimer);
      stop();
      setStatus('off');
    };

    const resume = () => {
      if (disposed || !navigator.onLine || document.visibilityState === 'hidden') return;
      const returning = suspended;
      suspended = false;
      if (tokenRequest || (source && !sourceOpened)) return;
      // A network return can precede the browser's stream error, or arrive
      // several times. Keep a healthy connection and retry only missed work.
      if (sourceOpened || (!openSource && !returning && feedReadStarted
        && Date.now() - lastOpenOrFocusRead < MONITOR_FOCUS_DEDUP_MS)) {
        if (feedRecovery || feedGapPending) void runFeedSync();
        else if (!feedSyncRunning) recoverLink();
        return;
      }
      attempt = 0;
      syncRetryCount = 0;
      if (openSource && (feedRecovery || feedGapPending)) scheduleSync(FEED_SYNC_CONTINUE_MS);
      void connect();
    };
    const handleVisibility = () => document.visibilityState === 'hidden' ? suspend() : resume();

    const dispose = () => {
      disposed = true;
      session.abort();
      clearTimeout(syncTimer);
      stop();
    };
    const endSession = () => {
      signedOut = true;
      dispose();
      setStatus('off');
    };

    const unsubscribeWatches = live.subscribeWatches(handleProposalWatched);
    // Stop before the old shell's passive cleanup can mark a gap in the
    // new feed. A profile switch can keep the same authentication session.
    const unsubscribeOwner = onDeskLiveOwnerChange(endSession);
    void connect();
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('offline', suspend);
    window.addEventListener('online', resume);
    for (const type of SIGN_OUT_EVENTS) window.addEventListener(type, endSession);

    return () => {
      checkMonitorFeed.current = undefined;
      openLink.current = undefined;
      dispose();
      // The feed is unknown from now until the next mount reads it. Before
      // the first complete read, nothing else marks where that gap starts,
      // also when the stream never opened. A signed-out user has no feed.
      if (!signedOut) live.recordFeedGapBeforeFirstRead();
      unsubscribeOwner();
      unsubscribeWatches();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('offline', suspend);
      window.removeEventListener('online', resume);
      for (const type of SIGN_OUT_EVENTS) window.removeEventListener(type, endSession);
    };
  }, [api, enabled, live, ladderStatus, createEventSource]);

  // Keep this independent of stream setup. A capability change should
  // neither reopen the connection nor refresh proposals, orders or mandates.
  useEffect(() => {
    if (!enabled || (!monitoring && (createEventSource || eventSourceAvailable()))) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const refresh = () => checkMonitorFeed.current?.(false);
    const pause = () => clearInterval(timer);
    const schedule = () => {
      pause();
      if (navigator.onLine && document.visibilityState !== 'hidden') timer = setInterval(refresh, MONITOR_FEED_INTERVAL_MS);
    };
    const returned = () => {
      schedule();
      checkMonitorFeed.current?.(true);
    };
    schedule();
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('focus', returned);
    window.addEventListener('offline', pause);
    window.addEventListener('online', schedule);
    return () => {
      pause();
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('focus', returned);
      window.removeEventListener('offline', pause);
      window.removeEventListener('online', schedule);
    };
  }, [enabled, monitoring, createEventSource]);

  useEffect(() => {
    const direct = window.location.pathname === '/m/desk' ? deepLinkedEventId(window.location.search) : null;
    openLink.current?.(visit ? visit.id : direct);
  }, [visit, api, enabled, live, ladderStatus, createEventSource]);

  return status;
}
