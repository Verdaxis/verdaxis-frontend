import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beginDeskPushBinding, commitDeskPushBinding, currentDeskPushBinding, deskPushRevision,
  isCurrentDeskPushRevision, retireDeskPushBinding, retireMismatchedDeskPushBinding, updateDeskPushLanguage,
} from '../../../services/deskPushBinding';

type Listener = (event: Record<string, unknown>) => void;

const ORIGIN = 'https://app.verdaxis.exchange';

// Matches the backend fixture for a synthetic buyer and this exact endpoint.
const endpoint = 'https://push.example/first';
const digest = '2f6a6fb678eb96439938d6f36a527b21e073b708109462050d8abc33d7f8b410';
const binding = 'v1:a6111b139ca4870c97beafd2189a61bde59a07748fcb5474f41e228ec3cf4a9a';
const target = { subscription_sha256: digest, subscription_binding: binding };
const destination = { subscription: digest, revision: 'enrollment-1' };
const active = { state: 'active', binding, ...destination };

// Model atomic commits and failures here. The loopback alert browser check
// also runs the writer and the worker in separate real IndexedDB contexts.
function workerStorage() {
  const store = { value: active as unknown, failed: false };
  const transaction = () => {
    let aborted = false;
    let next = store.value;
    const read = { result: store.value, onsuccess: () => {} };
    const tx = {
      oncomplete: () => {},
      onabort: () => {},
      abort: () => { aborted = true; },
      objectStore: () => ({ get: () => read, put: (value: unknown) => { next = value; } }),
    };
    queueMicrotask(() => {
      read.onsuccess();
      if (store.failed || aborted) return tx.onabort();
      store.value = next;
      tx.oncomplete();
    });
    return tx;
  };
  const open = () => {
    const request = { result: { transaction, close: () => {} }, onsuccess: () => {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  };
  return { store, open };
}

/** Runs `public/sw-desk.js` against a fake worker scope and returns its listeners. */
function loadWorker() {
  const listeners = new Map<string, Listener>();
  const client = {
    url: `${ORIGIN}/m/orders`,
    focus: vi.fn(async () => client),
    navigate: vi.fn(async () => client),
    postMessage: vi.fn((_message: unknown, _ports: MessagePort[]) => {}),
  };
  const indexedDB = workerStorage();
  const scope = {
    indexedDB,
    crypto: webcrypto,
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn(),
    registration: { pushManager: { getSubscription: async () => ({ endpoint }) },
      showNotification: vi.fn(async (_title: string, _options: NotificationOptions) => undefined) },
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
  new Function('self', 'caches', 'fetch', 'MessageChannel', source)(scope, caches, fetchMock, MessageChannel);
  return { listeners, scope, client, cache, caches, fetchMock, store: indexedDB.store };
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

  const push = (payload: unknown) => dispatchExtendable(worker.listeners.get('push'), { data: { json: () => payload } });
  const click = (data: unknown) => dispatchExtendable(worker.listeners.get('notificationclick'), {
    notification: { close: vi.fn(), data },
  });

  it.each([
    ['zh', 'en-US', 'zh'], ['en', 'zh-CN', 'en'], [undefined, 'zh-Hans-CN', 'zh'],
    [undefined, 'en-GB', 'en'], ['fr', 'fr-CA', 'en'],
  ])('renders one watch message in preference %s or device language %s', async (language, device, lang) => {
    worker.store.value = { ...active, language };
    Object.assign(worker.scope, { navigator: { language: device } });
    await push({ ...target, title: 'Vela', body: 'Review your quotes.', body_zh: '核对最新报价。', event_id: 'event-1' });
    expect(worker.scope.registration.showNotification).toHaveBeenCalledWith('Vela', expect.objectContaining({
      lang, body: lang === 'zh' ? '核对最新报价。' : 'Review your quotes.', data: { ...destination, eventId: 'event-1' },
    }));
  });

  it('uses the original body for an older sender and ignores both bodies on a retired device', async () => {
    worker.store.value = { ...active, language: 'zh' };
    await push({ ...target, title: 'Vela', body: 'Check your reminder.', body_zh: 5 });
    expect(worker.scope.registration.showNotification).toHaveBeenCalledWith('Vela', expect.objectContaining({
      body: 'Check your reminder.',
    }));
    worker.store.value = { state: 'retired' };
    await push({ ...target, title: 'Vela', body: 'Private', body_zh: '保密' });
    expect(worker.scope.registration.showNotification).toHaveBeenCalledTimes(1);
  });

  it('shows details only for a bound subscription and keeps its proof out of notification data', async () => {
    await push({ ...target, title: 'Your alert', body: 'New price', url: '/m/desk?event=event-a' });
    expect(worker.scope.registration.showNotification).toHaveBeenCalledWith('Your alert', expect.objectContaining({
      body: 'New price', data: { ...destination, eventId: 'event-a' },
    }));
    const serialized = JSON.stringify(worker.scope.registration.showNotification.mock.calls);
    expect(serialized).not.toContain(binding);
    expect(serialized).not.toContain(endpoint);
  });

  it.each([{}, { subscription_sha256: digest }])('redacts legacy payloads on a never-enrolled browser', async fields => {
    worker.store.value = undefined;
    await push({ ...fields, title: 'Private title', body: 'Private terms', tag: 'Private tag', event_id: 'Private ID' });
    const [title, options] = worker.scope.registration.showNotification.mock.calls[0];
    expect(title).toBe('Vela');
    expect(options.body).toBe('Open Vela for updates.');
    expect(options.data).toBeUndefined();
    expect(options.tag).toBeUndefined();
    await click(options.data);
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each([undefined, { state: 'retired' }, { state: 'pending' }, null, { ...active, subscription: 'wrong' }])(
    'suppresses authenticated alerts without a matching active record (%j)', async state => {
      worker.store.value = state;
      await push({ ...target, title: 'Private title', event_id: 'event-a' });
      if (state !== undefined) await push({ title: 'Private title' });
      await click({ ...destination, eventId: 'event-a' });
      expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
      expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 42, '', binding.toUpperCase(), binding.slice(1), 'v1:' + '1'.repeat(64)])(
    'rejects a malformed or mismatched owner proof %j', async subscription_binding => {
      worker.store.value = undefined;
      await push({ ...target, subscription_binding });
      worker.store.value = active;
      await push({ ...target, subscription_binding });
      expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
    },
  );

  it('does not downgrade a verified device to an unbound sender or accept a click without enrollment', async () => {
    await push({});
    await push({ subscription_sha256: digest });
    await push({ subscription_binding: binding });
    await click({ eventId: 'event-a', subscription: digest });
    expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('ignores unreadable messages and unknown subscriptions even before a browser enrolls', async () => {
    worker.store.value = undefined;
    await dispatchExtendable(worker.listeners.get('push'), { data: { json: () => { throw Error('Malformed'); } } });
    for (const value of [null, 'Private title', [], 4]) await push(value);
    Object.assign(worker.scope.registration, { pushManager: undefined });
    await push({ title: 'Private title' });
    expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
  });

  it('fails closed when storage aborts or is missing', async () => {
    worker.store.failed = true;
    await push(target);
    await click({ ...destination, eventId: 'event-a' });
    Object.assign(worker.scope, { indexedDB: undefined });
    await push({ title: 'Private title' });
    await click({ ...destination, eventId: 'event-b' });
    expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('closes a stale alert that became visible after logout without closing newer alerts', async () => {
    const old = { data: destination, close: vi.fn() };
    const current = { data: { ...destination, revision: 'enrollment-2' }, close: vi.fn() };
    Object.assign(worker.scope.registration, { getNotifications: async () => [old, current] });
    worker.scope.registration.showNotification.mockImplementationOnce(async () => {
      worker.store.value = { ...active, ...current.data };
    });
    await push(target);
    expect(old.close).toHaveBeenCalledOnce();
    expect(current.close).not.toHaveBeenCalled();
  });

  it('does not reuse an old click after re-enrollment on exactly the same endpoint', async () => {
    await push({ ...target, event_id: 'event-a' });
    const [, options] = worker.scope.registration.showNotification.mock.calls[0];
    worker.store.value = { ...active, revision: 'enrollment-2' };
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    await click(options.data);
    expect(worker.client.postMessage).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each(['opened', 'declined'])('rechecks enrollment after the client replies %s', async response => {
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    worker.client.postMessage.mockImplementation((_message, [port]) => {
      worker.store.value = { ...active, revision: 'enrollment-2' };
      port.postMessage(response);
    });
    await click({ ...destination, eventId: 'event-a' });
    expect(worker.client.postMessage).toHaveBeenCalledOnce();
    expect(worker.client.focus).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each(['0'.repeat(64), digest.toUpperCase(), digest.slice(1), '', null, 123])(
    'suppresses a push for a mismatched or invalid subscription digest %j', async subscription_sha256 => {
      const getSubscription = async () => ({ endpoint: 'https://push.example/first' });
      Object.assign(worker.scope.registration, { pushManager: { getSubscription } });
      const payload = { ...target, subscription_sha256, title: 'Order placed by your mandate', event_id: 'event-a' };
      await dispatchExtendable(worker.listeners.get('push'), { data: { json: () => payload } });
      expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
    },
  );

  it('does not display a targeted push when there is no subscription proof', async () => {
    Object.assign(worker.scope.registration, { pushManager: undefined });
    await dispatchExtendable(worker.listeners.get('push'), {
      data: { json: () => ({ ...target, event_id: 'event-a' }) },
    });
    expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
  });

  it.each([null, 'second', 'first'])('checks the receiving subscription on click (%s)', async current => {
    const subscription = (id: string) => ({ endpoint: `https://push.example/${id}` });
    const getSubscription = vi.fn(async () => current ? subscription(current) : null);
    getSubscription.mockResolvedValueOnce(subscription('first'));
    Object.assign(worker.scope.registration, { pushManager: { getSubscription } });
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    worker.client.postMessage.mockImplementation((_message, [port]) => port.postMessage('opened'));

    await dispatchExtendable(worker.listeners.get('push'), { data: { json: () => ({ ...target, event_id: 'event-a' }) } });
    const [, options] = worker.scope.registration.showNotification.mock.calls[0];
    expect(JSON.stringify(options.data)).not.toContain('https://push.example/');
    const close = vi.fn();
    await dispatchExtendable(worker.listeners.get('notificationclick'), {
      notification: { close, data: options.data },
    });

    expect(close).toHaveBeenCalledOnce();
    expect(worker.client.postMessage).toHaveBeenCalledTimes(current === 'first' ? 1 : 0);
    expect(worker.client.focus).toHaveBeenCalledTimes(current === 'first' ? 1 : 0);
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each(['opened', 'declined'])('rechecks the subscription after a late %s acknowledgement', async reply => {
    let active = true;
    const getSubscription = async () => active ? { endpoint: 'https://push.example/first' } : null;
    Object.assign(worker.scope.registration, { pushManager: { getSubscription } });
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    worker.client.postMessage.mockImplementation((_message, [port]) => {
      active = false;
      port.postMessage(reply);
    });
    await dispatchExtendable(worker.listeners.get('push'), { data: { json: () => ({ ...target, event_id: 'event-a' }) } });
    const [, options] = worker.scope.registration.showNotification.mock.calls[0];

    await dispatchExtendable(worker.listeners.get('notificationclick'), {
      notification: { close: vi.fn(), data: options.data },
    });

    expect(worker.client.postMessage).toHaveBeenCalledOnce();
    expect(worker.client.focus).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it('does not show a delayed order alert after the browser subscription has ended', async () => {
    Object.assign(worker.scope.registration, { pushManager: { getSubscription: async () => null } });
    await dispatchExtendable(worker.listeners.get('push'), {
      data: { json: () => ({ title: 'Order placed by your mandate', event_id: 'event-a' }) },
    });
    expect(worker.scope.registration.showNotification).not.toHaveBeenCalled();
  });

  it('opens the event in a PushNotice from the Desk server', async () => {
    const eventId = 'd0c07f21-1806-440f-b3f8-8af1c302f44e';
    const notice = {
      ...target,
      title: 'B30 in Singapore fell below your alert price.',
      body: 'Open the Desk to see the card.',
      url: `/m/desk?event=${eventId}`,
      tag: 'desk-trigger-42',
    };
    await dispatchExtendable(worker.listeners.get('push'), { data: { json: () => notice } });
    const [, options] = worker.scope.registration.showNotification.mock.calls[0];
    await dispatchExtendable(worker.listeners.get('notificationclick'), {
      notification: { close: vi.fn(), data: options.data },
    });
    expect(worker.scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}${notice.url}`);
  });

  it.each([
    [{ url: '/m/desk?event=event-42&other=ignored' }, 'event-42'],
    [{ event_id: 'event-23' }, 'event-23'],
    [{ url: 'https://other.example/m/desk?event=event-42' }, null],
    [{ url: '/m/orders?event=event-42' }, null],
    [{ url: 'https://[bad' }, null],
  ])('extracts only the Desk event from %j', async (payload, expected) => {
    await push({ ...target, ...payload });
    const [, options] = worker.scope.registration.showNotification.mock.calls[0];
    expect(options.data).toEqual({ ...destination, eventId: expected });
  });

  it('opens the Desk at the notified event when no Desk window is open', async () => {
    const close = vi.fn();
    let pending: Promise<unknown> = Promise.resolve();
    worker.listeners.get('notificationclick')?.({
      notification: { close, data: { ...destination, eventId: 'event-42' } },
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;

    expect(close).toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/m/desk?event=event-42`);
  });

  it.each(['event-42', null])('focuses a Desk client that accepts %s without replacing its document', async (eventId) => {
    worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
    worker.client.postMessage.mockImplementation((_message, [port]) => port.postMessage('opened'));
    await dispatchExtendable(worker.listeners.get('notificationclick'), {
      notification: { close: vi.fn(), data: { ...destination, eventId } },
    });

    expect(worker.client.postMessage).toHaveBeenCalledWith({ type: 'verdaxis:desk-open', eventId }, [expect.anything()]);
    expect(worker.client.focus).toHaveBeenCalled();
    expect(worker.client.navigate).not.toHaveBeenCalled();
    expect(worker.scope.clients.openWindow).not.toHaveBeenCalled();
  });

  it.each(['declined', 'unresponsive', 'closed', 'different origin'])(
    'leaves an existing editor alone when the client is %s', async reason => {
      worker.scope.clients.matchAll.mockResolvedValue([worker.client]);
      if (reason === 'different origin') worker.client.url = 'https://other.example/m/desk';
      if (reason === 'closed') worker.client.postMessage.mockImplementation(() => { throw new Error('gone'); });
      if (reason === 'declined') worker.client.postMessage.mockImplementation((_message, [port]) => port.postMessage('declined'));
      let posted!: () => void;
      const sent = new Promise<void>(resolve => { posted = resolve; });
      if (reason === 'unresponsive') {
        worker.client.postMessage.mockImplementation(() => posted());
        vi.useFakeTimers();
      }
      try {
        const done = dispatchExtendable(worker.listeners.get('notificationclick'), {
          notification: { close: vi.fn(), data: { ...destination, eventId: 'event-42' } },
        });
        if (reason === 'unresponsive') {
          await sent;
          await vi.advanceTimersByTimeAsync(1100);
        }
        await done;
        expect(worker.client.navigate).not.toHaveBeenCalled();
        expect(worker.client.focus).not.toHaveBeenCalled();
        if (reason === 'different origin') expect(worker.client.postMessage).not.toHaveBeenCalled();
        expect(worker.scope.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/m/desk?event=event-42`);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe('Desk enrollment in shared storage', () => {
  let database: ReturnType<typeof workerStorage>;

  beforeEach(() => {
    database = workerStorage();
    database.store.value = undefined;
    vi.stubGlobal('indexedDB', database);
    vi.stubGlobal('crypto', webcrypto);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('changes alert language only on the same active enrollment', async () => {
    const id = await beginDeskPushBinding(undefined, 'owner');
    await updateDeskPushLanguage('owner', 'zh');
    expect(database.store.value).toMatchObject({ state: 'pending' });
    expect(await commitDeskPushBinding(id, endpoint, binding, 'owner')).toBe(true);
    await updateDeskPushLanguage('owner', 'zh');
    await updateDeskPushLanguage('other', 'en');
    expect(database.store.value).toMatchObject({ language: 'zh', revision: id });
    await updateDeskPushLanguage('owner', 'en');
    expect(database.store.value).toMatchObject({ language: 'en', revision: id });
    await retireDeskPushBinding();
    await updateDeskPushLanguage('owner', 'zh');
    expect(database.store.value).toMatchObject({ state: 'retired' });
  });

  it('keeps the latest notification language when switching back during an earlier update', async () => {
    const id = await beginDeskPushBinding(undefined, 'owner');
    expect(await commitDeskPushBinding(id, endpoint, binding, 'owner')).toBe(true);
    await updateDeskPushLanguage('owner', 'en');
    await Promise.all([updateDeskPushLanguage('owner', 'zh'), updateDeskPushLanguage('owner', 'en')]);
    expect(database.store.value).toMatchObject({ state: 'active', language: 'en', revision: id });
    expect(await currentDeskPushBinding(endpoint, 'owner')).toBe(id);
  });

  it('binds the settings indicator to a specific owner without storing the endpoint or stable identity', async () => {
    const owner = 'synthetic account one';
    const first = await beginDeskPushBinding();
    expect(await commitDeskPushBinding(first, endpoint, binding, owner)).toBe(true);
    const saved = database.store.value as { ownerHash: string };
    expect(JSON.stringify(saved)).not.toContain(owner);
    expect(JSON.stringify(saved)).not.toContain(endpoint);
    expect(saved.ownerHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await currentDeskPushBinding(endpoint, owner)).toBe(first);
    expect(await currentDeskPushBinding(endpoint, 'synthetic account two')).toBeNull();
    expect(await currentDeskPushBinding(endpoint + '/rotated', owner)).toBeNull();
    const second = await beginDeskPushBinding();
    expect(await commitDeskPushBinding(second, endpoint, binding, owner)).toBe(true);
    expect((database.store.value as typeof saved).ownerHash).not.toBe(saved.ownerHash);
  });

  it('rejects a late commit after logout or another opt-in and never retires the new owner by mistake', async () => {
    expect(await isCurrentDeskPushRevision(null)).toBe(true);
    expect(await isCurrentDeskPushRevision(undefined)).toBe(false);
    const late = await beginDeskPushBinding();
    expect(await isCurrentDeskPushRevision(null)).toBe(false);
    expect(await retireDeskPushBinding()).toBe(true);
    expect(await isCurrentDeskPushRevision(undefined)).toBe(true);
    expect(await commitDeskPushBinding(late, endpoint, binding)).toBe(false);
    const replaced = await beginDeskPushBinding();
    const current = await beginDeskPushBinding();
    expect(await isCurrentDeskPushRevision(undefined)).toBe(false);
    expect(await commitDeskPushBinding(replaced, endpoint, binding)).toBe(false);
    expect(await commitDeskPushBinding(current, endpoint, binding)).toBe(true);
    expect(await retireDeskPushBinding(replaced)).toBe(false);
    expect(await currentDeskPushBinding(endpoint)).toBe(current);
    expect(await retireDeskPushBinding(current)).toBe(true);
    expect(await isCurrentDeskPushRevision(current, true)).toBe(false);
    expect(await isCurrentDeskPushRevision(current)).toBe(true);
    expect(await currentDeskPushBinding(endpoint)).toBeNull();
    expect(await commitDeskPushBinding(current, endpoint, binding)).toBe(false);
    const adopted = await beginDeskPushBinding();
    expect(await isCurrentDeskPushRevision(current)).toBe(false);
    expect(await retireDeskPushBinding(current)).toBe(false);
    expect(await commitDeskPushBinding(adopted, endpoint, binding)).toBe(true);
  });

  it('rejects stale permission prompts while permitting an explicit retry after a reload', async () => {
    const first = await deskPushRevision();
    expect(first).toBeNull();
    const interrupted = await beginDeskPushBinding(first);
    await expect(beginDeskPushBinding(first)).rejects.toThrow('Push enrollment changed');
    expect(await deskPushRevision()).toBe(interrupted);
    const adopted = await beginDeskPushBinding(await deskPushRevision());
    expect(await commitDeskPushBinding(adopted, endpoint, binding)).toBe(true);
    await expect(beginDeskPushBinding(interrupted)).rejects.toThrow('Push enrollment changed');
    expect(await currentDeskPushBinding(endpoint)).toBe(adopted);
    expect(await deskPushRevision()).toBe(adopted);
    await retireDeskPushBinding();
    await expect(beginDeskPushBinding(adopted)).rejects.toThrow('Push enrollment changed');
    expect(await deskPushRevision()).toBeNull();
  });

  it.each(['pending', 'active'])('retires a %s enrollment on profile replacement without a logout event', async state => {
    const first = await beginDeskPushBinding(null, 'account one');
    expect(await commitDeskPushBinding(first, endpoint, binding, 'account two')).toBe(false);
    if (state === 'active') expect(await commitDeskPushBinding(first, endpoint, binding, 'account one')).toBe(true);
    expect(await retireMismatchedDeskPushBinding('account one', () => true)).toBeNull();
    const retired = await retireMismatchedDeskPushBinding('account two', () => true);
    expect(retired).toBeTruthy();
    expect(await isCurrentDeskPushRevision(retired)).toBe(true);
    expect(await isCurrentDeskPushRevision(null)).toBe(true);
    expect(await isCurrentDeskPushRevision(first)).toBe(false);
    expect(await commitDeskPushBinding(first, endpoint, binding, 'account one')).toBe(false);
    expect(await currentDeskPushBinding(endpoint)).toBeNull();
    const second = await beginDeskPushBinding(null, 'account two');
    expect(await isCurrentDeskPushRevision(retired)).toBe(false);
    expect(await commitDeskPushBinding(second, endpoint, binding, 'account two')).toBe(true);
    expect(await currentDeskPushBinding(endpoint, 'account two')).toBe(second);
  });

  it('protects the latest user from a delayed profile restore or a concurrent opt-in', async () => {
    const beforeLogin = deskPushRevision();
    const enrolled = await beginDeskPushBinding(null, 'current');
    expect(await commitDeskPushBinding(enrolled, endpoint, binding, 'current')).toBe(true);
    expect(await retireMismatchedDeskPushBinding('stale', () => true, beforeLogin)).toBeNull();
    expect(await retireDeskPushBinding(await beforeLogin)).toBe(false);
    const outdated = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(await retireMismatchedDeskPushBinding('stale', outdated)).toBeNull();
    expect(await currentDeskPushBinding(endpoint, 'current')).toBe(enrolled);

    // Another tab takes the device between reading the revision and retiring it.
    const next = { ...active, revision: 'enrollment-2' };
    const stillSignedIn = vi.fn(() => {
      database.store.value = next;
      return true;
    });
    expect(await retireMismatchedDeskPushBinding('stale', stillSignedIn)).toBeNull();
    expect(await currentDeskPushBinding(endpoint)).toBe(next.revision);
  });

  it('never promotes an invalid response or reports a failed transaction as saved', async () => {
    const id = await beginDeskPushBinding();
    expect(await commitDeskPushBinding(id, endpoint, undefined)).toBe(false);
    expect(await commitDeskPushBinding(id, endpoint, binding.toUpperCase())).toBe(false);
    expect(await currentDeskPushBinding(endpoint)).toBeNull();
    database.store.failed = true;
    expect(await commitDeskPushBinding(id, endpoint, binding)).toBe(false);
    expect(await isCurrentDeskPushRevision(null)).toBe(false);
    expect(await retireDeskPushBinding()).toBe(false);
    expect(await currentDeskPushBinding(endpoint)).toBeNull();
    vi.stubGlobal('indexedDB', undefined);
    await expect(beginDeskPushBinding()).rejects.toBeTruthy();
    expect(await isCurrentDeskPushRevision(undefined)).toBe(false);
  });
});
