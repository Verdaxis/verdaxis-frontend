import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, clarification, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import type { DeskEvent } from '../../api/deskTypes';
import { deskLiveStore } from '../../liveUpdates';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  vi.restoreAllMocks();
});

const thread = { id: 'thread-1', status: 'open', recent_history: true };
const message = (seq: number) => deskEvent({ id: 'm' + seq, seq, content: { text: 'Message ' + seq } });
const page = (events: DeskEvent[], has_earlier = true) => ({ thread, events, has_earlier, has_more: false });
function order(seq: number) {
  const card = orderProposal({ artifact_id: 'a' + seq, proposal_id: 'p' + seq });
  const source = deskEvent({
    ...message(seq), kind: 'user_text', turn_state: 'completed', content: { text: card.source_text },
  });
  const reply = { text: 'Review', reply: 'Review', reply_to: source.id, proposal_ids: [card.proposal_id] };
  return [source, deskEvent({ ...message(seq + 1), artifacts: [card], content: reply })];
}

const start = (earlier_order: DeskEvent[]) => vi.fn().mockResolvedValueOnce({ threads: [thread] })
  .mockResolvedValueOnce({ ...page([message(90), message(91)]), earlier_order });
const row = (seq: number) => document.querySelector<HTMLElement>(`[data-desk-event-id="m${seq}"]`)!;
const between = () => screen.getByRole('button', { name: 'Show messages in between' });
const latest = () => screen.getByRole('button', { name: 'Jump to latest' });

it.each([1, 4])('avoids a duplicate read for a complete chat (earlier order count %i)', async count => {
  const earlier_order = Array.from({ length: count }, (_, i) => order(1 + 2 * i)).flat();
  const events = Array.from({ length: 100 }, (_, i) => message(earlier_order.length + i + 1));
  events[1].artifacts = [clarification()];
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ ...page(events), earlier_order, kept_recent: true });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const jump = await screen.findByRole('button', { name: count === 1 ? 'Earlier order' : '4 earlier orders' });
  expect(document.querySelectorAll('[data-desk-event-id]')).toHaveLength(100 + 2 * count);
  expect(screen.queryByRole('button', { name: /Show (earlier messages|messages in between)/ })).toBeNull();
  fireEvent.click(jump);
  expect(document.activeElement).toBe(row(1));
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([true, false])('closes the final gap only after resolving any conflict (disputed %s)', async disputed => {
  const pair = order(1);
  const transport = start(pair);
  if (disputed) {
    transport.mockResolvedValueOnce(page([{ ...pair[0], content: { text: 'Changed' } }, pair[1]], false));
  }
  transport.mockResolvedValueOnce(page(Array.from({ length: 87 }, (_, i) => message(i + 3))))
    .mockResolvedValueOnce(page(pair, false));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const control = await screen.findByRole('button', { name: 'Show messages in between' });
  const review = within(row(2)).getByRole('button', { name: 'Review and confirm' });
  control.focus();
  if (disputed) await act(async () => { fireEvent.click(control); });
  await act(async () => { fireEvent.click(control); });
  expect(document.activeElement).toBe(row(89));
  expect(control.isConnected).toBe(disputed);
  if (disputed) {
    expect(review).toHaveProperty('disabled', true);
    control.focus();
    await act(async () => { fireEvent.click(control); });
    expect(control.isConnected).toBe(false);
    expect(document.activeElement).toBe(row(1));
  }
  expect(review).toHaveProperty('disabled', false);
  expect(transport).toHaveBeenCalledTimes(disputed ? 5 : 3);
});

it('keeps one shortcut and moves to the first remaining order as earlier orders settle', async () => {
  const transport = start([7, 9, 25, 60].flatMap(order));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const jump = await screen.findByRole('button', { name: '4 earlier orders' });
  expect(document.querySelectorAll('.desk-latest')).toHaveLength(1);
  expect(jump.hasAttribute('aria-describedby')).toBe(false);
  expect(screen.getAllByText('Messages not loaded yet')).toHaveLength(2);
  expect(row(8).nextElementSibling).toBe(row(9));
  expect(between().parentElement?.previousElementSibling).toBe(row(61));
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 5000 } });
  const draft = screen.getByLabelText('Message');
  fireEvent.change(draft, { target: { value: 'Keep my draft' } });
  jump.focus();
  act(() => deskLiveStore.applyProposal({ ...proposalRow('p7'), status: 'confirmed', order_id: 'placed' }));
  expect(document.activeElement).toBe(jump);
  expect(screen.getByRole('button', { name: '3 earlier orders' })).toBe(jump);
  fireEvent.click(jump);
  expect(document.activeElement).toBe(row(9));
  const review = within(row(10)).getByRole('button', { name: 'Review and confirm' });
  review.focus();
  fireEvent.click(review);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(document.activeElement).toBe(review);
  act(() => {
    deskLiveStore.applyProposal({ ...proposalRow('p9'), status: 'rejected' });
    deskLiveStore.applyProposal({ ...proposalRow('p25'), status: 'expired' });
  });
  fireEvent.click(latest());
  fireEvent.click(screen.getByRole('button', { name: 'Earlier order' }));
  expect(document.activeElement).toBe(row(60));
  fireEvent.click(latest());
  const last = screen.getByRole('button', { name: 'Earlier order', description: 'B30' });
  last.focus();
  act(() => deskLiveStore.applyProposal({ ...proposalRow('p60'), status: 'confirmed', order_id: 'last' }));
  expect(screen.queryByRole('button', { name: 'Earlier order' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('log').lastElementChild);
  expect(draft).toHaveProperty('value', 'Keep my draft');
  expect(transport).toHaveBeenCalledTimes(2);
});

it('advances a split overlap before the question, keeping keyboard focus for duplicate-only pages', async () => {
  const first = order(7);
  const second = order(40);
  const settled = { ...second[1], artifacts: [orderProposal({
    artifact_id: 'a40', proposal_id: 'p40', status: 'confirmed', order_id: 'placed',
  })] };
  const transport = start([...first, ...second])
    .mockResolvedValueOnce(page([settled]))
    .mockResolvedValueOnce(page([second[0]]))
    .mockResolvedValueOnce(page([message(9), message(39)]))
    .mockResolvedValueOnce(page(first, false));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByRole('button', { name: '2 earlier orders' });
  const control = between();
  const source = row(40);
  const answer = row(41);
  const viewport = screen.getByRole('log').parentElement!;
  const buttonTop = vi.spyOn(control, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 300, 200, 44));
  viewport.scrollTop = 1500;
  control.focus();
  fireEvent.click(control);
  buttonTop.mockReturnValue(new DOMRect(0, -300, 200, 44));
  await screen.findByText('Order ID: placed');
  expect(screen.getByRole('button', { name: 'Earlier order' })).toBeTruthy();
  expect(control.parentElement?.nextElementSibling).toBe(source);
  expect(screen.queryByText('Messages not loaded yet')).toBeNull();
  expect(document.activeElement).toBe(control);
  expect(viewport.scrollTop).toBe(900);
  fireEvent.click(control);
  await waitFor(() => expect(control.getAttribute('aria-busy')).toBe('false'));
  expect(document.activeElement).toBe(control);
  expect(source.nextElementSibling).toBe(answer);
  fireEvent.click(control);
  await screen.findByText('Message 39');
  expect(document.activeElement).toBe(row(39));
  expect(screen.getByRole('button', { name: 'Show earlier messages' }).parentElement?.nextElementSibling).toBe(row(7));
  control.focus();
  fireEvent.click(control);
  await waitFor(() => expect(control.isConnected).toBe(false));
  expect(row(40)).toBe(source);
  expect(row(41)).toBe(answer);
  expect(document.activeElement).toBe(row(7));
  expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(
    [90, 41, 40, 9].map(seq => '/desk/threads/thread-1/events?before_seq=' + seq + '&limit=100'),
  );
});

const secondCard = (changes: Partial<ReturnType<typeof orderProposal>>) => ({
  ...order(40)[1],
  artifacts: [orderProposal({ artifact_id: 'a40', proposal_id: 'p40', ...changes })],
});

it.each(['before', 'after'])('keeps a recovery hint or receipt that arrives %s expired history', async when => {
  const expires_at = '2026-12-20T00:00:00Z';
  const second = secondCard({ expires_at });
  const older = secondCard({ expires_at, status: 'expired' });
  const transport = start([...order(7), order(40)[0], second]).mockResolvedValueOnce(page([older]));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByRole('button', { name: '2 earlier orders' });
  act(() => { deskLiveStore.applyProposal({ ...proposalRow('p7'), status: 'rejected' }); });
  const stored = { ...proposalRow('p40'), event_id: second.id, expires_at, total_value_usd: orderProposal().total_value_usd };
  const flag = () => act(() => {
    deskLiveStore.applyProposal({ ...stored, status: 'expired', order_recovery_required: true });
  });
  if (when === 'before') flag();
  await act(async () => { fireEvent.click(between()); });
  if (when === 'after') flag();
  expect(within(row(41)).getByText(i18n.t('desk:proposal.unlinked'))).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Earlier order' })).toBeTruthy();
  act(() => { deskLiveStore.applyProposal({ ...stored, status: 'confirmed', order_id: 'placed' }); });
  expect(within(row(41)).getByText('Order ID: placed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Earlier order' })).toBeNull();
  expect(transport.mock.calls).toHaveLength(3);
});

it('keeps a receipt even when expired history arrives later', async () => {
  const expires_at = '2026-12-20T00:00:00Z';
  const second = secondCard({ expires_at });
  const transport = start([...order(7), order(40)[0], second])
    .mockResolvedValueOnce(page([secondCard({ expires_at, status: 'expired' })]));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByRole('button', { name: '2 earlier orders' });
  act(() => { deskLiveStore.applyProposal({
    ...proposalRow('p40'), event_id: second.id, expires_at, total_value_usd: orderProposal().total_value_usd,
    status: 'confirmed', order_id: 'placed',
  }); });
  expect(within(row(41)).getByText('Order ID: placed')).toBeTruthy();
  await act(async () => { fireEvent.click(between()); });
  expect(within(row(41)).getByText('Order ID: placed')).toBeTruthy();
  expect(transport.mock.calls).toHaveLength(3);
});

it('keeps actions suspended until a shorter retry reaches the disputed terms', async () => {
  const transport = start([7, 40].flatMap(order))
    .mockResolvedValueOnce(page([secondCard({ quantity_mt: '50000' })]))
    .mockResolvedValueOnce(page([message(89)]))
    .mockResolvedValueOnce(page(order(40)));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByRole('button', { name: '2 earlier orders' });
  for (const disabled of [true, true, false]) {
    await act(async () => { fireEvent.click(between()); });
    for (const name of ['Review and confirm', 'Discard']) {
      expect(within(row(41)).getByRole('button', { name })).toHaveProperty('disabled', disabled);
    }
  }
  expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(
    [90, 90, 89].map(seq => '/desk/threads/thread-1/events?before_seq=' + seq + '&limit=100'),
  );
});

it.each(['shortcut', 'composer'])('preserves keyboard focus when the final backward page removes the shortcut (%s)', async focus => {
  const pairs = [7, 40].flatMap(order);
  let finish!: (value: ReturnType<typeof page>) => void;
  const transport = start(pairs).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const jump = await screen.findByRole('button', { name: '2 earlier orders' });
  const button = between();
  const log = screen.getByRole('log');
  const field = screen.getByLabelText('Message');
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute('aria-busy')).toBe('true');
  // The reader returned to the latest message while the read was pending.
  if (focus === 'shortcut') jump.focus();
  else field.focus();
  await act(async () => { finish(page([message(1), ...pairs, message(89)], false)); });
  expect(jump.isConnected).toBe(false);
  expect(document.activeElement).toBe(focus === 'shortcut' ? log.lastElementChild : field);
  expect(transport.mock.calls).toHaveLength(3);
});
