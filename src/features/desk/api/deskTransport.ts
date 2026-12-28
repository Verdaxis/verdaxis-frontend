// The transport of the Desk v2 routes (`/api/desk/*`).
//
// It carries the in-memory access token, refreshes it once on a 401 and drops
// a response that arrives after the signed-in identity changed. It is its own
// module so that the desktop launcher, which every workspace page loads, needs
// only this transport and not the whole Desk client.

import { API_URL } from '../../../services/config';
import { getAccessToken, getAuthGeneration, refreshAccessToken } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';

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

export const DESK_BASE_PATH = '/desk';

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
    // A shared token refresh can outlive this particular request.
    init?.signal?.throwIfAborted();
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
    init?.signal?.throwIfAborted();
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
