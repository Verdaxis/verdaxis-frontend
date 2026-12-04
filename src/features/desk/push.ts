// Browser side of Desk Web Push.
//
// A push subscription belongs to the Desk service worker (scope `/m/`), which
// shows the notification and opens `/m/desk?event=<id>` when it is tapped.
// iPhone and iPad deliver Web Push only to a Desk added to the Home Screen
// (iOS 16.4 or later), so a Safari tab there has no `PushManager`.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskPushSubscriptionInput } from './api/deskTypes';
import { base64UrlDecode, base64UrlEncode } from './api/webauthn';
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

/** This browser's subscription to Desk notifications, or null when it has none. */
export async function currentDeskSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration(DESK_SERVICE_WORKER_SCOPE);
  return registration ? registration.pushManager.getSubscription() : null;
}

/**
 * The server ID of this browser's subscription. The server needs it to remove
 * the subscription, and only the browser knows which subscription is its own.
 * The ID is not secret: it is useless without the user's session.
 */
const STORED_SUBSCRIPTION_KEY = 'verdaxis_desk_push_subscription';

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

/**
 * Removes this browser's subscription when the user signs out or the identity
 * changes, so the next person on this device does not get the earlier user's
 * notifications. The session is already gone at that point, so only the
 * browser subscription is removed: its endpoint stops working, and the server
 * drops its copy at the next send. The user turns notifications on again
 * after signing in.
 */
export async function dropDeviceSubscription(): Promise<void> {
  writeStoredSubscription(null);
  try {
    const subscription = await currentDeskSubscription();
    await subscription?.unsubscribe();
  } catch {
    // A browser without push, or without the worker, has no subscription to remove.
  }
}

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, () => void dropDeviceSubscription());
  }
}
