// The live proactive feed: `GET /api/desk/feed/stream?stream_token=...`.
//
// An `EventSource` cannot send an `Authorization` header, so each connection
// first gets a short-lived token from the shared `/api/auth/stream-token`
// route, as the voice socket and the market streams do. The stream sends:
// - `proactive_card`   `{ "event": DeskEvent }`, a card the Desk found;
// - `execution_receipt` `{ "event": DeskEvent }`, an order placed for the user;
// - `proposal_updated` `{ "proposal": DeskProposal }`, a proposal whose status changed.
//
// The connection closes when the view unmounts, when the user signs out or
// changes identity, while the tab is hidden, and while the Desk is paused or
// its proactive features are off. A dropped connection opens again after a
// delay that doubles from 1 s up to 30 s, with a new token each time.
//
// The feed snapshot (`GET /api/desk/feed`) is read only after the stream is
// open. An event that happens while the snapshot is on its way then arrives
// on the stream, and the store drops the copy that is in both, so no event
// falls between the snapshot and the stream. A complete read records its
// newest event as the recovery checkpoint; a read of an empty feed records
// that the feed is known and empty. After a gap (a dropped stream or a hidden
// tab), the read goes back page by page to that checkpoint, or to the last
// page when the feed was empty. A read that fails part way, or that stops at
// the page limit before the checkpoint, leaves the checkpoint as it was, so
// the next read goes back past the pages that this one added. A read that
// fails while the stream stays open runs again after a short delay.
//
// Each time the stream opens, also the first time (the Desk was closed, so the
// stream did not report anything), the proposals, the mandates and the shown
// ladders are read again: the newest page of proposals updates the proposal
// cards and the ladders, a shown ladder whose pending rows that page misses is
// read by its group, and a single order that a card shows as pending and that
// page misses is read by its ID.
//
// Each artifact of a streamed or read event must pass the same shape check as
// a voice artifact; one that fails is dropped before it reaches a store.

import { useEffect, useState } from 'react';
import { API_URL } from '../../../services/config';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../services/authToken';
import {
  DESK_FEED_STREAM_PATH,
  DeskApiError,
  MARKET_SUPPORT_ACTIVE_CODE,
  isIdentityChangeAbort,
  type DeskApi,
} from '../api/deskApi';
import type {
  DeskArtifact,
  DeskCapabilities,
  DeskEvent,
  DeskFeedStreamMessage,
  DeskProposal,
} from '../api/deskTypes';
import { isValidDeskArtifact } from '../api/artifactValidation';
import { PROPOSAL_PAGE_LIMIT, deskLadderStatus, readLadderProposals, type LadderStatusStore } from '../ladderStatus';
import { compareEvents, deskLiveStore, type DeskLiveStore } from '../liveUpdates';

/** The first delay before a dropped stream opens again. */
export const FEED_RECONNECT_BASE_MS = 1_000;

/** The longest delay before a dropped stream opens again. */
export const FEED_RECONNECT_MAX_MS = 30_000;

/** How many feed events one page of a resynchronization reads. */
export const FEED_SYNC_PAGE_SIZE = 50;

/**
 * The most pages that one resynchronization reads. A gap longer than this
 * many events leaves its oldest events out of the live feed; the Desk thread
 * still has them. A read that reaches this limit before the checkpoint is not
 * complete: the checkpoint stays, so a later read goes back to it again.
 */
export const FEED_SYNC_MAX_PAGES = 10;

/** The delay before a failed feed read runs again while the stream stays open. */
export const FEED_SYNC_RETRY_MS = 2_000;

/** The most times that a failed feed read runs again before the next open of the stream. */
export const FEED_SYNC_MAX_RETRIES = 5;

/**
 * The most single orders that one refresh reads by their ID. A card shows
 * each, so more than this would mean a very long thread; the next refresh
 * reads the rest.
 */
export const PROPOSAL_LOOKUP_LIMIT = 20;

const STREAM_EVENT_TYPES = ['proactive_card', 'execution_receipt', 'proposal_updated'] as const;

/** Server events that end the stream's authorization; a new token opens it again. */
const AUTH_CONTROL_EVENTS = ['auth_expired', 'auth_revoked'];

const SIGN_OUT_EVENTS = [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout'];

export type FeedStreamStatus = 'off' | 'connecting' | 'open' | 'retrying';

type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

/** True when the live proactive feed may run: the Desk is on, not paused, and offers proactive features. */
export const feedStreamAllowed = (capabilities: DeskCapabilities | null | undefined): boolean => (
  Boolean(capabilities?.enabled && capabilities.proactive_enabled && !capabilities.paused)
);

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
  if (!valid) return null;
  const event = value as unknown as DeskEvent;
  const artifacts: unknown[] = event.artifacts;
  const renderable = artifacts.filter(isValidDeskArtifact);
  return renderable.length === artifacts.length ? event : { ...event, artifacts: renderable };
}

/** The events of a feed page that pass `readDeskEvent`. */
const readDeskEvents = (values: readonly unknown[]): DeskEvent[] => (
  values.flatMap((value) => readDeskEvent(value) ?? [])
);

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
    case 'proactive_card': {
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
      live.applyProposal(message.proposal);
      // The server sent this state now, so it is newer than every earlier read.
      ladderStatus.applyProposals([message.proposal], ladderStatus.beginRead());
      live.invalidate('proposals');
      return;
    default:
      return;
  }
}

const isStopError = (error: unknown) => (
  isIdentityChangeAbort(error)
  || (error instanceof DeskApiError && error.code === MARKET_SUPPORT_ACTIVE_CODE)
);

const defaultEventSource = (url: string): EventSource => new EventSource(url);

const eventSourceAvailable = () => typeof EventSource !== 'undefined';

interface DeskFeedStreamOptions {
  api: DeskApi;
  /** False while the Desk is paused or its proactive features are off. */
  enabled: boolean;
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
  enabled,
  live = deskLiveStore,
  ladderStatus = deskLadderStatus,
  createEventSource,
}: DeskFeedStreamOptions): FeedStreamStatus {
  const [status, setStatus] = useState<FeedStreamStatus>('off');

  useEffect(() => {
    if (!enabled) {
      setStatus('off');
      return undefined;
    }
    const openSource = createEventSource ?? (eventSourceAvailable() ? defaultEventSource : null);
    let disposed = false;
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
    let syncRetryTimer: ReturnType<typeof setTimeout> | undefined;
    // The failed feed reads that ran again since the stream opened.
    let syncRetryCount = 0;
    // The single orders whose read by ID is on its way, so a second refresh does not ask again.
    const proposalLookups = new Set<string>();

    /**
     * Reads the newest feed page. After a complete read, it reads older pages
     * too, until it reaches the checkpoint of that read: the events between
     * are the ones that a gap missed. Only a read that ends at the checkpoint
     * or at the last page moves the checkpoint to the newest event that it
     * read; a read that stops at the page limit leaves it.
     */
    const syncFeed = async () => {
      feedReadStarted = true;
      clearTimeout(syncRetryTimer);
      const initialized = live.isFeedInitialized();
      const checkpoint = live.getFeedCheckpoint();
      let newestId: string | null = null;
      let before: string | undefined;
      let complete = false;
      try {
        for (let pageCount = 0; pageCount < FEED_SYNC_MAX_PAGES; pageCount += 1) {
          const page = await api.feed({ limit: FEED_SYNC_PAGE_SIZE, before });
          if (disposed) return;
          const events = readDeskEvents(page.items);
          live.addFeedEvents(events);
          if (pageCount === 0) newestId = newestEventId(events);
          // Before the first complete read there is no gap: the newest page is the snapshot.
          const reachedCheckpoint = !initialized
            || (checkpoint !== null && page.items.some((event) => event.id === checkpoint));
          if (reachedCheckpoint || !page.next_cursor) {
            complete = true;
            break;
          }
          before = page.next_cursor;
        }
      } catch {
        // The checkpoint stays, so the next resynchronization reads these pages again.
        scheduleSyncRetry();
        return;
      }
      syncRetryCount = 0;
      if (complete) live.setFeedCheckpoint(newestId);
    };

    /**
     * Runs a failed feed read again after a short delay while the stream is
     * open, a limited number of times. A stream that drops reads the feed
     * again when it opens.
     */
    const scheduleSyncRetry = () => {
      if (disposed || !sourceOpened || syncRetryCount >= FEED_SYNC_MAX_RETRIES) return;
      syncRetryCount += 1;
      syncRetryTimer = setTimeout(() => void syncFeed(), FEED_SYNC_RETRY_MS);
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

    /**
     * Reads one single order that a card shows by its ID and applies it. A
     * read of the same order that is on its way is not repeated.
     */
    const lookUpProposal = async (proposalId: string) => {
      proposalLookups.add(proposalId);
      try {
        const proposal = await api.proposals.get(proposalId);
        if (disposed) return;
        live.applyProposals([proposal]);
      } catch {
        // The next gap, receipt or card refresh reads it again.
      } finally {
        proposalLookups.delete(proposalId);
      }
    };

    /**
     * Reads the newest page of stored proposals again, for the proposal cards
     * and the ladders that the thread shows. A shown ladder with a pending row
     * that the page misses, such as a ladder older than the page, is then read
     * by its group. A single order that a card shows as pending and that the
     * page misses is read by its ID.
     */
    const refreshProposalStatus = async () => {
      const read = ladderStatus.beginRead();
      let proposals: DeskProposal[];
      try {
        proposals = await api.proposals.list({ limit: PROPOSAL_PAGE_LIMIT });
      } catch {
        // The next gap, receipt or card refresh reads them again.
        return;
      }
      if (disposed) return;
      ladderStatus.applyProposals(proposals, read);
      live.applyProposals(proposals);
      const listed = new Set(proposals.map((proposal) => proposal.id));
      const missedLadders = ladderStatus.ladderIds().filter((ladderGroupId) => (
        ladderStatus.get(ladderGroupId)?.rows.some((row) => row.status === 'pending' && !listed.has(row.proposal_id))
      ));
      const knownProposals = live.getSnapshot().proposals;
      const missedProposals = live.watchedProposalIds()
        .filter((proposalId) => (
          !listed.has(proposalId)
          && !proposalLookups.has(proposalId)
          && (knownProposals.get(proposalId)?.status ?? 'pending') === 'pending'
        ))
        .slice(0, PROPOSAL_LOOKUP_LIMIT);
      await Promise.all([...missedLadders.map(refreshLadder), ...missedProposals.map(lookUpProposal)]);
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

    const closeSource = () => {
      source?.close();
      source = null;
      sourceOpened = false;
    };

    const stop = () => {
      attemptSeq += 1;
      clearTimeout(retryTimer);
      clearTimeout(syncRetryTimer);
      closeSource();
    };

    const scheduleRetry = () => {
      stop();
      if (disposed) return;
      setStatus('retrying');
      // Until the stream opens, the feed still shows what the server has.
      if (!feedReadStarted) void syncFeed();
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
      if (disposed || document.visibilityState === 'hidden') return;
      if (!openSource) {
        // Without a stream, the feed shows what the server has now.
        if (!feedReadStarted) void syncFeed();
        return;
      }
      setStatus('connecting');
      let token: string;
      try {
        token = await api.streamToken();
      } catch (error) {
        if (disposed || thisAttempt !== attemptSeq) return;
        if (isStopError(error)) {
          setStatus('off');
          return;
        }
        scheduleRetry();
        return;
      }
      if (disposed || thisAttempt !== attemptSeq) return;
      const stream = openSource(feedStreamUrl(API_URL, window.location.href, token));
      source = stream;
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
        sourceOpened = true;
        attempt = 0;
        syncRetryCount = 0;
        setStatus('open');
        void syncFeed();
        refreshProposalsAndMandates();
      };
      stream.onerror = () => {
        if (source === stream) scheduleRetry();
      };
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop();
        setStatus('off');
        return;
      }
      if (source === null) {
        attempt = 0;
        void connect();
      }
    };

    const handleSignOut = () => {
      disposed = true;
      stop();
      setStatus('off');
    };

    void connect();
    document.addEventListener('visibilitychange', handleVisibility);
    for (const type of SIGN_OUT_EVENTS) window.addEventListener(type, handleSignOut);

    return () => {
      disposed = true;
      stop();
      document.removeEventListener('visibilitychange', handleVisibility);
      for (const type of SIGN_OUT_EVENTS) window.removeEventListener(type, handleSignOut);
    };
  }, [api, enabled, live, ladderStatus, createEventSource]);

  return status;
}
