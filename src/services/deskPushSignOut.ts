// Removes this browser's Desk notifications when the user signs out.
//
// The next person on this device must not get the earlier user's Desk
// notifications, also when that user never opened the Desk in this tab. This
// module therefore belongs to the core auth code, not to the lazy Desk
// chunks, and it is small: it imports nothing from `src/features/desk`.

import { API_URL } from './config';
import { AUTH_IDENTITY_CHANGED_EVENT, getAccessToken } from './authToken';

/** Where the Desk keeps `{ endpoint, id }` of this browser's server subscription. */
export const DESK_PUSH_SUBSCRIPTION_KEY = 'verdaxis_desk_push_subscription';

/** The scope of the Desk service worker, which owns the push subscription. */
const DESK_WORKER_SCOPE = '/m/';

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

/** Removes the browser subscription of the Desk service worker, when there is one. */
export async function dropBrowserDeskPushSubscription(): Promise<void> {
  try {
    localStorage.removeItem(DESK_PUSH_SUBSCRIPTION_KEY);
  } catch {
    // Without storage there is no stored ID to forget.
  }
  try {
    const registration = await navigator.serviceWorker?.getRegistration(DESK_WORKER_SCOPE);
    const subscription = await registration?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
  } catch {
    // A browser without push, or without the worker, has no subscription to remove.
  }
}

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, () => void dropBrowserDeskPushSubscription());
  }
}
