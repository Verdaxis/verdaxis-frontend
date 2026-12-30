import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { DeskApiError, type DeskApi } from '../../api/deskApi';
import type { DeskMemoryItem, DeskProfile, DeskPushSubscription, DeskPushSubscriptionInput, DeskTrigger, DeskTriggerInput } from '../../api/deskTypes';
import { AUTH_IDENTITY_CHANGED_EVENT, clearAccessToken, setAccessToken } from '../../../../services/authToken';
import {
  beginDeskPushBinding, commitDeskPushBinding, currentDeskPushBinding, deskPushRevision,
  isCurrentDeskPushRevision, retireDeskPushBinding,
} from '../../../../services/deskPushBinding';
import { DESK_PUSH_OWNER_CHANGED } from '../../../../services/deskPushSignOut';
import { PasskeyError, createPasskey, getPasskeyAssertion } from '../../api/webauthn';
import { capabilities } from '../../__tests__/fixtures';
import { setDeskLiveOwner } from '../../liveOwner';
import { readStoredSubscription, writeStoredSubscription } from '../../push';
import { StartInChatContext } from '../StartInChat';
import { SettingsScope } from '../SettingsScope';
import { ProfileSettingsPanel } from '../ProfileSettingsPanel';
import { onWatchRemoved } from '../alertChanges';

vi.mock('../../../../services/deskPushBinding', () => ({
  beginDeskPushBinding: vi.fn(),
  commitDeskPushBinding: vi.fn(),
  currentDeskPushBinding: vi.fn(),
  deskPushRevision: vi.fn(),
  isCurrentDeskPushRevision: vi.fn(),
  retireDeskPushBinding: vi.fn(),
}));
const subscriptionBinding = 'v1:' + 'a'.repeat(64);

// Keep these tests independent of public catalog availability.
vi.mock('../../../../services/api', () => ({
  api: { catalog: { products: async () => { throw new Error('Offline'); }, deliveryPoints: async () => [] } },
}));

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

function fakeApi(triggers: DeskTrigger[] = [trigger()], initialProfile: DeskProfile = profile) {
  let stored = initialProfile;
  let storedTriggers = triggers;
  const api = {
    profile: {
      get: vi.fn(async () => stored),
      update: vi.fn(async (update: Partial<DeskProfile>) => {
        // The profile endpoint preserves omitted top-level fields, and replaces each provided object.
        stored = { ...stored, ...update };
        return stored;
      }),
    },
    memory: { list: vi.fn(async (): Promise<DeskMemoryItem[]> => []), forget: vi.fn() },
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
      active: vi.fn(async (_id: string, _signal?: AbortSignal): Promise<boolean | null> => true),
      vapidKey: vi.fn(async () => 'BFetchedKey'),
      subscribe: vi.fn(async (_input: DeskPushSubscriptionInput): Promise<DeskPushSubscription> => (
        { id: 'sub-1', endpoint: 'https://push.example/1', created_at: '', subscription_binding: subscriptionBinding }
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
  setBrowser(window, 'Notification', { permission: current ? 'granted' : 'default', requestPermission });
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

  it.each([
    [{ procurement_enabled: true, physical_offer_alerts: true }, [true]],
    [{ proactive_enabled: false, manage_physical_offer_alerts: true }, [true]],
    [{ role: 'SUPPLIER', physical_offer_alerts: true, manage_physical_offer_alerts: true }, []],
    [{ procurement_enabled: true }, []],
  ] as const)('loads physical offer alerts only for supported buyer accounts %#', async (overrides, args) => {
    const api = fakeApi();
    await act(async () => { renderPanel(api, overrides); });
    expect(api.triggers.list.mock.calls).toEqual([args]);
  });

  it('keeps unfamiliar saved alert kinds out of the manual editor', async () => {
    const unknown = { ...trigger(), kind: 'future_kind' } as unknown as DeskTrigger;
    const api = fakeApi([unknown, trigger({ id: 'known' })]);
    await act(async () => { renderPanel(api); });
    expect(screen.getByTestId('desk-trigger').textContent).toContain('B30 · Singapore');
    expect(screen.queryByText(/future_kind/)).toBeNull();
  });

  it('offers editable suggestions and keeps manual edits out of chat', async () => {
    const api = fakeApi([]);
    const start = vi.fn();
    api.profile.get.mockResolvedValue({ ...profile, fleet_defaults: { vessel_name: 'Aurora' } });
    render(
      <StartInChatContext.Provider value={start}>
        <SettingsScope>
          <ProfileSettingsPanel api={api as unknown as DeskApi} capabilities={capabilities({ proactive_enabled: true })}
            onCapabilitiesChanged={vi.fn()} />
        </SettingsScope>
      </StartInChatContext.Provider>,
    );

    expect(await screen.findByText('Aurora')).toBeTruthy();
    expect(screen.queryByLabelText('Vessel name')).toBeNull();
    fireEvent.click(await screen.findByText('Plan my morning brief'));
    fireEvent.click(screen.getByText('Set a price alert in chat'));
    fireEvent.click(screen.getByText('Tell me a preference'));
    expect(start.mock.calls).toEqual(['briefPrompt', 'pricePrompt', 'rememberPrompt']
      .map((key) => [i18n.t(`desk:settingsChat.${key}`)]));
    expect(api.triggers.create).not.toHaveBeenCalled();
    expect(api.profile.update).not.toHaveBeenCalled();

    const toggle = screen.getByRole('button', { name: 'Fleet, markets and timing' });
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText('Vessel name'), { target: { value: 'Aurora II' } });
    fireEvent.click(toggle);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    expect(screen.getByText('Aurora')).toBeTruthy();
    expect(screen.queryByText('Set a price alert in chat')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByDisplayValue('Aurora II')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Set a price alert in chat')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByText('Aurora II')).toBeTruthy();
    expect(api.triggers.create).not.toHaveBeenCalled();
  });

  it('offers the existing brief switch even when the brief is off', async () => {
    const api = fakeApi([trigger({ kind: 'morning_brief', config: {}, enabled: false })]);
    render(
      <StartInChatContext.Provider value={vi.fn()}>
        <ProfileSettingsPanel api={api as unknown as DeskApi} capabilities={capabilities({ proactive_enabled: true })}
          onCapabilitiesChanged={vi.fn()} />
      </StartInChatContext.Provider>,
    );
    expect(await screen.findByRole('switch', { name: 'Toggle Morning brief' })).toBeTruthy();
    expect(screen.queryByText('Plan my morning brief')).toBeNull();
    fireEvent.click(await screen.findByText('23:40 UTC · Edit delivery time'));
    const time = screen.getByLabelText('Delivery time (UTC)');
    expect(document.activeElement).toBe(time);
    fireEvent.change(time, { target: { value: '01:20' } });
    expect(screen.getByText('23:40 UTC · Edit delivery time')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('01:20 UTC · Edit delivery time')).toBeTruthy();
    expect(api.triggers.update).not.toHaveBeenCalled();
    expect(api.triggers.create).not.toHaveBeenCalled();
    expect(screen.getByText('Set a price alert in chat')).toBeTruthy();
  });

  describe('triggers', () => {
    it('lists triggers, turns one off and deletes one', async () => {
      const api = fakeApi();
      renderPanel(api);

      const item = await screen.findByTestId('desk-trigger');
      const kind = i18n.t('desk:triggers.kinds.price_below');
      expect(within(item).getByText(kind)).toBeTruthy();
      const interval = i18n.t('desk:triggers.cooldownMinutes', { minutes: 30 });
      const cooldown = i18n.t('desk:triggers.cooldownSummary', { interval });
      expect(within(item).getByText(`B30 · Singapore · USD 700/MT · ${cooldown}`)).toBeTruthy();

      fireEvent.click(within(item).getByRole('switch', { name: i18n.t('desk:triggers.toggle', { kind }) }));
      await waitFor(() => expect(api.triggers.update).toHaveBeenCalledWith('trigger-1', { enabled: false }));
      expect(await within(item).findByText('Off')).toBeTruthy();

      fireEvent.click(within(item).getByRole('button', { name: i18n.t('desk:triggers.remove', { kind }) }));
      const dialog = screen.getByRole('dialog', { name: 'Delete this alert?' });
      expect(within(dialog).getByText('B30 · Singapore · USD 700/MT · ' + cooldown)).toBeTruthy();
      expect(api.triggers.remove).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete alert' }));
      await waitFor(() => expect(api.triggers.remove).toHaveBeenCalledWith('trigger-1'));
      await waitFor(() => expect(screen.queryByTestId('desk-trigger')).toBeNull());
    });

    it('keeps a trigger until the server removed it, then moves the lost focus to the heading', async () => {
      const api = fakeApi();
      let accept!: () => void;
      api.triggers.remove.mockImplementationOnce(() => new Promise((resolve) => { accept = () => resolve(undefined); }));
      const refresh = vi.fn();
      const unsubscribe = onWatchRemoved((api as unknown as DeskApi).triggers, refresh);
      renderPanel(api);
      const button = await screen.findByRole('button', { name: 'Delete Best live ask at or below' });
      button.focus();
      fireEvent.click(button);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete alert' }));
      expect(screen.getByTestId('desk-trigger')).toBeTruthy();
      expect(refresh).not.toHaveBeenCalled();
      await act(async () => accept());
      unsubscribe();
      expect(refresh).toHaveBeenCalledExactlyOnceWith('trigger-1', 'inactive');
      expect(screen.queryByTestId('desk-trigger')).toBeNull();
      expect(document.activeElement?.id).toBe('desk-triggers');
    });

    it('keeps a trigger that the server did not remove', async () => {
      const api = fakeApi();
      api.triggers.remove.mockRejectedValueOnce(new Error('offline'));
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Delete Best live ask at or below' }));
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
      fireEvent.change(within(form).getByLabelText(i18n.t('desk:triggers.fields.cooldown')), { target: { value: '3600' } });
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
      fireEvent.click(within(item).getByRole('button', { name: i18n.t('desk:triggers.edit', { kind: i18n.t('desk:triggers.kinds.price_below') }) }));
      const form = within(item).getByRole('form', { name: 'Change alert' });
      fireEvent.change(within(form).getByLabelText('Price (USD/MT)'), { target: { value: '690' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save alert' }));

      await waitFor(() => expect(api.triggers.update).toHaveBeenCalledWith('trigger-1', {
        config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '690' },
        cooldown_seconds: 1800,
      }));
    });

    it('links missing market fields to their errors and clears the old error on a kind change', async () => {
      const api = fakeApi([]);
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
      const form = within(await screen.findByRole('form', { name: 'New alert' }));
      const save = form.getByRole('button', { name: 'Save alert' });
      fireEvent.click(save);
      const product = form.getByLabelText('Product');
      expect(document.activeElement).toBe(product);
      expect(product.getAttribute('aria-describedby')).toBe(form.getByRole('alert').id);
      fireEvent.change(product, { target: { value: 'B30' } });
      fireEvent.click(save);
      const hub = form.getByLabelText('Delivery point');
      expect(document.activeElement).toBe(hub);
      expect(hub.getAttribute('aria-describedby')).toBe(form.getByRole('alert').id);
      fireEvent.change(form.getByLabelText('Alert type'), { target: { value: 'morning_brief' } });
      expect(form.queryByRole('alert')).toBeNull();
      expect(await form.findByText(i18n.t('desk:triggers.morningBriefHint'))).toBeTruthy();
      expect(api.triggers.create).not.toHaveBeenCalled();
    });

    it('refuses a price trigger without a threshold', async () => {
      const api = fakeApi([]);
      renderPanel(api);

      fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
      const form = screen.getByRole('form', { name: 'New alert' });
      fireEvent.change(within(form).getByLabelText('Product'), { target: { value: 'B30' } });
      fireEvent.change(within(form).getByLabelText('Delivery point'), { target: { value: 'Singapore' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Save alert' }));

      const message = await within(form).findByRole('alert');
      expect(message.textContent).toContain(i18n.t('desk:triggers.errors.threshold'));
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
    const fact: DeskMemoryItem = {
      id: 'fact-1', category: 'preference', confidence: 'user_stated', fact_key: 'preferred_hub', fact_value: 'Singapore',
      created_at: '2026-12-01T00:00:00Z',
    };
    api.memory.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([fact]);
    api.memory.forget.mockResolvedValue(undefined);
    renderPanel(api);

    const alert = await screen.findByText('Vela couldn’t load your saved details.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    const forget = await screen.findByRole('button', { name: 'Forget preferred_hub' });
    forget.focus();
    fireEvent.click(forget);
    const dialog = screen.getByRole('dialog', { name: 'Forget this fact?' });
    expect(api.memory.forget).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Forget' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.memory.forget).toHaveBeenCalledWith('fact-1');
    expect(screen.queryByTestId('desk-memory-item')).toBeNull();
    // After unmount the dialog restores focus in a passive cleanup.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'What I remember' })));
  });

  it('uses the buyer’s explicit settings save to remember split and quote freshness preferences', async () => {
    const existing = { compliance_region: 'EU', procurement: { max_quote_age_minutes: 45, preferred_currency: 'USD' } };
    const api = fakeApi([], { ...profile, compliance_posture: existing });
    renderPanel(api, { procurement_enabled: true });
    fireEvent.click(await screen.findByRole('button', { name: /buying preferences/ }));
    expect(screen.getByText('These preferences do not authorize orders.')).toBeTruthy();
    expect(screen.getByLabelText('Maximum quote age in minutes (optional)')).toHaveProperty('value', '45');
    fireEvent.click(screen.getByLabelText('Let Vela consider splitting a purchase at one port'));
    fireEvent.change(screen.getByLabelText('Minimum net split savings in USD (optional)'), { target: { value: ' 72.50 ' } });
    fireEvent.change(screen.getByLabelText('Maximum quote age in minutes (optional)'), { target: { value: '60' } });
    expect(api.profile.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).toMatchObject({
      compliance_posture: {
        ...existing,
        procurement: {
          ...existing.procurement,
          allow_split: true, max_quote_age_minutes: 60, minimum_net_split_savings_usd: '72.50',
        },
      },
    });
  });

  it('keeps saved buying terms through a fleet edit and reload until the buyer clears them', async () => {
    const api = fakeApi([]);
    const panel = (
      <ProfileSettingsPanel api={api as unknown as DeskApi} capabilities={capabilities({ procurement_enabled: true })}
        onCapabilitiesChanged={vi.fn()} />
    );
    const controls = async () => {
      fireEvent.click(await screen.findByRole('button', { name: /buying preferences/ }));
      return {
        split: screen.getByLabelText(i18n.t('desk:procurement.allowSplit')),
        age: screen.getByLabelText(i18n.t('desk:procurement.agePreference')),
        savings: screen.getByLabelText(i18n.t('desk:procurement.minSavings')),
        save: screen.getByRole('button', { name: 'Save profile' }),
      };
    };
    const view = render(panel);
    const first = await controls();
    fireEvent.click(first.split);
    fireEvent.change(first.age, { target: { value: '10080' } });
    fireEvent.change(first.savings, { target: { value: '1000000.00' } });
    fireEvent.click(first.save);
    await screen.findByText('Saved');
    fireEvent.change(screen.getByLabelText('Vessel name'), { target: { value: 'Aurora' } });
    fireEvent.click(first.save);
    await screen.findByText('Saved');
    expect(api.profile.update.mock.calls[1][0]).not.toHaveProperty('compliance_posture');
    view.unmount();

    render(panel);
    const saved = await controls();
    expect(saved.split).toHaveProperty('checked', true);
    expect(saved.age).toHaveProperty('value', '10080');
    expect(saved.savings).toHaveProperty('value', '1000000.00');
    expect(screen.getByLabelText('Vessel name')).toHaveProperty('value', 'Aurora');
    fireEvent.click(saved.split);
    fireEvent.change(saved.age, { target: { value: '' } });
    fireEvent.change(saved.savings, { target: { value: '   ' } });
    fireEvent.click(saved.save);
    await screen.findByText('Saved');
    expect((await api.profile.get()).compliance_posture).toEqual({
      procurement: { allow_split: false, max_quote_age_minutes: null, minimum_net_split_savings_usd: null },
    });
  });

  it('keeps a newer server preference and an edit made while an ordinary save was pending', async () => {
    const api = fakeApi([], { ...profile, compliance_posture: { procurement: { max_quote_age_minutes: 45 } } });
    let finish!: (profile: DeskProfile) => void;
    api.profile.update.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderPanel(api, { procurement_enabled: true });
    fireEvent.click(await screen.findByRole('button', { name: /buying preferences/ }));
    const vessel = screen.getByLabelText('Vessel name');
    const save = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.change(vessel, { target: { value: 'Aurora' } });
    fireEvent.click(save);
    fireEvent.change(vessel, { target: { value: 'Aurora II' } });
    await act(async () => finish({
      ...profile, fleet_defaults: { vessel_name: 'Aurora' }, compliance_posture: { procurement: { max_quote_age_minutes: 30 } },
    }));
    expect(vessel).toHaveProperty('value', 'Aurora II');
    expect(screen.getByLabelText(i18n.t('desk:procurement.agePreference'))).toHaveProperty('value', '30');
    expect(screen.queryByText('Saved')).toBeNull();
    fireEvent.click(save);
    await screen.findByText('Saved');
    expect(api.profile.update.mock.calls[1][0]).not.toHaveProperty('compliance_posture');
  });

  it('focuses invalid buying preferences before saving exact lower bounds', async () => {
    const api = fakeApi([]);
    renderPanel(api, { procurement_enabled: true });
    fireEvent.click(await screen.findByRole('button', { name: /buying preferences/ }));
    const age = screen.getByLabelText(i18n.t('desk:procurement.agePreference'));
    const savings = screen.getByLabelText(i18n.t('desk:procurement.minSavings'));
    const save = screen.getByRole('button', { name: 'Save profile' });
    const refuse = (field: HTMLElement, value: string, key: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(save);
      const message = screen.getByRole('alert');
      expect(message.textContent).toBe(i18n.t('desk:procurement.' + key));
      expect(field.getAttribute('aria-describedby')).toBe(message.id);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(document.activeElement).toBe(field);
      expect(api.profile.update).not.toHaveBeenCalled();
    };
    for (const value of ['0', '10081', '1.5']) refuse(age, value, 'badAge');
    fireEvent.change(age, { target: { value: '1' } });
    expect(age.hasAttribute('aria-invalid')).toBe(false);
    for (const value of ['-1', '1000000.01', '12.345']) refuse(savings, value, 'badSavings');
    fireEvent.change(savings, { target: { value: '0.00' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(save);
    await screen.findByText('Saved');
    expect((await api.profile.get()).compliance_posture).toEqual({
      procurement: { allow_split: false, max_quote_age_minutes: 1, minimum_net_split_savings_usd: '0.00' },
    });
  });

  it.each([
    [undefined, 'BUYER', 'BUYER'],
    [false, 'BUYER', 'BUYER'],
    [true, 'SUPPLIER', 'SUPPLIER'],
    [true, 'SUPPLIER', 'BUYER'],
    [true, 'BUYER', 'SUPPLIER'],
  ] as const)('omits buying preferences with flag %s, profile %s and current role %s', async (reported, role, currentRole) => {
    // A value that the form would refuse must not block a save that does not show it.
    const existing = { procurement: { allow_split: true, max_quote_age_minutes: 0, minimum_net_split_savings_usd: '25.00' } };
    const api = fakeApi([], { ...profile, role, compliance_posture: existing });
    renderPanel(api, { role: currentRole, procurement_enabled: reported });
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    const save = await screen.findByRole('button', { name: 'Save profile' });
    expect(screen.queryByText('Buying preferences')).toBeNull();
    fireEvent.change(screen.getByLabelText('Vessel name'), { target: { value: 'Aurora' } });
    fireEvent.click(save);
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).not.toHaveProperty('compliance_posture');
    expect(await api.profile.get()).toMatchObject({ role, fleet_defaults: { vessel_name: 'Aurora' }, compliance_posture: existing });
  });

  it('keeps a first edit made as soon as the profile becomes interactive', async () => {
    const api = fakeApi();
    let edited = false;
    // Respond to the time field entering the DOM, before waiting for a render.
    const arrival = new MutationObserver(() => {
      const time = screen.queryByLabelText(i18n.t('desk:profile.fields.briefTime'));
      if (!time) return;
      arrival.disconnect();
      fireEvent.change(time, { target: { value: '07:12' } });
      edited = true;
    });
    arrival.observe(document.body, { childList: true, subtree: true });
    try {
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
      await waitFor(() => expect(edited).toBe(true));
    } finally {
      arrival.disconnect();
    }
    const save = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.click(save);
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0].brief_schedule).toMatchObject({ hour_utc: 7, minute_utc: 12 });
  });

  it('opts in independently of the morning brief and preserves the choice when editing its time', async () => {
    const api = fakeApi();
    renderPanel(api, { intelligence_enabled: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    const toggle = await screen.findByLabelText('Let Vela flag opportunities');
    expect(toggle).toHaveProperty('checked', false);
    const save = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.click(toggle);
    await act(async () => { fireEvent.click(save); });
    const enabled = { ...profile.brief_schedule, intelligence_enabled: true, intelligence_language: 'en' };
    expect(api.profile.update.mock.calls[0][0].brief_schedule).toEqual(enabled);
    fireEvent.change(screen.getByLabelText(i18n.t('desk:profile.fields.briefTime')), { target: { value: '07:12' } });
    await act(async () => { fireEvent.click(save); });
    expect(api.profile.update.mock.calls[1][0].brief_schedule).toEqual({ ...enabled, hour_utc: 7, minute_utc: 12 });
    fireEvent.click(toggle);
    await act(async () => { fireEvent.click(save); });
    expect(api.profile.update.mock.calls[2][0].brief_schedule).toMatchObject({ intelligence_enabled: false, enabled: false });
  });

  it.each([{}, { intelligence_enabled: true, role: 'SUPPLIER' }])('hides intelligence without buyer access %o', async overrides => {
    renderPanel(fakeApi(), overrides);
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    expect(screen.queryByLabelText('Let Vela flag opportunities')).toBeNull();
  });

  it.each([false, true])('keeps the alert switch authoritative when profile enabled is %s', async (enabled) => {
    const api = fakeApi([trigger({ kind: 'morning_brief', config: {}, enabled: !enabled })]);
    api.profile.get.mockResolvedValue({
      ...profile, brief_schedule: { enabled, hour_utc: 23, minute_utc: 43 },
    });
    renderPanel(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    const time = await screen.findByLabelText(i18n.t('desk:profile.fields.briefTime'));
    expect(time).toHaveProperty('value', '23:43');
    expect(screen.queryByLabelText('Send a morning brief')).toBeNull();
    fireEvent.change(time, { target: { value: '07:12' } });
    fireEvent.click(screen.getByLabelText(i18n.t('desk:profile.fields.quietEnabled')));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0]).toMatchObject({
      brief_schedule: { enabled, hour_utc: 7, minute_utc: 12 },
      quiet_hours: { enabled: true, start_hour_utc: 14, end_hour_utc: 22 },
    });
    expect(api.triggers.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:profile.manageBrief') }));
    const toggle = await screen.findByRole('switch', { name: i18n.t('desk:triggers.toggle', {
      kind: i18n.t('desk:triggers.kinds.morning_brief'),
    }) });
    expect(toggle).toHaveProperty('checked', !enabled);
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    await waitFor(() => expect(api.triggers.update).toHaveBeenCalledWith('trigger-1', { enabled }));
  });

  it('keeps new edits separate from an earlier save and submits the newest time once', async () => {
    const api = fakeApi();
    let finish!: (result: DeskProfile) => void;
    api.profile.update.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderPanel(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    const time = await screen.findByLabelText(i18n.t('desk:profile.fields.briefTime'));
    const save = screen.getByRole('button', { name: i18n.t('desk:profile.save') });
    fireEvent.change(time, { target: { value: '07:12' } });
    fireEvent.click(save);
    fireEvent.submit(save.closest('form')!);
    expect(api.profile.update).toHaveBeenCalledTimes(1);
    fireEvent.change(time, { target: { value: '07:13' } });
    finish({ ...profile, brief_schedule: { enabled: false, hour_utc: 7, minute_utc: 12 } });
    await waitFor(() => expect(save).toHaveProperty('disabled', false));
    expect(time).toHaveProperty('value', '07:13');
    expect(screen.queryByText(i18n.t('desk:profile.saved'))).toBeNull();
    fireEvent.click(save);
    expect(await screen.findByText(i18n.t('desk:profile.saved'))).toBeTruthy();
    expect(api.profile.update.mock.calls[1][0].brief_schedule?.minute_utc).toBe(13);
  });

  it('directs a trader without a brief to Alerts without creating a subscription', async () => {
    const api = fakeApi([]);
    renderPanel(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:profile.manageBrief') }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: i18n.t('desk:triggers.add') }));
    expect(api.profile.update).not.toHaveBeenCalled();
    expect(api.triggers.create).not.toHaveBeenCalled();
  });

  it('explains empty quiet hours and allows a window crossing midnight', async () => {
    const api = fakeApi();
    renderPanel(api);
    fireEvent.click(await screen.findByRole('button', { name: 'Fleet, markets and timing' }));
    fireEvent.click(await screen.findByLabelText(i18n.t('desk:profile.fields.quietEnabled')));
    const end = screen.getByLabelText(i18n.t('desk:profile.fields.quietEnd'));
    fireEvent.change(end, { target: { value: '14' } });
    expect(screen.getByText(i18n.t('desk:profile.noQuietHours'))).toBeTruthy();
    fireEvent.change(end, { target: { value: '2' } });
    expect(screen.queryByText(i18n.t('desk:profile.noQuietHours'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.profile.update).toHaveBeenCalledTimes(1));
    expect(api.profile.update.mock.calls[0][0].quiet_hours).toEqual({
      enabled: true, start_hour_utc: 14, end_hour_utc: 2,
    });
  });

  describe('notifications', () => {
    beforeEach(() => {
      setAccessToken(tokenFor('user-a'));
      vi.mocked(beginDeskPushBinding).mockReset().mockResolvedValue('first');
      vi.mocked(commitDeskPushBinding).mockReset().mockResolvedValue(true);
      vi.mocked(currentDeskPushBinding).mockReset().mockResolvedValue(null);
      vi.mocked(deskPushRevision).mockReset().mockResolvedValue(null);
      vi.mocked(isCurrentDeskPushRevision).mockReset().mockResolvedValue(true);
      vi.mocked(retireDeskPushBinding).mockReset().mockResolvedValue(true);
    });

    afterEach(() => {
      clearAccessToken();
    });

    function linkedBrowser(expirationTime: number | null = null) {
      const existing = {
        endpoint: 'https://push.example/1',
        unsubscribe: vi.fn(async () => true),
        expirationTime,
        options: { applicationServerKey: Uint8Array.of(1, 2, 3).buffer },
      } as unknown as PushSubscription;
      const browser = fakePushBrowser(existing);
      const saved = { id: crypto.randomUUID(), endpoint: existing.endpoint };
      writeStoredSubscription(saved);
      vi.mocked(currentDeskPushBinding).mockResolvedValue('first');
      return { ...browser, existing, saved, api: fakeApi() };
    }

    it('requires explicit removal then a fresh opt-in when another device is still registered', async () => {
      const { api, existing, saved, requestPermission, pushManager } = linkedBrowser();
      api.push.active.mockResolvedValue(false);
      renderPanel(api, { has_push: true, vapid_public_key: 'AQID' });
      expect(await screen.findByText(i18n.t('desk:push.refresh'))).toBeTruthy();
      expect(api.push.active).toHaveBeenCalledWith(saved.id, expect.any(AbortSignal));
      expect(screen.queryByText(i18n.t('desk:push.onHere'))).toBeNull();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(existing.unsubscribe).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Turn off notifications' }));
      expect(await screen.findByText(i18n.t('desk:push.offHere'))).toBeTruthy();
      expect(existing.unsubscribe).toHaveBeenCalledOnce();
      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      pushManager.getSubscription.mockResolvedValue(null);
      fireEvent.click(screen.getByRole('button', { name: 'Turn on notifications' }));
      expect(await screen.findByText(i18n.t('desk:push.onHere'))).toBeTruthy();
      expect(requestPermission).toHaveBeenCalledOnce();
      expect(api.push.subscribe).toHaveBeenCalledOnce();
    });

    it.each(['expired', 'changed key', 'changed fallback key', 'reset permission'])('detects %s locally without mutating registration', async cause => {
      const { api, existing, saved, requestPermission } = linkedBrowser(cause === 'expired' ? Date.now() - 1 : null);
      if (cause === 'reset permission') setBrowser(window, 'Notification', { permission: 'default', requestPermission });
      api.push.vapidKey.mockResolvedValue('AQIE');
      const key = cause === 'changed fallback key' ? undefined : cause === 'changed key' ? 'AQIE' : 'AQID';
      renderPanel(api, { has_push: true, vapid_public_key: key });
      expect(await screen.findByText(i18n.t('desk:push.refresh'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.vapidKey).toHaveBeenCalledTimes(cause === 'changed fallback key' ? 1 : 0);
      expect(api.push.active).not.toHaveBeenCalled();
      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(existing.unsubscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toEqual(saved);
      api.push.unsubscribe.mockRejectedValueOnce(new DeskApiError('Gone', 404, 'PUSH_SUBSCRIPTION_NOT_FOUND'));
      fireEvent.click(screen.getByRole('button', { name: 'Turn off notifications' }));
      expect(await screen.findByText(i18n.t('desk:push.offHere'))).toBeTruthy();
      expect(existing.unsubscribe).toHaveBeenCalledOnce();
    });

    it('stops displaying an active registration at its browser expiry while settings stay open', async () => {
      vi.useFakeTimers();
      try {
        const { api, existing, requestPermission } = linkedBrowser(Date.now() + 5000);
        await act(async () => { renderPanel(api, { has_push: true, vapid_public_key: 'AQID' }); });
        expect(screen.getByText(i18n.t('desk:push.onHere'))).toBeTruthy();
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        expect(screen.getByText(i18n.t('desk:push.refresh'))).toBeTruthy();
        expect(screen.queryByText(i18n.t('desk:push.onHere'))).toBeNull();
        expect(existing.unsubscribe).not.toHaveBeenCalled();
        expect(requestPermission).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(['missing ID', 'stale endpoint', 'legacy server'])('keeps %s unconfirmed without resubscribing', async cause => {
      const { api, saved, requestPermission } = linkedBrowser();
      if (cause === 'missing ID') writeStoredSubscription(null);
      if (cause === 'stale endpoint') writeStoredSubscription({ ...saved, endpoint: 'https://push.example/other' });
      api.push.active.mockResolvedValue(null);
      renderPanel(api, { has_push: true, vapid_public_key: 'AQID' });
      expect(await screen.findByText(i18n.t('desk:push.local'))).toBeTruthy();
      expect(screen.queryByText(i18n.t('desk:push.onHere'))).toBeNull();
      expect(screen.getByRole('button', { name: 'Turn off notifications' })).toBeTruthy();
      expect(api.push.active).toHaveBeenCalledTimes(cause === 'legacy server' ? 1 : 0);
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('rechecks after a network failure and on return without prompting or reposting', async () => {
      const { api, requestPermission } = linkedBrowser();
      api.push.active.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      renderPanel(api, { has_push: false, vapid_public_key: 'AQID' });
      expect(await screen.findByText(i18n.t('desk:push.checkFailed'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText(i18n.t('desk:push.onHere'))).toBeTruthy();
      act(() => { window.dispatchEvent(new Event('online')); });
      expect(await screen.findByText(i18n.t('desk:push.refresh'))).toBeTruthy();
      expect(api.push.active).toHaveBeenCalledTimes(3);
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('allows a read-only retry when the browser cannot return its subscription', async () => {
      const { api, pushManager, requestPermission } = linkedBrowser();
      pushManager.getSubscription.mockRejectedValueOnce(new Error('Browser unavailable'));
      renderPanel(api, { has_push: true, vapid_public_key: 'AQID' });
      expect(await screen.findByText(i18n.t('desk:push.checkFailed'))).toBeTruthy();
      expect(api.push.active).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText(i18n.t('desk:push.onHere'))).toBeTruthy();
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('never accepts a late positive status for the previous account', async () => {
      const { api } = linkedBrowser();
      let finish!: (active: boolean) => void;
      api.push.active.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      renderPanel(api, { has_push: true, vapid_public_key: 'AQID' });
      await waitFor(() => expect(api.push.active).toHaveBeenCalledOnce());
      const signal = api.push.active.mock.calls[0][1];
      vi.mocked(currentDeskPushBinding).mockImplementation(async (_, owner) => owner ? null : 'previous');
      act(() => { window.dispatchEvent(new Event(DESK_PUSH_OWNER_CHANGED)); });
      expect(await screen.findByText(i18n.t('desk:push.unverified'))).toBeTruthy();
      expect(signal?.aborted).toBe(true);
      await act(async () => finish(true));
      expect(screen.queryByText(i18n.t('desk:push.onHere'))).toBeNull();
      expect(api.push.active).toHaveBeenCalledOnce();
    });

    it('keeps the same confirmed registration and changes the status label with the language', async () => {
      const { api, requestPermission } = linkedBrowser();
      renderPanel(api, { has_push: true, vapid_public_key: 'AQID' });
      expect(await screen.findByText(i18n.t('desk:push.onHere'))).toBeTruthy();
      try {
        await act(async () => { await i18n.changeLanguage('zh-CN'); });
        expect(await screen.findByText('此设备的通知已开启。')).toBeTruthy();
        expect(screen.getByRole('button', { name: '关闭通知' })).toBeTruthy();
        expect(api.push.active).toHaveBeenCalledOnce();
        expect(requestPermission).not.toHaveBeenCalled();
      } finally {
        await act(async () => { await i18n.changeLanguage('en'); });
      }
    });

    it('verifies a saved browser endpoint against the current account before reporting it on', async () => {
      const existing = { endpoint: 'https://push.example/1' } as PushSubscription;
      fakePushBrowser(existing);
      writeStoredSubscription({ id: 'sub-1', endpoint: existing.endpoint });
      vi.mocked(currentDeskPushBinding).mockResolvedValue('first');
      const api = fakeApi();
      renderPanel(api, { has_push: true });

      expect(await screen.findByText('Notifications are on for this device.')).toBeTruthy();
      expect(currentDeskPushBinding).toHaveBeenCalledWith(existing.endpoint, 'user-a');
      expect(api.push.active).toHaveBeenCalledWith('sub-1', expect.any(AbortSignal));
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('requires explicit adoption when this endpoint was bound to a different account', async () => {
      const existing = { endpoint: 'https://push.example/1' } as PushSubscription;
      const { requestPermission } = fakePushBrowser(existing);
      writeStoredSubscription({ endpoint: existing.endpoint, id: 'other' });
      vi.mocked(currentDeskPushBinding).mockImplementation(async (_, owner) => owner ? null : 'previous');
      const api = fakeApi();
      renderPanel(api, { has_push: true });

      const adopt = await screen.findByRole('button', { name: 'Turn on notifications' });
      expect(screen.getByText(i18n.t('desk:push.unverified'))).toBeTruthy();
      expect(screen.queryByText('Notifications are on for this device.')).toBeNull();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
      expect(api.push.active).not.toHaveBeenCalled();
      fireEvent.click(adopt);
      expect(await screen.findByText('Notifications are on for this device.')).toBeTruthy();
      expect(commitDeskPushBinding).toHaveBeenCalledWith('first', existing.endpoint, subscriptionBinding, 'user-a');
      expect(beginDeskPushBinding).toHaveBeenCalledBefore(api.push.subscribe);
      expect(deskPushRevision).toHaveBeenCalledBefore(requestPermission);
      expect(api.push.subscribe).toHaveBeenCalledBefore(vi.mocked(commitDeskPushBinding));
    });

    it('retires a pending opt-in when another tab changes account during permission', async () => {
      const { requestPermission, pushManager } = fakePushBrowser();
      let allow!: (permission: string) => void;
      requestPermission.mockReturnValueOnce(new Promise(resolve => { allow = resolve; }));
      const api = fakeApi();
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));
      await waitFor(() => expect(beginDeskPushBinding).toHaveBeenCalledWith(null, 'user-a'));
      vi.mocked(isCurrentDeskPushRevision).mockResolvedValue(false);
      vi.mocked(retireDeskPushBinding).mockResolvedValue(false);
      await act(async () => allow('granted'));
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('leaves another enrollment intact if it won the race with the permission dialog', async () => {
      const { pushManager } = fakePushBrowser();
      vi.mocked(deskPushRevision).mockResolvedValue('earlier');
      vi.mocked(beginDeskPushBinding).mockRejectedValue(new Error('Enrollment changed'));
      const api = fakeApi();
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(beginDeskPushBinding).toHaveBeenCalledWith('earlier', 'user-a');
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
      expect(retireDeskPushBinding).not.toHaveBeenCalled();
    });

    it('can remove an old browser binding without sending another account’s server ID', async () => {
      const existing = { endpoint: 'https://push.example/1', unsubscribe: vi.fn(async () => true) } as unknown as PushSubscription;
      fakePushBrowser(existing);
      writeStoredSubscription({ endpoint: existing.endpoint, id: 'other' });
      vi.mocked(currentDeskPushBinding).mockImplementation(async (_, owner) => owner ? null : 'previous');
      const api = fakeApi();
      renderPanel(api, { has_push: true });
      fireEvent.click(await screen.findByRole('button', { name: 'Turn off notifications' }));

      expect(await screen.findByText('Notifications are off for this device.')).toBeTruthy();
      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(retireDeskPushBinding).toHaveBeenCalledWith('previous');
      expect(existing.unsubscribe).toHaveBeenCalledOnce();
    });

    it('refreshes a mounted settings page when profile restoration retires its old binding', async () => {
      const existing = { endpoint: 'https://push.example/1', unsubscribe: vi.fn(async () => true) } as unknown as PushSubscription;
      fakePushBrowser(existing);
      writeStoredSubscription({ endpoint: existing.endpoint, id: 'sub-1' });
      vi.mocked(currentDeskPushBinding).mockResolvedValue('previous');
      const api = fakeApi();
      renderPanel(api, { has_push: true });
      expect(await screen.findByText('Notifications are on for this device.')).toBeTruthy();

      vi.mocked(currentDeskPushBinding).mockResolvedValue(null);
      writeStoredSubscription(null);
      vi.mocked(isCurrentDeskPushRevision).mockImplementation(async (revision) => revision === null);
      act(() => { window.dispatchEvent(new Event(DESK_PUSH_OWNER_CHANGED)); });

      expect(await screen.findByText(i18n.t('desk:push.unverified'))).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Turn off notifications' }));
      expect(await screen.findByText('Notifications are off for this device.')).toBeTruthy();
      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(existing.unsubscribe).toHaveBeenCalledOnce();
    });

    it('offers browser-only removal when both the server ID and local binding are missing', async () => {
      const existing = { endpoint: 'https://push.example/1', unsubscribe: vi.fn(async () => true) } as unknown as PushSubscription;
      fakePushBrowser(existing);
      const api = fakeApi();
      renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn off notifications' }));
      expect(await screen.findByText('Notifications are off for this device.')).toBeTruthy();
      expect(existing.unsubscribe).toHaveBeenCalledOnce();
      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(retireDeskPushBinding).not.toHaveBeenCalled();
    });

    it('does not report a successful opt-in when an older server supplies no proof', async () => {
      const { subscription } = fakePushBrowser();
      const api = fakeApi();
      api.push.subscribe.mockResolvedValueOnce({
        id: 'sub-1', endpoint: subscription.endpoint, created_at: '', subscription_binding: undefined,
      });
      vi.mocked(commitDeskPushBinding).mockResolvedValueOnce(false);
      const refresh = renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(commitDeskPushBinding).toHaveBeenCalledWith('first', subscription.endpoint, undefined, 'user-a');
      expect(retireDeskPushBinding).toHaveBeenCalledWith('first');
      expect(subscription.unsubscribe).toHaveBeenCalledOnce();
      expect(readStoredSubscription()).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('does not roll back a newer enrollment while it has no local server ID yet', async () => {
      const { subscription } = fakePushBrowser();
      vi.mocked(commitDeskPushBinding).mockResolvedValueOnce(false);
      vi.mocked(retireDeskPushBinding).mockResolvedValueOnce(false);
      vi.mocked(isCurrentDeskPushRevision).mockImplementation(async (revision) => revision !== undefined);
      const api = fakeApi();
      const refresh = renderPanel(api);
      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('does not retire a newer opt-in reusing the same endpoint and server ID', async () => {
      const existing = { endpoint: 'https://push.example/1', unsubscribe: vi.fn() } as unknown as PushSubscription;
      fakePushBrowser(existing);
      const stored = { endpoint: existing.endpoint, id: 'sub-1' };
      writeStoredSubscription(stored);
      vi.mocked(currentDeskPushBinding).mockResolvedValue('first');
      const api = fakeApi();
      api.push.unsubscribe.mockImplementationOnce(async () => {
        vi.mocked(isCurrentDeskPushRevision).mockResolvedValue(false);
      });
      const refresh = renderPanel(api, { has_push: true });
      const off = await screen.findByRole('button', { name: 'Turn off notifications' });
      await act(async () => { fireEvent.click(off); });

      expect(api.push.unsubscribe).toHaveBeenCalledWith(stored.id);
      expect(existing.unsubscribe).not.toHaveBeenCalled();
      expect(retireDeskPushBinding).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toEqual(stored);
      expect(refresh).not.toHaveBeenCalled();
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
      await act(async () => {
        setAccessToken(tokenFor('user-b'));
        installing.moveTo('activated');
      });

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

    it('keeps the browser permission prompt out of an unconfigured workspace', async () => {
      const { requestPermission } = fakePushBrowser();
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: null });
      expect(await screen.findByText(i18n.t('desk:push.unavailable'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      expect(screen.queryByText(i18n.t('desk:push.phoneHelp'))).toBeNull();
      expect(api.push.vapidKey).not.toHaveBeenCalled();
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it.each([
      ['a pause', { proactive_enabled: false, paused: true }],
      ['disabled alerts', { proactive_enabled: false }],
      ['unconfigured delivery', { vapid_public_key: null }],
      ['a browser block', {}],
    ] as const)('keeps removal available during %s without prompting for permission', async (reason, flags) => {
      const current = { endpoint: 'https://push.example/1', unsubscribe: vi.fn(async () => true) };
      const { requestPermission } = fakePushBrowser(current as unknown as PushSubscription);
      if (reason === 'a browser block') setBrowser(window, 'Notification', { permission: 'denied', requestPermission });
      writeStoredSubscription({ endpoint: current.endpoint, id: 'sub-1' });
      vi.mocked(currentDeskPushBinding).mockResolvedValue('active');
      const api = fakeApi();
      const refresh = renderPanel(api, { has_push: true, ...flags });
      const remove = await screen.findByRole('button', { name: 'Turn off notifications' });
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
      expect(screen.queryByText(i18n.t('desk:push.onHere'))).toBeNull();
      fireEvent.click(remove);
      await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
      expect(requestPermission).not.toHaveBeenCalled();
      expect(api.push.unsubscribe).toHaveBeenCalledWith('sub-1');
      expect(retireDeskPushBinding).toHaveBeenCalledWith('active');
      expect(current.unsubscribe).toHaveBeenCalledOnce();
      expect(readStoredSubscription()).toBeNull();
    });

    it.each([
      ['BUYER', 'manual', 'watchPush'],
      ['BUYER', 'off', 'push'],
      ['SUPPLIER', 'manual', 'push'],
    ])('explains the available notifications for %s in %s mode', async (role, watch_mode, key) => {
      const { requestPermission } = fakePushBrowser();
      renderPanel(fakeApi(), { role, watch_mode, vapid_public_key: 'BCapabilityKey' });
      expect(await screen.findByText(i18n.t(`desk:settingsChat.${key}`))).toBeTruthy();
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('subscribes nothing when the user does not allow notifications', async () => {
      const { pushManager, requestPermission } = fakePushBrowser();
      requestPermission.mockResolvedValue('denied');
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });

      fireEvent.click(await screen.findByRole('button', { name: 'Turn on notifications' }));

      expect(await screen.findByText(i18n.t('desk:push.errors.denied'))).toBeTruthy();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('stops an opt-in if the permission prompt outlives the original workspace', async () => {
      const { requestPermission, pushManager } = fakePushBrowser();
      setDeskLiveOwner('workspace-1');
      requestPermission.mockImplementationOnce(async () => {
        setDeskLiveOwner('workspace-2');
        return 'granted';
      });
      const api = fakeApi();
      renderPanel(api, { vapid_public_key: 'BCapabilityKey' });
      const enable = await screen.findByRole('button', { name: 'Turn on notifications' });

      await act(async () => { fireEvent.click(enable); });

      expect(requestPermission).toHaveBeenCalledOnce();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      expect(api.push.subscribe).not.toHaveBeenCalled();
    });

    it('leaves a later registration of the same browser endpoint alone during rollback', async () => {
      const { subscription } = fakePushBrowser();
      const api = fakeApi();
      const next = { endpoint: subscription.endpoint, id: 'next' };
      api.push.subscribe.mockImplementationOnce(async () => {
        setAccessToken(tokenFor('user-b'));
        writeStoredSubscription(next);
        return { id: 'original', endpoint: subscription.endpoint, created_at: '', subscription_binding: subscriptionBinding };
      });
      const refresh = renderPanel(api, { vapid_public_key: 'BCapabilityKey' });
      const enable = await screen.findByRole('button', { name: 'Turn on notifications' });

      await act(async () => { fireEvent.click(enable); });

      expect(api.push.subscribe).toHaveBeenCalledOnce();
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toEqual(next);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('never turns off another user’s subscription after a delayed browser lookup', async () => {
      const first = { endpoint: 'https://push.example/first' } as PushSubscription;
      const { pushManager, subscription } = fakePushBrowser(first);
      writeStoredSubscription({ endpoint: first.endpoint, id: 'first' });
      const api = fakeApi();
      const refresh = renderPanel(api);
      const off = await screen.findByRole('button', { name: 'Turn off notifications' });
      const next = { endpoint: subscription.endpoint, id: 'second' };
      pushManager.getSubscription.mockImplementationOnce(async () => {
        setAccessToken(tokenFor('user-b'));
        writeStoredSubscription(next);
        return subscription;
      });

      await act(async () => { fireEvent.click(off); });

      expect(api.push.unsubscribe).not.toHaveBeenCalled();
      expect(subscription.unsubscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toEqual(next);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('stops an opt-out if the workspace changes during server removal', async () => {
      const existing = { endpoint: 'https://push.example/1', unsubscribe: vi.fn() } as unknown as PushSubscription;
      fakePushBrowser(existing);
      const saved = { endpoint: existing.endpoint, id: 'sub-1' };
      writeStoredSubscription(saved);
      const api = fakeApi();
      setDeskLiveOwner('workspace-1');
      api.push.unsubscribe.mockImplementationOnce(async () => { setDeskLiveOwner('workspace-2'); });
      const refresh = renderPanel(api);
      const off = await screen.findByRole('button', { name: 'Turn off notifications' });

      await act(async () => { fireEvent.click(off); });

      expect(api.push.unsubscribe).toHaveBeenCalledWith('sub-1');
      expect(existing.unsubscribe).not.toHaveBeenCalled();
      expect(readStoredSubscription()).toEqual(saved);
      expect(refresh).not.toHaveBeenCalled();
    });

    it('keeps a replacement ID saved by another tab while browser removal finishes', async () => {
      const next = { endpoint: 'https://push.example/next', id: 'sub-next' };
      const current = {
        endpoint: 'https://push.example/1',
        unsubscribe: vi.fn(async () => { writeStoredSubscription(next); return true; }),
      } as unknown as PushSubscription;
      fakePushBrowser(current);
      writeStoredSubscription({ endpoint: current.endpoint, id: 'sub-1' });
      const api = fakeApi();
      const refresh = renderPanel(api);
      const off = await screen.findByRole('button', { name: 'Turn off notifications' });

      await act(async () => { fireEvent.click(off); });

      expect(api.push.unsubscribe).toHaveBeenCalledWith('sub-1');
      expect(current.unsubscribe).toHaveBeenCalledOnce();
      expect(readStoredSubscription()).toEqual(next);
      expect(refresh).not.toHaveBeenCalled();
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
      expect(within(section).getByText(i18n.t('desk:push.iosRequired')))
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
      expect(within(section).getByText(i18n.t('desk:push.unsupported'))).toBeTruthy();
      expect(within(section).getByTestId('push-android-guidance').textContent).toContain('Install app');
      expect(within(section).getByTestId('push-ios-guidance').className).not.toContain('border-amber-300');
    });

    it('says when the site has notifications blocked', async () => {
      fakePushBrowser();
      setBrowser(window, 'Notification', { permission: 'denied', requestPermission: vi.fn() });
      renderPanel(fakeApi());

      expect(await screen.findByText(i18n.t('desk:push.blocked'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Turn on notifications' })).toBeNull();
    });
  });

  describe('passkeys', () => {
    beforeEach(() => {
      // The passkey prompts are module mocks, so their calls would otherwise carry over between tests.
      vi.mocked(createPasskey).mockClear();
      vi.mocked(getPasskeyAssertion).mockClear();
    });

    it.each(['add', 'remove'])('stops a passkey %s if sign-in changes during verification', async (action) => {
      vi.mocked(getPasskeyAssertion).mockImplementationOnce(async () => {
        clearAccessToken();
        return { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
      });
      const api = fakeApi();
      const onCapabilitiesChanged = renderPanel(api, { has_passkey: true });
      const add = await screen.findByRole('button', { name: 'Add another passkey' });
      if (action === 'remove') {
        fireEvent.click(await screen.findByRole('button', { name: 'Remove Work laptop' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Remove passkey' }));
      } else {
        fireEvent.click(add);
      }
      await waitFor(() => expect(getPasskeyAssertion).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(add).toHaveProperty('disabled', false));
      expect(api.webauthn.registerStart).not.toHaveBeenCalled();
      expect(api.webauthn.revokeCredential).not.toHaveBeenCalled();
      expect(onCapabilitiesChanged).not.toHaveBeenCalled();
    });

    it('never submits a new passkey if the session changed during creation', async () => {
      vi.mocked(createPasskey).mockImplementationOnce(async () => {
        clearAccessToken();
        return { credential_id: 'id', client_data_json: 'c', attestation_object: 'a', transports: [] };
      });
      const api = fakeApi();
      renderPanel(api);
      const button = await screen.findByRole('button', { name: 'Add a passkey' });
      fireEvent.click(button);
      await waitFor(() => expect(createPasskey).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(button).toHaveProperty('disabled', false));
      expect(api.webauthn.registerFinish).not.toHaveBeenCalled();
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

      fireEvent.click(await screen.findByText('Name this passkey'));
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

      fireEvent.click(await screen.findByText('Name this passkey'));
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
