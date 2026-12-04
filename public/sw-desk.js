/*
 * Verdaxis Desk service worker (scope `/m`).
 *
 * It caches the application shell only: the `/m` HTML, the manifest, the icons
 * and the content-hashed files under `/assets/`. It never caches `/api/*` or
 * any other origin, so prices, orders and account data always come from the
 * network. It also shows Web Push notifications and opens the Desk on a click.
 */

const CACHE_PREFIX = 'verdaxis-desk-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const SHELL_URL = '/m';
const PRECACHE_URLS = [SHELL_URL, '/manifest.webmanifest', '/desk-icon-192.png', '/desk-icon-512.png'];
// Each release adds new hashed files; keep only the most recent ones.
const MAX_CACHED_ASSETS = 150;
const DESK_PATH = /^\/m(?:\/|$)/;
const DEFAULT_TITLE = 'Verdaxis Desk';

function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      ))
      .then(() => self.clients.claim()),
  );
});

async function trimAssets(cache) {
  const requests = await cache.keys();
  const assets = requests.filter((request) => new URL(request.url).pathname.startsWith('/assets/'));
  const excess = assets.length - MAX_CACHED_ASSETS;
  // `keys()` lists entries in insertion order, so the oldest come first.
  for (let index = 0; index < excess; index += 1) {
    await cache.delete(assets[index]);
  }
}

// The HTML comes from the network when it can, so a new release is seen at once.
async function networkFirstShell(request) {
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(SHELL_URL, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await caches.match(SHELL_URL);
    if (cached) return cached;
    throw error;
  }
}

// A hashed asset never changes, so a cached copy is always correct.
async function cacheFirstAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    await trimAssets(cache);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // The API host, CDNs and every `/api/*` path always go to the network, uncached.
  if (url.origin !== self.location.origin || isApiPath(url.pathname)) return;

  if (request.mode === 'navigate') {
    if (DESK_PATH.test(url.pathname)) event.respondWith(networkFirstShell(request));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirstAsset(request));
  }
});

function readPushPayload(data) {
  if (!data) return {};
  try {
    const payload = data.json();
    return payload && typeof payload === 'object' ? payload : {};
  } catch {
    return { body: data.text() };
  }
}

self.addEventListener('push', (event) => {
  const payload = readPushPayload(event.data);
  const title = typeof payload.title === 'string' && payload.title ? payload.title : DEFAULT_TITLE;
  const eventId = typeof payload.event_id === 'string' && payload.event_id ? payload.event_id : null;
  event.waitUntil(self.registration.showNotification(title, {
    body: typeof payload.body === 'string' ? payload.body : '',
    icon: '/desk-icon-192.png',
    badge: '/verdaxis-favicon-64.png',
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    data: { eventId },
  }));
});

/** The Desk page for a notification, with the event to show when there is one. */
function deskUrl(eventId) {
  const url = new URL('/m/desk', self.location.origin);
  if (typeof eventId === 'string' && eventId) url.searchParams.set('event', eventId);
  return url.href;
}

async function focusOrOpenDesk(target) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const deskWindow = windows.find((client) => DESK_PATH.test(new URL(client.url).pathname));
  if (deskWindow) {
    try {
      const focused = await deskWindow.focus();
      return await focused.navigate(target);
    } catch {
      // A window this worker does not control cannot be navigated; open a new one.
    }
  }
  return self.clients.openWindow(target);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(focusOrOpenDesk(deskUrl(data.eventId)));
});
