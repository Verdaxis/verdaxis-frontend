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
// falls between the snapshot and the stream. After a gap (a dropped stream or
// a hidden tab), the read goes back page by page to the newest event that the
// store already holds, and the proposals, the mandates and the shown ladders
// are read again, because the stream did not report their changes.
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
import { deskLadderStatus, type LadderStatusStore } from '../ladderStatus';
import { deskLiveStore, type DeskLiveStore } from '../liveUpdates';

/** The first delay before a dropped stream opens again. */
export const FEED_RECONNECT_BASE_MS = 1_000;

/** The longest delay before a dropped stream opens again. */
export const FEED_RECONNECT_MAX_MS = 30_000;

/** How many feed events one page of a resynchronization reads. */
export const FEED_SYNC_PAGE_SIZE = 50;

/**
 * The most pages that one resynchronization reads. A gap longer than this
 * many events leaves its oldest events out of the live feed; the Desk thread
 * still has them.
 */
export const FEED_SYNC_MAX_PAGES = 10;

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
 * it reads the feed; after a gap, it also asks for the proposals, the
 * mandates and the shown ladders again.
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
    // True after a gap in an open stream, so the next open also reads what
    // the gap may have changed: the proposals, the mandates and the ladders.
    let refreshOnOpen = false;
    // True after the first feed read started, so a stream that cannot open
    // still shows the feed once.
    let feedReadStarted = false;

    /**
     * Reads the newest feed page. When the store already holds events, it
     * reads older pages too, until it reaches one of them: the events between
     * are the ones that a gap missed.
     */
    const syncFeed = async () => {
      feedReadStarted = true;
      const known = new Set(live.getSnapshot().feedEvents.map((event) => event.id));
      let before: string | undefined;
      try {
        for (let pageCount = 0; pageCount < FEED_SYNC_MAX_PAGES; pageCount += 1) {
          const page = await api.feed({ limit: FEED_SYNC_PAGE_SIZE, before });
          if (disposed) return;
          live.addFeedEvents(readDeskEvents(page.items));
          const reachedKnownEvent = page.items.some((event) => known.has(event.id));
          if (known.size === 0 || reachedKnownEvent || !page.next_cursor) return;
          before = page.next_cursor;
        }
      } catch {
        // The stream and the next resynchronization add what this read missed.
      }
    };

    /**
     * Reads the stored proposals again for the ladders that cards show. The
     * read starts immediately before the request, so the ladder store ignores
     * this list for a ladder that changed while it was on its way.
     */
    const refreshLadders = async () => {
      const read = ladderStatus.beginRead();
      try {
        const proposals = await api.proposals.list();
        if (!disposed) ladderStatus.applyProposals(proposals, read);
      } catch {
        // The next gap, receipt or card refresh reads them again.
      }
    };

    /** Asks every view of the proposals and the mandates to read them again. */
    const refreshAfterGap = () => {
      live.invalidate('proposals');
      live.invalidate('mandates');
      void refreshLadders();
    };

    const closeSource = () => {
      if (source && sourceOpened) refreshOnOpen = true;
      source?.close();
      source = null;
      sourceOpened = false;
    };

    const stop = () => {
      attemptSeq += 1;
      clearTimeout(retryTimer);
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
      // A receipt does not name the ladder row that it placed; read the shown ladders again.
      if (message.type === 'execution_receipt') void refreshLadders();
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
        setStatus('open');
        void syncFeed();
        if (refreshOnOpen) {
          refreshOnOpen = false;
          refreshAfterGap();
        }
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
