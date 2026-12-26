import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { capabilities, deskEvent, mandateProposal, orderProposal } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, MandateProposalArtifact } from '../../api/deskTypes';
import { DeskSession } from '../../components/DeskSession';
import { deskLiveStore } from '../../liveUpdates';
import { useDeskThread } from '../useDeskThread';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  deskLiveStore.clear();
});

const thread = { id: 'thread-1', status: 'open' };
const active = mandateProposal({ status: 'active', mandate_id: 'rule', updated_at: '2026-12-11T12:34:56.001001Z' });
const paused = { ...active, status: 'paused' as const, updated_at: '2026-12-11T12:34:56.001002Z' };
const revoked = { ...active, status: 'revoked' as const, updated_at: '2026-12-11T12:34:56.001003Z' };
const event = (seq: number, card: MandateProposalArtifact) => deskEvent({ seq, id: String(seq), artifacts: [card] });
const page = (...events: DeskEvent[]) => ({ thread, events, has_more: true, max_event_page_size: 1_000 });
const transportFor = (...events: DeskEvent[]) => vi.fn()
  .mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce({ thread, events });
const invalidate = () => act(async () => deskLiveStore.invalidate('mandates'));

it('closes an obsolete review from one narrow history read without changing an unsent message', async () => {
  const transport = transportFor(event(3, mandateProposal()), deskEvent({ seq: 10_000 }))
    .mockResolvedValueOnce(page(event(3, paused)));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ proactive_enabled: true })} />);
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'My follow-up' } });
  fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  await invalidate();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('artifact-mandate-proposal').querySelector('[data-status="paused"]')).toBeTruthy();
  expect(screen.getByDisplayValue('My follow-up')).toBeTruthy();
  expect(transport.mock.calls.slice(2).map(([path]) => path)).toEqual(['/desk/threads/thread-1/events?after_seq=2&limit=1']);
});

async function open(...events: DeskEvent[]) {
  const transport = transportFor(...events);
  const api = createDeskApi(transport);
  const hook = renderHook(() => useDeskThread(api));
  await waitFor(() => expect(hook.result.current.loadState).toBe('ready'));
  transport.mockClear();
  return { ...hook, transport };
}

it('groups neighboring cards, preserves immutable fields and leaves the forward cursor alone', async () => {
  const second = mandateProposal({ artifact_id: 'second' });
  const row = event(7, active);
  const order = orderProposal();
  row.artifacts.push(order);
  const later = deskEvent({ seq: 8000, id: 'last' });
  const { transport, result } = await open(row, event(9, second), later);
  // In a legacy thread only the mounted order card can verify this draft.
  const unchecked = result.current.events[0].artifacts[1];
  expect(unchecked).toEqual({ ...order, status: 'unknown', accepts_orders: false, executable_market: false });
  expect(order.status).toBe('pending');
  const middle = deskEvent({ seq: 8, id: 'unrelated' });
  const update = event(7, { ...paused, max_order_qty_mt: '1' });
  update.content = { text: 'Different message' };
  update.artifacts.push(orderProposal({ status: 'confirmed' }));
  transport.mockResolvedValueOnce(page(update, middle, event(9, { ...second, status: 'expired' })))
    .mockResolvedValueOnce({ thread, events: [] });
  await invalidate();
  expect(result.current.events).toEqual([
    { ...row, artifacts: [paused, unchecked] }, event(9, { ...second, status: 'expired' }), later,
  ]);
  expect(result.current.events[0].artifacts[1]).toBe(unchecked);
  await act(async () => result.current.refresh());
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    '/desk/threads/thread-1/events?after_seq=6&limit=3',
    '/desk/threads/thread-1/events?after_seq=8000&limit=200',
  ]);
});

it('ignores invalidations without live rules or drafts, including after a terminal result', async () => {
  const { transport } = await open(deskEvent(), event(2, revoked), event(3, active));
  transport.mockResolvedValueOnce(page(event(3, revoked)));
  await invalidate();
  await invalidate();
  expect(transport).toHaveBeenCalledTimes(1);
});

it('limits sparse reads and rotates without following pages to the end', async () => {
  const history = Array.from({ length: 12 }, (_, index) => event(20 * index + 1,
    mandateProposal({ artifact_id: 'draft-' + index })));
  const { transport } = await open(...history);
  const requested = new Set<number>();
  transport.mockImplementation(async (path: string) => {
    const params = new URL(path, 'https://example.test').searchParams;
    const first = Number(params.get('after_seq')) + 1;
    requested.add(first);
    return page(history.find((item) => item.seq === first)!);
  });
  await invalidate();
  expect(transport).toHaveBeenCalledTimes(8);
  await invalidate();
  expect(requested).toEqual(new Set(history.map((item) => item.seq)));
  expect(transport.mock.calls.every(([path]) => path.endsWith('&limit=1'))).toBe(true);
});

it('continues past an unavailable range and keeps the old card for the next refresh', async () => {
  const other = { ...active, mandate_id: 'second', artifact_id: 'card-2' };
  const { result, transport } = await open(event(7, active), event(525, other));
  const cancelled = { ...other, status: 'revoked' as const };
  transport.mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(page(event(525, cancelled)))
    .mockResolvedValueOnce(page(event(7, paused)));
  await invalidate();
  expect(result.current.events).toEqual([event(7, active), event(525, cancelled)]);
  await invalidate();
  expect(result.current.events).toEqual([event(7, paused), event(525, cancelled)]);
  expect(transport).toHaveBeenCalledTimes(3);
});

it('ignores unrelated, malformed or older projections', async () => {
  const target = event(7, paused);
  const { transport, result } = await open(target);
  for (const change of [
    { ...event(7, revoked), id: 'unrelated' },
    { ...event(7, revoked), thread_id: 'other' },
    { ...event(7, revoked), seq: 8 },
    event(7, { ...revoked, artifact_id: 'another' }),
    event(7, { ...revoked, mandate_id: 'another' }),
    event(7, { ...revoked, kind: 'supplier_quote_rule' }),
    event(7, { ...revoked, status: 'unexpected' as 'revoked' }),
    event(7, { ...revoked, updated_at: 'tomorrow' }),
    event(7, active),
  ]) {
    transport.mockResolvedValueOnce(page(change));
    await invalidate();
    expect(result.current.events[0]).toBe(target);
  }
});

it('checks a visible tab even without SSE and coalesces a normal reconnect', async () => {
  const { transport, result } = await open(event(7, active));
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const visibility = () => document.dispatchEvent(new Event('visibilitychange'));
  transport.mockResolvedValueOnce({ thread, events: [] })
    .mockResolvedValueOnce(page(event(7, paused))).mockResolvedValueOnce(page(event(7, revoked)));
  visibility();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(transport).not.toHaveBeenCalled();
  hidden.mockReturnValue(false);
  visibility();
  await invalidate();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(result.current.events[0].artifacts).toEqual([paused]);
  // One tail read for new replies and one narrow update for the existing rule.
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    '/desk/threads/thread-1/events?after_seq=7&limit=200',
    '/desk/threads/thread-1/events?after_seq=6&limit=1',
  ]);
  visibility();
  await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
  expect(result.current.events[0].artifacts).toEqual([revoked]);
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each(['new read', 'sign-in', 'unmount'])('drops a delayed response after %s', async (reason) => {
  const { transport, result, unmount } = await open(event(7, active));
  let finish!: (response: ReturnType<typeof page>) => void;
  transport.mockImplementationOnce(() => new Promise((done) => { finish = done; }))
    .mockResolvedValueOnce(page(event(7, paused)));
  await invalidate();
  if (reason === 'new read') await invalidate();
  if (reason === 'unmount') unmount();
  if (reason === 'sign-in') {
    const next = auth.getAuthGeneration() + 1;
    vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(next);
  }
  await act(async () => finish(page(event(7, revoked))));
  if (reason === 'unmount') expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
  expect(result.current.events[0].artifacts).toEqual([reason === 'new read' ? paused : active]);
});

async function confirmWithFailure(error: Error, read: () => Promise<unknown>) {
  const transport = transportFor(
    event(3, mandateProposal({ artifact_id: 'other', label: 'Earlier draft' })),
    event(8, mandateProposal()), deskEvent({ seq: 10_000 }),
  ).mockRejectedValueOnce(error).mockImplementationOnce(read);
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ proactive_enabled: true })} />);
  const field = await screen.findByLabelText('Message');
  fireEvent.change(field, { target: { value: 'Keep my draft' } });
  const card = screen.getAllByTestId('artifact-mandate-proposal')[1];
  fireEvent.click(within(card).getByRole('button', { name: 'Activate mandate' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Activate mandate' }));
  return { transport, card };
}

it('reads only the submitted mandate after a lost activation and never repeats the write', async () => {
  const { card, transport } = await confirmWithFailure(new TypeError('Disconnected'), async () => page(event(8, active)));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(card.querySelector('[data-status="active"]')).toBeTruthy();
  expect(within(card).getByRole('status')).toBe(document.activeElement);
  expect(screen.getByDisplayValue('Keep my draft')).toBeTruthy();
  expect(transport.mock.calls.slice(2).map(([path]) => path)).toEqual([
    '/desk/mandates', '/desk/threads/thread-1/events?after_seq=7&limit=1',
  ]);
});

it('keeps an unresolved activation visible after the user closes review', async () => {
  const { card, transport } = await confirmWithFailure(new DeskApiError('Timeout', 504, null), async () => {
    throw new TypeError('Still offline');
  });
  const warning = await screen.findByRole('alert');
  expect(warning.textContent).toContain('Orders & Mandates');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(card).getByRole('alert').textContent).toContain('Orders & Mandates');
  expect(transport).toHaveBeenCalledTimes(4);
});

it('keeps an explicit refusal distinct from a missing response', async () => {
  const { transport } = await confirmWithFailure(new DeskApiError('Not allowed', 403, null), async () => page());
  expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('desk:errors.forbidden'));
  expect(transport).toHaveBeenCalledTimes(3);
});

it('stops waiting after four seconds if the confirmation status read stalls', async () => {
  const { transport, result } = await open(event(3, mandateProposal()));
  vi.useFakeTimers();
  transport.mockImplementationOnce((_path, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const read = result.current.checkMandate('artifact-mandate-1');
  const signal = transport.mock.calls[0][1].signal;
  await vi.advanceTimersByTimeAsync(3999);
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await read;
  expect(signal.aborted).toBe(true);
  expect(transport).toHaveBeenCalledOnce();
});
