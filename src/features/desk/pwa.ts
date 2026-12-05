// The installable shell of the mobile Desk.
//
// Only the `/m/*` routes add the manifest link and register the service worker,
// so the public pages stay unchanged and are never controlled by the worker.
// The scope ends with a slash: a scope of `/m` would be a prefix of `/map/*`.

export const DESK_MANIFEST_HREF = '/manifest.webmanifest';
export const DESK_SERVICE_WORKER_URL = '/sw-desk.js';
export const DESK_SERVICE_WORKER_SCOPE = '/m/';
const THEME_COLOR = '#0f172a';
const TOUCH_ICON_HREF = '/desk-icon-192.png';

function ensureHeadElement(selector: string, create: () => HTMLElement): void {
  if (document.head.querySelector(selector)) return;
  document.head.appendChild(create());
}

/** Adds the manifest and home-screen tags once; repeated calls change nothing. */
export function installDeskManifest(): void {
  ensureHeadElement('link[rel="manifest"]', () => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = DESK_MANIFEST_HREF;
    return link;
  });
  ensureHeadElement('meta[name="theme-color"]', () => {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = THEME_COLOR;
    return meta;
  });
  ensureHeadElement('meta[name="apple-mobile-web-app-capable"]', () => {
    const meta = document.createElement('meta');
    meta.name = 'apple-mobile-web-app-capable';
    meta.content = 'yes';
    return meta;
  });
  ensureHeadElement('link[rel="apple-touch-icon"]', () => {
    const link = document.createElement('link');
    link.rel = 'apple-touch-icon';
    link.href = TOUCH_ICON_HREF;
    return link;
  });
}

/**
 * Registers the shell-only service worker in production builds. A failure only
 * means the shell is not cached; the Desk itself works without the worker.
 */
export async function registerDeskServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register(DESK_SERVICE_WORKER_URL, { scope: DESK_SERVICE_WORKER_SCOPE });
  } catch {
    return null;
  }
}
