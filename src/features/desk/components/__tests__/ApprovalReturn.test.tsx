import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { capabilities, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { DeskReloadOwner, rememberPendingTurn, rememberApproval, forgetApproval, forgetPendingTurn } from '../../hooks/pendingTurn';
import { deskLiveStore } from '../../liveUpdates';
import { DeskSession } from '../DeskSession';
import { DeskDraftScope } from '../DeskDraftScope';
import { OrdersMandatesPanel } from '../OrdersMandatesPanel';
import { createExecutionActions } from '../DeskActionsContext';

const A = { id: '11111111-1111-4111-8111-111111111111', title: 'Prior', status: 'open', recent_history: true };
const B = { ...A, id: '22222222-2222-4222-8222-222222222222', title: 'Latest' };
const eventId = '33333333-3333-4333-8333-333333333333';
const proposalId = '44444444-4444-4444-8444-444444444444';
const turn = '55555555-5555-4555-8555-555555555555';
const owner = JSON.stringify(['one', 'org', 'BUYER', null]);
const trader = JSON.stringify([A.id, B.id, 'BUYER', null]);
const otherId = '66666666-6666-4666-8666-666666666666';
const entry = { idx: 2, key: 'chat', usr: { tab: 'desk' } };
const original = history.state;
const button = (name: string) => screen.getByRole('button', { name });
const draft = orderProposal({ proposal_id: proposalId });
const receipt = { status: 'confirmed' as const, order_id: 'one-bid' };
const confirmed = { ...proposalRow(proposalId), ...receipt, thread_id: A.id, event_id: eventId, total_value_usd: draft.total_value_usd };

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
beforeEach(() => history.replaceState(entry, ''));
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(original, '');
  sessionStorage.removeItem('verdaxisPendingApprovals');
  deskLiveStore.clear();
});

// Submit from a selected older chat, then lose the whole document before a response.
async function approve({ ownerId = owner, fromOrders = false, feed = false, second = '' as '' | 'held' | 'settled' } = {}) {
  let finish!: () => void;
  let lose!: (error?: Error) => void;
  const held = new Promise((resolve, reject) => {
    finish = () => resolve({ proposal: confirmed });
    lose = (error = new TypeError('Lost reply')) => reject(error);
  });
  const request = vi.fn().mockImplementation((url: string) => {
    if (url === '/desk/proposals') return { proposals: [
      { ...proposalRow(proposalId), thread_id: A.id, event_id: eventId, total_value_usd: draft.total_value_usd, executable_market: true },
      { ...proposalRow(otherId), thread_id: A.id, event_id: turn, total_value_usd: draft.total_value_usd, executable_market: true },
    ] };
    if (url === '/desk/threads') return { threads: [B, A] };
    if (url.includes(B.id)) return { thread: B, events: [deskEvent({ thread_id: B.id, kind: 'user_text',
      client_turn_id: turn, turn_state: 'completed', content: { text: 'Newest question' } })], has_more: false, has_earlier: false };
    if (url.includes(A.id)) {
      const events = [deskEvent({ id: eventId, thread_id: A.id, artifacts: [draft] })];
      if (second) events.push(deskEvent({ id: turn, thread_id: A.id, seq: 2,
        artifacts: [{ ...draft, artifact_id: otherId, proposal_id: otherId }] }));
      return { thread: A, events, has_more: false, has_earlier: false };
    }
    if (url === '/desk/proposals/' + otherId + '/confirm' && second === 'settled') {
      return { proposal: { ...confirmed, id: otherId, event_id: turn, order_id: 'other-bid' } };
    }
    if (url.endsWith('/confirm')) return held;
    if (url === '/desk/proposals/' + proposalId) return { proposal: confirmed };
    throw new Error('unexpected request');
  });
  const orders = () => render(
    <DeskReloadOwner.Provider value={{ id: ownerId, active: true }}>
      <OrdersMandatesPanel api={createDeskApi(request)} capabilities={capabilities()} />
    </DeskReloadOwner.Provider>,
  );
  const open = (id = ownerId, linked = false) => render(
    <DeskReloadOwner.Provider value={{ id, active: true }}>
      <DeskSession api={createDeskApi(request)} capabilities={capabilities()}
        visit={linked ? { id: 'direct', key: 'direct' } : undefined} />
    </DeskReloadOwner.Provider>,
  );
  if (feed) deskLiveStore.addFeedEvents([lastLook]);
  const first = fromOrders ? orders() : open();
  if (!fromOrders && !feed) {
    await screen.findByText('Newest question');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: A.id } });
  }
  fireEvent.click((await screen.findAllByRole('button', { name: 'Review and confirm' }))[0]);
  expect(history.state).toEqual(entry);
  fireEvent.click(button('Place live order'));
  await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toContain('/confirm'));
  const reload = (view = first) => {
    view.unmount();
    deskLiveStore.clear();
    vi.stubGlobal('performance', Object.create(performance, {
      timeOrigin: { value: Date.now() + 10 },
      getEntriesByType: { value: () => [{ type: 'reload' }] },
    }));
  };
  return {
    request, reload, open, orders,
    lose: (error?: Error) => act(async () => { lose(error); }),
    finish: () => act(async () => { finish(); }),
    orderPaths: () => request.mock.calls.map(([url]) => url).filter(path => path.startsWith('/desk/proposals/')),
  };
}

it.each(['Desk', 'Orders'])('locks only the interrupted %s approval on a fresh Orders entry', async source => {
  const { request, reload, orders, orderPaths } = await approve({ ownerId: trader, fromOrders: source === 'Orders' });
  reload();
  history.replaceState({ key: 'orders' }, '');
  const actions = createExecutionActions({ api: createDeskApi(request), account: { id: trader, active: true }, hasPasskey: false });
  orders();
  const discard = await screen.findAllByRole('button', { name: 'Discard' });
  const review = screen.getAllByRole('button', { name: 'Review and confirm' });
  for (const pair of [discard, review]) {
    expect(pair[0]).toHaveProperty('disabled', true);
    expect(pair[1]).toHaveProperty('disabled', false);
  }
  await expect(actions.discardProposal(proposalId)).rejects.toThrow();
  await expect(actions.confirmProposal(proposalId)).rejects.toThrow();
  expect(orderPaths()).toEqual([post]);
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-bid');
  expect(orderPaths()).toEqual([post, detail]);
  expect(sessionStorage.getItem('verdaxisPendingApprovals')).toBeNull();
});

it.each(['held', 'settled'] as const)('keeps the first guard after reloading and approving a second order (%s)', async second => {
  const { reload, open, orderPaths } = await approve({ ownerId: trader, second });
  reload();
  const desk = open();
  const review = await screen.findAllByRole('button', { name: 'Review and confirm' });
  expect(review[0]).toHaveProperty('disabled', true);
  fireEvent.click(review[1]);
  fireEvent.click(button('Place live order'));
  if (second === 'settled') await screen.findByText('Order ID: other-bid');
  reload(desk);
  open();
  const cards = await screen.findAllByTestId('artifact-order-proposal');
  const count = second === 'held' ? 2 : 1;
  expect(cards[count - 1].closest('[data-linked=true]')).toBeTruthy();
  for (const button of screen.getAllByRole('button', { name: 'Discard' }).slice(0, count)) {
    expect(button).toHaveProperty('disabled', true);
  }
  expect(screen.getAllByRole('button', { name: 'Refresh status' })).toHaveLength(count);
  expect(orderPaths()).toEqual([post, '/desk/proposals/' + otherId + '/confirm']);
});

it('keeps a previous guard without reopening a chat the trader left before a second approval', async () => {
  const { reload, open, orders } = await approve({ ownerId: trader });
  forgetPendingTurn(trader);
  rememberApproval(trader, B.id, turn, otherId);
  forgetApproval(trader, otherId);
  reload();
  const chat = open();
  await screen.findByText('Newest question');
  chat.unmount();
  orders();
  expect((await screen.findAllByRole('button', { name: 'Discard' }))[0]).toHaveProperty('disabled', true);
});

const lastLook = deskEvent({ id: eventId, thread_id: A.id, kind: 'proactive_card', mode: 'proactive', artifacts: [draft] });

it.each(['Orders', 'feed'])('keeps a last look locked without opening a private feed as a chat (%s)', async source => {
  const { request, reload, open, orders, orderPaths } = await approve({ ownerId: trader, fromOrders: source === 'Orders', feed: source === 'feed' });
  reload();
  request.mockResolvedValueOnce({ threads: [B] });
  const chat = open();
  await screen.findByText('Newest question');
  expect(request.mock.calls.some(([url]) => url.includes(A.id))).toBe(false);
  act(() => { deskLiveStore.addFeedEvents([lastLook]); });
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(orderPaths()).toEqual([post]);
  chat.unmount();
  orders();
  expect((await screen.findAllByRole('button', { name: 'Discard' }))[0]).toHaveProperty('disabled', true);
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-bid');
  expect(orderPaths()).toEqual([post, detail]);
});

it.each(['pending', 'confirmed', 'unlinked'])('returns to the exact older order after reload (%s)', async status => {
  const { request, reload, open, finish } = await approve();
  const record = { owner, threadId: A.id, eventId, proposalId, created: expect.any(Number) };
  expect(history.state).toEqual({ ...entry, verdaxisPendingApproval: record });
  reload();
  // A completed order can move outside the recent page.
  const card = status === 'confirmed' ? { ...draft, ...receipt }
    : status === 'unlinked' ? { ...draft, order_recovery_required: true } : draft;
  const answer = deskEvent({ id: eventId, thread_id: A.id, artifacts: [card] });
  const tail = deskEvent({ seq: 2, thread_id: A.id, content: { text: 'Later message' } });
  request.mockResolvedValueOnce({ threads: [B, A] });
  if (status === 'confirmed') request.mockResolvedValueOnce({ thread: A, events: [tail], has_more: false, has_earlier: true });
  request.mockResolvedValueOnce({ thread: A, events: [answer, tail], has_more: false, has_earlier: false });
  open();
  const art = await screen.findByTestId('artifact-order-proposal');
  expect(art.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(eventId);
  expect(screen.getByRole('combobox')).toHaveProperty('value', A.id);
  expect(history.state).toEqual(status === 'confirmed' ? entry : { ...entry, verdaxisPendingApproval: record });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(request.mock.calls.filter(([url]) => url.startsWith('/desk/proposals/'))).toHaveLength(1);
  if (status === 'pending') {
    expect(button('Review and confirm')).toHaveProperty('disabled', true);
    expect(button('Discard')).toHaveProperty('disabled', true);
    request.mockResolvedValueOnce({ proposal: confirmed });
    fireEvent.click(button('Refresh status'));
    await screen.findByText('Order ID: one-bid');
    expect(history.state).toEqual(entry);
  } else if (status === 'unlinked') {
    expect(button('Review existing order')).toHaveProperty('disabled', true);
    expect(button('Discard')).toHaveProperty('disabled', true);
  } else expect(screen.getByText('Order ID: one-bid')).toBeTruthy();
  expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  await finish();
});

it.each(['pending message', 'explicit link', 'different trader', 'different role', 'different org', 'expired', 'archived'])(
  'prefers %s over the interrupted approval', async reason => {
    const { request, reload, open, finish } = await approve();
    if (reason === 'pending message') rememberPendingTurn(owner, B.id, turn);
    reload();
    if (reason === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    if (reason === 'archived') request.mockResolvedValueOnce({ threads: [B, { ...A, status: 'archived' }] });
    const id = reason === 'different trader' ? owner.replace('one', 'two') : reason === 'different org'
      ? owner.replace('org', 'other') : reason === 'different role' ? owner.replace('BUYER', 'SUPPLIER') : owner;
    open(id, reason === 'explicit link');
    await screen.findByText('Newest question');
    expect(request.mock.calls.at(-1)?.[0]).toContain(B.id);
    expect(deskLiveStore.getSnapshot().unresolvedOrders.size).toBe(0);
    await finish();
  },
);

it('clears the reference on an ordinary successful confirmation', async () => {
  const { finish } = await approve();
  await finish();
  await screen.findByText('Order ID: one-bid');
  expect(history.state).toEqual(entry);
});

it.each(['recent', 'older'])('keeps the same-chat order locked without taking focus from a saved reply (%s)', async position => {
  const { request, reload, open, finish, orderPaths } = await approve();
  const original = history.state;
  rememberPendingTurn(owner, A.id, turn);
  reload();
  const order = deskEvent({ id: eventId, thread_id: A.id, artifacts: [draft] });
  const question = deskEvent({ id: 'q', seq: 2, thread_id: A.id, kind: 'user_text',
    client_turn_id: turn, turn_state: 'completed', content: { text: 'Compare' } });
  const reply = deskEvent({ id: 'a', seq: 3, thread_id: A.id, content: { reply_to: question.id, text: 'Saved reply' } });
  request.mockResolvedValueOnce({ threads: [B, A] });
  if (position === 'older') request.mockResolvedValueOnce({ thread: A, events: [question, reply], has_more: false, has_earlier: true });
  request.mockResolvedValueOnce({ thread: A, events: [order, question, reply], has_more: false, has_earlier: false });
  open();
  await screen.findByText('Saved reply');
  expect(screen.getByTestId('artifact-order-proposal').closest('[data-linked=true]')).toBeNull();
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(history.state).toEqual(original);
  expect(orderPaths()).toEqual([post]);
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-bid');
  expect(history.state).toEqual(entry);
  expect(orderPaths()).toEqual([post, detail]);
  await finish();
});

it.each(['untouched', 'checked pending'])('keeps the original deadline through two reloads (%s)', async reason => {
  const { request, reload, open, finish } = await approve();
  const original = history.state;
  reload();
  const after = open();
  await screen.findByTestId('artifact-order-proposal');
  if (reason === 'checked pending') {
    const pending = { ...confirmed, status: 'pending', order_id: null };
    request.mockResolvedValueOnce({ proposal: pending });
    fireEvent.click(button('Refresh status'));
    await screen.findByText(/already been placed/i);
    expect(button('Discard')).toHaveProperty('disabled', true);
  }
  expect(history.state).toEqual(original);
  after.unmount();
  deskLiveStore.clear();
  open();
  await screen.findByTestId('artifact-order-proposal');
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(history.state).toEqual(original);
  act(() => { deskLiveStore.applyProposal(confirmed); });
  expect(history.state).toEqual(entry);
  expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  await finish();
});

it.each(['stream', 'check', 'pick'])('retires the unresolved marker on a later %s', async reason => {
  const { request, lose } = await approve();
  const original = history.state;
  request.mockResolvedValueOnce({ proposal: { ...confirmed, status: 'pending', order_id: null } });
  await lose();
  await screen.findByText(/already been placed/i);
  expect(history.state).toEqual(original);
  act(() => { deskLiveStore.applyProposal({ ...confirmed, id: 'different' }); });
  expect(history.state).toEqual(original);
  if (reason === 'check') {
    request.mockResolvedValueOnce({ proposal: confirmed });
    fireEvent.click(button('Refresh status'));
  } else if (reason === 'stream') {
    act(() => { deskLiveStore.applyProposal(confirmed); });
  } else {
    fireEvent.change(screen.getByRole('combobox'), { target: { value: B.id } });
  }
  await screen.findByText(reason === 'pick' ? 'Newest question' : 'Order ID: one-bid');
  expect(history.state).toEqual(entry);
});

it('preserves a parked draft when a marker returns on the same navigation entry', async () => {
  const { request, reload, finish } = await approve();
  const original = history.state;
  reload();
  history.replaceState(entry, '');
  const api = createDeskApi(request);
  const current = { id: owner, active: true };
  const show = (visible: boolean) => (
    <DeskReloadOwner.Provider value={current}>
      <DeskDraftScope>{visible && <DeskSession api={api} capabilities={capabilities()} />}</DeskDraftScope>
    </DeskReloadOwner.Provider>
  );
  const view = render(show(true));
  await screen.findByText('Newest question');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Editing' } });
  view.rerender(show(false));
  history.replaceState(original, '');
  view.rerender(show(true));
  await screen.findByText('Newest question');
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Editing');
  expect(history.state).toEqual(entry);
  await finish();
});

it('returns to the original chat even when its receipt beats the list', async () => {
  const { request, reload, open, finish } = await approve();
  let release!: () => void;
  request.mockReturnValueOnce(new Promise(resolve => { release = () => resolve({ threads: [B, A] }); }));
  reload();
  open();
  act(() => { deskLiveStore.applyProposal(confirmed); });
  await act(async () => { release(); });
  await screen.findByText('Order ID: one-bid');
  expect(screen.getByRole('combobox')).toHaveProperty('value', A.id);
  expect(history.state).toEqual(entry);
  await finish();
});

const detail = '/desk/proposals/' + proposalId;
const post = detail + '/confirm';
const hide = (persisted = false) => act(() => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted })); });
const show = (persisted = true) => act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted })); });

it.each(['terminal', 'late listener', 'abort'])('skips a dying document’s recovery GET (%s)', async reason => {
  const { orderPaths, lose } = await approve();
  const original = history.state;
  vi.useFakeTimers();
  if (reason !== 'late listener') hide();
  await lose(reason === 'abort' ? new DOMException('Leaving', 'AbortError') : undefined);
  if (reason === 'late listener') hide();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(orderPaths()).toEqual([post]);
  expect(history.state).toEqual(original);
});

it.each(['confirmed', 'inconclusive', 'signed out'])('checks an active page after a browser abort (%s)', async outcome => {
  const { request, orderPaths, lose } = await approve();
  const original = history.state;
  if (outcome === 'inconclusive') request.mockRejectedValueOnce(new TypeError('Lost status'));
  vi.useFakeTimers();
  await lose(new DOMException('Interrupted', 'AbortError'));
  if (outcome === 'signed out') vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  if (outcome === 'signed out') {
    expect(orderPaths()).toEqual([post]);
    return;
  }
  expect(orderPaths()).toEqual([post, detail]);
  if (outcome === 'confirmed') {
    expect(screen.getByText('Order ID: one-bid')).toBeTruthy();
    expect(history.state).toEqual(entry);
  } else {
    expect(button('Review and confirm')).toHaveProperty('disabled', true);
    expect(button('Discard')).toHaveProperty('disabled', true);
    expect(button('Refresh status')).toHaveProperty('disabled', false);
    expect(history.state).toEqual(original);
  }
});

it.each(['cached', 'abort after show', 'lost claim', 'background'])('recovers only in a current document (%s)', async reason => {
  const { orderPaths, lose } = await approve();
  if (reason === 'background') vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  else hide(true);
  if (reason === 'abort after show') {
    show();
    await lose(new DOMException('Cancelled by navigation', 'AbortError'));
  } else {
    await lose();
    if (reason !== 'background') {
      show(false);
      expect(orderPaths()).toEqual([post]);
      if (reason === 'lost claim') act(() => { deskLiveStore.clear(); });
      show();
    }
  }
  if (reason === 'lost claim') {
    await act(async () => {});
    expect(orderPaths()).toEqual([post]);
    return;
  }
  await screen.findByText('Order ID: one-bid');
  expect(orderPaths()).toEqual([post, detail]);
  expect(history.state).toEqual(entry);
});

it.each(['thread', 'event', 'absent event'])('rejects an inconsistent initial approval lookup (%s)', async reason => {
  const { request, lose, orderPaths } = await approve();
  const original = history.state;
  const proposal = reason === 'thread' ? { ...confirmed, thread_id: B.id }
    : { ...confirmed, event_id: reason === 'event' ? B.id : null };
  request.mockResolvedValueOnce({ proposal });
  await lose();
  await waitFor(() => expect(orderPaths()).toEqual([post, detail]));
  expect(screen.queryByText('Order ID: one-bid')).toBeNull();
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(history.state).toEqual(original);
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-bid');
  expect(orderPaths()).toEqual([post, detail, detail]);
  expect(history.state).toEqual(entry);
});

it('keeps an unverified legacy order across reloads and checks the exact source before allowing review', async () => {
  const { request, open, reload, orderPaths, finish } = await approve();
  const original = history.state;
  reload();
  const legacy = async () => {
    // A rolling deployment rejects the recent cursor. The fallback page
    // omits has_more and the proposal detail lookup fails.
    request.mockResolvedValueOnce({ threads: [B, A] })
      .mockRejectedValueOnce(new DeskApiError('Unsupported cursor', 422, 'INVALID_DESK_REQUEST'))
      .mockResolvedValueOnce({ thread: A, events: [deskEvent({ id: eventId, thread_id: A.id, artifacts: [draft] })] })
      .mockRejectedValueOnce(new TypeError('Lost status read'));
    const view = open();
    const card = await screen.findByTestId('artifact-order-proposal');
    expect(card.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(eventId);
    expect(card.querySelector('[data-status=unknown]')).toBeTruthy();
    expect(history.state).toEqual(original);
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(screen.getByText(/verify the outcome/i)).toBeTruthy();
    return view;
  };
  const first = await legacy();
  expect(orderPaths()).toEqual([post, detail]);
  request.mockResolvedValueOnce({ proposal: { ...confirmed, event_id: B.id } });
  fireEvent.click(button('Refresh status'));
  await waitFor(() => expect(button('Refresh status')).toHaveProperty('disabled', false));
  expect(screen.queryByText('Order ID: one-bid')).toBeNull();
  const pending = { ...confirmed, status: 'pending', order_id: null, accepts_orders: true, executable_market: true };
  request.mockResolvedValueOnce({ proposal: pending });
  fireEvent.click(button('Refresh status'));
  await screen.findByText(/already been placed/i);
  expect(button('Review and confirm')).toHaveProperty('disabled', false);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(history.state).toEqual(original);
  first.unmount();
  deskLiveStore.clear();
  await legacy();
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-bid');
  expect(history.state).toEqual(entry);
  expect(orderPaths()).toEqual([post, detail, detail, detail, detail, detail]);
  await finish();
});

it.each(['cached', 'stream', 'list', 'in flight'])('ignores another chat’s same-ID receipt (%s)', async when => {
  const { open, reload, finish, lose, orderPaths } = await approve();
  const saved = history.state;
  const other = { ...confirmed, thread_id: B.id, event_id: B.id, order_id: 'other-bid' };
  if (when === 'in flight') {
    act(() => { deskLiveStore.applyProposal(other); });
    expect(screen.queryByText('Order ID: other-bid')).toBeNull();
    await lose();
  } else {
    reload();
    if (when === 'cached') deskLiveStore.applyProposal(other);
    open();
    await screen.findByTestId('artifact-order-proposal');
    if (when === 'stream') act(() => { deskLiveStore.applyProposal(other); });
    if (when === 'list') act(() => { deskLiveStore.applyProposals([other]); });
    expect(history.state).toEqual(saved);
    expect(screen.queryByText('Order ID: other-bid')).toBeNull();
    expect(button('Discard')).toHaveProperty('disabled', true);
    fireEvent.click(button('Refresh status'));
  }
  await screen.findByText('Order ID: one-bid');
  expect(history.state).toEqual(entry);
  expect(orderPaths()).toEqual([post, detail]);
  await finish();
});
