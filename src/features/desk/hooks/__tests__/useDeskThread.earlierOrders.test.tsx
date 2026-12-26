import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { clarification, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, OrderProposalArtifact } from '../../api/deskTypes';
import { earlierOrderPairs, type EarlierOrder } from '../../api/earlierOrder';
import { DeskReloadOwner } from '../pendingTurn';
import { useDeskThread } from '../useDeskThread';

const thread = { id: 'thread-1', status: 'open', recent_history: true };
const row = (seq: number) => deskEvent({ id: 'event-' + seq, seq });
const page = (events: DeskEvent[], has_earlier = true) => ({ thread, events, has_earlier, has_more: false });
const path = '/desk/threads/thread-1/events?';
const optedIn = { 'X-Desk-Earlier-Order': '1', 'X-Desk-Earlier-Order-Limit': '4', 'X-Desk-Keep-Recent': '1' };

function pair(seq: number, update: Partial<OrderProposalArtifact> = {}): EarlierOrder {
  const card = orderProposal({ proposal_id: 'order-' + seq, artifact_id: 'card-' + seq, ...update });
  const question = deskEvent({
    ...row(seq), kind: 'user_text', turn_state: 'completed', client_turn_id: 'turn-' + seq,
    content: { text: card.source_text },
  });
  const content = { text: 'Review', reply: 'Review', reply_to: question.id, proposal_ids: [card.proposal_id] };
  return [question, deskEvent({ ...row(seq + 1), content, artifacts: [card] })];
}

const ids = [1, 11, 51, 97];
const orders = ids.flatMap(seq => pair(seq));
const tail = Array.from({ length: 92 }, (_, index) => row(99 + index));
const response = { ...page(tail), earlier_order: orders };

async function open() {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(response);
  const account = { id: 'account', active: true };
  const api = createDeskApi(transport);
  const { result } = renderHook(() => useDeskThread(api), {
    wrapper: ({ children }) => <DeskReloadOwner.Provider value={account}>{children}</DeskReloadOwner.Provider>,
  });
  await waitFor(() => expect(result.current.loadState).toBe('ready'));
  const load = () => act(async () => { await result.current.earlier!.load(); });
  return { transport, result, load, account };
}

it.each([1, 2, 3, 4])('accepts %i complete earlier orders in a single negotiated read', async count => {
  const rows = orders.slice(0, count * 2);
  const transport = vi.fn().mockResolvedValueOnce({ ...response, earlier_order: rows });
  const result = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(result.earlierOrder).toEqual(rows);
  expect(earlierOrderPairs(result.earlierOrder)).toHaveLength(count);
  expect(result.events).toEqual(tail);
  expect(transport).toHaveBeenCalledExactlyOnceWith(path + 'recent=true&limit=100',
    expect.objectContaining({ headers: optedIn, cache: 'no-store' }));
});

function retained(count = 1, index = 2 * count - 1) {
  const events = Array.from({ length: 100 }, (_, i) =>
    i === index ? { ...row(9901 + i), artifacts: [clarification()] } : row(9901 + i));
  return { ...page(events), earlier_order: orders.slice(0, count * 2), kept_recent: true };
}

it.each([1, 2, 3, 4])('retains 100 recent events and %i orders for the last at-risk clarification', async count => {
  const body = retained(count);
  const transport = vi.fn().mockResolvedValueOnce(body).mockResolvedValueOnce(page([row(1)], false));
  const result = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(transport).toHaveBeenCalledExactlyOnceWith(path + 'recent=true&limit=100',
    expect.objectContaining({ headers: optedIn, cache: 'no-store' }));
  expect(result).toEqual({ thread, events: body.events, earlierOrder: body.earlier_order, hasEarlier: true });
});

const kept = retained();
it.each([
  { ...page(kept.events), kept_recent: true },
  { ...page(kept.events), earlier_order: kept.earlier_order },
  ...[false, null, 1, 'true'].map(kept_recent => ({ ...response, kept_recent })),
  { ...kept, events: kept.events.slice(0, 99) },
  { ...kept, events: [...kept.events, row(10001)] },
  retained(1, -1), retained(1, 2), retained(4, 8),
  { ...kept, earlier_order: [...orders, ...pair(101)] },
  { ...kept, earlier_order: pair(1, { status: 'rejected' }) },
  { ...kept, events: [{ ...row(9901), client_turn_id: 'turn-1' }, ...kept.events.slice(1)] },
  { ...kept, events: [{ ...row(9901), artifacts: [clarification()] }, ...kept.events.slice(1)] },
])('replays an invalid retained page without admitting any recent or pinned rows (#$#)', async body => {
  const transport = vi.fn().mockResolvedValueOnce(body).mockResolvedValueOnce(page([row(1)], false));
  const replay = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(replay).toEqual({ thread, events: [row(1)], hasEarlier: false });
  expect(transport.mock.calls.map(([url, init]) => [url, init.headers])).toEqual([
    [path + 'recent=true&limit=100', optedIn], [path + 'limit=200', undefined],
  ]);
});

it('rejects a retained page on a header-free retry after a blocked preflight', async () => {
  const transport = vi.fn().mockRejectedValueOnce(new TypeError('Preflight'))
    .mockResolvedValueOnce(kept).mockResolvedValueOnce(page([row(1)], false));
  const replay = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(replay).toEqual({ thread, events: [row(1)], hasEarlier: false });
  expect(transport.mock.calls.map(([url, init]) => [url, init.headers])).toEqual([
    [path + 'recent=true&limit=100', optedIn], [path + 'recent=true&limit=100', undefined],
    [path + 'limit=200', undefined],
  ]);
});

it.each([
  { earlier_order: orders.slice(0, -1) },
  { earlier_order: [...orders, ...pair(99)], events: [row(101)] },
  { earlier_order: [...orders.slice(0, 6), ...pair(97, { order_recovery_required: true })] },
  { earlier_order: [...orders.slice(0, 6), ...pair(97, { proposal_id: 'order-11' })] },
  { earlier_order: [...orders.slice(0, 6), ...pair(97, { artifact_id: 'card-11' })] },
  { earlier_order: [...orders.slice(0, 6), { ...orders[6], client_turn_id: 'turn-1' }, orders[7]] },
  { earlier_order: [...orders.slice(0, 7), { ...orders[7], id: orders[1].id }] },
  { earlier_order: [...pair(11), ...pair(1)] },
  { events: [{ ...row(99), client_turn_id: 'turn-51' }] },
  { events: [pair(110, { proposal_id: 'order-51' })[1]] },
  { events: [...tail, row(191)] },
])('rejects an entire malformed envelope and replays without the headers (#$#)', async fault => {
  const transport = vi.fn().mockResolvedValueOnce({ ...response, ...fault }).mockResolvedValueOnce(page([row(1)], false));
  const replay = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(replay).toEqual({ thread, events: [row(1)], hasEarlier: false });
  expect(transport.mock.calls.map(([url, init]) => [url, init.headers])).toEqual([
    [path + 'recent=true&limit=100', optedIn], [path + 'limit=200', undefined],
  ]);
});

it('advances on every split or duplicate-only overlap and preserves each distinct outcome', async () => {
  const { result, transport, load } = await open();
  expect(result.current.events).toEqual([...orders, ...tail]);
  const updates = [
    ...pair(1, { status: 'confirmed', order_id: 'placed' }), ...pair(11, { status: 'rejected' }),
    ...pair(51, { status: 'expired', order_recovery_required: true }), ...pair(97, { order_recovery_required: true }),
  ];
  let before = 99;
  for (const event of updates.slice().reverse()) {
    expect(result.current.earlier?.pinned).toEqual(orders);
    transport.mockResolvedValueOnce(page([event], event.seq !== 1));
    await load();
    expect(transport.mock.calls.at(-1)?.[0]).toBe(path + 'before_seq=' + before + '&limit=100');
    expect(result.current.events).toHaveLength(100);
    before = event.seq;
  }
  expect(result.current.earlier).toBeUndefined();
  expect(result.current.events).toEqual([...updates, ...tail]);
  transport.mockResolvedValueOnce({ thread, events: [] });
  await act(async () => result.current.refresh());
  expect(transport.mock.calls.at(-1)?.[0]).toBe(path + 'after_seq=190&limit=200');
  for (const [, init] of transport.mock.calls.slice(2)) expect(init.headers).toBeUndefined();
});

it.each([
  [orders[4], ...pair(97)],
  [...pair(51, { quantity_mt: '8' }), ...pair(97)],
  [...pair(51), ...pair(97, { status: 'confirmed', order_id: 'fake', limit_price_usd: '0.01' })],
  [...pair(51), ...pair(97, { status: 'rejected', order_id: 'fake' })],
  [...pair(51), ...pair(97, { artifact_id: 'card-1' })],
].map(events => ({ events })))('suspends every affected order and keeps the cursor on conflict (#$#)', async ({ events }) => {
  const { result, transport, load } = await open();
  const shown = result.current.events;
  transport.mockResolvedValueOnce(page(events)).mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce(page(orders, false));
  for (let attempt = 0; attempt < 2; attempt++) {
    await load();
    expect(result.current.earlier).toMatchObject({ before: 99, error: true });
    expect(result.current.events).toBe(shown);
    expect(result.current.conflictingOrders).toEqual(new Set(ids.map(seq => 'order-' + seq)));
  }
  await load();
  expect(result.current.conflictingOrders).toBeUndefined();
  expect(result.current.earlier).toBeUndefined();
});

it('still rejects a repeated proposal after a previous page covered both of its rows', async () => {
  const { result, transport, load } = await open();
  transport.mockResolvedValueOnce(page(pair(97))).mockResolvedValueOnce(page(pair(75, { proposal_id: 'order-97' })));
  await load();
  await load();
  expect(result.current.earlier).toMatchObject({ before: 97, error: true });
  expect(result.current.conflictingOrders?.has('order-97')).toBe(true);
});

it.each([true, false])('verifies all four settled orders on legacy fallback (same terms: %s)', async matching => {
  const { result, transport, load } = await open();
  transport.mockRejectedValueOnce(new DeskApiError('Old server', 422, 'INVALID_DESK_REQUEST'))
    .mockResolvedValueOnce({ thread, events: orders });
  for (const seq of ids) {
    transport.mockResolvedValueOnce({ proposal: {
      ...proposalRow('order-' + seq), event_id: row(seq + 1).id, total_value_usd: orderProposal().total_value_usd,
      status: 'confirmed', order_id: 'placed-' + seq, ...(!matching && seq === 51 && { quantity_mt: '999' }),
    } });
  }
  await load();
  expect(transport).toHaveBeenCalledTimes(8);
  for (const [, init] of transport.mock.calls.slice(2)) expect(init.headers).toBeUndefined();
  if (!matching) {
    expect(result.current.earlier).toMatchObject({ before: 99, error: true });
    expect(result.current.conflictingOrders?.size).toBe(4);
    expect(result.current.events).toEqual([...orders, ...tail]);
    return;
  }
  expect(result.current.earlier).toBeUndefined();
  expect(result.current.events.filter(event => event.artifacts.length).map(event => event.artifacts[0]))
    .toEqual(ids.map(seq => pair(seq, { status: 'confirmed', order_id: 'placed-' + seq })[1].artifacts[0]));
});

it('rejects a malformed alias before optional card filtering can hide it', async () => {
  const { result, transport, load } = await open();
  const alias = { artifact_type: 'order_proposal', artifact_id: 'extra', proposal_id: 'order-11' };
  const answer = { ...orders[7], artifacts: [...orders[7].artifacts, alias] };
  transport.mockResolvedValueOnce({ ...page([]), events: [answer] });
  await load();
  expect(result.current.earlier).toMatchObject({ before: 99, error: true });
  expect(result.current.conflictingOrders?.size).toBe(4);
});

it('ignores an outstanding page after the account closes', async () => {
  const { result, transport, account } = await open();
  let finish!: (response: unknown) => void;
  transport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const shown = result.current.events;
  await act(async () => {
    result.current.earlier!.load();
    account.active = false;
    finish(page(orders, false));
  });
  expect(result.current.events).toBe(shown);
  expect(result.current.earlier?.before).toBe(99);
});
