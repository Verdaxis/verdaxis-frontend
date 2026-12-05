import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { AUTH_IDENTITY_CHANGED_EVENT, clearAccessToken } from '../services/authToken';
import { API_URL } from '../services/config';
import { DESK_PUSH_SUBSCRIPTION_KEY } from '../services/deskPushSignOut';
import { FakeBroadcastChannel } from './fake-broadcast-channel';

// The Desk is never opened in these tests: nothing here imports
// `src/features/desk`, so its push settings are never mounted. The core auth
// code alone must still remove the Desk notifications of this browser.

const restores: Array<() => void> = [];
function setBrowser(target: object, key: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restores.push(() => {
    if (own) Object.defineProperty(target, key, own);
    else delete (target as Record<string, unknown>)[key];
  });
}

/** A browser that holds a Desk push subscription under the `/m/` service worker. */
function browserWithDeskSubscription() {
  const subscription = { endpoint: 'https://push.example/1', unsubscribe: vi.fn(async () => true) };
  const getRegistration = vi.fn(async (_clientUrl?: string) => ({
    pushManager: { getSubscription: vi.fn(async () => subscription) },
  }));
  setBrowser(navigator, 'serviceWorker', { getRegistration });
  localStorage.setItem(DESK_PUSH_SUBSCRIPTION_KEY, JSON.stringify({ endpoint: subscription.endpoint, id: 'sub-1' }));
  return { subscription, getRegistration };
}

function SignOutButton() {
  const { logout, login, isAuthenticated } = useAuth();
  return (
    <div>
      <div data-testid="authenticated">{String(isAuthenticated)}</div>
      <button type="button" onClick={() => void login('desk-user-token', {
        email: 'buyer@example.com',
        first_name: 'Buyer',
        last_name: 'User',
        role: 'BUYER',
        id: 'user-1',
        status: 'APPROVED',
        organization_id: null,
        must_change_password: false,
      })}>sign in</button>
      <button type="button" onClick={logout}>sign out</button>
    </div>
  );
}

describe('Desk push cleanup on sign-out', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    FakeBroadcastChannel.open.clear();
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    global.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 })) as typeof fetch;
  });

  afterEach(() => {
    while (restores.length > 0) restores.pop()?.();
    localStorage.removeItem(DESK_PUSH_SUBSCRIPTION_KEY);
    clearAccessToken();
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  it.each(['verdaxis:auth-logout', AUTH_IDENTITY_CHANGED_EVENT])(
    'removes the browser subscription on %s without the Desk loaded',
    async (event) => {
      const { subscription, getRegistration } = browserWithDeskSubscription();

      window.dispatchEvent(new CustomEvent(event));

      await waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1));
      expect(getRegistration).toHaveBeenCalledWith('/m/');
      expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBeNull();
    },
  );

  it('does nothing in a browser without service workers', async () => {
    setBrowser(navigator, 'serviceWorker', undefined);
    localStorage.setItem(DESK_PUSH_SUBSCRIPTION_KEY, JSON.stringify({ endpoint: 'https://push.example/1', id: 'sub-1' }));

    expect(() => window.dispatchEvent(new CustomEvent('verdaxis:auth-logout'))).not.toThrow();
    await waitFor(() => expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBeNull());
  });

  it('removes the server and the browser subscription when the user signs out', async () => {
    const { subscription } = browserWithDeskSubscription();
    render(
      <AuthProvider>
        <SignOutButton />
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'sign in' }));
    await waitFor(() => expect(screen.getByTestId('authenticated').textContent).toBe('true'));

    fireEvent.click(screen.getByRole('button', { name: 'sign out' }));

    await waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1));
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    const removal = fetchMock.mock.calls.find(([input]) => String(input).includes('/desk/push/subscriptions/'));
    expect(removal?.[0]).toBe(`${API_URL}/desk/push/subscriptions/sub-1`);
    const init = removal?.[1] as RequestInit;
    expect(init.method).toBe('DELETE');
    // The session is still valid when the removal starts.
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer desk-user-token');
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBeNull();
    expect(screen.getByTestId('authenticated').textContent).toBe('false');
  });

  it('sends no server removal when this browser has no Desk subscription', async () => {
    render(
      <AuthProvider>
        <SignOutButton />
      </AuthProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'sign in' }));
    await waitFor(() => expect(screen.getByTestId('authenticated').textContent).toBe('true'));

    fireEvent.click(screen.getByRole('button', { name: 'sign out' }));

    await waitFor(() => expect(screen.getByTestId('authenticated').textContent).toBe('false'));
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/desk/push/'))).toBe(false);
  });
});
