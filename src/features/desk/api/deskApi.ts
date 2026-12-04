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

/** The default transport: `fetch` against the configured API with the session token. */
export const deskFetch: DeskTransport = async <T>(path: string, init?: RequestInit): Promise<T> => {
  // The Desk acts only for the signed-in user, never inside an assisted supplier workspace.
  if (getMarketSupportContextId()) {
    throw new DeskApiError('The Desk is unavailable in an assisted workspace.', 403, MARKET_SUPPORT_ACTIVE_CODE);
  }
  const url = `${API_URL}${path}`;
  const generation = getAuthGeneration();
  const send = (token: string | null) => fetch(url, {
    ...init,
    credentials: 'include',
    headers: authorizedHeaders(init, token),
  });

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
    throw await errorFromResponse(response);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return await response.json() as T;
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

/** A list route answers with `{ items }`; a bare array is accepted as the same list. */
type ListBody<T> = T[] | { items: T[] };

const listItems = <T>(body: ListBody<T>): T[] => (Array.isArray(body) ? body : body.items);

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

  return {
    capabilities: () => get<DeskCapabilities>('/capabilities'),

    profile: {
      get: () => get<DeskProfile>('/profile'),
      update: (update: DeskProfileUpdate) => send<DeskProfile>('PUT', '/profile', update),
    },

    supplyProfiles: {
      list: async () => listItems(await get<ListBody<SupplyProfile>>('/supply-profiles')),
      create: (input: SupplyProfileInput) => send<SupplyProfile>('POST', '/supply-profiles', input),
      archive: (id: string) => send<void>('DELETE', `/supply-profiles/${encodeId(id)}`),
    },

    memory: {
      list: async () => listItems(await get<ListBody<DeskMemoryItem>>('/memory')),
      forget: (id: string) => send<void>('DELETE', `/memory/${encodeId(id)}`),
    },

    threads: {
      list: async () => listItems(await get<ListBody<DeskThread>>('/threads')),
      create: (title?: string) => send<DeskThread>('POST', '/threads', title ? { title } : {}),
      events: async (threadId: string) => listItems(
        await get<ListBody<DeskEvent>>(`/threads/${encodeId(threadId)}/events`),
      ),
      sendTurn: (threadId: string, input: DeskTurnInput) => (
        send<DeskTurnResult>('POST', `/threads/${encodeId(threadId)}/turns`, input)
      ),
    },

    proposals: {
      list: async (status?: ProposalStatus) => listItems(
        await get<ListBody<DeskProposal>>(withQuery('/proposals', { status })),
      ),
      confirm: (id: string, input: ConfirmProposalInput = {}) => (
        send<ConfirmProposalResult>('POST', `/proposals/${encodeId(id)}/confirm`, input)
      ),
      discard: (id: string) => send<ConfirmProposalResult>('POST', `/proposals/${encodeId(id)}/discard`, {}),
    },

    ladders: {
      confirmAll: (ladderGroupId: string, webauthnAssertion?: WebAuthnAssertion) => send<LadderConfirmResult>(
        'POST',
        `/ladders/${encodeId(ladderGroupId)}/confirm-all`,
        webauthnAssertion ? { webauthn_assertion: webauthnAssertion } : {},
      ),
    },

    mandates: {
      list: async () => listItems(await get<ListBody<DeskMandate>>('/mandates')),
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
      list: async () => listItems(await get<ListBody<DeskTrigger>>('/triggers')),
      create: (input: DeskTriggerInput) => send<DeskTrigger>('POST', '/triggers', input),
      update: (id: string, update: DeskTriggerUpdate) => (
        send<DeskTrigger>('PATCH', `/triggers/${encodeId(id)}`, update)
      ),
      remove: (id: string) => send<void>('DELETE', `/triggers/${encodeId(id)}`),
    },

    feed: (query: FeedQuery = {}) => (
      get<DeskFeedPage>(withQuery('/feed', { before: query.before, limit: query.limit }))
    ),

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
