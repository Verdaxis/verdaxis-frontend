// Browser side of Desk Web Push.
//
// A push subscription belongs to the Desk service worker (scope `/m/`), which
// shows the notification and opens `/m/desk?event=<id>` when it is tapped.
// iPhone and iPad deliver Web Push only to a Desk added to the Home Screen
// (iOS 16.4 or later), so a Safari tab there has no `PushManager`.

import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration, getAuthIdentity } from '../../services/authToken';
import { currentDeskPushBinding } from '../../services/deskPushBinding';
import { DESK_PUSH_SUBSCRIPTION_KEY } from '../../services/deskPushSignOut';
import type { DeskApi } from './api/deskApi';
import type { DeskPushSubscriptionInput } from './api/deskTypes';
import { base64UrlDecode, base64UrlEncode } from './api/webauthn';
import { onDeskLiveOwnerChange } from './liveOwner';
import { DESK_SERVICE_WORKER_SCOPE, registerDeskServiceWorker } from './pwa';

export type PushSupport = 'supported' | 'denied' | 'ios_install_required' | 'unsupported';

export interface PushEnvironment {
  userAgent: string;
  maxTouchPoints: number;
  /** True when the Desk runs as an installed app, not in a browser tab. */
  standalone: boolean;
  hasNotification: boolean;
  hasPushManager: boolean;
  hasServiceWorker: boolean;
  permission: NotificationPermission | null;
}

function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const displayStandalone = typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
  return iosStandalone || displayStandalone;
}

export function readPushEnvironment(): PushEnvironment {
  const hasNotification = typeof window !== 'undefined' && 'Notification' in window;
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: isStandalone(),
    hasNotification,
    hasPushManager: typeof window !== 'undefined' && 'PushManager' in window,
    hasServiceWorker: 'serviceWorker' in navigator,
    permission: hasNotification ? Notification.permission : null,
  };
}

/** iPadOS reports a desktop Mac user agent, so a touch screen tells them apart. */
export function isIosDevice(environment: Pick<PushEnvironment, 'userAgent' | 'maxTouchPoints'>): boolean {
  const { userAgent, maxTouchPoints } = environment;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

/** What this browser can do with Desk notifications now. */
export function pushSupport(environment: PushEnvironment): PushSupport {
  if (!environment.hasNotification || !environment.hasPushManager || !environment.hasServiceWorker) {
    return isIosDevice(environment) && !environment.standalone ? 'ios_install_required' : 'unsupported';
  }
  if (environment.permission === 'denied') return 'denied';
  return 'supported';
}

/** The request body that registers a browser subscription with the Desk. */
export function subscriptionInput(subscription: PushSubscription, userAgent: string | null): DeskPushSubscriptionInput {
  const p256dh = subscription.getKey('p256dh');
  const auth = subscription.getKey('auth');
  if (!p256dh || !auth) throw new Error('The push subscription has no encryption keys.');
  return {
    endpoint: subscription.endpoint,
    p256dh: base64UrlEncode(p256dh),
    auth: base64UrlEncode(auth),
    user_agent: userAgent,
  };
}

/** The application server key in the form that `pushManager.subscribe` takes. */
export const applicationServerKey = (vapidPublicKey: string) => base64UrlDecode(vapidPublicKey);

/** The Desk service worker registration, registered now when it is missing. */
export async function deskPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration(DESK_SERVICE_WORKER_SCOPE);
  return existing ?? registerDeskServiceWorker();
}

/** How long a new Desk service worker may take to install and activate. */
export const WORKER_ACTIVATION_TIMEOUT_MS = 30_000;

/**
 * The registration once its service worker is active; `pushManager.subscribe`
 * fails before that. A new registration is still installing, so this waits
 * for its worker to reach `activated`. `navigator.serviceWorker.ready` cannot
 * be used: it waits for the worker of the current page, and a desktop page is
 * outside the `/m/` scope. Rejects when the worker fails to install
 * (`redundant`) or takes longer than the timeout.
 */
export function activeRegistration(
  registration: ServiceWorkerRegistration,
  timeoutMs = WORKER_ACTIVATION_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration> {
  if (registration.active) return Promise.resolve(registration);
  const worker = registration.installing ?? registration.waiting;
  if (!worker) return Promise.reject(new Error('The Desk service worker is missing.'));
  return new Promise((resolve, reject) => {
    const finish = (error: Error | null) => {
      clearTimeout(timer);
      worker.removeEventListener('statechange', handleStateChange);
      if (error) reject(error);
      else resolve(registration);
    };
    const handleStateChange = () => {
      if (worker.state === 'activated') finish(null);
      else if (worker.state === 'redundant') finish(new Error('The Desk service worker failed to install.'));
    };
    const timer = setTimeout(() => finish(new Error('The Desk service worker did not activate.')), timeoutMs);
    worker.addEventListener('statechange', handleStateChange);
  });
}

/** The events that end the signed-in session. */
const SESSION_END_EVENTS = [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout'];

/** The session that started a change to push settings. */
export interface PushSessionGuard {
  /** True while the original user and workspace are still active. */
  isCurrent: () => boolean;
  /** Stops watching for a sign-out. */
  dispose: () => void;
}

/**
 * Watches both opt-in and opt-out. Opt-in waits for a
 * permission prompt, the service worker and the push service, and the user
 * can sign out, or another user can sign in, during each wait. A subscription
 * made then must not be registered for the wrong user. A sign-out counts
 * also when the same user signs in again, because sign-out removed this
 * browser's subscription.
 */
export function watchPushSession(): PushSessionGuard {
  const identity = getAuthIdentity();
  const generation = getAuthGeneration();
  let signedOut = identity === null;
  const handleSignOut = () => {
    signedOut = true;
  };
  // A role, organization or support-context switch can leave the token intact.
  const stopWatchingOwner = onDeskLiveOwnerChange(handleSignOut);
  for (const type of SESSION_END_EVENTS) window.addEventListener(type, handleSignOut);
  return {
    isCurrent: () => !signedOut && getAuthGeneration() === generation && getAuthIdentity() === identity,
    dispose: () => {
      stopWatchingOwner();
      for (const type of SESSION_END_EVENTS) window.removeEventListener(type, handleSignOut);
    },
  };
}

/** This browser's subscription to Desk notifications, or null when it has none. */
export async function currentDeskSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration(DESK_SERVICE_WORKER_SCOPE);
  return registration ? registration.pushManager.getSubscription() : null;
}

export interface DeskPushDevice {
  endpoint: string;
  revision: string | null;
  /** Local ownership permits removal but does not mean this device is active. */
  verified: boolean;
  availability: 'active' | 'unverified' | 'refresh' | 'lost' | 'local' | 'retry';
  expiresAt?: number;
}

/** Check only this browser's registration. The account-wide flag can refer
 * to another device. Never include an endpoint or push keys in this lookup. */
export async function currentDeskPushDevice(
  owner: string | null,
  vapidKey: string | null | undefined,
  api: Pick<DeskApi['push'], 'active' | 'vapidKey'>,
  signal?: AbortSignal,
): Promise<DeskPushDevice | null> {
  const session = watchPushSession();
  const assertCurrent = () => {
    signal?.throwIfAborted();
    if (!session.isCurrent()) throw new DOMException('Session changed', 'AbortError');
  };
  try {
    const subscription = await currentDeskSubscription();
    assertCurrent();
    if (!subscription) return null;
    const { endpoint, expirationTime } = subscription;
    const owned = owner ? await currentDeskPushBinding(endpoint, owner) : null;
    const device = {
      endpoint, revision: owned ?? await currentDeskPushBinding(endpoint),
      verified: Boolean(owned), expiresAt: expirationTime ?? undefined,
    };
    assertCurrent();
    if ((expirationTime != null && expirationTime <= Date.now()) || (owned && Notification.permission === 'default')) {
      return { ...device, availability: 'refresh' };
    }
    try {
      // Older browsers may not expose the installed key. Compare only when
      // both keys are available and never replace a subscription silently.
      const installed = subscription.options?.applicationServerKey;
      if (installed && vapidKey !== null) {
        const expected = applicationServerKey(vapidKey ?? await api.vapidKey(signal));
        assertCurrent();
        if (installed.byteLength !== expected.length
          || new Uint8Array(installed).some((byte, index) => byte !== expected[index])) {
          return { ...device, availability: 'refresh' };
        }
      }
      if (!owned) return { ...device, availability: 'unverified' };
      const stored = readStoredSubscription();
      if (!stored?.id || stored.endpoint !== endpoint) return { ...device, availability: 'local' };
      const active = await api.active(stored.id, signal);
      assertCurrent();
      return { ...device, availability: active === null ? 'local' : active ? 'active' : 'lost' };
    } catch {
      assertCurrent();
      return { ...device, availability: 'retry' };
    }
  } finally {
    session.dispose();
  }
}

/**
 * The server ID of this browser's subscription. The server needs it to remove
 * the subscription, and only the browser knows which subscription is its own.
 * The ID is not secret: it is useless without the user's session. The core
 * auth code reads it too, to remove the subscription on sign-out.
 */
const STORED_SUBSCRIPTION_KEY = DESK_PUSH_SUBSCRIPTION_KEY;

interface StoredSubscription {
  endpoint: string;
  id: string;
}

export function readStoredSubscription(): StoredSubscription | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORED_SUBSCRIPTION_KEY) ?? 'null');
    if (value && typeof value === 'object') {
      const { endpoint, id } = value as Record<string, unknown>;
      if (typeof endpoint === 'string' && typeof id === 'string') return { endpoint, id };
    }
  } catch {
    // An unreadable value is the same as none.
  }
  return null;
}

export function writeStoredSubscription(subscription: StoredSubscription | null): void {
  try {
    if (subscription) localStorage.setItem(STORED_SUBSCRIPTION_KEY, JSON.stringify(subscription));
    else localStorage.removeItem(STORED_SUBSCRIPTION_KEY);
  } catch {
    // Without storage, turning notifications off removes only the browser subscription.
  }
}

// Sign-out removes the subscription in `src/services/deskPushSignOut.ts`, which
// the core auth code loads, so it works also when the Desk was never opened.
