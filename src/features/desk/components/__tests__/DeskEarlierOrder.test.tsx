import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as config from '../../../../services/config';
import { capabilities, clarification, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { matchesEarlierOrder } from '../../api/earlierOrder';
import type { DeskEvent } from '../../api/deskTypes';
import { useDeskThread } from '../../hooks/useDeskThread';
import { deskLiveStore } from '../../liveUpdates';
import { DeskSession } from '../DeskSession';

const thread = { id: 'thread-1', status: 'open', recent_history: true };
const path = '/desk/threads/thread-1/events?';
const recent = path + 'recent=true&limit=100';
const header = (init: RequestInit) => new Headers(init.headers).get('X-Desk-Earlier-Order');
const event = (seq: number) => deskEvent({ id: 'e-' + seq, seq, content: { text: 'Message ' + seq } });
const page = (events: DeskEvent[], has_earlier = true) => ({ thread, events, has_earlier, has_more: false });
const order = orderProposal();
const question = deskEvent({
  ...event(7), kind: 'user_text', turn_state: 'completed', content: { text: order.source_text },
});
const reply = { text: 'Review this draft', reply: 'Review this draft', reply_to: question.id };
const content = { ...reply, proposal_ids: [order.proposal_id] };
const answer = deskEvent({ ...event(8), artifacts: [order], content });
const pair = [question, answer];
const tail = Array.from({ length: 98 }, (_, i) => event(9903 + i));
const response = { ...page(tail), earlier_order: pair };
const transportFor = () => vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(response);
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-desk-event-id]'));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('retains the clarification at 9902 beside the earlier order and pages before the full recent tail', async () => {
  const ask = clarification();
  const events = [event(9901), { ...event(9902), artifacts: [ask] }, ...tail];
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ ...page(events), earlier_order: pair, kept_recent: true })
    .mockResolvedValueOnce(page([event(9900)]));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const choice = await screen.findByRole('button', { name: ask.options[0] });
  expect(choice.closest('[data-desk-event-id]')?.getAttribute('data-desk-event-id')).toBe('e-9902');
  expect(choice).toHaveProperty('disabled', false);
  expect(screen.getByRole('button', { name: 'Earlier order' })).toBeTruthy();
  expect(rows()).toHaveLength(102);
  expect(transport.mock.calls.map(([url]) => url)).toEqual(['/desk/threads', recent]);
  fireEvent.click(screen.getByRole('button', { name: 'Show messages in between' }));
  await screen.findByText('Message 9900');
  expect(transport.mock.calls[2][0]).toBe(path + 'before_seq=9901&limit=100');
  expect(transport.mock.calls[2][1].headers).toBeUndefined();
  expect(screen.getByRole('button', { name: ask.options[0] })).toBe(choice);
});

it('opens 10,000 messages in one recent read and keeps the pair, gap, keyboard position and unsent text', async () => {
  let complete!: () => void;
  const waiting = new Promise<void>(resolve => { complete = resolve; });
  const transport = transportFor().mockImplementationOnce(async () => {
    await waiting;
    return page([event(9803), event(9902)]);
  });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const jump = await screen.findByRole('button', { name: 'Earlier order' });
  expect(rows()).toHaveLength(100);
  const [first, second, newestPage] = rows();
  const gap = screen.getByRole('button', { name: 'Show messages in between' });
  expect(gap.parentElement?.previousElementSibling).toBe(second);
  expect(gap.parentElement?.nextElementSibling).toBe(newestPage);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[1][0]).toBe(recent);
  expect(header(transport.mock.calls[1][1])).toBe('1');
  const draft = screen.getByLabelText('Message');
  fireEvent.change(draft, { target: { value: 'Keep this draft' } });
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 5000 } });
  scroll.mockClear();
  jump.focus();
  fireEvent.click(jump);
  expect(document.activeElement).toBe(first);
  expect(scroll.mock.contexts.at(-1)).toBe(first);
  expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
  const review = screen.getByRole('button', { name: 'Review and confirm' });
  review.focus();
  fireEvent.click(review);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(document.activeElement).toBe(review);
  gap.focus();
  fireEvent.click(gap);
  expect(gap.getAttribute('aria-busy')).toBe('true');
  expect(gap.contains(screen.getByText('Loading…'))).toBe(true);
  expect(document.activeElement).toBe(gap);
  fireEvent.click(gap);
  complete();
  await screen.findByText('Message 9902');
  expect(document.activeElement).toBe(rows()[3]);
  expect(rows().slice(0, 2)).toEqual([first, second]);
  expect(rows()[1]).toBe(second);
  expect(screen.getByRole('button', { name: 'Review and confirm' })).toBe(review);
  expect(draft).toHaveProperty('value', 'Keep this draft');
  fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
  expect(screen.getByRole('button', { name: 'Earlier order' })).toBeTruthy();
  expect(transport.mock.calls[2][0]).toBe(path + 'before_seq=9903&limit=100');
  expect(header(transport.mock.calls[2][1])).toBeNull();
  expect(transport).toHaveBeenCalledTimes(3);
});

it('reveals the order heading through keyboard resize until the reader moves', async () => {
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void) {}
    observe(target: Element) {
      if (target.querySelector(':scope > [role=log]')) resize = () => this.callback([{ target }]);
    }
    disconnect() {}
  });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  render(<DeskSession api={createDeskApi(transportFor())} capabilities={capabilities()} />);
  const jump = await screen.findByRole('button', { name: 'Earlier order' });
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, { clientHeight: { value: 88 }, scrollHeight: { value: 5000 } });
  const [question, answer] = rows();
  const header = answer.querySelector('section > header')!;
  vi.spyOn(question, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -200, 280, 100));
  vi.spyOn(header, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 72));
  jump.focus();
  fireEvent.click(jump);
  expect(document.activeElement).toBe(answer);
  expect(scroll.mock.contexts.at(-1)).toBe(header);
  expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
  scroll.mockClear();
  act(() => resize());
  expect(scroll.mock.contexts.at(-1)).toBe(header);
  viewport.scrollTop += 50;
  fireEvent.scroll(viewport);
  scroll.mockClear();
  act(() => resize());
  expect(scroll).not.toHaveBeenCalled();
});

it('keeps keyboard focus on the question when the final page only repeats the pair', async () => {
  const transport = transportFor().mockResolvedValueOnce(page([event(9)])).mockResolvedValueOnce(page(pair, false));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show messages in between' }));
  const before = await screen.findByRole('button', { name: 'Show earlier messages' });
  const [first, second] = rows();
  expect(before.parentElement?.nextElementSibling).toBe(first);
  before.focus();
  fireEvent.click(before);
  await waitFor(() => expect(before.isConnected).toBe(false));
  expect(document.activeElement === first).toBe(true);
  expect(rows().slice(0, 2)).toEqual([first, second]);
  expect(rows()).toHaveLength(101);
});

it('reconciles a split overlap once, using the true backward boundary while forward reads follow the tail', async () => {
  const placed = { ...answer, artifacts: [{ ...order, status: 'confirmed' as const, order_id: 'placed' }] };
  const transport = transportFor().mockResolvedValueOnce(page([event(10_005)], false))
    .mockResolvedValueOnce(page([placed, event(98)]))
    .mockResolvedValueOnce(page([question])).mockResolvedValueOnce(page([event(1)], false))
    .mockResolvedValueOnce(page([], false));
  const api = createDeskApi(transport);
  const { result } = renderHook(() => useDeskThread(api));
  await waitFor(() => expect(result.current.earlier?.before).toBe(9903));
  await act(async () => { await result.current.refresh(); });
  const last = result.current.events.at(-1);
  for (const before of [9903, 8, 7]) {
    expect(result.current.earlier?.before).toBe(before);
    await act(async () => { await result.current.earlier!.load(); });
  }
  expect(result.current.earlier).toBeUndefined();
  await act(async () => { await result.current.refresh(); });
  expect(result.current.events.at(-1)).toBe(last);
  expect(result.current.events.filter(row => row.id === question.id)).toHaveLength(1);
  expect(result.current.events.filter(row => row.id === answer.id)).toHaveLength(1);
  expect(result.current.events[2].artifacts[0]).toMatchObject({ status: 'confirmed', order_id: 'placed', quantity_mt: '2500' });
  expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual([
    path + 'after_seq=10000&limit=200', path + 'before_seq=9903&limit=100',
    path + 'before_seq=8&limit=100', path + 'before_seq=7&limit=100', path + 'after_seq=10005&limit=200',
  ]);
  for (const [, init] of transport.mock.calls.slice(2)) expect(header(init)).toBeNull();
});

it.each(['omitted', 'different ID', 'wrong pending terms'])('keeps the gap retryable after a response with %s', async fault => {
  const bad = fault === 'omitted' ? [] : [fault === 'different ID' ? { ...answer, id: 'other' }
    : { ...answer, artifacts: [{ ...order, quantity_mt: '300' }] }];
  const transport = transportFor().mockResolvedValueOnce(page([question, ...bad], false))
    .mockResolvedValueOnce(page(pair, false));
  const api = createDeskApi(transport);
  const { result } = renderHook(() => useDeskThread(api));
  await waitFor(() => expect(result.current.earlier?.before).toBe(9903));
  const original = result.current.events;
  await act(async () => { await result.current.earlier!.load(); });
  expect(result.current.earlier).toMatchObject({ before: 9903, error: true });
  expect(result.current.events).toBe(original);
  await act(async () => { await result.current.earlier!.load(); });
  expect(result.current.earlier).toBeUndefined();
  expect(result.current.events).toHaveLength(100);
});

it.each([
  ['another source', [{ ...question, content: { text: 'other source' } }, answer]],
  ['another client turn', [{ ...question, client_turn_id: 'other' }, answer]],
  ['introduced attachment', [{ ...question, content: { ...question.content, attached_untrusted_text: 'other' } }, answer]],
  ['different reply', [question, { ...answer, content: { ...content, reply_to: 'elsewhere' } }]],
  ['changed source text', [question, { ...answer, artifacts: [{ ...order, source_text: 'different' }] }]],
  ['changed settled terms', [question, { ...answer, artifacts: [
    { ...order, status: 'confirmed', order_id: 'placed', quantity_mt: '300' },
  ] }]],
  ['rejected with an order', [question, { ...answer, artifacts: [{ ...order, status: 'rejected', order_id: 'placed' }] }]],
  ['expired with an order', [question, { ...answer, artifacts: [{ ...order, status: 'expired', order_id: 'placed' }] }]],
  ['empty link', [question, { ...answer, artifacts: [{ ...order, status: 'confirmed', order_id: '  ' }] }]],
  ['missing proposal IDs', [question, { ...answer, content: reply }]],
  ['foreign proposal ID', [question, { ...answer, content: { ...content, proposal_ids: ['other'] } }]],
  ['mixed proposal IDs', [question, { ...answer, content: { ...content, proposal_ids: [order.proposal_id, 'other'] } }]],
  ['repeated artifact ID', [{ ...event(50), artifacts: [{ ...order, proposal_id: 'other' }] }]],
  ['second answer', [{ ...event(50), content: { ...reply } }]],
])('refuses a backward page carrying %s', (_, rows) => {
  expect(matchesEarlierOrder([question, answer], rows as DeskEvent[], 9903, true)).toBe(false);
});

it('dismisses an open review and blocks stale actions through a failed retry without dropping the draft', async () => {
  let complete!: () => void;
  const waiting = new Promise<void>(resolve => { complete = resolve; });
  const other = { ...event(90), artifacts: [{ ...order, artifact_id: 'other', quantity_mt: '3' }] };
  const transport = transportFor().mockImplementationOnce(async () => {
    await waiting;
    return page([other]);
  }).mockRejectedValueOnce(new DeskApiError('Unavailable', 503, null)).mockResolvedValueOnce(page(pair, false));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const gap = await screen.findByRole('button', { name: 'Show messages in between' });
  const field = screen.getByLabelText('Message');
  fireEvent.change(field, { target: { value: 'Keep my draft' } });
  const review = screen.getByRole('button', { name: 'Review and confirm' });
  const discard = screen.getByRole('button', { name: 'Discard' });
  fireEvent.click(gap);
  fireEvent.click(review);
  expect(screen.getByRole('dialog')).toBeTruthy();
  await act(async () => complete());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getAllByTestId('artifact-order-proposal')).toHaveLength(1);
  expect(screen.getByText(i18n.t('desk:errors.orderTermsChanged'))).toBeTruthy();
  expect(review).toHaveProperty('disabled', true);
  expect(discard).toHaveProperty('disabled', true);
  fireEvent.click(review);
  fireEvent.click(discard);
  expect(transport).toHaveBeenCalledTimes(3);
  await act(async () => { fireEvent.click(gap); });
  expect(review).toHaveProperty('disabled', true);
  expect(discard).toHaveProperty('disabled', true);
  await act(async () => { fireEvent.click(gap); });
  expect(review).toHaveProperty('disabled', false);
  expect(discard).toHaveProperty('disabled', false);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(field).toHaveProperty('value', 'Keep my draft');
  expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(3).fill(path + 'before_seq=9903&limit=100'));
});

it('keeps a normal pending review available after an interrupted history request', async () => {
  const transport = transportFor().mockRejectedValueOnce(new DeskApiError('Unavailable', 503, null));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show messages in between' }));
  await screen.findByText(i18n.t('desk:feed.earlierError'));
  expect(screen.getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', false);
  expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', false);
});

it.each(['pending', 'rejected', 'expired'] as const)('retains a %s recovery warning on a matching overlap', async status => {
  const flagged = { ...answer, artifacts: [{ ...order, status, order_recovery_required: true }] };
  const transport = transportFor().mockResolvedValueOnce(page([question, flagged], false));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show messages in between' }));
  await screen.findByText(i18n.t('desk:proposal.unlinked'));
  expect(screen.getByRole('button', { name: 'Refresh status' })).toBeTruthy();
  expect(screen.queryByText(i18n.t('desk:feed.earlierError'))).toBeNull();
  expect(transport).toHaveBeenCalledTimes(3);
});

it('rechecks the overlap when the backward cursor lands on an older instance', async () => {
  const transport = transportFor().mockRejectedValueOnce(new DeskApiError('Old server', 422, 'INVALID_DESK_REQUEST'))
    .mockResolvedValueOnce({ thread, events: [] }).mockResolvedValueOnce({ thread, events: pair })
    .mockResolvedValueOnce({ proposal: {
      ...proposalRow(order.proposal_id), event_id: answer.id, status: 'rejected',
    } });
  const api = createDeskApi(transport);
  const { result } = renderHook(() => useDeskThread(api));
  await waitFor(() => expect(result.current.earlier?.before).toBe(9903));
  await act(async () => { await result.current.earlier!.load(); });
  expect(result.current.earlier).toBeUndefined();
  expect(result.current.events[1].artifacts[0]).toMatchObject({ status: 'rejected', quantity_mt: order.quantity_mt });
  expect(transport.mock.calls.at(-1)?.[0]).toBe('/desk/proposals/proposal-1');
  for (const [, init] of transport.mock.calls.slice(2)) expect(header(init)).toBeNull();
});

it('keeps the source question with its order when interleaved alerts push it outside the initial slice', async () => {
  const alerts = Array.from({ length: 4 }, (_, i) => deskEvent({
    id: 'alert-' + i, thread_id: 'news', seq: i + 1, created_at: '2026-12-04T01:00:00Z',
    kind: 'proactive_card', mode: 'proactive', content: { text: 'Alert ' + i },
  }));
  deskLiveStore.addFeedEvents(alerts);
  render(<DeskSession api={createDeskApi(transportFor())} capabilities={capabilities()} />);
  const source = await screen.findByText(order.source_text, { selector: '.desk-user p' });
  const review = screen.getByRole('button', { name: 'Review and confirm' });
  fireEvent.click(review);
  const focused = document.activeElement;
  act(() => deskLiveStore.addFeedEvents([{ ...alerts[0], id: 'later', seq: 5 }]));
  expect(screen.getByText(order.source_text, { selector: '.desk-user p' })).toBe(source);
  expect(document.activeElement).toBe(focused);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  act(() => deskLiveStore.applyProposal({ ...proposalRow(order.proposal_id), status: 'confirmed', order_id: 'placed' }));
  expect(screen.queryByRole('button', { name: 'Earlier order' })).toBeNull();
  expect(screen.getByText('Order ID: placed')).toBeTruthy();
});

it.each([
  { earlier_order: null },
  { earlier_order: [question] },
  { earlier_order: [question, { ...answer, content: reply }] },
  { earlier_order: [question, { ...answer, content: { ...reply, proposal_ids: [order.proposal_id, 'other'] } }] },
  { earlier_order: [question, { ...answer, content: { ...reply, proposal_ids: ['foreign'] } }] },
  { max_event_page_size: '100' },
  { thread: { ...thread, title: 4 } },
  { earlier_order: [question, { ...answer, id: question.id }] },
  { earlier_order: [question, { ...answer, thread_id: 'other' }] },
  { earlier_order: [question, { ...answer, seq: 11 }] },
  { earlier_order: [question, { ...answer, content: { ...answer.content, reply_to: 'foreign' } }] },
  { earlier_order: [{ ...question, turn_state: 'running' }, answer] },
  { earlier_order: [{ ...question, content: { ...question.content, attached_untrusted_text: 'quoted' } }, answer] },
  { earlier_order: [question, { ...answer, artifacts: [{ ...order, status: 'rejected' }] }] },
  { earlier_order: [question, { ...answer, artifacts: [{ ...order, order_id: 'already-placed' }] }] },
  { earlier_order: [question, { ...answer, artifacts: [{ ...order, quantity_mt: 2500 }] }] },
  { earlier_order: [question, { ...answer, artifacts: [order, order] }] },
  { events: [{ ...event(9000), id: answer.id }] },
  { events: [event(6)] },
  { events: [{ ...event(9000), content: { text: {} } }] },
  { events: [{ ...event(9000), content: { attached_untrusted_text: {} } }] },
  { events: [{ ...event(9000), content: [] }] },
  { events: [event(9999), event(9999)] },
  { events: [{ ...event(9000), artifacts: [order] }] },
  { events: [event(9902), ...tail] },
  { has_earlier: false },
  { has_more: true },
])('replays the full thread on a malformed earlier-order response %#', async fault => {
  const transport = vi.fn().mockResolvedValueOnce({ ...response, ...fault })
    .mockResolvedValueOnce({ thread, events: [event(1)], has_more: true })
    .mockResolvedValueOnce({ thread, events: [event(4)], has_more: false });
  const result = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(result).toEqual({ thread, events: [event(1), event(4)], hasEarlier: false });
  expect(transport.mock.calls.map(([url]) => url)).toEqual([recent, path + 'limit=200', path + 'after_seq=1&limit=200']);
  expect(header(transport.mock.calls[1][1])).toBeNull();
});

it('sends the history opt-in to the configured API on a separate host', async () => {
  vi.spyOn(config, 'API_URL', 'get').mockReturnValue('https://api.example.invalid/api');
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(response));
  vi.stubGlobal('fetch', fetch);
  const result = await createDeskApi().threads.recent(thread.id, undefined, true);
  expect(result.earlierOrder).toEqual(pair);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe('https://api.example.invalid/api' + recent);
  expect(header(fetch.mock.calls[0][1])).toBe('1');
});

it('retries a blocked preflight once with the ordinary recent read', async () => {
  const transport = vi.fn().mockRejectedValueOnce(new TypeError('Blocked header'))
    .mockResolvedValueOnce(page([event(19)]));
  const result = await createDeskApi(transport).threads.recent(thread.id, undefined, true);
  expect(result.events).toEqual([event(19)]);
  expect(transport.mock.calls.map(([url, init]) => [url, header(init)])).toEqual([[recent, '1'], [recent, null]]);
});

it('stops after one header-free fallback even when the network is offline', async () => {
  const error = new TypeError('Offline');
  const transport = vi.fn().mockRejectedValue(error);
  await expect(createDeskApi(transport).threads.recent(thread.id, undefined, true)).rejects.toBe(error);
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([403, 408, 503])('does not retry a %s response without the header', async status => {
  const error = new DeskApiError('Refused', status, 'REQUEST_FAILED');
  const transport = vi.fn().mockRejectedValue(error);
  await expect(createDeskApi(transport).threads.recent(thread.id, undefined, true)).rejects.toBe(error);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('does not start the fallback if the reader left the chat', async () => {
  const controller = new AbortController();
  const transport = vi.fn().mockImplementation(async () => {
    controller.abort();
    throw new TypeError('Failed fetch');
  });
  await expect(createDeskApi(transport).threads.recent(thread.id, controller.signal, true))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(transport).toHaveBeenCalledTimes(1);
});
