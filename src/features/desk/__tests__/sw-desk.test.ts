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
  const cache = { put: vi.fn(), match: vi.fn(async () => undefined), keys: vi.fn(async () => []), addAll: vi.fn() };
  const caches = {
    open: vi.fn(async () => cache),
    match: vi.fn(async () => undefined),
    keys: vi.fn(async () => []),
    delete: vi.fn(),
  };
  const fetchMock = vi.fn(async () => new Response('ok'));
  const source = readFileSync(join(process.cwd(), 'public/sw-desk.js'), 'utf8');
  new Function('self', 'caches', 'fetch', source)(scope, caches, fetchMock);
  return { listeners, scope, client };
}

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
