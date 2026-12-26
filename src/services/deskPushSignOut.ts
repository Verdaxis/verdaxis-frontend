// Removes this browser's Desk notifications when the user signs out.
//
// The next person on this device must not get the earlier user's Desk
// notifications, also when that user never opened the Desk in this tab. This
// module therefore belongs to the core auth code, not to the lazy Desk
// chunks, and it is small: it imports nothing from `src/features/desk`.

import { deskPushRevision, isCurrentDeskPushRevision, retireDeskPushBinding, retireMismatchedDeskPushBinding } from './deskPushBinding';
import { API_URL } from './config';
import { AUTH_IDENTITY_CHANGED_EVENT, getAccessToken } from './authToken';

/** Where the Desk keeps `{ endpoint, id }` of this browser's server subscription. */
export const DESK_PUSH_SUBSCRIPTION_KEY = 'verdaxis_desk_push_subscription';

/** The scope of the Desk service worker, which owns the push subscription. */
const DESK_WORKER_SCOPE = '/m/';
export const DESK_PUSH_OWNER_CHANGED = 'verdaxis:desk-push-owner-changed';

function storedSubscriptionId(): string | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY) ?? 'null');
    const id = stored && typeof stored === 'object' ? (stored as Record<string, unknown>).id : null;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Asks the server to delete this browser's Desk subscription. Call it while
 * the session is still valid, before the sign-out clears the access token.
 * It is best effort: a failed request leaves a server copy whose browser
 * subscription is removed next, so the server drops it at its next send.
 */
export function deleteServerDeskPushSubscription(): void {
  const token = getAccessToken();
  const id = storedSubscriptionId();
  if (!token || !id) return;
  void fetch(`${API_URL}/desk/push/subscriptions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'include',
    // The page can navigate away right after a sign-out.
    keepalive: true,
  }).catch(() => undefined);
}

// A displayed alert can survive push unsubscription. Closing it and
// disabling future delivery must still work independently of one another.
async function closeDeskAlerts(registration: ServiceWorkerRegistration, current: () => Promise<boolean>) {
  const notifications = await registration.getNotifications?.();
  if (!notifications || !await current()) return;
  for (const notification of notifications) notification.close();
}

async function unsubscribeDeskPush(registration: ServiceWorkerRegistration, current: () => Promise<boolean>) {
  const subscription = await registration.pushManager?.getSubscription();
  if (await current()) await subscription?.unsubscribe();
}

// Snapshot before auth network requests. Another tab may opt in while a
// previous profile response is still in flight.
export function profilePushRevision(): Promise<string | null> {
  return 'serviceWorker' in navigator ? deskPushRevision().catch(() => null) : Promise.resolve(null);
}

/** Forget only the previous account's registration. Keep the browser
 * endpoint so its new user can explicitly adopt it or turn it off. */
export async function checkDeskPushOwner(
  owner: string, active: () => boolean, enrollment?: Promise<string | null>,
): Promise<void> {
  const previous = storedSubscriptionId();
  const retired = await retireMismatchedDeskPushBinding(owner, active, enrollment);
  if (!retired) return;
  const current = async () => await isCurrentDeskPushRevision(retired) && active();
  if (!await current() || storedSubscriptionId() !== previous) return;
  await removeDeskPush(current, false);
}

/** Removes the browser subscription and existing alerts of the Desk worker. */
export async function dropBrowserDeskPushSubscription(enrollment?: Promise<string | null>): Promise<void> {
  if (enrollment) {
    const expected = await enrollment;
    if (!await retireDeskPushBinding(expected)) return;
    return removeDeskPush(() => isCurrentDeskPushRevision(expected), true);
  }
  // Invalidate immediately, before either the worker or the network responds.
  const retired = retireDeskPushBinding();
  return removeDeskPush(async () => !await retired || await isCurrentDeskPushRevision(undefined), true);
}

async function removeDeskPush(valid: () => Promise<boolean>, unsubscribe: boolean) {
  const current = async () => await valid() && !storedSubscriptionId();
  try {
    localStorage.removeItem(DESK_PUSH_SUBSCRIPTION_KEY);
  } catch {
    // Without storage there is no stored ID to forget.
  }
  // A storage event reaches other tabs but not a settings page in this one.
  if (!unsubscribe) window.dispatchEvent(new Event(DESK_PUSH_OWNER_CHANGED));
  try {
    const registration = await navigator.serviceWorker?.getRegistration(DESK_WORKER_SCOPE);
    // A later opt-in can finish before any of these worker calls return.
    if (!registration || !await current()) return;
    if (registration.scope && new URL(registration.scope).pathname !== DESK_WORKER_SCOPE) return;
    const cleanup = [closeDeskAlerts(registration, current)];
    if (unsubscribe) cleanup.push(unsubscribeDeskPush(registration, current));
    await Promise.allSettled(cleanup);
  } catch {
    // A browser without push, or without the worker, has no subscription to remove.
  }
}

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, (message) => {
      // The initiating tab already removed the shared browser subscription.
      // A sleeping tab can receive this after another user has opted in.
      if ((message as CustomEvent).detail?.pushHandled) return;
      void dropBrowserDeskPushSubscription();
    });
  }
}
