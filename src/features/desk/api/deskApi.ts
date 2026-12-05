// Typed client for the Desk v2 routes (`/api/desk/*`).
//
// The transport (deskTransport.ts) carries the session token; this module
// checks each route's envelope. Both are local to the Desk so that the Desk
// chunk loads only when a Desk view opens.

import {
  DESK_BASE_PATH,
  DeskApiError,
  UNEXPECTED_RESPONSE_CODE,
  deskFetch,
  type DeskTransport,
} from './deskTransport';
import { validDeskArtifacts, withValidArtifacts } from './artifactValidation';
import type {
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
  DeskTrigger,
  DeskTriggerInput,
  DeskTriggerUpdate,
  DeskTurnInput,
  DeskTurnResult,
  DeskVoiceTicket,
  DiscardProposalResult,
  LadderConfirmResult,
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

/** The largest page of thread events that the server returns. */
const EVENT_PAGE_SIZE = 200;

export interface FeedQuery {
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
function readTurnResult(result: DeskTurnResult): DeskTurnResult {
  const artifacts = validDeskArtifacts(result.artifacts);
  const userEvent = withValidArtifacts(result.user_event);
  const assistantEvent = withValidArtifacts(result.assistant_event);
  const unchanged = artifacts.length === result.artifacts.length
    && userEvent === result.user_event
    && assistantEvent === result.assistant_event;
  if (unchanged) return result;
  return { ...result, artifacts, user_event: userEvent, assistant_event: assistantEvent };
}

export function createDeskApi(transport: DeskTransport = deskFetch) {
  const get = <T>(path: string) => transport<T>(`${DESK_BASE_PATH}${path}`);
  const send = <T>(method: string, path: string, body?: unknown) => transport<T>(`${DESK_BASE_PATH}${path}`, {
    method,
    body: body === undefined ? undefined : jsonBody(body),
  });

  /** Reads a list route, which answers with its list under one key, such as `{ "threads": [...] }`. */
  const getList = async <T>(path: string, key: string): Promise<T[]> => {
    const body = await get<unknown>(path);
    return readEnvelope<Record<string, T[]>>(body, path, { arrays: [key] })[key];
  };

  /** Sends a write whose answer must be the envelope of its route. */
  const sendFor = async <T>(method: string, path: string, body: unknown, shape: EnvelopeShape): Promise<T> => (
    readEnvelope<T>(await send<unknown>(method, path, body), path, shape)
  );

  /** Sends a write that answers with one object under one key, such as `{ "mandate": {...} }`. */
  const sendForItem = async <T>(method: string, path: string, body: unknown, key: string): Promise<T> => (
    (await sendFor<Record<string, T>>(method, path, body, { objects: [key] }))[key]
  );

  /** The shared short-lived token of the routes that cannot send an `Authorization` header. */
  const streamToken = async (): Promise<string> => {
    const path = '/auth/stream-token';
    const body = await transport<unknown>(path);
    if (!isRecord(body) || typeof body.stream_token !== 'string') throw unexpectedResponse(path);
    return body.stream_token;
  };

  /**
   * A single-use ticket that admits one voice socket for one thread and mode.
   * The voice socket refuses the shared stream token.
   */
  const voiceTicket = async (threadId: string, mode: VoiceMode): Promise<DeskVoiceTicket> => {
    const path = '/voice/ticket';
    const body = await send<unknown>('POST', path, { thread_id: threadId, mode });
    if (!isRecord(body) || typeof body.ticket !== 'string' || body.ticket === '' || typeof body.expires_at !== 'string') {
      throw unexpectedResponse(path);
    }
    return { ticket: body.ticket, expires_at: body.expires_at };
  };

  /**
   * Reads every event of a thread. The route answers `{ thread, events }` with
   * one page of events in sequence order, so the next page starts after the
   * last sequence number of a full page.
   */
  const threadEvents = async (threadId: string): Promise<DeskEvent[]> => {
    const events: DeskEvent[] = [];
    let afterSeq: number | undefined;
    for (;;) {
      const path = withQuery(`/threads/${encodeId(threadId)}/events`, { after_seq: afterSeq, limit: EVENT_PAGE_SIZE });
      const page = readEnvelope<{ events: DeskEvent[] }>(await get<unknown>(path), path, {
        objects: ['thread'],
        arrays: ['events'],
      }).events;
      events.push(...page.map(withValidArtifacts));
      if (page.length < EVENT_PAGE_SIZE) return events;
      const lastSeq = page[page.length - 1].seq;
      // A page that does not move forward would repeat forever.
      if (typeof lastSeq !== 'number' || lastSeq <= (afterSeq ?? 0)) throw unexpectedResponse(path);
      afterSeq = lastSeq;
    }
  };

  return {
    capabilities: () => get<DeskCapabilities>('/capabilities'),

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
      list: () => getList<DeskThread>('/threads', 'threads'),
      create: (title?: string) => send<DeskThread>('POST', '/threads', title ? { title } : {}),
      events: threadEvents,
      sendTurn: async (threadId: string, input: DeskTurnInput): Promise<DeskTurnResult> => (
        readTurnResult(await sendFor<DeskTurnResult>(
          'POST',
          `/threads/${encodeId(threadId)}/turns`,
          input,
          { objects: ['user_event', 'assistant_event'], arrays: ['artifacts', 'proposals'] },
        ))
      ),
    },

    proposals: {
      list: (query: ProposalQuery = {}) => getList<DeskProposal>(
        withQuery('/proposals', { status: query.status, limit: query.limit, ladder_group_id: query.ladder_group_id }),
        'proposals',
      ),
      /** One proposal by its ID, also one older than the newest page of the list. */
      get: async (id: string): Promise<DeskProposal> => {
        const path = `/proposals/${encodeId(id)}`;
        return readEnvelope<{ proposal: DeskProposal }>(await get<unknown>(path), path, { objects: ['proposal'] }).proposal;
      },
      confirm: (id: string, input: ConfirmProposalInput = {}) => sendFor<ConfirmProposalResult>(
        'POST',
        `/proposals/${encodeId(id)}/confirm`,
        input,
        { objects: ['proposal'] },
      ),
      discard: (id: string) => sendFor<DiscardProposalResult>(
        'POST',
        `/proposals/${encodeId(id)}/discard`,
        {},
        { objects: ['proposal'] },
      ),
    },

    ladders: {
      confirmAll: (ladderGroupId: string, webauthnAssertion?: WebAuthnAssertion) => sendFor<LadderConfirmResult>(
        'POST',
        `/ladders/${encodeId(ladderGroupId)}/confirm-all`,
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
        { arrays: ['rows'] },
      ),
    },

    mandates: {
      list: () => getList<DeskMandate>('/mandates', 'mandates'),
      create: (input: DeskMandateInput) => sendForItem<DeskMandate>('POST', '/mandates', input, 'mandate'),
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
      list: () => getList<DeskTrigger>('/triggers', 'triggers'),
      create: (input: DeskTriggerInput) => sendForItem<DeskTrigger>('POST', '/triggers', input, 'trigger'),
      update: (id: string, update: DeskTriggerUpdate) => (
        sendForItem<DeskTrigger>('PATCH', `/triggers/${encodeId(id)}`, update, 'trigger')
      ),
      remove: (id: string) => send<void>('DELETE', `/triggers/${encodeId(id)}`),
    },

    feed: async (query: FeedQuery = {}): Promise<DeskFeedPage> => {
      const path = withQuery('/feed', { before: query.before, limit: query.limit });
      return readFeedPage(await get<unknown>(path), path);
    },

    /** A short-lived token for the feed stream. */
    streamToken,

    voice: {
      /** A single-use admission ticket of the voice socket. */
      ticket: voiceTicket,
    },

    push: {
      /** The VAPID public key, for a server whose capabilities do not carry it. */
      vapidKey: async (): Promise<string> => {
        const path = '/push/vapid-key';
        const body = await get<unknown>(path);
        const key = isRecord(body) ? body.vapid_public_key ?? body.public_key : undefined;
        if (typeof key !== 'string' || key === '') throw unexpectedResponse(path);
        return key;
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
      stepUpStart: (purpose: WebAuthnPurpose, targetId: string) => (
        send<WebAuthnStepUpStart>('POST', '/webauthn/step-up/start', { purpose, target_id: targetId })
      ),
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
