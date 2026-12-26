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
const DEFAULT_TITLE = 'Vela';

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
  if (!data) return null;
  try {
    const payload = data.json();
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

// PushNotice carries a Desk URL. Keep only its event ID and build our own
// destination on click, including for senders that still supply event_id.
function pushEventId(payload) {
  if (typeof payload.event_id === 'string' && payload.event_id.trim()) return payload.event_id;
  if (typeof payload.url !== 'string') return null;
  try {
    const url = new URL(payload.url, self.location.origin);
    if (url.origin !== self.location.origin || url.pathname !== SHELL_URL) return null;
    return url.searchParams.get('event')?.trim() || null;
  } catch {
    return null;
  }
}

// A displayed notification can outlive its browser subscription. Bind its
// destination to that subscription without copying a push endpoint into
// notification data, a URL, cache storage or a window message.
async function subscriptionMarker() {
  const manager = self.registration?.pushManager;
  if (!manager) return null;
  try {
    const subscription = await manager.getSubscription();
    if (typeof subscription?.endpoint !== 'string' || !subscription.endpoint) return null;
    const bytes = new TextEncoder().encode(subscription.endpoint);
    const hash = await self.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

// Same single record as src/services/deskPushBinding.ts. Only a successful
// lookup with no row means a pre-upgrade device. A failed read is not one.
function readDeskBinding() {
  return new Promise((resolve, reject) => {
    const open = self.indexedDB.open('verdaxis-desk-push', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('binding');
    open.onerror = open.onblocked = () => reject();
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('binding', 'readonly');
        const request = tx.objectStore('binding').get('current');
        tx.onabort = () => reject();
        tx.oncomplete = () => resolve(request.result);
      } catch {
        reject();
      } finally {
        db.close();
      }
    };
  }).catch(() => null);
}

function isBound(record, marker) {
  return record?.state === 'active' && record.subscription === marker
    && typeof record.revision === 'string' && record.revision.length > 0
    && typeof record.binding === 'string' && /^v1:[0-9a-f]{64}$/.test(record.binding);
}

function alertLanguage(record) {
  if (record?.language === 'en' || record?.language === 'zh') return record.language;
  return /^zh(?:-|$)/i.test(self.navigator?.language || '') ? 'zh' : 'en';
}

async function showDeskAlert(payload) {
  if (!payload) return;
  const marker = await subscriptionMarker();
  if (!marker || ('subscription_sha256' in payload && payload.subscription_sha256 !== marker)) return;
  const record = await readDeskBinding();
  if (record === undefined && !('subscription_binding' in payload)) {
    // No owner proof from an old sender. Never copy its text, tag or link.
    const lang = alertLanguage();
    await self.registration.showNotification(DEFAULT_TITLE, {
      lang,
      body: lang === 'zh' ? '打开 Vela 查看更新。' : 'Open Vela for updates.',
      icon: '/desk-icon-192.png',
      badge: '/verdaxis-favicon-64.png',
    });
    return;
  }
  if (!isBound(record, marker) || payload.subscription_sha256 !== marker
    || payload.subscription_binding !== record.binding) return;
  const title = typeof payload.title === 'string' && payload.title ? payload.title : DEFAULT_TITLE;
  // Use the random local revision for clicks. The opaque server proof stays
  // in IndexedDB and re-enrolling the same endpoint retires old clicks.
  const data = { eventId: pushEventId(payload), subscription: marker, revision: record.revision };
  const zh = alertLanguage(record) === 'zh' && typeof payload.body_zh === 'string' && payload.body_zh.trim();
  await self.registration.showNotification(title, {
    lang: zh ? 'zh' : 'en',
    body: zh ? payload.body_zh : (typeof payload.body === 'string' ? payload.body : ''),
    icon: '/desk-icon-192.png',
    badge: '/verdaxis-favicon-64.png',
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    data,
  });
  // Sign-out may have closed existing alerts before this one was visible.
  const latest = await readDeskBinding();
  if (!isBound(latest, marker) || latest.revision !== record.revision) {
    const shown = await self.registration.getNotifications?.();
    for (const notice of shown ?? []) {
      if (notice.data?.revision === record.revision) notice.close();
    }
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil(showDeskAlert(readPushPayload(event.data)));
});

/** The Desk page for a notification, with the event to show when there is one. */
function deskUrl(eventId) {
  const url = new URL(SHELL_URL, self.location.origin);
  if (typeof eventId === 'string' && eventId) url.searchParams.set('event', eventId);
  return url.href;
}

// A full navigation would discard unsent messages, quotes and active calls.
// Older clients have no listener, so bound the wait for an acknowledgement.
function requestDeskVisit(client, eventId) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const finish = (opened) => {
      clearTimeout(timer);
      port1.close();
      resolve(opened);
    };
    const timer = setTimeout(() => finish(false), 1000);
    port1.onmessage = (event) => finish(event.data === 'opened');
    try {
      client.postMessage({ type: 'verdaxis:desk-open', eventId }, [port2]);
    } catch {
      finish(false);
    }
  });
}

async function focusOrOpenDesk({ eventId, subscription, revision }) {
  if (!subscription || !revision || (eventId !== null && typeof eventId !== 'string')) return;
  const stillCurrent = async () => {
    if (await subscriptionMarker() !== subscription) return false;
    const record = await readDeskBinding();
    return isBound(record, subscription) && record.revision === revision;
  };
  try {
    const windows = await self.clients.matchAll({ type: 'window' });
    const deskWindow = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && isDeskPath(url.pathname);
    });
    if (deskWindow) {
      if (!await stillCurrent()) return;
      if (await requestDeskVisit(deskWindow, eventId)) {
        if (!await stillCurrent()) return;
        return await deskWindow.focus();
      }
    }
  } catch {
    // The client might have closed while handling the click.
  }
  if (await stillCurrent()) return self.clients.openWindow(deskUrl(eventId));
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(focusOrOpenDesk(data));
});
