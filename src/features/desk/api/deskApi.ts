// Typed client for the Desk v2 routes (`/api/desk/*`).
//
// The transport carries the in-memory access token, refreshes it once on a 401
// and drops a response that arrives after the signed-in identity changed. It is
// local to the Desk so that the Desk chunk loads only when a Desk view opens.

import { API_URL } from '../../../services/config';
import { getAccessToken, getAuthGeneration, refreshAccessToken } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type {
  ConfirmProposalInput,
  ConfirmProposalResult,
  DeskCapabilities,
  DeskEvent,
  DeskFeedPage,
  DeskMandate,
  DeskMandateInput,
  DeskMemoryItem,
  DeskProfile,
  DeskProfileUpdate,
  DeskProposal,
  DeskThread,
  DeskTrigger,
  DeskTriggerInput,
  DeskTriggerUpdate,
  DeskTurnInput,
  DeskTurnResult,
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

/** The client-side code of a request the client refuses to send. */
export const MARKET_SUPPORT_ACTIVE_CODE = 'DESK_MARKET_SUPPORT_ACTIVE';

/** The client-side code of a successful response whose body does not have the documented shape. */
export const UNEXPECTED_RESPONSE_CODE = 'DESK_UNEXPECTED_RESPONSE';

export class DeskApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = 'DeskApiError';
    this.status = status;
    this.code = code;
  }
}

/** True when the request was abandoned because the signed-in identity changed. */
export const isIdentityChangeAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'AbortError';

export type DeskTransport = <T>(path: string, init?: RequestInit) => Promise<T>;

const DESK_BASE_PATH = '/desk';

function authorizedHeaders(init: RequestInit | undefined, token: string | null): Headers {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

async function errorFromResponse(response: Response): Promise<DeskApiError> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // A plain-text error still becomes a typed error below.
  }
  const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {};
  const detail = record.detail;
  const structured = detail !== null && typeof detail === 'object' ? detail as Record<string, unknown> : record;
  const code = typeof structured.code === 'string' ? structured.code : null;
  let message = response.statusText;
  if (typeof detail === 'string') {
    message = detail;
  } else if (typeof structured.message === 'string') {
    message = structured.message;
  } else if (text) {
    message = text;
  }
  return new DeskApiError(message, response.status, code);
}

function assertSameIdentity(generation: number): void {
  if (generation !== getAuthGeneration()) {
    throw new DOMException('Authentication session changed', 'AbortError');
  }
}

/**
 * Reads a response body for the session that sent the request. When the
 * identity changes during the read, the result is an `AbortError`, also when
 * the read itself fails, for example on a truncated body, so that an earlier
 * session's failure never reaches the app as a parse or stream error.
 */
async function readForIdentity<T>(generation: number, read: () => Promise<T>): Promise<T> {
  let value: T;
  try {
    value = await read();
  } catch (error) {
    assertSameIdentity(generation);
    throw error;
  }
  assertSameIdentity(generation);
  return value;
}

/**
 * The Desk acts only for the signed-in user, never inside an assisted supplier
 * workspace. Market Support can open at any moment, for example while a token
 * refresh is in flight, so every send checks again.
 */
function assertDeskAvailable(): void {
  if (getMarketSupportContextId()) {
    throw new DeskApiError('The Desk is unavailable in an assisted workspace.', 403, MARKET_SUPPORT_ACTIVE_CODE);
  }
}

/**
 * The default transport: `fetch` against the configured API with the session token.
 *
 * The identity is checked again after each await, including after the body is
 * read or fails to read, so a response for an earlier session never reaches the app.
 */
export const deskFetch: DeskTransport = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const url = `${API_URL}${path}`;
  const generation = getAuthGeneration();
  const send = (token: string | null) => {
    assertDeskAvailable();
    return fetch(url, {
      ...init,
      credentials: 'include',
      headers: authorizedHeaders(init, token),
    });
  };

  let response = await send(getAccessToken());
  assertSameIdentity(generation);
  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    assertSameIdentity(generation);
    if (refreshed) {
      response = await send(refreshed);
      assertSameIdentity(generation);
    }
  }
  if (!response.ok) {
    throw await readForIdentity(generation, () => errorFromResponse(response));
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return readForIdentity(generation, () => response.json() as Promise<T>);
};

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
      events.push(...page);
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
      sendTurn: (threadId: string, input: DeskTurnInput) => sendFor<DeskTurnResult>(
        'POST',
        `/threads/${encodeId(threadId)}/turns`,
        input,
        { objects: ['user_event', 'assistant_event'], arrays: ['artifacts', 'proposals'] },
      ),
    },

    proposals: {
      list: (status?: ProposalStatus, limit?: number) => (
        getList<DeskProposal>(withQuery('/proposals', { status, limit }), 'proposals')
      ),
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
      create: (input: DeskMandateInput) => send<DeskMandate>('POST', '/mandates', input),
      setStatus: (id: string, status: 'active' | 'paused') => (
        send<DeskMandate>('PATCH', `/mandates/${encodeId(id)}`, { status })
      ),
      revoke: (id: string, webauthnAssertion?: WebAuthnAssertion) => send<DeskMandate>(
        'POST',
        `/mandates/${encodeId(id)}/revoke`,
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
      ),
    },

    triggers: {
      list: () => getList<DeskTrigger>('/triggers', 'triggers'),
      create: (input: DeskTriggerInput) => send<DeskTrigger>('POST', '/triggers', input),
      update: (id: string, update: DeskTriggerUpdate) => (
        send<DeskTrigger>('PATCH', `/triggers/${encodeId(id)}`, update)
      ),
      remove: (id: string) => send<void>('DELETE', `/triggers/${encodeId(id)}`),
    },

    feed: (query: FeedQuery = {}) => (
      get<DeskFeedPage>(withQuery('/feed', { before: query.before, limit: query.limit }))
    ),

    voice: {
      /**
       * A short-lived token for the voice socket, which cannot send an
       * `Authorization` header. The route is the shared stream-token route.
       */
      streamToken: async (): Promise<string> => {
        const path = '/auth/stream-token';
        const body = await transport<unknown>(path);
        if (!isRecord(body) || typeof body.stream_token !== 'string') throw unexpectedResponse(path);
        return body.stream_token;
      },
    },

    webauthn: {
      registerStart: () => send<WebAuthnRegistrationStart>('POST', '/webauthn/register/start', {}),
      registerFinish: (input: WebAuthnRegistrationFinish) => send<void>('POST', '/webauthn/register/finish', input),
      stepUpStart: (purpose: WebAuthnPurpose, targetId: string) => (
        send<WebAuthnStepUpStart>('POST', '/webauthn/step-up/start', { purpose, target_id: targetId })
      ),
    },
  };
}

export type DeskApi = ReturnType<typeof createDeskApi>;

export const deskApi = createDeskApi();
