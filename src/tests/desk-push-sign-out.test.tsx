import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { AUTH_IDENTITY_CHANGED_EVENT, clearAccessToken, setAccessToken } from '../services/authToken';
import { AUTH_TAB_SYNC_CHANNEL } from '../services/authTabSync';
import * as binding from '../services/deskPushBinding';
import { API_URL } from '../services/config';
import { checkDeskPushOwner, DESK_PUSH_SUBSCRIPTION_KEY, dropBrowserDeskPushSubscription } from '../services/deskPushSignOut';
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
    vi.restoreAllMocks();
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

  it('retires immediately and skips stale cleanup even before a new registration saves its server ID', async () => {
    const { subscription, getRegistration } = browserWithDeskSubscription();
    const retire = vi.spyOn(binding, 'retireDeskPushBinding').mockResolvedValue(true);
    vi.spyOn(binding, 'isCurrentDeskPushRevision').mockResolvedValue(false);
    const cleanup = dropBrowserDeskPushSubscription();

    expect(retire).toHaveBeenCalledWith();
    expect(retire).toHaveBeenCalledBefore(getRegistration);
    await cleanup;
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBeNull();
  });

  it.each(['org-b', null])('preserves the matching /auth/me owner for organization %s', async (organization) => {
    const { subscription, getRegistration } = browserWithDeskSubscription();
    setAccessToken(`header.${btoa(JSON.stringify({ sub: 'buyer' }))}.signature`);
    vi.mocked(global.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'buyer', organization_id: organization, role: 'BUYER', status: 'APPROVED',
    })));
    const inspect = vi.spyOn(binding, 'retireMismatchedDeskPushBinding').mockResolvedValue(null);
    const view = render(<AuthProvider><SignOutButton /></AuthProvider>);

    await waitFor(() => expect(inspect).toHaveBeenCalledOnce());
    const [owner, current] = inspect.mock.calls[0];
    expect(owner).toBe(organization ? JSON.stringify(['buyer', organization, 'BUYER', null]) : 'buyer');
    expect(current()).toBe(true);
    expect(getRegistration).not.toHaveBeenCalled();
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toContain('sub-1');
    view.unmount();
    expect(current()).toBe(false);
  });

  it.each([200, 401])('uses the enrollment observed before a late profile response (%i)', async status => {
    const { subscription } = browserWithDeskSubscription();
    setAccessToken('restored');
    const snapshot = vi.spyOn(binding, 'deskPushRevision').mockResolvedValueOnce('first').mockResolvedValue('later');
    const inspect = vi.spyOn(binding, 'retireMismatchedDeskPushBinding').mockResolvedValue(null);
    const retire = vi.spyOn(binding, 'retireDeskPushBinding').mockResolvedValue(false);
    let complete!: (response: Response) => void;
    vi.mocked(global.fetch).mockReturnValueOnce(new Promise(resolve => { complete = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    render(<AuthProvider><SignOutButton /></AuthProvider>);
    expect(snapshot).toHaveBeenCalledBefore(vi.mocked(global.fetch));
    const profile = { id: 'buyer', organization_id: 'org-a', role: 'BUYER', status: 'APPROVED' };
    await act(async () => complete(new Response(JSON.stringify(profile), { status })));
    if (status === 200) {
      expect(inspect).toHaveBeenCalledOnce();
      expect(await inspect.mock.calls[0][2]).toBe('first');
    } else {
      expect(retire).toHaveBeenCalledWith('first');
    }
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toContain('sub-1');
  });

  it.each(['logout', 'identity_changed'])('avoids repeating browser cleanup for a queued peer %s', async type => {
    const { getRegistration } = browserWithDeskSubscription();
    setAccessToken('restored');
    vi.mocked(global.fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'buyer', organization_id: 'org-a', role: 'BUYER', status: 'APPROVED',
    })));
    const retire = vi.spyOn(binding, 'retireDeskPushBinding').mockResolvedValue(true);
    render(<AuthProvider><SignOutButton /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('authenticated').textContent).toBe('true'));
    localStorage.setItem(DESK_PUSH_SUBSCRIPTION_KEY, JSON.stringify({ id: 'next' }));
    const peer = new FakeBroadcastChannel(AUTH_TAB_SYNC_CHANNEL);
    act(() => peer.postMessage({ type }));
    expect(screen.getByTestId('authenticated').textContent).toBe('false');
    expect(retire).not.toHaveBeenCalled();
    expect(getRegistration).not.toHaveBeenCalled();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toContain('next');
  });

  it('retires a mismatched account, closes stale alerts and leaves the browser available for adoption', async () => {
    const { subscription, getRegistration } = browserWithDeskSubscription();
    const close = vi.fn();
    const registration = await getRegistration();
    const withAlerts = { ...registration, getNotifications: async () => [{ close }] };
    getRegistration.mockResolvedValue(withAlerts);
    vi.spyOn(binding, 'retireMismatchedDeskPushBinding').mockResolvedValue('retired');
    vi.spyOn(binding, 'isCurrentDeskPushRevision').mockResolvedValue(true);

    await checkDeskPushOwner('different-owner', () => true);

    expect(close).toHaveBeenCalledOnce();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBeNull();
    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('does not clear a new enrollment or its alerts when an older profile check finishes', async () => {
    const { getRegistration } = browserWithDeskSubscription();
    vi.spyOn(binding, 'retireMismatchedDeskPushBinding').mockResolvedValue('retired');
    vi.spyOn(binding, 'isCurrentDeskPushRevision').mockResolvedValue(false);

    await checkDeskPushOwner('earlier-owner', () => true);

    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toContain('sub-1');
    expect(getRegistration).not.toHaveBeenCalled();
  });

  it('does not close new alerts collected while the retired profile cleanup is waiting', async () => {
    const close = vi.fn();
    let current = true;
    setBrowser(navigator, 'serviceWorker', { getRegistration: async () => ({
      getNotifications: async () => { current = false; return [{ close }]; },
    }) });
    vi.spyOn(binding, 'retireMismatchedDeskPushBinding').mockResolvedValue('retired');
    vi.spyOn(binding, 'isCurrentDeskPushRevision').mockImplementation(async () => current);

    await checkDeskPushOwner('earlier-owner', () => true);

    expect(close).not.toHaveBeenCalled();
  });

  it('closes displayed Desk alerts on logout even if push is already disabled', async () => {
    const close = vi.fn();
    const registration = { getNotifications: vi.fn(async () => [{ close }]) };
    setBrowser(navigator, 'serviceWorker', { getRegistration: async () => registration });

    await dropBrowserDeskPushSubscription();

    expect(close).toHaveBeenCalledOnce();
  });

  it('leaves a later opt-in alone when the sign-out cleanup returns late', async () => {
    const { subscription } = browserWithDeskSubscription();
    const cleanup = dropBrowserDeskPushSubscription();
    const next = JSON.stringify({ endpoint: subscription.endpoint, id: 'sub-next' });
    localStorage.setItem(DESK_PUSH_SUBSCRIPTION_KEY, next);

    await cleanup;

    expect(subscription.unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(DESK_PUSH_SUBSCRIPTION_KEY)).toBe(next);
  });

  it('does not touch unrelated notifications when a broader worker controls /m/', async () => {
    const getNotifications = vi.fn();
    const getSubscription = vi.fn();
    const registration = { scope: 'https://app.example/', getNotifications, pushManager: { getSubscription } };
    setBrowser(navigator, 'serviceWorker', { getRegistration: async () => registration });

    await dropBrowserDeskPushSubscription();

    expect(getNotifications).not.toHaveBeenCalled();
    expect(getSubscription).not.toHaveBeenCalled();
  });

  it('still unsubscribes when the browser cannot enumerate notifications', async () => {
    const unsubscribe = vi.fn();
    const registration = {
      getNotifications: async () => { throw new Error('Notifications unavailable'); },
      pushManager: { getSubscription: async () => ({ unsubscribe }) },
    };
    setBrowser(navigator, 'serviceWorker', { getRegistration: async () => registration });

    await dropBrowserDeskPushSubscription();

    expect(unsubscribe).toHaveBeenCalledOnce();
  });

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
