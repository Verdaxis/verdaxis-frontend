/*
 * Verdaxis Desk service worker (scope `/m/`, so it never controls `/map/*`).
 *
 * It caches the application shell only: the Desk HTML, the manifest, the icons
 * and the content-hashed files under `/assets/`. It never caches `/api/*` or
 * any other origin, so prices, orders and account data always come from the
 * network. A response is cached only when it was not redirected and its final
 * URL is on the same allowlist, so a redirect to `/api/*`, a login page or
 * another origin is never stored. It also shows Web Push notifications and
 * opens the Desk on a click.
 */

const CACHE_PREFIX = 'verdaxis-desk-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
// The shell HTML is the same SPA page for every Desk path; this is the start URL.
const SHELL_URL = '/m/desk';
const PRECACHE_URLS = [SHELL_URL, '/manifest.webmanifest', '/desk-icon-192.png', '/desk-icon-512.png'];
// Each release adds new hashed files; keep only the most recent ones.
const MAX_CACHED_ASSETS = 150;
const DESK_PATH = /^\/m\//;
const DEFAULT_TITLE = 'Verdaxis Desk';

function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function isAssetPath(pathname) {
  return pathname.startsWith('/assets/');
}

function isDeskPath(pathname) {
  return DESK_PATH.test(pathname);
}

/**
 * True only for a successful same-origin answer that was not redirected and
 * whose final path passes `isAllowedPath`. The requested URL alone is not
 * enough: a redirect can end at `/api/*`, a login page or another origin.
 */
function isCacheableResponse(response, isAllowedPath) {
  if (!response || !response.ok || response.type !== 'basic' || response.redirected) return false;
  let finalUrl;
  try {
    finalUrl = new URL(response.url);
  } catch {
    return false;
  }
  if (finalUrl.origin !== self.location.origin || isApiPath(finalUrl.pathname)) return false;
  return isAllowedPath(finalUrl.pathname);
}

/**
 * Stores each shell file that answers directly. A file that fails or is
 * redirected is left out: the Desk still works from the network.
 */
async function precacheShell() {
  const cache = await caches.open(CACHE_NAME);
  for (const path of PRECACHE_URLS) {
    try {
      const response = await fetch(path, { cache: 'reload' });
      if (isCacheableResponse(response, (finalPath) => finalPath === path)) await cache.put(path, response);
    } catch {
      // An offline install caches nothing; the next navigation fills the cache.
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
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
  const assets = requests.filter((request) => isAssetPath(new URL(request.url).pathname));
  const excess = assets.length - MAX_CACHED_ASSETS;
  // `keys()` lists entries in insertion order, so the oldest come first.
  for (let index = 0; index < excess; index += 1) {
    await cache.delete(assets[index]);
  }
}

/**
 * Runs one cache write. Storage can fail, for example when the quota is full
 * or the browser clears site data; a failed write only means a cache miss
 * later, so it must never reject or replace the network response.
 */
async function writeCacheQuietly(write) {
  try {
    await write();
  } catch {
    // The response is still returned from the network.
  }
}

// The HTML comes from the network when it can, so a new release is seen at once.
async function networkFirstShell(request) {
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await caches.match(SHELL_URL);
    if (cached) return cached;
    throw error;
  }
  if (isCacheableResponse(response, isDeskPath)) {
    const copy = response.clone();
    await writeCacheQuietly(async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(SHELL_URL, copy);
    });
  }
  return response;
}

/** A cached asset, or `undefined` when there is none or the cache cannot be read. */
async function readCachedAsset(request) {
  try {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(request);
  } catch {
    return undefined;
  }
}

// A hashed asset never changes, so a cached copy is always correct.
async function cacheFirstAsset(request) {
  const cached = await readCachedAsset(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheableResponse(response, isAssetPath)) {
    const copy = response.clone();
    await writeCacheQuietly(async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, copy);
      await trimAssets(cache);
    });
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
    if (isDeskPath(url.pathname)) event.respondWith(networkFirstShell(request));
    return;
  }
  if (isAssetPath(url.pathname)) {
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
  const deskWindow = windows.find((client) => isDeskPath(new URL(client.url).pathname));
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
