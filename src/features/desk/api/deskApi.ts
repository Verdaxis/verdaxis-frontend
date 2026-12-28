// Typed client for the Desk v2 routes (`/api/desk/*`).
//
// The transport (deskTransport.ts) carries the session token; this module
// checks each route's envelope. Both are local to the Desk so that the Desk
// chunk loads only when a Desk view opens.

import { type PortSavingsReceipt, validSavingsBinding, validSavingsReceipt } from './portSavings';
import { type AlertStatus, type StoredTrigger, deletedAlertStatus, validDecision } from './oneTimeAlerts';
import { type PhysicalOfferDraft, type PhysicalOfferReceipt, validPhysicalReceipt } from './physicalAlerts';
import type { PortComparisonArtifact } from './portComparison';
import { matchesPortReply } from './portReply';
import { matchesAnnualReply } from './annualReply';
import { matchesSpreadReply } from './spreadAlert';
import {
  DESK_BASE_PATH,
  DeskApiError,
  MARKET_SUPPORT_ACTIVE_CODE,
  UNEXPECTED_RESPONSE_CODE,
  deskFetch,
  isIdentityChangeAbort,
  type DeskTransport,
} from './deskTransport';
import { validDeskArtifacts, withValidArtifacts } from './artifactValidation';
import { matchesReview } from './reviewPlan';
import { matchesPriceCheck, validPriceAlert } from './alertPrice';
import { withCallTranscripts } from './callTranscripts';
import { sameTerms } from './proposalTerms';
import { EARLIER_ORDER_LIMIT, readEarlierOrder, type EarlierOrders } from './earlierOrder';
import { getAuthGeneration } from '../../../services/authToken';
import type {
  AlertPriceCheck,
  ConfirmProposalInput,
  ConfirmProposalResult,
  DeskCapabilities,
  DeskEvent,
  DeskFeedPage,
  DeskMandate,
  DeskMandateInput,
  DeskMandateStatusUpdate,
  DeskMemoryItem,
  DeskPasskeyCredential,
  DeskProfile,
  DeskProfileUpdate,
  DeskProposal,
  DeskPushSubscription,
  DeskPushSubscriptionInput,
  DeskThread,
  AlertSnapshot,
  DeskTrigger,
  DeskTriggerInput,
  DeskTriggerUpdate,
  DeskTurnInput,
  DeskTurnResult,
  DeskVoiceTicket,
  DiscardProposalResult,
  LadderConfirmResult,
  OrderProposalArtifact,
  ProactiveOpportunityArtifact,
  ProposalStatus,
  SupplyProfile,
  SupplyProfileInput,
  WebAuthnAssertion,
  WebAuthnPurpose,
  WebAuthnRegistrationFinish,
  WebAuthnRegistrationStart,
  WebAuthnStepUpStart,
} from './deskTypes';
import type { VoiceMode } from '../voice/voiceProtocol';

export {
  DeskApiError,
  MARKET_SUPPORT_ACTIVE_CODE,
  UNEXPECTED_RESPONSE_CODE,
  deskFetch,
  isIdentityChangeAbort,
  type DeskTransport,
} from './deskTransport';

const encodeId = (id: string) => encodeURIComponent(id);

const jsonBody = (value: unknown): RequestInit['body'] => JSON.stringify(value);

/** Settle even when the transport ignores cancellation or is waiting for a shared token refresh. */
export async function withDeskDeadline<T>(
  ms: number, request: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal,
): Promise<T> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    if (parent) {
      cancel = () => {
        reject(parent.reason);
        controller.abort(parent.reason);
      };
      parent.addEventListener('abort', cancel, { once: true });
    }
    timer = setTimeout(() => {
      reject(new DeskApiError('Desk request timed out.', 408, null));
      controller.abort();
    }, ms);
  });
  try {
    const result = await Promise.race([deadline, request(controller.signal)]);
    parent?.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    if (cancel) parent?.removeEventListener('abort', cancel);
  }
}

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const encoded = query.toString();
  return encoded ? `${path}?${encoded}` : path;
}

/**
 * The status given to an unexpected response body. The server answered, but not
 * with the documented shape, as a bad gateway would.
 */
const UNEXPECTED_RESPONSE_STATUS = 502;

const unexpectedResponse = (path: string) => new DeskApiError(
  `The Desk sent an unexpected response for ${path}.`,
  UNEXPECTED_RESPONSE_STATUS,
  UNEXPECTED_RESPONSE_CODE,
);

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

interface EnvelopeShape {
  /** Keys that must hold a JSON object. */
  objects?: string[];
  /** Keys that must hold a JSON array. */
  arrays?: string[];
}

/**
 * Checks that a response body is the keyed envelope of its route, for example
 * `{ "threads": [...] }`, before the app reads it. A body of another shape
 * becomes a typed error instead of a crash in a component.
 */
function readEnvelope<T>(body: unknown, path: string, shape: EnvelopeShape): T {
  const matches = isRecord(body)
    && (shape.objects ?? []).every((key) => isRecord(body[key]))
    && (shape.arrays ?? []).every((key) => Array.isArray(body[key]));
  if (!matches) throw unexpectedResponse(path);
  return body as T;
}

/** Start with a legacy-compatible page. A server can advertise larger continuations. */
const EVENT_PAGE_SIZE = 200;
const MAX_EVENT_PAGE_SIZE = 1_000;
const RECENT_PAGE_SIZE = 100;
const MAX_LEGACY_PROPOSAL_READS = 4;
const MAX_EVENT_SEQ = 2_147_483_647;
const THREAD_READ_MS = 12_000;
const ORDER_WRITE_MS = 60_000;

// An older host stores the draft as it appeared in chat. Mark only cards
// from this read for a background check, never an unknown status received
// over the wire or a failed check that needs a deliberate retry.
const deferredOrderChecks = new WeakMap<OrderProposalArtifact, 'initial' | 'visible'>();
export const historyOrderCheck = (card: OrderProposalArtifact) => deferredOrderChecks.get(card);

const validPathId = (id: unknown) => typeof id === 'string' && id.length > 0 && id === id.trim()
  && id !== '.' && id !== '..';

// A selected thread outside the list also supplies a label for the picker.
const validThreadSummary = (thread: DeskThread) => validPathId(thread?.id)
  && (thread.title == null || typeof thread.title === 'string')
  && (thread.preview == null || typeof thread.preview === 'string');

type ThreadCursor = { after_seq?: number } | { recent: 'true' } | { before_seq: number };

interface ThreadEventPage {
  thread: DeskThread;
  events: DeskEvent[];
  has_more?: boolean;
  has_earlier?: boolean;
  max_event_page_size?: number;
}

export interface FeedQuery {
  event_id?: string;
  before?: string;
  limit?: number;
}

export interface ProposalQuery {
  status?: ProposalStatus;
  limit?: number;
  /** Only the rows of one ladder, however old it is. */
  ladder_group_id?: string;
}

/** The path of the live feed stream, below the API base. */
export const DESK_FEED_STREAM_PATH = `${DESK_BASE_PATH}/feed/stream`;

/**
 * Reads the feed page. The route answers `{ items }`; an earlier draft of the
 * contract named the list `events`, so both are accepted.
 */
function readFeedPage(body: unknown, path: string): DeskFeedPage {
  if (!isRecord(body)) throw unexpectedResponse(path);
  const items = Array.isArray(body.items) ? body.items : body.events;
  if (!Array.isArray(items)) throw unexpectedResponse(path);
  const nextCursor = typeof body.next_cursor === 'string' ? body.next_cursor : null;
  return { items: items as DeskEvent[], next_cursor: nextCursor };
}

/**
 * The turn answer with only the artifacts that a card can render, in its
 * artifact list and in both of its events. A stored artifact of an older
 * shape is dropped as the live feed and the voice socket drop it.
 */
function readTurnResult(result: DeskTurnResult, threadId: string, input: DeskTurnInput): DeskTurnResult {
  const { user_event: user, assistant_event: answer } = result;
  // Earlier servers omitted some pairing fields. When present they must
  // identify the requested turn before either event or its cards can render.
  // A retry can answer an older question after other events intervened.
  const kind = { type: 'user_text', dictate: 'user_voice', forwarded: 'user_forwarded' }[input.mode];
  const mode = input.mode === 'dictate' ? 'dictate' : 'type'; // Forwarded messages are stored as typed.
  const turnId = input.client_turn_id ?? user.client_turn_id;
  const replyTo = answer.content?.reply_to;
  if ([user, answer].some(event =>
    (event.thread_id != null && event.thread_id !== threadId)
    || (event.client_turn_id != null && turnId != null && event.client_turn_id !== turnId)
    || (event.mode != null && event.mode !== mode)
    || (event.id != null && (typeof event.id !== 'string' || !event.id.trim()))
    || (event.seq != null && (!Number.isSafeInteger(event.seq) || event.seq < 1 || event.seq > MAX_EVENT_SEQ)))
    || (user.kind != null && user.kind !== kind)
    || !matchesAnnualReply(user, input) || !matchesPortReply(user, input) || !matchesSpreadReply(user, input)
    || (input.review_plan_id != null
      ? !matchesReview(user, input.review_plan_id)
      : user.content?.review_plan_id != null)
    || (answer.kind != null && answer.kind !== 'assistant_turn')
    || (user.id != null && user.id === answer.id)
    || (replyTo != null && replyTo !== user.id)
    || (user.seq != null && answer.seq != null && answer.seq <= user.seq)) {
    // The POST may have succeeded. Let the caller verify with history.
    throw unexpectedResponse('/turns');
  }
  const artifacts = validDeskArtifacts(result.artifacts);
  const userEvent = withValidArtifacts(result.user_event);
  const assistant = withValidArtifacts(result.assistant_event);
  // The thread history projects reply onto text. Match it on POST and replay.
  const content = assistant.content;
  const assistantEvent = typeof content?.reply === 'string' && content.text == null
    ? { ...assistant, content: { ...content, text: content.reply } }
    : assistant;
  const unchanged = artifacts.length === result.artifacts.length
    && userEvent === result.user_event
    && assistantEvent === result.assistant_event;
  if (unchanged) return result;
  return { ...result, artifacts, user_event: userEvent, assistant_event: assistantEvent };
}

export function createDeskApi(transport: DeskTransport = deskFetch) {
  const alertStatus = (key: 'comparison_id' | 'physical_offer_id', id: string) =>
    withDeskDeadline(12_000, async signal => {
      const path = '/triggers?' + key + '=' + encodeId(id);
      const body = await transport<unknown>(DESK_BASE_PATH + path, { signal, cache: 'no-store' });
      const result = readEnvelope<AlertStatus>(body, path, { arrays: ['triggers'] });
      if (!validDecision(result.decision, id)) throw unexpectedResponse(path);
      return result;
    });

  const get = <T>(path: string) => transport<T>(`${DESK_BASE_PATH}${path}`);
  const send = <T>(method: string, path: string, body?: unknown, signal?: AbortSignal) => transport<T>(`${DESK_BASE_PATH}${path}`, {
    method,
    body: body === undefined ? undefined : jsonBody(body),
    ...(signal && { signal }),
  });

  /** Reads a list route, which answers with its list under one key, such as `{ "threads": [...] }`. */
  const getList = async <T>(path: string, key: string, deadlineMs?: number, parent?: AbortSignal): Promise<T[]> => {
    const body = deadlineMs ? await withDeskDeadline(deadlineMs,
      signal => transport<unknown>(`${DESK_BASE_PATH}${path}`, { signal, cache: 'no-store' }), parent) : await get<unknown>(path);
    return readEnvelope<Record<string, T[]>>(body, path, { arrays: [key] })[key];
  };

  /** Sends a write whose answer must be the envelope of its route. */
  const sendFor = async <T>(method: string, path: string, body: unknown, shape: EnvelopeShape, signal?: AbortSignal): Promise<T> => (
    readEnvelope<T>(await send<unknown>(method, path, body, signal), path, shape)
  );

  /** Sends a write that answers with one object under one key, such as `{ "mandate": {...} }`. */
  const sendForItem = async <T>(method: string, path: string, body: unknown, key: string): Promise<T> => (
    (await sendFor<Record<string, T>>(method, path, body, { objects: [key] }))[key]
  );

  /** The shared short-lived token of the routes that cannot send an `Authorization` header. */
  const streamToken = async (signal?: AbortSignal): Promise<string> => {
    const path = '/auth/stream-token';
    const body = await transport<unknown>(path, { signal, cache: 'no-store' });
    if (!isRecord(body) || typeof body.stream_token !== 'string') throw unexpectedResponse(path);
    return body.stream_token;
  };

  /**
   * A single-use ticket that admits one voice socket for one thread and mode.
   * The voice socket refuses the shared stream token.
   */
  const voiceTicket = async (threadId: string, mode: VoiceMode, expectedSeq?: 0): Promise<DeskVoiceTicket> => {
    const path = '/voice/ticket';
    const body = await send<unknown>('POST', path, {
      thread_id: threadId,
      mode,
      ...(mode === 'call' && expectedSeq === 0 && { expected_seq: expectedSeq }),
    });
    if (!isRecord(body) || typeof body.ticket !== 'string' || body.ticket === '' || typeof body.expires_at !== 'string') {
      throw unexpectedResponse(path);
    }
    return { ticket: body.ticket, expires_at: body.expires_at };
  };

  // A new deadline for each page allows long conversations to keep loading.
  const readThread = (path: string, signal?: AbortSignal, earlierOrder = false) => withDeskDeadline(THREAD_READ_MS,
    current => transport<unknown>(`${DESK_BASE_PATH}${path}`, {
      signal: current, cache: 'no-store',
      ...(earlierOrder && { headers: {
        'X-Desk-Earlier-Order': '1', 'X-Desk-Earlier-Order-Limit': String(EARLIER_ORDER_LIMIT),
        'X-Desk-Keep-Recent': '1',
      } }),
    }), signal);

  /**
   * Recent and earlier reads normally end after one page. If skipping older
   * events would hide state, the server answers recent with the first page
   * and has_more. Continue from its last sequence just like a forward read.
   */
  const threadHistory = async (
    threadId: string, cursor: ThreadCursor = {}, signal?: AbortSignal, pageSize?: number,
    legacyRows?: WeakSet<DeskEvent>, orders?: 'request' | 'overlap',
  ) => {
    if (!validPathId(threadId)) throw new RangeError('Invalid thread ID');
    if ('before_seq' in cursor && (!Number.isSafeInteger(cursor.before_seq)
      || cursor.before_seq < 1 || cursor.before_seq > MAX_EVENT_SEQ)) throw new RangeError('Invalid event cursor');
    const generation = getAuthGeneration();
    const windowed = 'recent' in cursor || 'before_seq' in cursor;
    let modern = 'recent' in cursor;
    let legacy = legacyRows;
    const ids = windowed || legacyRows ? new Set<string>() : undefined;
    const events: DeskEvent[] = [];
    let limit = windowed ? RECENT_PAGE_SIZE : pageSize ?? EVENT_PAGE_SIZE;
    let ceiling = MAX_EVENT_PAGE_SIZE;
    signal?.throwIfAborted();
    for (;;) {
      const path = withQuery(`/threads/${encodeId(threadId)}/events`, { ...cursor, limit });
      const optIn = orders === 'request' && 'recent' in cursor;
      let body: unknown;
      try {
        body = await readThread(path, signal, optIn);
      } catch (error) {
        // A preflight can fail if an older gateway rejects the optional header.
        if (optIn && error instanceof TypeError) {
          orders = undefined;
          continue;
        }
        // A different instance can reject the cursor the list advertised.
        // Keep the same signal and validation for the forward retry.
        if ('recent' in cursor && error instanceof DeskApiError && error.code === 'INVALID_DESK_REQUEST'
          && (error.status === 400 || error.status === 422)) {
          cursor = {};
          limit = EVENT_PAGE_SIZE;
          continue;
        }
        // During rollout a continuation can reach a server with the old cap.
        if (limit <= EVENT_PAGE_SIZE || !(error instanceof DeskApiError)
          || error.status !== 422 || error.code !== 'INVALID_DESK_REQUEST') throw error;
        ceiling = EVENT_PAGE_SIZE;
        limit = EVENT_PAGE_SIZE;
        continue;
      } finally {
        // A single read may span several requests. Never continue under another sign-in.
        signal?.throwIfAborted();
        if (generation !== getAuthGeneration()) throw new DOMException('Authentication session changed', 'AbortError');
      }
      let earlierOrder: EarlierOrders | undefined;
      if (isRecord(body) && ('earlier_order' in body || 'kept_recent' in body)) {
        if (!('recent' in cursor)) throw unexpectedResponse(path);
        const summary = body.thread as DeskThread;
        const size = body.max_event_page_size;
        const kept = 'kept_recent' in body;
        if (optIn && (!kept || body.kept_recent === true) && body.has_earlier === true && body.has_more === false
          && (size === undefined || (typeof size === 'number' && Number.isSafeInteger(size) && size >= 1))
          && validThreadSummary(summary) && summary.id === threadId && summary.status === 'open' && Array.isArray(body.events)) {
          earlierOrder = readEarlierOrder(body.earlier_order, body.events, threadId, limit, kept);
        }
        if (!earlierOrder) {
          // Replay from the beginning with the usual identity, legacy-order
          // and continuation checks. No part of this reply has been admitted.
          cursor = {};
          limit = EVENT_PAGE_SIZE;
          continue;
        }
      }
      const response = readEnvelope<ThreadEventPage>(body, path, {
        objects: ['thread'],
        arrays: ['events'],
      });
      const { thread, events: page, has_more: more, has_earlier: earlier, max_event_page_size: advertised } = response;
      if (!validThreadSummary(thread) || thread.id !== threadId || page.length > limit || (more === true && page.length === 0)
        || (more !== undefined && typeof more !== 'boolean')
        || (more === undefined && (limit > EVENT_PAGE_SIZE || advertised !== undefined))
        || (advertised !== undefined && (!Number.isSafeInteger(advertised) || advertised < 1))) {
        throw unexpectedResponse(path);
      }
      if (thread.status === 'archived') throw new DeskApiError('Archived chat', 404, 'THREAD_NOT_FOUND');
      if ('recent' in cursor || 'before_seq' in cursor) {
        if (typeof earlier !== 'boolean' || typeof more !== 'boolean'
          || (earlier && (more || !page.length || page[0]?.seq === 1))
          || ('before_seq' in cursor && more)) throw unexpectedResponse(path);
      } else if (earlier !== undefined && earlier !== false) throw unexpectedResponse(path);
      if (more === true) modern = true;
      if (more === undefined) legacy ??= new WeakSet<DeskEvent>();
      let afterSeq = 'after_seq' in cursor ? cursor.after_seq : undefined;
      for (const event of page) {
        if (!event || (event.thread_id !== undefined && event.thread_id !== threadId)
          || !Number.isSafeInteger(event.seq) || event.seq <= (afterSeq ?? 0) || event.seq > MAX_EVENT_SEQ
          || ('before_seq' in cursor && event.seq >= cursor.before_seq)) {
          throw unexpectedResponse(path);
        }
        if (ids) {
          if (event.thread_id !== threadId || typeof event.id !== 'string' || !event.id.trim() || ids.has(event.id)) {
            throw unexpectedResponse(path);
          }
          ids.add(event.id);
        }
        afterSeq = event.seq;
        const safe = withValidArtifacts(event);
        // Filtering an extra card could hide a reused proposal on the page
        // that is supposed to verify the orders already shown.
        if (orders === 'overlap' && safe !== event) throw unexpectedResponse(path);
        // Without has_more this server returns the original card, even if
        // the proposal was discarded since the message was written.
        if (more === undefined) legacy?.add(safe);
        events.push(safe);
      }
      // Only older servers without has_more signal the end with a short page.
      if (pageSize !== undefined || more === false || (more === undefined && page.length < limit)) {
        // A backward read checks only the cards left after trimming its lookahead.
        if (legacy && !legacyRows) {
          // On standalone legacy history a slow order service must not
          // delay the conversation. Only mounted cards perform these reads.
          await projectLegacyOrders(threadId, events, legacy, modern ? 'forward' : 'mounted', signal);
          signal?.throwIfAborted();
          if (generation !== getAuthGeneration()) throw new DOMException('Authentication session changed', 'AbortError');
        }
        return { thread, events: withCallTranscripts(events), hasEarlier: earlier === true, ...(earlierOrder && { earlierOrder }) };
      }
      if (afterSeq === MAX_EVENT_SEQ) throw unexpectedResponse(path);
      cursor = { after_seq: afterSeq };
      limit = Math.min(ceiling, advertised ?? EVENT_PAGE_SIZE);
    }
  };

  /** One proposal by its ID, also one older than the newest page of the list. */
  const getProposal = async (id: string, signal?: AbortSignal): Promise<DeskProposal> => {
    const path = `/proposals/${encodeId(id)}`;
    const body = signal ? await transport<unknown>(`${DESK_BASE_PATH}${path}`, { signal, cache: 'no-store' })
      : await get<unknown>(path);
    return readEnvelope<{ proposal: DeskProposal }>(body, path, { objects: ['proposal'] }).proposal;
  };

  const getForEvent = async (
    id: string, threadId: string, eventId: string, signal?: AbortSignal,
  ): Promise<DeskProposal> => {
    if (!id.trim() || id === '.' || id === '..' || !threadId || !eventId) throw unexpectedResponse('/proposals');
    const generation = getAuthGeneration();
    const proposal = await withDeskDeadline(4_000, current => getProposal(id, current), signal);
    signal?.throwIfAborted();
    if (generation !== getAuthGeneration()) throw new DOMException('Authentication session changed', 'AbortError');
    if (proposal.id !== id || proposal.thread_id !== threadId || proposal.kind !== 'single_order'
      || !('event_id' in proposal) || proposal.event_id !== eventId
      || proposal.ladder_group_id != null || proposal.ladder_row_index != null
      || (proposal.status === 'pending' && proposal.order_id != null)
      || !['pending', 'confirmed', 'rejected', 'expired', 'auto_executed'].includes(proposal.status)
      || (proposal.order_id != null && typeof proposal.order_id !== 'string')) throw unexpectedResponse('/proposals');
    return proposal;
  };

  /** Check outcomes on legacy cards without replacing the terms of the original order. */
  const projectLegacyOrders = async (
    threadId: string, events: DeskEvent[], legacy: WeakSet<DeskEvent>,
    mode: 'earlier' | 'forward' | 'overlap' | 'mounted', signal?: AbortSignal,
  ) => {
    const pending = new Map<string, string>();
    for (const event of events) {
      if (!legacy.has(event)) continue;
      for (const card of event.artifacts) {
        if (card.artifact_type === 'order_proposal' && card.status === 'pending') {
          pending.set(card.proposal_id, event.id);
        }
      }
    }
    if (!pending.size) return true;
    // A backward page is independently retryable. For initial history
    // check the newest four. On older hosts check the rest as they appear.
    const backward = mode === 'earlier' || mode === 'overlap';
    if (backward && pending.size > MAX_LEGACY_PROPOSAL_READS) return false;
    const checks = [...pending].slice(-MAX_LEGACY_PROPOSAL_READS);
    const proposals = new Map<string, DeskProposal>();
    if (mode !== 'mounted') await Promise.all(checks.map(async ([id, eventId]) => {
      try {
        proposals.set(id, await getForEvent(id, threadId, eventId, signal));
      } catch (error) {
        if (mode !== 'forward' || isIdentityChangeAbort(error)
          || (error instanceof DeskApiError && error.code === MARKET_SUPPORT_ACTIVE_CODE)) throw error;
      }
    }));
    for (const [i, event] of events.entries()) {
      if (!legacy.has(event)) continue;
      const artifacts: DeskEvent['artifacts'] = event.artifacts.map((card) => {
        if (card.artifact_type !== 'order_proposal' || card.status !== 'pending') return card;
        const current = pending.get(card.proposal_id) === event.id ? proposals.get(card.proposal_id) : undefined;
        if (!current && backward) throw unexpectedResponse('/proposals');
        if (!current || (current.status === 'pending' && !sameTerms(card, current))) {
          const unknown: OrderProposalArtifact = {
            ...card, status: 'unknown', order_id: null, executable_market: false, accepts_orders: false,
          };
          if (mode === 'mounted' && event.thread_id === threadId && event.kind === 'assistant_turn'
            && pending.get(card.proposal_id) === event.id) {
            const newest = checks.some(([id]) => id === card.proposal_id);
            deferredOrderChecks.set(unknown, newest ? 'initial' : 'visible');
            pending.delete(card.proposal_id);
          }
          return unknown;
        }
        if (mode === 'overlap' && current.status !== 'pending') {
          // A legacy dismissal can omit the computed total. Never project
          // a settlement or an order link for different approval terms.
          const dismissed = current.status === 'rejected' || current.status === 'expired';
          const terms = dismissed ? { total_value_usd: card.total_value_usd, ...current } : current;
          if (!sameTerms(card, terms)) throw unexpectedResponse('/proposals');
        }
        const recovery = current.order_recovery_required === true ? { order_recovery_required: true } : {};
        if (current.status !== 'pending') return { ...card, ...recovery, status: current.status, order_id: current.order_id ?? null };
        // Use only the market check made for this read. Older servers
        // can omit accepts_orders and report only executable_market.
        return {
          ...card, ...recovery, order_id: null, executable_market: current.executable_market === true,
          accepts_orders: (current.accepts_orders ?? current.executable_market) === true,
        };
      });
      if (artifacts.some((card, j) => card !== event.artifacts[j])) events[i] = { ...event, artifacts };
    }
    return true;
  };

  /** Only for a recent conversation whose next request reached an older server. */
  const legacyEarlier = async (id: string, before: number, signal: AbortSignal, verifyOrders = false) => {
    const orders = verifyOrders ? 'overlap' : undefined;
    if (!Number.isSafeInteger(before) || before <= 1 || before > MAX_EVENT_SEQ) throw new RangeError('Invalid event cursor');
    const generation = getAuthGeneration();
    const checkSession = () => {
      signal.throwIfAborted();
      if (generation !== getAuthGeneration()) throw new DOMException('Authentication session changed', 'AbortError');
    };
    // Read one extra row to detect a continuation. Fall back to a forward
    // scan when a gap could hide part of the prefix.
    const first = Math.max(1, before - RECENT_PAGE_SIZE - 1);
    const legacy = new WeakSet<DeskEvent>();
    const belongs = (event: DeskEvent) => event.thread_id === id && event.seq < before;
    const range = await threadHistory(id, { after_seq: first - 1 }, signal, before - first, legacy, orders);
    let prefix = range.events.filter(belongs);
    checkSession();
    if (first > 1 && prefix.length <= RECENT_PAGE_SIZE) {
      const full = await threadHistory(id, {}, signal, undefined, legacy, orders);
      prefix = full.events.filter(belongs);
      checkSession();
    }
    const events = prefix.slice(-RECENT_PAGE_SIZE);
    const hasEarlier = prefix.length > RECENT_PAGE_SIZE;
    const verified = await projectLegacyOrders(id, events, legacy, orders ?? 'earlier', signal);
    checkSession();
    if (!verified) return threadHistory(id, { before_seq: before }, signal, undefined, undefined, orders);
    return { events, hasEarlier };
  };

  return {
    capabilities: () => withDeskDeadline(12_000, signal =>
      transport<DeskCapabilities>(`${DESK_BASE_PATH}/capabilities`, { signal, cache: 'no-store' })),

    profile: {
      get: () => get<DeskProfile>('/profile'),
      update: (update: DeskProfileUpdate) => send<DeskProfile>('PUT', '/profile', update),
    },

    supplyProfiles: {
      list: () => getList<SupplyProfile>('/supply-profiles', 'supply_profiles'),
      create: (input: SupplyProfileInput) => send<SupplyProfile>('POST', '/supply-profiles', input),
      archive: (id: string) => send<void>('DELETE', `/supply-profiles/${encodeId(id)}`),
    },

    memory: {
      list: () => getList<DeskMemoryItem>('/memory', 'memory'),
      forget: (id: string) => send<void>('DELETE', `/memory/${encodeId(id)}`),
    },

    threads: {
      list: async (signal?: AbortSignal) => {
        const body = await readThread('/threads', signal);
        const { threads } = readEnvelope<{ threads: DeskThread[] }>(body, '/threads', { arrays: ['threads'] });
        if (!threads.every(validThreadSummary)) throw unexpectedResponse('/threads');
        return threads;
      },
      create: (title?: string, clientThreadId?: string, onlyIfEmpty?: true) => withDeskDeadline(12_000, async (signal) => {
        if (onlyIfEmpty && !validPathId(clientThreadId)) throw new RangeError('Invalid client thread ID');
        const thread = await send<DeskThread>('POST', '/threads', {
          ...(title && { title }),
          ...(clientThreadId !== undefined && { client_thread_id: clientThreadId }),
          ...(onlyIfEmpty && { only_if_empty: true }),
        }, signal);
        if (!validThreadSummary(thread) || thread.status !== 'open'
          || (clientThreadId !== undefined && thread.id !== clientThreadId)) throw unexpectedResponse('/threads');
        return thread;
      }),
      history: async (id: string, signal?: AbortSignal) => {
        const { thread, events } = await threadHistory(id, {}, signal);
        return { thread, events };
      },
      recent: (id: string, signal?: AbortSignal, includeEarlierOrder = false) => (
        threadHistory(id, { recent: 'true' }, signal, undefined, undefined, includeEarlierOrder ? 'request' : undefined)
      ),
      earlier: (id: string, before: number, signal?: AbortSignal, verifyOrders = false) => (
        threadHistory(id, { before_seq: before }, signal, undefined, undefined, verifyOrders ? 'overlap' : undefined)
      ),
      legacyEarlier,
      /** A single read, even if newer messages follow the range. */
      eventRange: async (id: string, first: number, last: number, signal: AbortSignal) => {
        const size = last - first + 1;
        if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(last)
          || last > MAX_EVENT_SEQ || size < 1 || size > EVENT_PAGE_SIZE) throw new RangeError('Invalid event range');
        const { events } = await threadHistory(id, { after_seq: first - 1 }, signal, size);
        return events.filter((event) => event.thread_id === id && event.seq <= last);
      },
      events: async (id: string, afterSeq?: number, signal?: AbortSignal) => (
        (await threadHistory(id, { after_seq: afterSeq }, signal)).events
      ),
      // The server awaits generation inline under a four-minute attempt lease.
      // A short client timeout could cancel a healthy answer.
      sendTurn: (threadId: string, input: DeskTurnInput) => withDeskDeadline(250_000, async (signal) => (
        readTurnResult(await sendFor<DeskTurnResult>(
          'POST',
          `/threads/${encodeId(threadId)}/turns`,
          input,
          { objects: ['user_event', 'assistant_event'], arrays: ['artifacts', 'proposals'] },
          signal,
        ), threadId, input)
      )),
    },

    proposals: {
      list: (query: ProposalQuery = {}) => getList<DeskProposal>(
        withQuery('/proposals', { status: query.status, limit: query.limit, ladder_group_id: query.ladder_group_id }),
        'proposals',
        query.ladder_group_id ? 4_000 : undefined,
      ),
      get: (id: string, signal?: AbortSignal) => getProposal(id, signal),
      getForEvent,
      confirm: (id: string, input: ConfirmProposalInput = {}) => withDeskDeadline(ORDER_WRITE_MS, signal => (
        sendFor<ConfirmProposalResult>('POST', `/proposals/${encodeId(id)}/confirm`, input, { objects: ['proposal'] }, signal)
      )),
      discard: (id: string) => withDeskDeadline(ORDER_WRITE_MS, signal => (
        sendFor<DiscardProposalResult>('POST', `/proposals/${encodeId(id)}/discard`, {}, { objects: ['proposal'] }, signal)
      )),
    },

    ladders: {
      // Rust confirms up to 24 pending rows sequentially. Give each the
      // same allowance as a single placement, after any passkey prompt.
      confirmAll: (ladderGroupId: string, webauthnAssertion?: WebAuthnAssertion, pending = 24) => (
        withDeskDeadline(ORDER_WRITE_MS * pending, signal => sendFor<LadderConfirmResult>(
          'POST',
          `/ladders/${encodeId(ladderGroupId)}/confirm-all`,
          webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
          { arrays: ['rows'] },
          signal,
        ))
      ),
    },

    mandates: {
      list: async ({ mandate_id }: { mandate_id?: string } = {}, signal?: AbortSignal) => {
        const path = withQuery('/mandates', { mandate_id });
        const rows = await getList<DeskMandate>(path, 'mandates', mandate_id || signal ? 12_000 : undefined, signal);
        if (mandate_id && (rows.length > 1 || (rows.length === 1 && rows[0]?.id !== mandate_id))) {
          throw unexpectedResponse('/mandates');
        }
        return rows;
      },
      create: (input: DeskMandateInput) => sendForItem<DeskMandate>('POST', '/mandates', input, 'mandate'),
      pauseFromChat: (artifactId: string, webauthnAssertion?: WebAuthnAssertion) => withDeskDeadline(12_000, async signal => (
        await sendFor<{ mandate: DeskMandate }>('POST', `/mandates/pause-from-chat/${encodeId(artifactId)}`,
          webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {}, { objects: ['mandate'] }, signal)
      ).mandate),
      setStatus: (id: string, update: DeskMandateStatusUpdate) => (
        sendForItem<DeskMandate>('PATCH', `/mandates/${encodeId(id)}`, update, 'mandate')
      ),
      revoke: (id: string, webauthnAssertion?: WebAuthnAssertion) => sendForItem<DeskMandate>(
        'POST',
        `/mandates/${encodeId(id)}/revoke`,
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
        'mandate',
      ),
    },

    triggers: {
      confirmChange: (artifactId: string) => withDeskDeadline(12_000, async signal => (
        await sendFor<{ trigger: AlertSnapshot }>(
          'POST', `/triggers/changes/${encodeId(artifactId)}`, {}, { objects: ['trigger'] }, signal,
        )
      ).trigger),
      fromChat: (artifactId: string) => withDeskDeadline(12_000, async signal => (
        await sendFor<{ trigger: DeskTrigger }>(
          'POST', `/triggers/from-chat/${encodeId(artifactId)}`, {}, { objects: ['trigger'] }, signal,
        )
      ).trigger),
      comparisonStatus: (id: string) => alertStatus('comparison_id', id),
      physicalOfferStatus: (id: string) => alertStatus('physical_offer_id', id),
      fromPhysicalOffer: (draft: PhysicalOfferDraft) => withDeskDeadline(12_000, async signal => {
        const path = '/triggers/from-physical-offer/' + encodeId(draft.artifact_id);
        const body = await sendFor<PhysicalOfferReceipt>('POST', path, {}, { objects: ['trigger'] }, signal);
        if (!validPhysicalReceipt(body, draft)) throw unexpectedResponse(path);
        return body;
      }),
      fromComparison: (card: PortComparisonArtifact, expires: string) => withDeskDeadline(12_000, async signal => {
        const path = '/triggers/from-comparison/' + encodeId(card.artifact_id);
        if (!validSavingsBinding(card)) throw unexpectedResponse(path);
        const body = await sendFor<PortSavingsReceipt>('POST', path, { expires_at: expires }, { objects: ['trigger'] }, signal);
        if (!validSavingsReceipt(body, card.artifact_id, expires, card.comparison.terms, card.voyage)) throw unexpectedResponse(path);
        return body;
      }),
      list: (includePhysical = false) => getList<StoredTrigger>(
        includePhysical ? '/triggers?include_physical=true' : '/triggers', 'triggers',
      ),
      create: (input: DeskTriggerInput) => sendForItem<DeskTrigger>('POST', '/triggers', input, 'trigger'),
      update: (id: string, update: DeskTriggerUpdate) => (
        sendForItem<DeskTrigger>('PATCH', `/triggers/${encodeId(id)}`, update, 'trigger')
      ),
      remove: async (id: string) => deletedAlertStatus(await send<unknown>('DELETE', `/triggers/${encodeId(id)}`), id),
    },

    feed: async (query: FeedQuery = {}, signal?: AbortSignal): Promise<DeskFeedPage> => {
      signal?.throwIfAborted();
      const path = withQuery('/feed', { before: query.before, limit: query.limit, event_id: query.event_id });
      const body = signal ? await transport<unknown>(`${DESK_BASE_PATH}${path}`, { signal, cache: 'no-store' })
        : await get<unknown>(path);
      signal?.throwIfAborted();
      return readFeedPage(body, path);
    },

    checkAlertPrice: async (
      eventId: string, artifact: ProactiveOpportunityArtifact, signal?: AbortSignal,
    ): Promise<AlertPriceCheck> => {
      signal?.throwIfAborted();
      if (!validPathId(eventId) || !validPriceAlert(artifact)) throw unexpectedResponse('/feed');
      const path = `/feed/${encodeId(eventId)}/price`;
      const { artifact_id: id, price_alert: alert } = artifact;
      const result = await transport<unknown>(`${DESK_BASE_PATH}${path}`, { cache: 'no-store', signal });
      signal?.throwIfAborted();
      if (!matchesPriceCheck(result, eventId, id, alert)) throw unexpectedResponse(path);
      return result;
    },

    /** A short-lived token for the feed stream. */
    streamToken,

    voice: {
      /** A single-use admission ticket of the voice socket. */
      ticket: voiceTicket,
    },

    push: {
      /** The VAPID public key, for a server whose capabilities do not carry it. */
      vapidKey: async (parent?: AbortSignal): Promise<string> => {
        const path = '/push/vapid-key';
        const body = await withDeskDeadline(5_000,
          signal => transport<unknown>(`${DESK_BASE_PATH}${path}`, { signal, cache: 'no-store' }), parent);
        const key = isRecord(body) ? body.vapid_public_key ?? body.public_key : undefined;
        if (typeof key !== 'string' || key === '') throw unexpectedResponse(path);
        return key;
      },
      /** Read only the opaque registration ID. Legacy servers lack this
       * method, which leaves the device unconfirmed until the next opt-in. */
      active: async (id: string, parent?: AbortSignal): Promise<boolean | null> => {
        if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) return null;
        const path = `/push/subscriptions/${id}`;
        try {
          const body = await withDeskDeadline(5_000,
            signal => transport<unknown>(`${DESK_BASE_PATH}${path}`, { signal, cache: 'no-store' }), parent);
          if (!isRecord(body) || typeof body.active !== 'boolean') throw unexpectedResponse('/push/subscriptions');
          return body.active;
        } catch (error) {
          if (error instanceof DeskApiError && (error.status === 404 || error.status === 405)) return null;
          throw error;
        }
      },
      subscribe: (input: DeskPushSubscriptionInput) => (
        sendForItem<DeskPushSubscription>('POST', '/push/subscriptions', input, 'subscription')
      ),
      unsubscribe: (id: string) => send<void>('DELETE', `/push/subscriptions/${encodeId(id)}`),
    },

    webauthn: {
      /**
       * Starts a passkey registration. The first passkey starts without an
       * assertion; a user who has a passkey signs the addition of another one
       * (purpose `register`, target `add-credential`).
       */
      registerStart: (webauthnAssertion?: WebAuthnAssertion) => send<WebAuthnRegistrationStart>(
        'POST',
        '/webauthn/register/start',
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
      ),
      registerFinish: (input: WebAuthnRegistrationFinish) => send<void>('POST', '/webauthn/register/finish', input),
      // Bound the challenge exchange separately from the user's passkey prompt.
      stepUpStart: (purpose: WebAuthnPurpose, targetId: string) => withDeskDeadline(12_000, signal => (
        send<WebAuthnStepUpStart>('POST', '/webauthn/step-up/start', { purpose, target_id: targetId }, signal)
      )),
      credentials: () => getList<DeskPasskeyCredential>('/webauthn/credentials', 'credentials'),
      /** Removes a passkey; a user with a passkey signs the removal with one. */
      revokeCredential: (id: string, webauthnAssertion?: WebAuthnAssertion) => send<void>(
        'DELETE',
        `/webauthn/credentials/${encodeId(id)}`,
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : undefined,
      ),
    },
  };
}

export type DeskApi = ReturnType<typeof createDeskApi>;

export const deskApi = createDeskApi();
