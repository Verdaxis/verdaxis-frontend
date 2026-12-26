import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent, ladderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import type { DeskProposal } from '../../api/deskTypes';
import { DeskReloadOwner, ladderReturn, rememberPendingTurn } from '../../hooks/pendingTurn';
import { deskLadderStatus } from '../../ladderStatus';
import { deskLiveStore } from '../../liveUpdates';
import { createExecutionActions } from '../DeskActionsContext';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskTabContent, useOrderLinks } from '../DeskTabContent';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = JSON.stringify([id(1), id(2), 'SUPPLIER', null]);
const thread = { id: id(3), title: 'Singapore ladder', status: 'open', recent_history: true };
const newer = { ...thread, id: id(4), title: 'Newest' };
const eventId = id(5);
const group = id(6);
const write = `/desk/ladders/${group}/confirm-all`;
const secondWrite = `/desk/ladders/${id(106)}/confirm-all`;
const original = history.state;
const entry = { idx: 2, key: 'desk' };
const marker = { owner, threadId: thread.id, eventId, groupId: group, created: expect.any(Number) };
const placed = (row: DeskProposal) => ({ ...row, status: 'confirmed' as const, order_id: id(100 + row.ladder_row_index!) });
let finish: (() => void) | undefined;

vi.mock('../../../../services/api', () => ({
  api: { catalog: { products: async () => [], deliveryPoints: async () => [] } },
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(async () => {
  cleanup();
  deskLiveStore.clear();
  deskLadderStatus.clear();
  await act(async () => { finish?.(); });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.removeItem('verdaxisPendingApprovals');
  history.replaceState(original, '');
});

async function reload({ older = false, approved = true, nextOwner = owner, age = 0, message = false, badCache = false,
  navigation = '' as '' | 'orders' | 'pick', concurrent = '' as '' | 'held' | 'settled',
  confirmed = 0, historyGroup = group, firstTab = 'desk' as 'desk' | 'orders', links = false,
  listed: changes = {} as Partial<DeskProposal>, rules = false } = {}) {
  history.replaceState(entry, '');
  const card = ladderProposal();
  card.artifact_id = id(7);
  card.ladder_group_id = group;
  card.rows.forEach((row, index) => { row.proposal_id = id(8 + index); });
  const other = { ...card, artifact_id: id(107), ladder_group_id: id(106),
    rows: card.rows.map((row, index) => ({ ...row, proposal_id: id(108 + index) })) };
  const complete = { ...other, rows: other.rows.map((row, index) => ({
    ...row, status: 'confirmed' as const, order_id: id(208 + index),
  })) };
  const rows: DeskProposal[] = card.rows.map((row, index) => ({
    ...proposalRow(row.proposal_id), thread_id: thread.id, event_id: eventId,
    kind: 'order_ladder', ladder_group_id: group, ladder_row_index: index, side: card.side,
    market_product: card.market_product, compliance_profile_label: card.compliance_profile_label,
    availability_window: row.availability_window, limit_price_usd: row.limit_price_usd,
    quantity_mt: row.quantity_mt, total_value_usd: row.value_usd,
  }));
  // A 50-row Orders page can include March but omit the other two proposals.
  const page = [proposalRow(id(60)), ...Array.from({ length: 48 }, (_, i) => ({
    ...proposalRow(id(59 - i)), status: 'expired',
  })), { ...rows[2], ...changes }];
  const held = new Promise(resolve => { finish = () => resolve({}); });
  const writes: string[] = [];
  const reads: string[] = [];
  let checked: DeskProposal[] | undefined;
  let reloaded = false;
  const transport = vi.fn().mockImplementation((path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      writes.push(path);
      if (path === secondWrite && concurrent === 'settled') return {
        ladder_group_id: other.ladder_group_id, rows: complete.rows, artifact: complete, confirmed_count: 3, failed_count: 0,
      };
      if (path.endsWith('/discard')) return { proposal: { ...rows[2], status: 'rejected' } };
      return held;
    }
    if (path === '/desk/threads') return { threads: older ? [newer, thread] : [thread] };
    if (path.includes(newer.id)) return { thread: newer, has_earlier: false, has_more: false,
      events: [deskEvent({ thread_id: newer.id, content: { text: 'Newest message' } })] };
    if (path.includes(thread.id)) {
      const historyCard = reloaded ? { ...card, ladder_group_id: historyGroup,
        rows: card.rows.map((row, i) => i >= confirmed ? row
          : { ...row, status: 'confirmed' as const, order_id: placed(rows[i]).order_id }) } : card;
      const events = [deskEvent({ id: eventId, thread_id: thread.id, artifacts: [historyCard] })];
      if (concurrent) events.push(deskEvent({ id: id(105), seq: 2, thread_id: thread.id,
        artifacts: [reloaded && concurrent === 'settled' ? complete : other] }));
      if (message && reloaded) events.push(deskEvent({ id: id(90), seq: 2, thread_id: thread.id, kind: 'user_text',
        client_turn_id: id(91), turn_state: 'completed', content: { text: 'Any news?' } }));
      return { thread, has_earlier: false, has_more: false, events };
    }
    if (path === '/desk/mandates') return { mandates: [] };
    if (path === '/desk/proposals') return { proposals: page };
    if (path.startsWith('/desk/proposals?')) {
      reads.push(path);
      if (checked && path.includes(`ladder_group_id=${group}`)) return { proposals: checked };
    }
    throw new TypeError('No complete group status available');
  });
  let account = { id: owner, active: true };
  const view = (tab: 'desk' | 'orders', api: ReturnType<typeof createDeskApi>) => (
    <DeskReloadOwner.Provider value={account}>
      <DeskTabContent tab={tab} api={api} capabilities={capabilities({ role: 'SUPPLIER' })} onCapabilitiesChanged={vi.fn()} />
    </DeskReloadOwner.Provider>
  );
  const first = render(view('desk', createDeskApi(transport)));
  if (older) {
    await screen.findByText('Newest message');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: thread.id } });
  }
  fireEvent.click((await screen.findAllByRole('button', { name: 'Review 3 orders' }))[0]);
  expect(history.state).toEqual(entry);
  if (approved) {
    if (navigation || concurrent) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(deskLiveStore.getSnapshot().orderActions.size).toBe(3);
  }
  expect(writes).toEqual(approved ? [write] : []);
  if (navigation || concurrent) {
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Vela' }));
    if (concurrent) {
      fireEvent.click(screen.getAllByRole('button', { name: 'Review 3 orders' })[1]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' })); });
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(concurrent === 'held' ? 6 : 3);
    }
    vi.useRealTimers();
    if (navigation === 'pick') {
      fireEvent.change(screen.getByRole('combobox'), { target: { value: newer.id } });
      await screen.findByText('Newest message');
    } else if (navigation === 'orders') history.replaceState({ idx: 3, key: 'orders' }, '');
  }
  if (message) rememberPendingTurn(owner, thread.id, id(91));

  // Replace the entire document while the original HTTP result is unknown.
  // The tab survives, not the in-memory action claims.
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
  first.unmount();
  account.active = false;
  account = { id: nextOwner, active: true };
  reloaded = true;
  if (age) vi.spyOn(Date, 'now').mockReturnValue(Date.now() + age);
  deskLiveStore.clear();
  deskLadderStatus.clear();
  if (badCache) deskLadderStatus.applyProposals([
    { ...placed(rows[0]), event_id: id(80) }, placed(rows[1]), { ...placed(rows[2]), order_id: placed(rows[1]).order_id },
  ], deskLadderStatus.beginRead());
  vi.stubGlobal('performance', Object.create(performance, {
    timeOrigin: { value: Date.now() + 10 },
    getEntriesByType: { value: () => [{ type: 'reload' }] },
  }));
  const api = createDeskApi(transport);
  function Tabs() {
    const [tab, show] = React.useState(firstTab);
    const links = useOrderLinks(tab, show);
    return <>
      <button onClick={() => show('orders')}>Orders tab</button>
      <button onClick={() => show('desk')}>Desk tab</button>
      <DeskTabContent tab={tab} links={links} api={api} capabilities={capabilities({ role: 'SUPPLIER', proactive_enabled: rules })}
        onCapabilitiesChanged={vi.fn()} />
    </>;
  }
  const second = render(links
    ? <DeskReloadOwner.Provider value={account}><DeskDraftScope><Tabs /></DeskDraftScope></DeskReloadOwner.Provider>
    : view(firstTab, api));
  if (firstTab === 'desk') await screen.findByRole('combobox');
  else await screen.findAllByRole('button', { name: 'Discard' });
  expect(writes).toEqual(concurrent ? [write, secondWrite] : approved ? [write] : []);
  const refresh = async (data?: DeskProposal[]) => {
    checked = data;
    await act(async () => { fireEvent.click(screen.getByTestId('ladder-refresh')); });
  };
  return { api, writes, reads, rows, refresh, actions: createExecutionActions({ api, account, hasPasskey: false }),
    desk: () => second.rerender(view('desk', api)),
    orders: () => second.rerender(view('orders', api)) };
}

it('opens the exact interrupted ladder, parks both draft fields, and waits for manual refresh', async () => {
  const { writes, reads, rows, refresh } = await reload({ links: true, older: true, navigation: 'pick' });
  const text = 'Check freight before sending';
  const forwarded = 'Rotterdam 500 MT';
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
  fireEvent.change(screen.getByLabelText(i18n.t('desk:composer.forwardedLabel')), { target: { value: forwarded } });
  fireEvent.click(screen.getByText('Orders tab'));
  const open = await screen.findByRole('button', { name: 'Open ladder' });
  expect(within(open.closest('li')!).getAllByRole('button')).toEqual([open]);
  expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', false);
  const saved = history.state;
  open.focus();
  fireEvent.click(open);
  const check = await screen.findByTestId('ladder-refresh');
  expect(document.activeElement).toBe(check);
  expect(check.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(eventId);
  expect(screen.getByRole('combobox')).toHaveProperty('value', thread.id);
  expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
  expect(history.state).toEqual(saved);
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
  await refresh(rows);
  expect(reads).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', false);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: newer.id } });
  await screen.findByDisplayValue(text);
  expect(screen.getByDisplayValue(forwarded)).toBeTruthy();
  fireEvent.click(screen.getByText('Orders tab'));
  expect((await screen.findAllByRole('button', { name: 'Discard' }))[1]).toHaveProperty('disabled', false);
  fireEvent.click(screen.getByText('Desk tab'));
  await screen.findByDisplayValue(text);
  expect(screen.queryByTestId('ladder-refresh')).toBeNull();
  expect(writes).toEqual([write]);
});

it('keeps the interrupted guard with no link for an unverified source or a different owner', async () => {
  const { rows, reads, writes } = await reload({ links: true, firstTab: 'orders', listed: { event_id: id(55) } });
  expect(screen.queryByRole('button', { name: 'Open ladder' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Discard' })[1]).toHaveProperty('disabled', true);
  expect(ladderReturn(owner, rows[2])).toBeTruthy();
  for (const override of [
    { thread_id: id(54) }, { ladder_group_id: id(80) }, { event_id: null }, { id: 'bad' },
    { kind: 'single_order' }, { ladder_row_index: -1 }, { ladder_row_index: 24 }, { status: 'confirmed' },
  ] satisfies Partial<DeskProposal>[]) expect(ladderReturn(owner, { ...rows[2], ...override })).toBeUndefined();
  expect(ladderReturn(owner.replace(id(2), id(55)), rows[2])).toBeUndefined();
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
});

it('waits for a send that would otherwise reopen the other chat', async () => {
  const { api, writes, reads } = await reload({ links: true, older: true, navigation: 'pick' });
  let reject!: () => void;
  const send = vi.spyOn(api.threads, 'sendTurn').mockImplementationOnce(() =>
    new Promise((_resolve, fail) => { reject = () => fail(new Error('Message declined')); }));
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Freight?' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
  expect(send).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Orders tab'));
  await screen.findAllByRole('button', { name: 'Discard' });
  expect(screen.queryByRole('button', { name: 'Open ladder' })).toBeNull();
  await act(async () => reject());
  fireEvent.click(await screen.findByRole('button', { name: 'Open ladder' }));
  expect(await screen.findByTestId('ladder-refresh')).toBe(document.activeElement);
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
});

it('does not offer a visit to the private alerts feed even for matching identifiers', async () => {
  const { rows } = await reload({ links: true, firstTab: 'orders' });
  const feed = thread.id.replace('-4000-', '-8000-');
  const saved = JSON.parse(sessionStorage.getItem('verdaxisPendingApprovals')!);
  saved.refs[0].threadId = feed;
  sessionStorage.setItem('verdaxisPendingApprovals', JSON.stringify(saved));
  vi.stubGlobal('performance', Object.create(performance, { timeOrigin: { value: Date.now() + 10 } }));
  expect(ladderReturn(owner, { ...rows[2], thread_id: feed })).toBeUndefined();
});

it('withholds the chat shortcut while editing a rule in Orders', async () => {
  const { reads, writes } = await reload({ links: true, firstTab: 'orders', rules: true });
  expect(screen.getByRole('button', { name: 'Open ladder' })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByText(i18n.t('desk:orderChat.manual'))); });
  expect(screen.queryByRole('button', { name: 'Open ladder' })).toBeNull();
  expect(screen.getByRole('form')).toBeTruthy();
  fireEvent.click(within(screen.getByRole('form')).getByText('Cancel'));
  expect(screen.getByRole('button', { name: 'Open ladder' })).toBeTruthy();
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
});

it.each(['group', 'row'])('refuses to focus a replacement %s or release the interrupted guard', async reason => {
  const { reads, writes, rows } = await reload({ links: true, older: true, firstTab: 'orders',
    historyGroup: reason === 'group' ? id(70) : group, listed: reason === 'row' ? { ladder_row_index: 0 } : {} });
  fireEvent.click(screen.getByRole('button', { name: 'Open ladder' }));
  await screen.findByText(i18n.t('desk:session.chatUnavailable'));
  expect(screen.queryByTestId('artifact-ladder-proposal')).toBeNull();
  expect(ladderReturn(owner, rows[2])).toBeTruthy();
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
});

it('guards Orders on a fresh route entry and reopens the earlier conversation on return', async () => {
  const { rows, refresh, writes, reads, actions, desk, orders } = await reload({ older: true, firstTab: 'orders', navigation: 'orders' });
  const [unrelated, march] = screen.getAllByRole('button', { name: 'Discard' });
  expect(unrelated).toHaveProperty('disabled', false);
  expect(march).toHaveProperty('disabled', true);
  await expect(actions.discardProposal(rows[2].id, rows[2])).rejects.toThrow();
  await expect(actions.confirmProposal(rows[2].id, { terms: rows[2], current: () => true })).rejects.toThrow();
  await expect(actions.confirmLadder(group)).rejects.toThrow();
  history.replaceState({ idx: 4, key: 'desk-return' }, '');
  desk();
  expect(await screen.findByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
  expect(screen.getByTestId('artifact-ladder-proposal').closest('[data-linked=true]')).toBeTruthy();
  expect(reads).toEqual([]);
  await refresh(rows);
  orders();
  expect((await screen.findAllByRole('button', { name: 'Discard' }))[1]).toHaveProperty('disabled', false);
  expect(writes).toEqual([write]);
});

it('keeps each guard when the trader explicitly chooses a different conversation', async () => {
  const { orders } = await reload({ older: true, navigation: 'pick' });
  expect(screen.getByText('Newest message')).toBeTruthy();
  expect(screen.queryByTestId('artifact-ladder-proposal')).toBeNull();
  orders();
  expect((await screen.findAllByRole('button', { name: 'Discard' }))[1]).toHaveProperty('disabled', true);
});

it('falls back to the current entry if the tab cannot save a group', async () => {
  const put = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'verdaxisPendingApprovals') throw new DOMException('Denied');
    return put.call(this, key, value);
  });
  await reload({ older: true });
  expect(history.state).toEqual({ ...entry, verdaxisPendingLadder: marker });
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
});

it.each(['held', 'settled'] as const)('keeps the first ladder protected when a second group is %s', async concurrent => {
  const { writes, actions } = await reload({ older: true, concurrent });
  const cards = await screen.findAllByTestId('artifact-ladder-proposal');
  const reviews = screen.getAllByRole('button', { name: 'Review 3 orders' });
  expect(reviews).toHaveLength(concurrent === 'held' ? 2 : 1);
  for (const review of reviews) expect(review).toHaveProperty('disabled', true);
  expect(cards[concurrent === 'held' ? 1 : 0].closest('[data-linked=true]')).toBeTruthy();
  await expect(actions.confirmLadder(group)).rejects.toThrow();
  expect(writes).toEqual([write, secondWrite]);
});

it('returns to the exact approved ladder within the 24-row time budget, even when a different chat is newest', async () => {
  await reload({ older: true, age: 23 * 60_000 });
  expect(screen.getByRole('combobox')).toHaveProperty('value', thread.id);
  expect(history.state).toEqual({ ...entry, verdaxisPendingLadder: marker });
  const linked = screen.getByTestId('artifact-ladder-proposal').closest('[data-linked=true]');
  expect(linked?.getAttribute('data-desk-event-id')).toBe(eventId);
});

it('does not submit the group again from an unverified all-pending history snapshot', async () => {
  const { writes } = await reload();
  const review = await screen.findByRole('button', { name: 'Review 3 orders' });
  await act(async () => { fireEvent.click(review); });
  const repeat = screen.queryByRole('button', { name: 'Place 3 live orders' });
  if (repeat) fireEvent.click(repeat);
  expect(writes).toEqual([write]);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh status' })).toHaveProperty('disabled', false);
});

it.each(['desk', 'orders'] as const)('does not discard a later approved row on an incomplete Orders page, opening %s first', async firstTab => {
  const { writes, orders } = await reload({ firstTab });
  if (firstTab === 'desk') orders();
  const pending = within(await screen.findByRole('region', { name: 'Waiting for your confirmation' }));
  const [unrelated, march] = await pending.findAllByRole('button', { name: 'Discard' });
  expect(unrelated).toHaveProperty('disabled', false);
  expect(march.closest('li')?.textContent).toContain('2027-03');
  fireEvent.click(march);
  expect(writes).toEqual([write]);
  expect(march).toHaveProperty('disabled', true);
});

it('does not lock a ladder if the user only opened review before reloading', async () => {
  const { writes } = await reload({ approved: false });
  fireEvent.click(await screen.findByRole('button', { name: 'Review 3 orders' }));
  expect(screen.getByRole('button', { name: 'Place 3 live orders' })).toHaveProperty('disabled', false);
  expect(writes).toEqual([]);
});

it.each(['account', 'expiry'])('ignores an invalid return after an %s change', async reason => {
  await reload({ older: true, nextOwner: reason === 'account' ? owner.replace(id(2), id(71)) : owner,
    age: reason === 'expiry' ? 31 * 60_000 : 0 });
  expect(screen.getByRole('combobox')).toHaveProperty('value', newer.id);
  expect(deskLadderStatus.get(group)).toBeUndefined();
});

it('does not link a replacement group or block it based on the event ID alone', async () => {
  await reload({ historyGroup: id(80) });
  expect(screen.getByTestId('artifact-ladder-proposal').closest('[data-linked=true]')).toBeNull();
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', false);
  expect(history.state).toEqual(entry);
});

it('protects a pending ladder even when a more recent message owns the scroll position', async () => {
  await reload({ message: true, older: true });
  expect(screen.getByText('Any news?')).toBeTruthy();
  expect(screen.getByTestId('artifact-ladder-proposal').closest('[data-linked=true]')).toBeNull();
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
});

it('rejects cached placements from another event and reused order IDs that arrive before history', async () => {
  const { rows, refresh } = await reload({ badCache: true });
  expect(screen.getAllByTestId('ladder-row').map(row => row.dataset.status)).toEqual(Array(3).fill('pending'));
  await refresh(rows);
  expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', false);
});

it('blocks stale direct group, leg and discard actions even when the caller lost group membership', async () => {
  const { actions, rows, writes, reads } = await reload();
  await expect(actions.confirmLadder(group)).rejects.toThrow();
  await expect(actions.confirmProposal(rows[1].id)).rejects.toThrow();
  await expect(actions.discardProposal(rows[2].id)).rejects.toThrow();
  await expect(actions.discardProposal(rows[2].id, { ...rows[2], ladder_group_id: id(70) })).rejects.toThrow();
  await act(async () => { finish?.(); });
  expect(reads).toEqual([]);
  expect(writes).toEqual([write]);
});

it('requires a complete explicit group check even after a complete background read', async () => {
  const { rows, refresh, reads, writes, orders } = await reload();
  act(() => deskLadderStatus.applyProposals(rows, deskLadderStatus.beginRead()));
  const review = screen.getByRole('button', { name: 'Review 3 orders' });
  expect(review).toHaveProperty('disabled', true);
  expect(reads).toEqual([]);
  await refresh(); // offline
  await refresh(rows.slice(1));
  expect(review).toHaveProperty('disabled', true);
  await refresh(rows);
  expect(reads).toHaveLength(3);
  expect(review).toHaveProperty('disabled', false);
  expect(screen.getByText(i18n.t('desk:ladder.mayStillPlace'))).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(history.state).toEqual({ ...entry, verdaxisPendingLadder: marker });
  expect(writes).toEqual([write]);
  orders();
  const [, march] = await screen.findAllByRole('button', { name: 'Discard' });
  expect(march).toHaveProperty('disabled', false);
  fireEvent.click(march);
  expect(writes).toEqual([write]);
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' })); });
  expect(writes).toEqual([write, `/desk/proposals/${rows[2].id}/discard`]);
});

it('does not reopen from a wrong source, changed terms, ambiguous group or conflicting receipt', async () => {
  const { rows, refresh, writes, actions } = await reload({ confirmed: 1 });
  const review = screen.getByRole('button', { name: 'Review 2 orders' });
  const first = placed(rows[0]);
  for (const bad of [
    [{ ...first, order_id: id(72) }, rows[1], rows[2]],
    [first, { ...rows[1], event_id: id(75) }, rows[2]],
    [first, { ...rows[1], thread_id: newer.id }, rows[2]],
    [first, { ...rows[1], ladder_group_id: id(81) }, rows[2]],
    [first, { ...rows[1], ladder_row_index: 2 }, rows[2]],
    [first, { ...rows[1], quantity_mt: '1001', total_value_usd: '1103602.50' }, rows[2]],
    [first, { ...placed(rows[1]), order_id: first.order_id }, rows[2]],
    [first, rows[1], rows[2], rows[1]],
  ]) {
    await refresh(bad);
    expect(review).toHaveProperty('disabled', true);
    await expect(actions.discardProposal(rows[1].id)).rejects.toThrow();
  }
  await refresh([rows[2], first, placed(rows[1])]);
  fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.queryByText('2027-01')).toBeNull();
  expect(dialog.queryByText('2027-02')).toBeNull();
  expect(dialog.getByText('2027-03')).toBeTruthy();
  expect(dialog.getByRole('button', { name: 'Place 1 live order' })).toHaveProperty('disabled', false);
  expect(writes).toEqual([write]);
});

it.each(['history', 'refresh'])('retires the marker after all receipts arrive in %s', async when => {
  const { rows, refresh, writes } = await reload({ confirmed: when === 'history' ? 3 : 0 });
  if (when === 'refresh') await refresh(rows.map(placed));
  expect(screen.getAllByTestId('ladder-row').map(row => row.dataset.status)).toEqual(Array(3).fill('confirmed'));
  expect(screen.queryByTestId('ladder-refresh')).toBeNull();
  expect(history.state).toEqual(entry);
  expect(writes).toEqual([write]);
});
