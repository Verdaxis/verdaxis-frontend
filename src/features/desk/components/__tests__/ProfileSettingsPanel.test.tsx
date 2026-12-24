import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskApi } from '../../api/deskApi';
import type { DeskProfile, DeskPushSubscriptionInput, DeskTrigger, DeskTriggerInput } from '../../api/deskTypes';
import { AUTH_IDENTITY_CHANGED_EVENT, clearAccessToken, setAccessToken } from '../../../../services/authToken';
import { PasskeyError, createPasskey, getPasskeyAssertion } from '../../api/webauthn';
import { capabilities } from '../../__tests__/fixtures';
import { readStoredSubscription, writeStoredSubscription } from '../../push';
import { ProfileSettingsPanel } from '../ProfileSettingsPanel';

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  createPasskey: vi.fn(),
  getPasskeyAssertion: vi.fn(),
  isPasskeySupported: vi.fn(() => true),
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const profile: DeskProfile = {
  role: 'BUYER',
  fleet_defaults: {},
  preferred_hubs: [],
  preferred_products: [],
  compliance_posture: {},
  brief_schedule: { enabled: false, hour_utc: 23, minute_utc: 40 },
  quiet_hours: { enabled: false, start_hour_utc: 14, end_hour_utc: 22 },
  daily_budget_cents: 500,
};

const trigger = (overrides: Partial<DeskTrigger> = {}): DeskTrigger => ({
  id: 'trigger-1',
  kind: 'price_below',
  config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '700' },
  enabled: true,
  cooldown_seconds: 1800,
  last_fired_at: null,
  created_at: '2026-12-01T00:00:00Z',
  ...overrides,
});

function fakeApi(triggers: DeskTrigger[] = [trigger()]) {
  let storedTriggers = triggers;
  const api = {
    profile: {
      get: vi.fn(async () => profile),
      update: vi.fn(async (update: Partial<DeskProfile>) => ({ ...profile, ...update })),
    },
    memory: { list: vi.fn(async () => []), forget: vi.fn() },
    triggers: {
      list: vi.fn(async () => storedTriggers),
      create: vi.fn(async (input: DeskTriggerInput) => trigger({ ...input, id: 'trigger-new' } as DeskTrigger)),
      update: vi.fn(async (id: string, update: Partial<DeskTrigger>) => {
        storedTriggers = storedTriggers.map((entry) => (entry.id === id ? { ...entry, ...update } : entry));
        return storedTriggers.find((entry) => entry.id === id) as DeskTrigger;
      }),
      remove: vi.fn(async () => undefined),
    },
    push: {
      vapidKey: vi.fn(async () => 'BFetchedKey'),
      subscribe: vi.fn(async (_input: DeskPushSubscriptionInput) => (
        { id: 'sub-1', endpoint: 'https://push.example/1', created_at: '' }
      )),
      unsubscribe: vi.fn(async () => undefined),
    },
    webauthn: {
      credentials: vi.fn(async () => [
        { id: 'cred-1', label: 'Work laptop', created_at: '2026-12-01T00:00:00Z', last_used_at: null },
      ]),
      revokeCredential: vi.fn(async () => undefined),
      registerStart: vi.fn(async () => ({ challenge_id: 'register-1', options: {} })),
      registerFinish: vi.fn(async () => undefined),
      stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge-1', options: {} })),
    },
  };
  return api;
}

const renderPanel = (api: ReturnType<typeof fakeApi>, overrides = {}, onCapabilitiesChanged = vi.fn()) => {
  render(
    <ProfileSettingsPanel
      api={api as unknown as DeskApi}
      capabilities={capabilities({ proactive_enabled: true, ...overrides })}
      onCapabilitiesChanged={onCapabilitiesChanged}
    />,
  );
  return onCapabilitiesChanged;
};

/** Replaces a browser property for one test; `restoreBrowser` puts every one back. */
const restores: Array<() => void> = [];
function setBrowser(target: object, key: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restores.push(() => {
    if (own) Object.defineProperty(target, key, own);
    else delete (target as Record<string, unknown>)[key];
  });
}
const restoreBrowser = () => {
  while (restores.length > 0) restores.pop()?.();
};

/** A service worker that is still installing; the test moves it to `activated` by hand. */
class FakeInstallingWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';

  moveTo(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

/** An access token whose only claim is the user ID; the client reads `sub` and never checks the signature. */
const tokenFor = (userId: string) => `header.${btoa(JSON.stringify({ sub: userId }))}.signature`;

function fakePushBrowser(
  current: PushSubscription | null = null,
  { installing, withKeys = true }: { installing?: FakeInstallingWorker; withKeys?: boolean } = {},
) {
  const subscription = {
    endpoint: 'https://push.example/1',
    getKey: (name: string) => (withKeys ? new Uint8Array(name === 'auth' ? [9, 9] : [1, 2, 3]).buffer : null),
    unsubscribe: vi.fn(async () => true),
  } as unknown as PushSubscription;
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async (_options: PushSubscriptionOptionsInit) => subscription),
  };
  const registration = {
    pushManager,
    installing: installing ?? null,
    waiting: null,
    active: installing ? null : { state: 'activated' },
  };
  installing?.addEventListener('statechange', () => {
    if (installing.state === 'activated') {
      registration.installing = null;
      registration.active = { state: 'activated' };
    }
  });
  const requestPermission = vi.fn(async () => 'granted');
  setBrowser(window, 'PushManager', function PushManager() {});
  setBrowser(window, 'Notification', { permission: 'default', requestPermission });
  setBrowser(navigator, 'serviceWorker', {
    getRegistration: vi.fn(async () => registration),
    register: vi.fn(async () => registration),
  });
  return { pushManager, subscription, requestPermission };
}

describe('ProfileSettingsPanel', () => {
  beforeEach(() => {
    writeStoredSubscription(null);
  });

  afterEach(() => {
    restoreBrowser();
  });

  describe('triggers', () => {
    it('lists triggers, turns one off and deletes one', async () => {
      const api = fakeApi();
      renderPanel(api);

      const item = await screen.findByTestId('desk-trigger');
      expect(within(item).getByText('Price falls below')).toBeTruthy();
      expect(within(item).getByText(/B30 · Singapore · USD 700\/MT · Waits 30 min between alerts/)).toBeTruthy();

      fireEvent.click(within(item).getByRole('switch', { name: 'Turn Price falls below on or off' }));
      await waitFor(() => expect(api.triggers.update).toHaveBeenCalledWith('trigger-1', { enabled: false }));
      expect(await within(item).findByText('Off')).toBeTruthy();

      fireEvent.click(within(item).getByRole('button', { name: 'Delete Price falls below' }));
      expect(screen.getByRole('dialog', { name: 'Delete this alert?' })).toBeTruthy();
      expect(api.triggers.remove).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete alert' }));
      await waitFor(() => expect(api.triggers.remove).toHaveBeenCalledWith('trigger-1'));
      await waitFor(() => expect(screen.queryByTestId('desk-trigger')).toBeNull());
    });

    it('keeps a trigger until the server removed it, then moves the lost focus to the heading', async () => {
      const api = fakeApi();
      let accept!: () => void;
      api.triggers.remove.mockImplementationOnce(() => new Promise((resolve) => { accept = () => resolve(undefined); }));
      renderPanel(api);
      const button = await screen.findByRole('button', { name: 'Delete Price falls below' });
      button.focus();
      fireEvent.click(button);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete alert' }));
      expect(screen.getByTestId('desk-trigger')).toBeTruthy();
      await act(async () => accept());
      expect(screen.queryByTestId('desk-trigger')).toBeNull();
      expect(document.activeElement?.id).toBe('desk-triggers');
    });

    it('keeps a trigger that the server did not remove', async () => {
      const api = fakeApi();
      api.triggers.remove.mockRejectedValueOnce(new Error('offline'));
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Delete Price falls below' }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete alert' }));
      expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeTruthy();
      expect(screen.getByTestId('desk-trigger')).toBeTruthy();
    });

    it('creates a trigger with its threshold and cooldown as exact strings', async () => {
      const api = fakeApi([]);
      renderPanel(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
      const form = screen.getByRole('form', { name: 'New alert' });
      fireEvent.change(within(form).getByLabelText('Alert type'), { target: { value: 'compliant_savings' } });
      expect(within(form).queryByLabelText('Delivery point')).toBeNull();
      fireEvent.change(within(form).getByLabelText('Product'), { target: { value: 'B30' } });
      fireEvent.change(within(form).getByLabelText('Smallest saving (USD/MT)'), { target: { value: '7.50' } });
      fireEvent.change(within(form).getByLabelText('Quiet time between alerts'), { target: { value: '3600' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save alert' }));

      await waitFor(() => expect(api.triggers.create).toHaveBeenCalledWith({
        kind: 'compliant_savings',
        config: { market_product: 'B30', min_savings_usd_per_mt: '7.50' },
        enabled: true,
        cooldown_seconds: 3600,
      }));
      expect(await screen.findByTestId('desk-trigger')).toBeTruthy();
    });

    it('changes the threshold of a trigger', async () => {
      const api = fakeApi();
      renderPanel(api);

      const item = await screen.findByTestId('desk-trigger');
      fireEvent.click(within(item).getByRole('button', { name: 'Change Price falls below' }));
      const form = within(item).getByRole('form', { name: 'Change alert' });
      fireEvent.change(within(form).getByLabelText('Price (USD/MT)'), { target: { value: '690' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save alert' }));

      await waitFor(() => expect(api.triggers.update).toHaveBeenCalledWith('trigger-1', {
        config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '690' },
        cooldown_seconds: 1800,
      }));
    });

    it('refuses a price trigger without a threshold', async () => {
      const api = fakeApi([]);
      renderPanel(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
      const form = screen.getByRole('form', { name: 'New alert' });
      fireEvent.change(within(form).getByLabelText('Product'), { target: { value: 'B30' } });
      fireEvent.change(within(form).getByLabelText('Delivery point'), { target: { value: 'Singapore' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save alert' }));

      const message = within(form).getByRole('alert');
      expect(message.textContent).toContain('Enter the value as a number');
      const field = within(form).getByLabelText('Price (USD/MT)');
      expect(field.getAttribute('aria-describedby')).toBe(message.id);
      expect(document.activeElement).toBe(field);
      fireEvent.change(field, { target: { value: '700' } });
      expect(within(form).queryByRole('alert')).toBeNull();
      expect(field.hasAttribute('aria-invalid')).toBe(false);
      expect(api.triggers.create).not.toHaveBeenCalled();
    });

    it('hides triggers and notifications while proactive features are off', async () => {
      const api = fakeApi();
      renderPanel(api, { proactive_enabled: false });

      expect(await screen.findByText('Alerts and notifications are not available yet.')).toBeTruthy();
      expect(api.triggers.list).not.toHaveBeenCalled();
      expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
    });
  });

  it('asks before it forgets a fact, and names what did not load', async () => {
    const api = fakeApi();
    const fact = { id: 'fact-1', fact_key: 'preferred_hub', fact_value: 'Singapore', created_at: '2026-12-01T00:00:00Z' };
    api.memory.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([fact] as never);
    api.memory.forget.mockResolvedValue(undefined);
    renderPanel(api);

    const alert = await screen.findByText('The Desk memory did not load.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    const forget = await screen.findByRole('button', { name: 'Forget preferred_hub' });
    forget.focus();
    fireEvent.click(forget);
    const dialog = screen.getByRole('dialog', { name: 'Forget this fact?' });
    expect(api.memory.forget).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Forget' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.memory.forget).toHaveBeenCalledWith('fact-1');
    expect(screen.queryByText('preferred_hub')).toBeNull();
    // The button that opened the dialog is gone.
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'What the Desk remembers' }));
  });

  it('uses the buyer’s explicit settings save to remember split and quote freshness preferences', async () => {
    const api = fakeApi();
    renderPanel(api, { procurement_enabled: true });
    fireEvent.click(await screen.findByLabelText('Allow the Desk to consider splitting a purchase at one port'));
    fireEvent.change(screen.getByLabelText('Maximum quote age in minutes (optional)'), { target: { value: '60' } });
    expect(api.profile.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).toMatchObject({
      compliance_posture: { procurement: { allow_split: true, max_quote_age_minutes: 60 } },
    });
  });

  it.each([undefined, false])('hides the buying preferences and leaves them unsaved while the server reports %s', async (reported) => {
    const api = fakeApi();
    // A value that the form would refuse must not block a save that does not show it.
    const stored = await api.profile.get();
    api.profile.get.mockResolvedValue({ ...stored, compliance_posture: { procurement: { max_quote_age_minutes: 0 } } });
    renderPanel(api, { procurement_enabled: reported });
    const save = await screen.findByRole('button', { name: 'Save profile' });
    expect(screen.queryByText('Buying preferences')).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).not.toHaveProperty('compliance_posture');
  });

  it('saves the morning brief and quiet hours with the profile', async () => {
    const api = fakeApi();
    renderPanel(api);

    fireEvent.click(await screen.findByLabelText('Send a morning brief'));
    fireEvent.click(screen.getByLabelText('Hold notifications during quiet hours'));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).toMatchObject({
      brief_schedule: { enabled: true, hour_utc: 23, minute_utc: 40 },
      quiet_hours: { enabled: true, start_hour_utc: 14, end_hour_utc: 22 },
    });
  });

  describe('notifications', () => {
    beforeEach(() => {
      setAccessToken(tokenFor('user-a'));
    });

    afterEach(() => {
      clearAccessToken();
    });

    it('rolls the browser subscription back when it has no encryption keys', async () => {
      const { subscription } = fakePushBrowser(null, { withKeys: false });
      const api = fakeApi();
      const onCapabilitiesChanged = renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(await within(section).findByRole('alert')).toBeTruthy();
      expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
      expect(api.push.subscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toBeNull();
      expect(within(section).getByText('Notifications are off for this device.')).toBeTruthy();
      expect(onCapabilitiesChanged).not.toHaveBeenCalled();
    });

    it('subscribes nothing when another user signs in while the service worker activates', async () => {
      const installing = new FakeInstallingWorker();
      const { pushManager } = fakePushBrowser(null, { installing });
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      // User A signs out and user B signs in before the worker is active.
      setAccessToken(tokenFor('user-b'));
      installing.moveTo('activated');
      await new Promise((resolve) => setTimeout(resolve, 0));

      const section = await screen.findByRole('region', { name: 'Notifications' });
      await waitFor(() => expect(within(section).getByRole('button', { name: 'Turn on notifications' })).toBeTruthy());
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toBeNull();
    });

    it('removes a browser subscription made while the user signed out, and never registers it', async () => {
      const { pushManager, subscription } = fakePushBrowser();
      let finishSubscribe: (value: PushSubscription) => void = () => {};
      pushManager.subscribe.mockImplementationOnce(() => new Promise((resolve) => {
        finishSubscribe = resolve;
      }));
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await waitFor(() => expect(pushManager.subscribe).toHaveBeenCalledTimes(1));
      window.dispatchEvent(new CustomEvent('verdaxis:auth-logout'));
      setAccessToken(tokenFor('user-b'));
      finishSubscribe(subscription);

      await waitFor(() => expect(subscription.unsubscribe).toHaveBeenCalledTimes(1));
      expect(api.push.subscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toBeNull();
    });

    it('subscribes nothing when the identity changed during the permission prompt', async () => {
      const { pushManager, requestPermission } = fakePushBrowser();
      requestPermission.mockImplementationOnce(async () => {
        window.dispatchEvent(new CustomEvent(AUTH_IDENTITY_CHANGED_EVENT));
        return 'granted';
      });
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('subscribes this browser with the VAPID key from the capabilities', async () => {
      const { pushManager, requestPermission } = fakePushBrowser();
      const api = fakeApi();
      const onCapabilitiesChanged = renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      await waitFor(() => expect(api.push.subscribe).toHaveBeenCalledTimes(1));
      expect(requestPermission).toHaveBeenCalled();
      expect(api.push.vapidKey).not.toHaveBeenCalled();
      const options = pushManager.subscribe.mock.calls[0][0];
      expect(options.userVisibleOnly).toBe(true);
      expect(options.applicationServerKey).toBeInstanceOf(Uint8Array);
      expect(api.push.subscribe.mock.calls[0][0]).toMatchObject({
        endpoint: 'https://push.example/1',
        p256dh: 'AQID',
        auth: 'CQk',
      });
      expect(readStoredSubscription()).toEqual({ endpoint: 'https://push.example/1', id: 'sub-1' });
      expect(await screen.findByText('Notifications are on for this device.')).toBeTruthy();
      expect(onCapabilitiesChanged).toHaveBeenCalled();
    });

    it('rolls the browser subscription back and offers a retry when the server does not save it', async () => {
      const { subscription } = fakePushBrowser();
      const api = fakeApi();
      api.push.subscribe.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const onCapabilitiesChanged = renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(await within(section).findByRole('alert')).toBeTruthy();
      expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
      expect(readStoredSubscription()).toBeNull();
      expect(within(section).getByText('Notifications are off for this device.')).toBeTruthy();
      expect(within(section).queryByText('Notifications are on for this device.')).toBeNull();
      expect(onCapabilitiesChanged).not.toHaveBeenCalled();

      fireEvent.click(within(section).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(api.push.subscribe).toHaveBeenCalledTimes(2));
      expect(await within(section).findByText('Notifications are on for this device.')).toBeTruthy();
      expect(readStoredSubscription()).toEqual({ endpoint: 'https://push.example/1', id: 'sub-1' });
    });

    it('keeps a browser subscription that another tab made when this tab fails to save it', async () => {
      const { pushManager, subscription } = fakePushBrowser();
      // This tab read no subscription when it opened. Another tab then turned notifications on.
      pushManager.getSubscription.mockResolvedValueOnce(null).mockResolvedValue(subscription);
      const api = fakeApi();
      api.push.subscribe.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(await within(section).findByRole('alert')).toBeTruthy();
      expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
    });

    it('waits for the Desk service worker to become active before it subscribes', async () => {
      const installing = new FakeInstallingWorker();
      const { pushManager } = fakePushBrowser(null, { installing });
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(pushManager.subscribe).not.toHaveBeenCalled();

      installing.moveTo('installed');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(pushManager.subscribe).not.toHaveBeenCalled();

      installing.moveTo('activated');
      await waitFor(() => expect(pushManager.subscribe).toHaveBeenCalledTimes(1));
      expect(await screen.findByText('Notifications are on for this device.')).toBeTruthy();
    });

    it('subscribes nothing when the Desk service worker fails to install', async () => {
      const installing = new FakeInstallingWorker();
      const { pushManager } = fakePushBrowser(null, { installing });
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      installing.moveTo('redundant');

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(await within(section).findByRole('alert')).toBeTruthy();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('reads the VAPID key from its route when the capabilities lack it', async () => {
      fakePushBrowser();
      const api = fakeApi();
      renderPanel(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      await waitFor(() => expect(api.push.subscribe).toHaveBeenCalledTimes(1));
      expect(api.push.vapidKey).toHaveBeenCalledTimes(1);
    });

    it('subscribes nothing when the user does not allow notifications', async () => {
      const { pushManager, requestPermission } = fakePushBrowser();
      requestPermission.mockResolvedValue('denied');
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      expect(await screen.findByText(/Notifications were not allowed/)).toBeTruthy();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('removes the server subscription and then the browser subscription', async () => {
      const existing = {
        endpoint: 'https://push.example/1',
        unsubscribe: vi.fn(async () => true),
      } as unknown as PushSubscription;
      fakePushBrowser(existing);
      writeStoredSubscription({ endpoint: 'https://push.example/1', id: 'sub-1' });
      const api = fakeApi();
      renderPanel(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Turn off notifications' }));

      await waitFor(() => expect(api.push.unsubscribe).toHaveBeenCalledWith('sub-1'));
      expect(existing.unsubscribe).toHaveBeenCalled();
      expect(readStoredSubscription()).toBeNull();
      expect(await screen.findByText('Notifications are off for this device.')).toBeTruthy();
    });

    it('removes the browser subscription when the user signs out', async () => {
      const existing = {
        endpoint: 'https://push.example/1',
        unsubscribe: vi.fn(async () => true),
      } as unknown as PushSubscription;
      fakePushBrowser(existing);
      writeStoredSubscription({ endpoint: 'https://push.example/1', id: 'sub-1' });

      window.dispatchEvent(new CustomEvent('verdaxis:auth-logout'));

      await waitFor(() => expect(existing.unsubscribe).toHaveBeenCalled());
      expect(readStoredSubscription()).toBeNull();
    });

    it('tells an iPhone Safari user to add the Desk to the Home Screen first', async () => {
      setBrowser(navigator, 'userAgent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1');
      const api = fakeApi();
      renderPanel(api);

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(within(section).getByText(/notifications work only after you add the Desk to your Home Screen/))
        .toBeTruthy();
      const guidance = within(section).getByTestId('push-ios-guidance');
      expect(guidance.className).toContain('border-amber-300');
      expect(within(guidance).getByText('Tap Add to Home Screen, then tap Add.')).toBeTruthy();
      expect(within(section).queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
    });

    it('gives Android Chrome guidance when the browser has no Web Push', async () => {
      setBrowser(navigator, 'userAgent', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile');
      const api = fakeApi();
      renderPanel(api);

      const section = await screen.findByRole('region', { name: 'Notifications' });
      expect(within(section).getByText('This browser cannot get Desk notifications.')).toBeTruthy();
      expect(within(section).getByTestId('push-android-guidance').textContent).toContain('Install app');
      expect(within(section).getByTestId('push-ios-guidance').className).not.toContain('border-amber-300');
    });

    it('says when the site has notifications blocked', async () => {
      fakePushBrowser();
      setBrowser(window, 'Notification', { permission: 'denied', requestPermission: vi.fn() });
      renderPanel(fakeApi());

      expect(await screen.findByText(/Notifications are blocked for this site/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
    });
  });

  describe('passkeys', () => {
    beforeEach(() => {
      // The passkey prompts are module mocks, so their calls would otherwise carry over between tests.
      vi.mocked(createPasskey).mockClear();
      vi.mocked(getPasskeyAssertion).mockClear();
    });

    it('lists passkeys and removes one after a confirmation signed with a passkey', async () => {
      const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
      vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
      const api = fakeApi();
      const onCapabilitiesChanged = renderPanel(api, { has_passkey: true });

      const credential = await screen.findByTestId('desk-passkey-credential');
      expect(within(credential).getByText('Work laptop')).toBeTruthy();
      fireEvent.click(within(credential).getByRole('button', { name: 'Remove Work laptop' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));

      await waitFor(() => expect(api.webauthn.revokeCredential).toHaveBeenCalledWith('cred-1', signed));
      // The challenge schema has no removal purpose: a removal is a `register` step-up bound to the credential.
      expect(api.webauthn.stepUpStart).toHaveBeenCalledWith('register', 'revoke-credential:cred-1');
      expect(onCapabilitiesChanged).toHaveBeenCalled();
      expect(api.webauthn.credentials).toHaveBeenCalledTimes(2);
    });

    it('folds a removed passkey away and moves the focus to the heading', async () => {
      const api = fakeApi();
      api.webauthn.credentials.mockResolvedValueOnce([
        { id: 'cred-1', label: 'Work laptop', created_at: '2026-12-01T00:00:00Z', last_used_at: null },
      ]).mockImplementation(() => new Promise(() => undefined));
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Remove Work laptop' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove passkey' }));

      await waitFor(() => expect(screen.queryByTestId('desk-passkey-credential')).toBeNull());
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement?.id).toBe('desk-passkey');
    });

    it('keeps the passkey when the passkey prompt for its removal is closed', async () => {
      vi.mocked(getPasskeyAssertion).mockRejectedValue(new PasskeyError('cancelled', 'closed'));
      const api = fakeApi();
      renderPanel(api, { has_passkey: true });

      const credential = await screen.findByTestId('desk-passkey-credential');
      fireEvent.click(within(credential).getByRole('button', { name: 'Remove Work laptop' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove passkey' }));

      expect(await within(dialog).findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();
      expect(api.webauthn.revokeCredential).not.toHaveBeenCalled();
    });

    it('registers a passkey with the name the user typed', async () => {
      const created = { credential_id: 'id', client_data_json: 'c', attestation_object: 'a', transports: [] };
      vi.mocked(createPasskey).mockResolvedValue(created);
      const api = fakeApi();
      const onCapabilitiesChanged = renderPanel(api);

      fireEvent.change(await screen.findByLabelText('Passkey name'), { target: { value: 'My phone' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));

      await waitFor(() => expect(api.webauthn.registerFinish).toHaveBeenCalledWith({
        challenge_id: 'register-1',
        label: 'My phone',
        credential: created,
      }));
      expect(onCapabilitiesChanged).toHaveBeenCalled();
      // The first passkey has nothing to sign with, so it needs no step-up.
      expect(api.webauthn.registerStart).toHaveBeenCalledTimes(1);
      expect(api.webauthn.registerStart.mock.calls[0]).toEqual([undefined]);
      expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();
      expect(getPasskeyAssertion).not.toHaveBeenCalled();
    });

    it('signs the addition of another passkey with an active one', async () => {
      const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
      vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
      const created = { credential_id: 'id-2', client_data_json: 'c', attestation_object: 'a', transports: [] };
      vi.mocked(createPasskey).mockResolvedValue(created);
      const api = fakeApi();
      renderPanel(api, { has_passkey: true });

      fireEvent.change(await screen.findByLabelText('Passkey name'), { target: { value: 'Second key' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add another passkey' }));

      await waitFor(() => expect(api.webauthn.registerFinish).toHaveBeenCalledWith({
        challenge_id: 'register-1',
        label: 'Second key',
        credential: created,
      }));
      // A stolen session alone cannot add an attacker's passkey.
      expect(api.webauthn.stepUpStart).toHaveBeenCalledWith('register', 'add-credential');
      expect(api.webauthn.registerStart).toHaveBeenCalledWith(signed);
      expect(createPasskey).toHaveBeenCalledTimes(1);
    });

    it('reads the capabilities again when the server refuses an addition that a stale state left unsigned', async () => {
      // Another device added a passkey while this panel was open, so `has_passkey` is still false here.
      const api = fakeApi();
      api.webauthn.registerStart.mockRejectedValueOnce(new Error('step-up required'));
      const onCapabilitiesChanged = renderPanel(api, { has_passkey: false });

      fireEvent.click(await screen.findByRole('button', { name: 'Add a passkey' }));

      await waitFor(() => expect(onCapabilitiesChanged).toHaveBeenCalled());
      expect(api.webauthn.registerStart).toHaveBeenCalledWith(undefined);
      expect(createPasskey).not.toHaveBeenCalled();
      expect(api.webauthn.registerFinish).not.toHaveBeenCalled();
      expect(api.webauthn.credentials).toHaveBeenCalledTimes(2);
    });

    it('adds no passkey when the prompt that signs the addition is closed', async () => {
      vi.mocked(getPasskeyAssertion).mockRejectedValue(new PasskeyError('cancelled', 'closed'));
      const api = fakeApi();
      renderPanel(api, { has_passkey: true });

      fireEvent.click(await screen.findByRole('button', { name: 'Add another passkey' }));

      expect(await screen.findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();
      expect(api.webauthn.registerStart).not.toHaveBeenCalled();
      expect(api.webauthn.registerFinish).not.toHaveBeenCalled();
    });
  });
});
