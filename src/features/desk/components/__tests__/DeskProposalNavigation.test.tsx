import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { clearAccessToken } from '../../../../services/authToken';
import { clearMarketSupportContextId, setMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import { capabilities, deskEvent, ladderProposal, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { deskLadderStatus } from '../../ladderStatus';
import { applyFeedMessage } from '../../hooks/useDeskFeedStream';
import { createExecutionActions } from '../DeskActionsContext';
import { deskLiveStore } from '../../liveUpdates';
import { DeskTabContent } from '../DeskTabContent';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  deskLadderStatus.clear();
  clearMarketSupportContextId();
});

it.each([
  { action: 'discard', from: 'desk', to: 'orders' },
  { action: 'discard', from: 'orders', to: 'desk' },
  { action: 'confirm', from: 'desk', to: 'orders' },
  { action: 'confirm', from: 'orders', to: 'desk' },
] as const)('shows a late $action after moving from $from to $to without a live feed', async ({ action, from, to }) => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const thread = { id: 'thread-1', status: 'open', recent_history: true };
  const draft = orderProposal();
  const stored = { ...proposalRow(draft.proposal_id), event_id: 'event-1', accepts_orders: true, executable_market: true };
  const outcome = action === 'discard' ? { status: 'rejected', order_id: null } : { status: 'confirmed', order_id: 'placed' };
  const write = `/desk/proposals/proposal-1/${action}`;
  let settled = false;
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/thread-1/events?')) {
      const event = deskEvent({ artifacts: [draft] });
      return { thread, events: [event], has_earlier: false, has_more: false };
    }
    if (path === '/desk/proposals') return { proposals: [settled ? { ...stored, ...outcome } : stored] };
    if (path === write) {
      await gate;
      settled = true;
      return { proposal: { ...stored, ...outcome }, order: outcome.order_id && { id: outcome.order_id } };
    }
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const view = (tab: 'desk' | 'orders') => (
    <DeskTabContent tab={tab} api={api} capabilities={capabilities({ proactive_enabled: false })} onCapabilitiesChanged={vi.fn()} />
  );
  const { rerender } = render(view(from));
  if (action === 'discard') {
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(transport.mock.calls.filter(([path]) => path === write)).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
  } else {
    fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Place live order' }));
  }
  expect(transport).toHaveBeenCalledWith(write, expect.objectContaining({ method: 'POST' }));

  // The destination's read sees the pending draft while the write is still in flight.
  rerender(view(to));
  await screen.findByTestId('artifact-order-proposal');
  const progress = i18n.t(action === 'confirm' ? 'desk:actions.placing' : 'desk:actions.discarding');
  expect(screen.getByText(progress)).toBeTruthy();
  expect(Boolean(document.querySelector('.motion-ring:not([data-done])'))).toBe(action === 'confirm');
  const review = screen.getByRole('button', { name: 'Review and confirm' });
  const discard = screen.getByRole('button', { name: 'Discard' });
  expect(review).toHaveProperty('disabled', true);
  expect(discard).toHaveProperty('disabled', true);
  fireEvent.click(review);
  fireEvent.click(discard);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(transport.mock.calls.filter(([path]) => path === write)).toHaveLength(1);
  await act(async () => { finish(); });
  expect(settled).toBe(true);

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull());
  expect(screen.queryByText(progress)).toBeNull();
  const label = i18n.t(`desk:status.${outcome.status}`);
  expect(screen.getByText(label)).toBeTruthy();
  if (action === 'confirm') {
    const record = screen.getByTestId('artifact-order-proposal');
    expect(record.textContent).toContain('Order ID: placed');
    expect(record.querySelector('.motion-ring[data-done]')).toBeTruthy();
  }
  expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  if (to === 'orders') {
    const recent = await screen.findByRole('region', { name: 'Recent proposals' });
    expect(within(recent).getByText(label)).toBeTruthy();
  }
  expect(transport.mock.calls.filter(([path]) => path === write)).toHaveLength(1);
  expect(transport.mock.calls.filter(([path]) => path === '/desk/proposals')).toHaveLength(to === 'orders' ? 2 : 1);
});

it('keeps the reviewed decimals and the confirmed receipt when the list still shows the draft', async () => {
  const draft = { ...proposalRow('p'), accepts_orders: true, limit_price_usd: '748.00000000000001' };
  const proposal = { ...draft, status: 'confirmed', order_id: 'placed', limit_price_usd: '748.00' };
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/proposals') return { proposals: [draft] };
    if (path === '/desk/proposals/p/confirm') return { proposal, order: { id: 'placed' } };
    throw new Error(path);
  });
  render(<DeskTabContent tab="orders" api={createDeskApi(transport)} capabilities={capabilities()} onCapabilitiesChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
  const review = within(screen.getByRole('dialog'));
  expect(review.getByText('$748.00000000000001/MT')).toBeTruthy();
  fireEvent.click(review.getByRole('button', { name: 'Place live order' }));
  const recent = within(await screen.findByRole('region', { name: 'Recent proposals' }));
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
  expect(recent.getByText('$748.00000000000001/MT')).toBeTruthy();
  const order = recent.getByTestId('artifact-order-proposal');
  expect(order.querySelector('.motion-decode')?.parentElement?.textContent).toBe('Order ID: placed');
  expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
});

it.each(['before', 'after'])('handles a confirmed ladder leg arriving by stream %s the response exactly once', async when => {
  const ladder = ladderProposal();
  const leg = {
    ...proposalRow(ladder.rows[0].proposal_id),
    kind: 'order_ladder' as const, ladder_group_id: ladder.ladder_group_id, ladder_row_index: 0,
  };
  const settled = { ...leg, status: 'confirmed' as const, order_id: 'placed-1' };
  const stream = (proposal: typeof leg | typeof settled) => applyFeedMessage(
    { type: 'proposal_updated', proposal }, deskLiveStore, deskLadderStatus,
  );
  const transport = vi.fn().mockResolvedValue({ proposal: settled, order: { id: 'placed-1' } });
  const actions = createExecutionActions({ api: createDeskApi(transport), hasPasskey: false });
  const write = actions.confirmProposal(leg.id);
  if (when === 'before') stream(settled);
  await write;
  // The history read started before the confirmation, and the chat has just mounted.
  deskLadderStatus.track(ladder.ladder_group_id, ladder.rows);
  if (when === 'after') stream(settled);
  stream(leg);
  expect(deskLiveStore.getSnapshot().revisions.proposals).toBe(1);
  expect(deskLiveStore.getSnapshot().proposals.get(leg.id)).toEqual(settled);
  expect(deskLadderStatus.get(ladder.ladder_group_id)?.rows).toEqual([
    { ...ladder.rows[0], status: 'confirmed', order_id: 'placed-1' }, ...ladder.rows.slice(1),
  ]);
});

it.each(['account', 'generation', 'support'])('drops a late response after a change of %s', async change => {
  const account = { id: 'original', active: true };
  const proposal = { ...proposalRow('p'), kind: 'order_ladder', ladder_group_id: 'group', ladder_row_index: 0, status: 'rejected' };
  const api = createDeskApi(vi.fn().mockResolvedValue({ proposal }));
  const request = createExecutionActions({ api, hasPasskey: false, account }).discardProposal('p');
  if (change === 'account') account.active = false;
  if (change === 'generation') clearAccessToken();
  if (change === 'support') setMarketSupportContextId('assisted');
  await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
  expect(deskLiveStore.getSnapshot().revisions.proposals).toBe(0);
  deskLadderStatus.track('group', [{ ...ladderProposal().rows[0], proposal_id: 'p' }]);
  expect(deskLadderStatus.get('group')?.rows[0].status).toBe('pending');
});

it.each([
  { id: 'unrelated', status: 'rejected' },
  { id: 'p', status: 'pending' },
  { id: 'p', status: 'confirmed', order_id: 'placed' },
  { id: 'p', status: 'rejected', order_id: 'placed' },
])('does not publish an invalid discard result $id $status (#$#)', async result => {
  const api = createDeskApi(vi.fn().mockResolvedValueOnce({ proposal: { ...proposalRow('p'), ...result } }));
  const actions = createExecutionActions({ api, hasPasskey: false });
  await expect(actions.discardProposal('p')).rejects.toThrow();
  expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
});

it.each([
  { order: { id: 'other' } },
  { receipt: { order_id: 'other' } },
])('ignores a confirmation with conflicting order references (#$#)', async conflict => {
  const proposal = { ...proposalRow('p'), status: 'confirmed', order_id: 'placed' };
  const api = createDeskApi(vi.fn().mockResolvedValueOnce({ proposal, ...conflict }));
  await expect(createExecutionActions({ api, hasPasskey: false }).confirmProposal('p')).rejects.toThrow();
  expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
});

it.each(['placed', 'unknown', 'sign-out'])('keeps a slow ladder running after returning to Desk (%s)', async outcome => {
  const card = ladderProposal();
  const thread = { id: 'thread-1', status: 'open', recent_history: true };
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/thread-1/events?')) {
      return { thread, events: [deskEvent({ artifacts: [card] })], has_earlier: false, has_more: false };
    }
    if (path.endsWith('/confirm-all')) {
      await waiting;
      if (outcome === 'unknown') throw new TypeError('Connection lost');
      const rows = card.rows.map((row, i) => ({ ...row, status: 'confirmed', order_id: String(i) }));
      return { ladder_group_id: card.ladder_group_id, confirmed_count: 3, failed_count: 0, rows, artifact: { ...card, rows } };
    }
    throw new TypeError('Offline');
  });
  const { unmount } = render(<DeskTabContent tab="desk" api={createDeskApi(transport)}
    capabilities={capabilities()} onCapabilitiesChanged={vi.fn()} />);
  const review = await screen.findByRole('button', { name: 'Review 3 orders' });
  review.focus();
  fireEvent.click(review);
  const dialog = within(screen.getByRole('dialog'));
  const terms = () => dialog.getAllByTestId('ladder-pending-row').map(row => row.textContent);
  const reviewed = terms();
  vi.useFakeTimers();
  try {
    fireEvent.click(dialog.getByRole('button', { name: 'Place 3 live orders' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_999); });
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    const back = dialog.getByRole('button', { name: 'Back to Vela' });
    expect(document.activeElement).toBe(back);
    expect(terms()).toEqual(reviewed);
    expect(dialog.getByRole('status').textContent).toContain('keep placing');
    if (outcome === 'unknown') fireEvent.keyDown(back, { key: 'Escape' });
    else fireEvent.click(back);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('Placing the orders…'));
    expect(review).toHaveProperty('disabled', true);
    fireEvent.click(review);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deskLiveStore.getSnapshot().orderActions.size).toBe(3);
    const input = screen.getByRole('textbox');
    input.focus();
    fireEvent.change(input, { target: { value: 'What is available?' } });
    if (outcome === 'sign-out') {
      unmount();
      clearAccessToken();
      window.dispatchEvent(new Event('verdaxis:auth-logout'));
      deskLadderStatus.track(card.ladder_group_id, card.rows, card);
    }
    await act(async () => finish());
    const writes = transport.mock.calls.filter(([path]) => path.endsWith('/confirm-all'));
    expect(writes).toHaveLength(1);
    expect(writes[0][1].signal.aborted).toBe(false);
    expect(deskLiveStore.getSnapshot().orderActions.size).toBe(0);
    if (outcome === 'sign-out') {
      expect(deskLadderStatus.get(card.ladder_group_id)?.rows).toEqual(card.rows);
      expect(deskLiveStore.getSnapshot().revisions.proposals).toBe(0);
      return;
    }
    expect(document.activeElement).toBe(input);
    expect(input).toHaveProperty('value', 'What is available?');
    expect(screen.queryByRole('dialog')).toBeNull();
    if (outcome === 'unknown') {
      expect(screen.getByText(i18n.t('desk:ladder.statusUnknown'))).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Refresh status' })).toHaveProperty('disabled', false);
      expect(review).toHaveProperty('disabled', true);
    } else {
      expect(screen.getAllByTestId('ladder-row').map(row => row.dataset.status)).toEqual(Array(3).fill('confirmed'));
    }
  } finally {
    vi.useRealTimers();
  }
});

it.each(['checked', 'offline', 'owner changed'])('guards Orders discard during ladder recovery (%s)', async outcome => {
  const card = ladderProposal();
  const rows = card.rows.map((row, i) => ({
    ...proposalRow(row.proposal_id), kind: 'order_ladder' as const, ladder_group_id: card.ladder_group_id, ladder_row_index: i,
    side: card.side, market_product: card.market_product, compliance_profile_label: card.compliance_profile_label,
    availability_window: row.availability_window, limit_price_usd: row.limit_price_usd,
    quantity_mt: row.quantity_mt, total_value_usd: row.value_usd,
  }));
  const thread = { id: 'thread-1', status: 'open', recent_history: true };
  let disconnect!: () => void;
  let recover!: () => void;
  const write = new Promise<void>(resolve => { disconnect = resolve; });
  const check = new Promise<void>(resolve => { recover = resolve; });
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/thread-1/events?')) {
      return { thread, events: [deskEvent({ artifacts: [card] })], has_earlier: false, has_more: false };
    }
    if (path.endsWith('/confirm-all')) {
      await write;
      throw new TypeError('Connection lost');
    }
    if (path === '/desk/proposals') return { proposals: [...rows, proposalRow('other')] };
    if (path.startsWith('/desk/proposals?') && path.includes('ladder_group_id=ladder-1')) {
      await check;
      if (outcome === 'offline') throw new TypeError('Offline');
      return { proposals: [{ ...rows[0], status: 'confirmed', order_id: 'placed' }, ...rows.slice(1)] };
    }
    if (path.endsWith('/discard')) return { proposal: { ...rows[1], status: 'rejected' } };
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const view = (tab: 'desk' | 'orders') => (
    <DeskTabContent tab={tab} api={api} capabilities={capabilities()} onCapabilitiesChanged={vi.fn()} />
  );
  const { rerender, unmount } = render(view('desk'));
  fireEvent.click(await screen.findByRole('button', { name: 'Review 3 orders' }));
  fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
  rerender(view('orders'));
  const discard = () => screen.getAllByRole('button', { name: 'Discard' });
  const discards = () => transport.mock.calls.filter(([path]) => path.endsWith('/discard'));
  await screen.findAllByRole('button', { name: 'Discard' });
  expect(discard()[1]).toHaveProperty('disabled', true);
  await act(async () => disconnect());
  expect(deskLadderStatus.get(card.ladder_group_id)?.inFlight).toBe(true);
  expect(discard()[3]).toHaveProperty('disabled', false);
  fireEvent.click(discard()[1]);
  expect(discards()).toHaveLength(0);
  expect(discard()[1]).toHaveProperty('disabled', true);
  expect(screen.getAllByText(i18n.t('desk:proposal.checking'))).toHaveLength(3);
  const stale = createExecutionActions({ api, hasPasskey: false });
  await expect(stale.discardProposal(rows[1].id, rows[1])).rejects.toThrow();
  await expect(stale.discardProposal(rows[1].id)).rejects.toThrow();
  if (outcome === 'owner changed') {
    unmount();
    deskLiveStore.clear();
    deskLadderStatus.clear();
    deskLadderStatus.track(card.ladder_group_id, card.rows, card);
    await act(async () => recover());
    expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
    expect(deskLadderStatus.get(card.ladder_group_id)?.rows).toEqual(card.rows);
    return;
  }
  await act(async () => recover());
  if (outcome === 'offline') {
    expect(discard()[1]).toHaveProperty('disabled', true);
    await expect(stale.discardProposal(rows[1].id, rows[1])).rejects.toThrow();
    // A new complete list resolves the lost result.
    act(() => deskLadderStatus.applyProposals(rows, deskLadderStatus.beginRead()));
    expect(discard()[1]).toHaveProperty('disabled', false);
    return;
  }
  expect(screen.getByText('Order ID: placed')).toBeTruthy();
  await expect(stale.discardProposal(rows[0].id, rows[0])).rejects.toThrow();
  expect(discard()).toHaveLength(3);
  expect(discard()[0]).toHaveProperty('disabled', false);
  fireEvent.click(discard()[0]);
  expect(discards()).toHaveLength(0);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(discards().map(([path]) => path)).toEqual(['/desk/proposals/ladder-row-2/discard']));
});

it('guards the same row through a ladder and an individual order, but permits an unrelated discard', async () => {
  const ladder = ladderProposal();
  const group = ladder.ladder_group_id;
  const id = ladder.rows[0].proposal_id;
  deskLadderStatus.track(group, ladder.rows, ladder);
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/confirm-all')) {
      await gate;
      return { rows: [] };
    }
    if (path.endsWith('/discard')) {
      const proposalId = path.split('/')[3];
      return { proposal: { ...proposalRow(proposalId), status: 'rejected' } };
    }
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const first = createExecutionActions({ api, hasPasskey: false });
  const second = createExecutionActions({ api, hasPasskey: false });
  const placement = first.confirmLadder(group);
  await expect(second.discardProposal(id)).rejects.toThrow();
  await second.discardProposal('other');
  expect(transport).toHaveBeenCalledTimes(2);
  finish();
  await placement;
  await second.discardProposal(id);
  expect(transport).toHaveBeenCalledTimes(3);
});

it('releases the guard for an explicit retry after a pending status check', async () => {
  const transport = vi.fn().mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce({ proposal: proposalRow('p') })
    .mockResolvedValueOnce({ proposal: { ...proposalRow('p'), status: 'rejected' } });
  const actions = createExecutionActions({ api: createDeskApi(transport), hasPasskey: false });
  await expect(actions.discardProposal('p')).rejects.toThrow('Offline');
  expect(transport).toHaveBeenLastCalledWith('/desk/proposals/p', { signal: expect.any(AbortSignal), cache: 'no-store' });
  await actions.discardProposal('p');
  expect(transport).toHaveBeenCalledTimes(3);
});

it('retains a confirmed Orders receipt after a lost POST even when Desk history still shows pending', async () => {
  const draft = orderProposal();
  const stored = {
    ...proposalRow(draft.proposal_id), event_id: 'event-1',
    total_value_usd: draft.total_value_usd, accepts_orders: true,
  };
  const placed = { ...stored, status: 'confirmed', order_id: 'placed' };
  const thread = { id: 'thread-1', status: 'open', recent_history: true };
  const write = '/desk/proposals/proposal-1/confirm';
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/thread-1/events?')) {
      return { thread, events: [deskEvent({ artifacts: [draft] })], has_earlier: false, has_more: false };
    }
    if (path === write) throw new TypeError('Response lost');
    if (path === '/desk/proposals/proposal-1') return { proposal: stored };
    if (path === '/desk/proposals') return { proposals: [placed] };
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const view = (tab: 'desk' | 'orders') => (
    <DeskTabContent tab={tab} api={api} capabilities={capabilities({ proactive_enabled: false })} onCapabilitiesChanged={vi.fn()} />
  );
  const { rerender } = render(view('desk'));
  fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
  fireEvent.click(screen.getByRole('button', { name: 'Place live order' }));
  await screen.findByRole('button', { name: 'Refresh status' });
  expect(deskLiveStore.getSnapshot().unresolvedOrders.get(stored.id)?.status).toBe('pending');
  rerender(view('orders'));
  await screen.findByText('Order ID: placed');
  rerender(view('desk'));
  await screen.findByTestId('artifact-order-proposal');
  expect(transport.mock.calls.filter(([path]) => path === write)).toHaveLength(1);
  expect(screen.getByText('Order ID: placed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
  expect(deskLiveStore.getSnapshot().unresolvedOrders.has(stored.id)).toBe(false);
});

it.each(['account', 'generation', 'support'])('ignores an Orders list completed after a change of %s', async change => {
  const account = { id: 'original', active: true };
  const confirmed = { ...proposalRow('p'), status: 'confirmed', order_id: 'from-earlier-session' };
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  const transport = vi.fn().mockImplementation(async () => {
    await response;
    return { proposals: [confirmed] };
  });
  const { unmount } = render(
    <DeskReloadOwner.Provider value={account}>
      <DeskTabContent tab="orders" api={createDeskApi(transport)}
        capabilities={capabilities({ proactive_enabled: false })} onCapabilitiesChanged={vi.fn()} />
    </DeskReloadOwner.Provider>,
  );
  expect(transport).toHaveBeenCalledTimes(1);
  unmount();
  if (change === 'account') account.active = false;
  if (change === 'generation') clearAccessToken();
  if (change === 'support') setMarketSupportContextId('assisted');
  await act(async () => release());
  expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
});
