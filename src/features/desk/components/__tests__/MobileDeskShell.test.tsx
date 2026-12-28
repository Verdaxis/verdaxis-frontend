import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CookieConsentControls } from '../../../../components/CookieConsent';
import i18n, { loadNamespace } from '../../../../i18n';
import { COOKIE_PREFERENCES_STORAGE_KEY } from '../../../../services/cookiePreferences';
import * as auth from '../../../../services/authToken';
import * as pushBinding from '../../../../services/deskPushBinding';
import * as support from '../../../../services/marketSupportContextStore';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { deskApi } from '../../api/deskApi';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { deskLiveStore } from '../../liveUpdates';
import { MobileDeskShell } from '../MobileDeskShell';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(COOKIE_PREFERENCES_STORAGE_KEY);
});

async function renderDesk(
  language: string, account?: { id: string; active: boolean }, launch?: 'offline' | 'disabled', entry = '/m/desk',
  hasPush = false,
) {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const access = vi.spyOn(deskApi, 'capabilities').mockResolvedValue(capabilities({
    voice_enabled: true, enabled: launch !== 'disabled', has_push: hasPush,
  }));
  if (launch === 'offline') access.mockRejectedValueOnce(new TypeError('offline'));
  vi.spyOn(deskApi.threads, 'list').mockResolvedValue([]);
  vi.spyOn(deskApi.threads, 'events').mockResolvedValue([]);
  vi.spyOn(deskApi.proposals, 'list').mockResolvedValue([]);
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/m/*" element={<DeskReloadOwner.Provider value={account}>
            <MobileDeskShell />
          </DeskReloadOwner.Provider>} />
        </Routes>
        <CookieConsentControls />
      </MemoryRouter>,
    );
  });
}

it('updates the enrolled owner’s notification language without a subscription write', async () => {
  const update = vi.spyOn(pushBinding, 'updateDeskPushLanguage').mockResolvedValue(undefined);
  const subscribe = vi.spyOn(deskApi.push, 'subscribe');
  await renderDesk('en', { id: 'current', active: true }, undefined, '/m/desk', true);
  expect(update).toHaveBeenCalledWith('current', 'en');
  await act(async () => { await i18n.changeLanguage('zh-CN'); });
  expect(update).toHaveBeenLastCalledWith('current', 'zh');
  expect(subscribe).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('keeps the original %s notification target after a manual retry', async language => {
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  const send = vi.spyOn(deskApi.threads, 'sendTurn');
  try {
    deskLiveStore.addFeedEvents([deskEvent({
      id: 'reminder', kind: 'proactive_card', mode: 'proactive', content: { text: 'Check the booking cutoff.' },
    })]);
    await renderDesk(language, undefined, 'offline', '/m/desk?event=reminder');
    expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('desk:shell.loadError'));
    expect(screen.queryByText(i18n.t('desk:shell.unavailableTitle'))).toBeNull();
    expect(deskApi.threads.list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:actions.retry') }));
    await screen.findByRole('textbox');
    await waitFor(() => expect(document.querySelector('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe('reminder'));
    expect(deskApi.capabilities).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  } finally {
    act(() => deskLiveStore.clear());
  }
});

it('recovers one failed launch on return without reloading an open draft', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await renderDesk('en', undefined, 'offline');
  await screen.findByRole('alert');
  act(() => window.dispatchEvent(new Event('online')));
  expect(deskApi.capabilities).toHaveBeenCalledOnce();
  visibility.mockReturnValue('visible');
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
  });
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Retain this quote.' } });
  act(() => window.dispatchEvent(new Event('online')));
  expect(deskApi.capabilities).toHaveBeenCalledTimes(2);
  expect(screen.getByDisplayValue('Retain this quote.')).toBe(input);
});

it('keeps confirmed lack of access separate from an offline launch', async () => {
  await renderDesk('en', undefined, 'disabled');
  await screen.findByText(i18n.t('desk:shell.unavailableTitle'));
  expect(screen.queryByRole('button', { name: i18n.t('desk:actions.retry') })).toBeNull();
  act(() => window.dispatchEvent(new Event('online')));
  expect(deskApi.capabilities).toHaveBeenCalledOnce();
  expect(deskApi.threads.list).not.toHaveBeenCalled();
});

it.each(['account', 'identity', 'assisted workspace'])('does not retry a former sign-in after a change of %s', async reason => {
  const account = { id: 'buyer', active: true };
  await renderDesk('en', account, 'offline');
  await screen.findByRole('alert');
  if (reason === 'account') account.active = false;
  else if (reason === 'identity') {
    const next = auth.getAuthGeneration() + 1;
    vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(next);
  } else vi.spyOn(support, 'getMarketSupportContextId').mockReturnValue('assisted');
  act(() => window.dispatchEvent(new Event('online')));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:actions.retry') }));
  expect(deskApi.capabilities).toHaveBeenCalledOnce();
  expect(deskApi.threads.list).not.toHaveBeenCalled();
});

it('only opens alerts from the active Desk worker, preserving the quote and targeting each visit', async () => {
  const account = { id: 'signed-in', active: true };
  const source = { scriptURL: new URL('/sw-desk.js', location.origin).href };
  const workers = Object.assign(new EventTarget(), { controller: source });
  const previous = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: workers });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  const send = vi.spyOn(deskApi.threads, 'sendTurn');
  const click = (eventId: unknown, overrides = {}) => {
    const postMessage = vi.fn();
    act(() => {
      workers.dispatchEvent(Object.assign(new Event('message'), {
        data: { type: 'verdaxis:desk-open', eventId }, source, origin: location.origin, ports: [{ postMessage }],
        ...overrides,
      }));
    });
    return postMessage;
  };
  try {
    deskLiveStore.addFeedEvents(['one', 'two'].map((id, i) => deskEvent({
      id, seq: i + 1, kind: 'proactive_card', mode: 'proactive', content: { text: id },
    })));
    await renderDesk('en', account);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const [quote, instruction] = screen.getAllByRole('textbox');
    fireEvent.change(quote, { target: { value: 'Private quote' } });
    fireEvent.change(instruction, { target: { value: 'Compare with January' } });
    const linked = () => document.querySelector('[data-linked=true]')?.getAttribute('data-desk-event-id');
    expect(click('one', { source: { ...source } })).not.toHaveBeenCalled();
    expect(click('one', { origin: 'https://other.example' })).not.toHaveBeenCalled();
    expect(click('one', { ports: [] })).not.toHaveBeenCalled();
    expect(click({ url: '/login' })).not.toHaveBeenCalled();
    source.scriptURL = new URL('/different.js', location.origin).href;
    expect(click('one')).not.toHaveBeenCalled();
    expect(linked()).toBeUndefined();
    source.scriptURL = new URL('/sw-desk.js', location.origin).href;
    expect(click('one')).toHaveBeenCalledWith('opened');
    await waitFor(() => expect(linked()).toBe('one'));
    scroll.mockClear();
    click('one');
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: 'center' }));
    visit('orders');
    const editing = document.createElement('form');
    screen.getByRole('main').appendChild(editing);
    expect(click('two')).toHaveBeenCalledWith('declined');
    expect(editing.isConnected).toBe(true);
    editing.remove();
    click('two');
    await waitFor(() => expect(linked()).toBe('two'));
    expect(screen.getByDisplayValue('Private quote')).toBeTruthy();
    expect(screen.getByDisplayValue('Compare with January')).toBeTruthy();
    account.active = false;
    expect(click('one')).toHaveBeenCalledWith('declined');
    expect(linked()).toBe('two');
    expect(send).not.toHaveBeenCalled();
  } finally {
    if (previous) Object.defineProperty(navigator, 'serviceWorker', previous);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    act(() => deskLiveStore.clear());
  }
});

it.each(['en', 'zh'])('keeps %s cookie preferences in the header clear of Desk navigation', async (language) => {
  await renderDesk(language);
  const menu = await screen.findByRole('button', { name: i18n.t('desk:shell.tabsLabel') });
  const choose = () => fireEvent.click(screen.getByRole('button', { name: i18n.t('cookiePreferences.reject') }));
  choose();

  fireEvent.click(menu);
  const settings = screen.getByRole('button', { name: i18n.t('cookiePreferences.settings') });
  expect(screen.getByRole('banner').contains(settings)).toBe(true);
  fireEvent.click(settings);
  const privacy = screen.getByRole('link', { name: i18n.t('cookiePreferences.privacyLink') });
  expect(privacy.getAttribute('href')).toBe(`/${language}/privacy`);
  choose();
  expect(document.activeElement).toBe(menu);
});

it.each(['en', 'zh'])('keeps the full %s forward toggle name beside the voice controls', async (language) => {
  await renderDesk(language);
  const name = i18n.t('desk:composer.modeForwarded');
  const toggle = await screen.findByRole('button', { name, pressed: false });
  fireEvent.click(toggle);
  expect(screen.getByRole('button', { name, pressed: true })).toBe(toggle);
  expect(toggle.textContent).toBe(i18n.t('desk:composer.modeForwardedShort'));
  expect(screen.getByLabelText(i18n.t('desk:composer.forwardedLabel'))).toBeTruthy();
  expect(screen.getByRole('button', { name: i18n.t('desk:voice.startCall') })).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.getByRole('button', { name, pressed: false })).toBe(toggle);
  expect(screen.queryByLabelText(i18n.t('desk:composer.forwardedLabel'))).toBeNull();
});

const visit = (tab: 'orders' | 'desk' | 'profile') => {
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
  fireEvent.click(screen.getByRole('link', { name: i18n.t(`desk:tabs.${tab}`) }));
};

it('keeps a forwarded quote and its instruction together while checking orders', async () => {
  await renderDesk('en');
  fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
  const [quote, instruction] = screen.getAllByRole('textbox');
  fireEvent.change(quote, { target: { value: '500 MT B30 in Rotterdam' } });
  fireEvent.change(instruction, { target: { value: 'Compare to my last bid' } });
  visit('orders');
  visit('desk');

  expect(await screen.findByDisplayValue('500 MT B30 in Rotterdam')).toBeTruthy();
  expect(screen.getByDisplayValue('Compare to my last bid')).toBeTruthy();
  expect(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: true })).toBeTruthy();
});

it.each(['same', 'different'])('restores a failed draft only for its author (%s sign-in)', async (identity) => {
  let reject!: (error: Error) => void;
  const send = vi.spyOn(deskApi.threads, 'sendTurn').mockImplementation(() => (
    new Promise((_resolve, fail) => { reject = fail; })
  ));
  vi.spyOn(deskApi.threads, 'create').mockResolvedValue({
    id: 'test', title: 'Desk', status: 'open', created_at: '', updated_at: '',
  });
  await renderDesk('en');
  const text = 'Check the B30 market in Singapore';
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.send') }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  vi.mocked(deskApi.threads.list).mockResolvedValue([
    { id: 'test', title: 'Desk', status: 'open', created_at: '', updated_at: '' },
  ]);
  visit('orders');
  if (identity === 'different') {
    const next = auth.getAuthGeneration() + 1;
    vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(next);
  }
  await act(async () => reject(new TypeError('offline')));
  visit('desk');

  expect(await screen.findByRole('textbox')).toHaveProperty('value', identity === 'same' ? text : '');
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['identity change', 'assisted workspace'])('keeps a draft private after an %s', async (reason) => {
  await renderDesk('en');
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Previous user quote' } });
  visit('orders');
  if (reason === 'identity change') {
    act(() => { window.dispatchEvent(new Event(auth.AUTH_IDENTITY_CHANGED_EVENT)); });
  } else {
    vi.spyOn(support, 'getMarketSupportContextId').mockReturnValue('support');
  }
  visit('desk');
  expect(await screen.findByRole('textbox')).toHaveProperty('value', '');
});

it('keeps navigation out of the conversation until requested and returns to the same draft', async () => {
  await renderDesk('en');
  const field = await screen.findByRole('textbox');
  fireEvent.change(field, { target: { value: 'Any freight costs?' } });
  const menu = screen.getByRole('button', { name: 'Vela sections', expanded: false });
  expect(screen.queryByRole('navigation')).toBeNull();
  fireEvent.click(menu);
  const orders = screen.getByRole('link', { name: 'Orders & Mandates' });
  orders.focus();
  fireEvent.keyDown(orders, { key: 'Escape' });
  expect(document.activeElement).toBe(menu);
  expect(screen.queryByRole('navigation')).toBeNull();
  fireEvent.click(menu);
  fireEvent.pointerDown(field);
  expect(screen.queryByRole('navigation')).toBeNull();
  visit('orders');
  expect(screen.queryByRole('navigation')).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Back to Vela' }));
  expect(await screen.findByDisplayValue('Any freight costs?')).toBeTruthy();
});

it.each(['en', 'zh'])('brings a %s prompt back once and protects an existing draft', async (lang) => {
  const send = vi.spyOn(deskApi.threads, 'sendTurn');
  const create = vi.spyOn(deskApi.threads, 'create');
  vi.spyOn(deskApi.profile, 'get').mockRejectedValue(new Error('offline'));
  vi.spyOn(deskApi.memory, 'list').mockResolvedValue([]);
  vi.spyOn(deskApi.webauthn, 'credentials').mockResolvedValue([]);
  await renderDesk(lang);
  await screen.findByRole('textbox');
  visit('profile');
  fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:settingsChat.remember') }));
  const input = await screen.findByRole('textbox');
  expect(input).toHaveProperty('value', i18n.t('desk:settingsChat.rememberPrompt'));
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: 'Keep my current words' } });
  visit('orders');
  fireEvent.click(await screen.findByTestId('start-order-chat'));
  const original = await screen.findByDisplayValue('Keep my current words');
  expect(screen.getByText(i18n.t('desk:session.keptDraft'))).toBeTruthy();
  fireEvent.change(original, { target: { value: '' } });
  expect(screen.queryByText(i18n.t('desk:session.keptDraft'))).toBeNull();
  visit('orders');
  visit('desk');
  expect(await screen.findByRole('textbox')).toHaveProperty('value', '');
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
