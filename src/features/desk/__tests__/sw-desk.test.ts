import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (event: Record<string, unknown>) => void;

const ORIGIN = 'https://app.verdaxis.exchange';

/** Runs `public/sw-desk.js` against a fake worker scope and returns its listeners. */
function loadWorker() {
  const listeners = new Map<string, Listener>();
  const client = {
    url: `${ORIGIN}/m/orders`,
    focus: vi.fn(async () => client),
    navigate: vi.fn(async () => client),
  };
  const scope = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn(),
    registration: { showNotification: vi.fn(async () => undefined) },
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn(async () => [] as Array<typeof client>),
      openWindow: vi.fn(async () => null),
    },
  };
  const cache = {
    put: vi.fn(async (_key: string | { url: string }, _response: unknown) => undefined),
    match: vi.fn(async () => undefined),
    keys: vi.fn(async () => []),
    addAll: vi.fn(async () => undefined),
  };
  const caches = {
    open: vi.fn(async () => cache),
    match: vi.fn(async () => undefined),
    keys: vi.fn(async () => []),
    delete: vi.fn(),
  };
  // By default every request answers directly, from the URL it asked for.
  const fetchMock = vi.fn(async (request: string | { url: string }) => {
    const url = typeof request === 'string' ? new URL(request, ORIGIN).href : request.url;
    return fakeResponse(url);
  });
  const source = readFileSync(join(process.cwd(), 'public/sw-desk.js'), 'utf8');
  new Function('self', 'caches', 'fetch', source)(scope, caches, fetchMock);
  return { listeners, scope, client, cache, caches, fetchMock };
}

interface FakeResponseOptions {
  redirected?: boolean;
  ok?: boolean;
  type?: ResponseType;
}

/** The parts of a `Response` the worker reads; `url` is the final URL after any redirect. */
function fakeResponse(url: string, { redirected = false, ok = true, type = 'basic' }: FakeResponseOptions = {}) {
  const response = { url, redirected, ok, type, clone: () => response };
  return response;
}

/** Runs one event that the worker extends with `waitUntil` and waits for its work. */
async function dispatchExtendable(listener: Listener | undefined, event: Record<string, unknown> = {}) {
  let pending: Promise<unknown> = Promise.resolve();
  listener?.({
    ...event,
    waitUntil: (promise: Promise<unknown>) => {
      pending = promise;
    },
  });
  await pending;
}

/** Runs one fetch event and returns the response the worker answered with. */
async function respondTo(worker: ReturnType<typeof loadWorker>, path: string, mode: RequestMode) {
  const event = fetchEvent(path, mode);
  worker.listeners.get('fetch')?.(event);
  expect(event.respondWith).toHaveBeenCalledTimes(1);
  return await event.respondWith.mock.calls[0][0];
}

const cachedPaths = (worker: ReturnType<typeof loadWorker>) => worker.cache.put.mock.calls.map(
  ([key]) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).pathname,
);

function fetchEvent(path: string, mode: RequestMode = 'cors', method = 'GET') {
  return {
    request: { url: `${ORIGIN}${path}`, mode, method },
    respondWith: vi.fn(),
  };
}

describe('Desk service worker', () => {
  let worker: ReturnType<typeof loadWorker>;

  beforeEach(() => {
    worker = loadWorker();
  });

  it.each([
    ['/api/desk/feed'],
    ['/api/desk/capabilities'],
    ['/api'],
  ])('never answers %s from its cache', (path) => {
    const event = fetchEvent(path);
    worker.listeners.get('fetch')?.(event);

    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('ignores another origin, such as the API host', () => {
    const event = {
      request: { url: 'https://api.verdaxis.exchange/api/desk/feed', mode: 'cors', method: 'GET' },
      respondWith: vi.fn(),
    };
    worker.listeners.get('fetch')?.(event);

    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it('serves the Desk shell and hashed assets, but not public pages or writes', () => {
    const deskPage = fetchEvent('/m/desk', 'navigate');
    const asset = fetchEvent('/assets/MobileDeskShell-abc123.js');
    const publicPage = fetchEvent('/en/', 'navigate');
    const mapPage = fetchEvent('/map/producers', 'navigate');
    const write = fetchEvent('/assets/upload', 'cors', 'POST');

    for (const event of [deskPage, asset, publicPage, mapPage, write]) {
      worker.listeners.get('fetch')?.(event);
    }

    expect(deskPage.respondWith).toHaveBeenCalledTimes(1);
    expect(asset.respondWith).toHaveBeenCalledTimes(1);
    expect(publicPage.respondWith).not.toHaveBeenCalled();
    expect(mapPage.respondWith).not.toHaveBeenCalled();
    expect(write.respondWith).not.toHaveBeenCalled();
  });

  it('precaches the shell files that answer directly from this origin', async () => {
    await dispatchExtendable(worker.listeners.get('install'));

    expect(cachedPaths(worker)).toEqual(['/m/desk', '/manifest.webmanifest', '/desk-icon-192.png', '/desk-icon-512.png']);
    expect(worker.cache.addAll).not.toHaveBeenCalled();
  });

  it.each([
    ['the API', `${ORIGIN}/api/auth/login`],
    ['another origin', 'https://login.example.com/m/desk'],
    ['a public page', `${ORIGIN}/en/`],
  ])('never precaches a shell file redirected to %s', async (_name, finalUrl) => {
    worker.fetchMock.mockImplementation(async (request: string | { url: string }) => {
      const url = typeof request === 'string' ? new URL(request, ORIGIN).href : request.url;
      return url.endsWith('/m/desk') ? fakeResponse(finalUrl, { redirected: true }) : fakeResponse(url);
    });

    await dispatchExtendable(worker.listeners.get('install'));

    expect(cachedPaths(worker)).not.toContain('/m/desk');
    expect(cachedPaths(worker)).not.toContain(new URL(finalUrl).pathname);
    expect(worker.scope.skipWaiting).toHaveBeenCalled();
  });

  it('caches a Desk page that answers directly', async () => {
    await respondTo(worker, '/m/orders', 'navigate');

    expect(cachedPaths(worker)).toEqual(['/m/desk']);
  });

  it.each([
    ['a redirect to the API', fakeResponse(`${ORIGIN}/api/auth/login`, { redirected: true })],
    ['a redirect to another origin', fakeResponse('https://login.example.com/m/desk', { redirected: true })],
    ['a redirect inside the Desk', fakeResponse(`${ORIGIN}/m/desk`, { redirected: true })],
    ['an API response', fakeResponse(`${ORIGIN}/api/desk/capabilities`)],
    ['an opaque redirect', fakeResponse('', { type: 'opaqueredirect', ok: false })],
  ])('returns but never caches a Desk page answered by %s', async (_name, response) => {
    worker.fetchMock.mockResolvedValue(response);

    await expect(respondTo(worker, '/m/desk', 'navigate')).resolves.toBe(response);
    expect(worker.cache.put).not.toHaveBeenCalled();
  });

  it('caches a hashed asset that answers directly', async () => {
    await respondTo(worker, '/assets/MobileDeskShell-abc123.js', 'no-cors');

    expect(cachedPaths(worker)).toEqual(['/assets/MobileDeskShell-abc123.js']);
  });

  it.each([
    ['a redirect to the API', fakeResponse(`${ORIGIN}/api/desk/feed`, { redirected: true })],
    ['a redirect to another origin', fakeResponse('https://cdn.example.com/assets/x.js', { redirected: true })],
    ['a redirect to a page', fakeResponse(`${ORIGIN}/en/`, { redirected: true })],
  ])('returns but never caches an asset answered by %s', async (_name, response) => {
    worker.fetchMock.mockResolvedValue(response);

    await expect(respondTo(worker, '/assets/MobileDeskShell-abc123.js', 'no-cors')).resolves.toBe(response);
    expect(worker.cache.put).not.toHaveBeenCalled();
  });

  it.each([
    ['a Desk page', '/m/orders', 'navigate'],
    ['a hashed asset', '/assets/MobileDeskShell-abc123.js', 'no-cors'],
  ] as const)('still answers %s from the network when the cache is full', async (_name, path, mode) => {
    const fresh = fakeResponse(`${ORIGIN}${path}`);
    worker.fetchMock.mockResolvedValue(fresh);
    worker.cache.put.mockRejectedValue(new DOMException('Storage quota exceeded', 'QuotaExceededError'));

    await expect(respondTo(worker, path, mode)).resolves.toBe(fresh);
    expect(worker.cache.put).toHaveBeenCalledTimes(1);
  });

  it('still answers a hashed asset from the network when trimming the cache fails', async () => {
    const fresh = fakeResponse(`${ORIGIN}/assets/MobileDeskShell-abc123.js`);
    worker.fetchMock.mockResolvedValue(fresh);
    worker.cache.keys.mockRejectedValue(new DOMException('Storage unavailable', 'InvalidStateError'));

    await expect(respondTo(worker, '/assets/MobileDeskShell-abc123.js', 'no-cors')).resolves.toBe(fresh);
  });

  it.each([
    ['a Desk page', '/m/desk', 'navigate'],
    ['a hashed asset', '/assets/MobileDeskShell-abc123.js', 'no-cors'],
  ] as const)('still answers %s from the network when the cache cannot open', async (_name, path, mode) => {
    const fresh = fakeResponse(`${ORIGIN}${path}`);
    worker.fetchMock.mockResolvedValue(fresh);
    worker.caches.open.mockRejectedValue(new DOMException('Storage unavailable', 'InvalidStateError'));

    await expect(respondTo(worker, path, mode)).resolves.toBe(fresh);
  });

  it('opens the Desk at the notified event when no Desk window is open', async () => {
    const close = vi.fn();
    let pending: Promise<unknown> = Promise.resolve();
    worker.listeners.get('notificationclick')?.({
      notification: { close, data: { eventId: 'event-42' } },
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;

    expect(close).toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/m/desk?event=event-42`);
  });

  it('focuses an open Desk window and moves it to the Desk', async () => {
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    let pending: Promise<unknown> = Promise.resolve();
    worker.listeners.get('notificationclick')?.({
      notification: { close: vi.fn(), data: {} },
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;

    expect(worker.client.focus).toHaveBeenCalled();
    expect(worker.client.navigate).toHaveBeenCalledWith(`${ORIGIN}/m/desk`);
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });
});
