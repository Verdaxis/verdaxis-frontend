import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authToken';
import { deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { useDeskThread } from '../useDeskThread';

const thread = { id: 'thread-1', title: 'Chat', status: 'open' as const, created_at: '', updated_at: '', recent_history: true };
const events = (...sequences: number[]) => sequences.map((seq) => deskEvent({ seq, id: 'e-' + seq }));
const page = (earlier: boolean, ...seq: number[]) => ({ thread, events: events(...seq), has_earlier: earlier, has_more: false });
const path = '/desk/threads/thread-1/events?';
const recent = path + 'recent=true&limit=100';
const full = path + 'limit=200';
const unsupported = () => new DeskApiError('Old server', 422, 'INVALID_DESK_REQUEST');
const orderEvent = (seq: number) => deskEvent({
  id: 'e-' + seq, seq, artifacts: [orderProposal({ proposal_id: 'p-' + seq, artifact_id: 'a-' + seq })],
});
const storedOrder = (seq: number, status: string) => ({
  proposal: {
    ...proposalRow('p-' + seq), event_id: 'e-' + seq, status,
    total_value_usd: orderProposal().total_value_usd, executable_market: true,
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function openRecent() {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(page(true, 101, 204));
  const api = createDeskApi(transport);
  const hook = renderHook(() => useDeskThread(api));
  await waitFor(() => expect(hook.result.current.loadState).toBe('ready'));
  expect(transport.mock.calls.map(([url]) => url)).toEqual(['/desk/threads', recent]);
  return { ...hook, api, transport };
}

afterEach(() => vi.restoreAllMocks());

describe('useDeskThread earlier messages', () => {
  it('shares one pending read and keeps new messages and their forward cursor when prepending', async () => {
    const { result, transport } = await openRecent();
    const pending = deferred<unknown>();
    transport.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ thread, events: events(208) })
      .mockResolvedValueOnce(page(false, 1))
      .mockResolvedValueOnce({ thread, events: [] });

    expect(result.current.earlier).toMatchObject({ before: 101, loading: false, error: false });
    act(() => {
      result.current.earlier!.load();
      result.current.earlier!.load();
    });
    expect(result.current.earlier?.loading).toBe(true);
    expect(transport).toHaveBeenCalledTimes(3);
    await act(async () => { await result.current.refresh(); });
    const latest = result.current.events.at(-1);
    await act(async () => { pending.resolve(page(true, 8, 64)); });
    expect(result.current.events).toEqual(events(8, 64, 101, 204, 208));
    expect(result.current.events.at(-1)).toBe(latest);
    expect(result.current.earlier).toMatchObject({ before: 8, loading: false, error: false });

    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.events).toEqual(events(1, 8, 64, 101, 204, 208));
    expect(result.current.earlier).toBeUndefined();
    await act(async () => { await result.current.refresh(); });
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual([
      path + 'before_seq=101&limit=100', path + 'after_seq=204&limit=200',
      path + 'before_seq=8&limit=100', path + 'after_seq=208&limit=200',
    ]);
  });

  it.each(['offline', 'empty'])('keeps the same cursor after an %s page', async problem => {
    const { result, transport } = await openRecent();
    if (problem === 'offline') transport.mockRejectedValueOnce(new TypeError('offline'));
    else transport.mockResolvedValueOnce(page(false));
    transport.mockResolvedValueOnce(page(false, 7));
    const shown = result.current.events;
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.loadState).toBe('ready');
    expect(result.current.events).toBe(shown);
    expect(result.current.earlier).toMatchObject({ before: 101, loading: false, error: true });
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.events).toEqual(events(7, 101, 204));
    expect(result.current.earlier).toBeUndefined();
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(2).fill(path + 'before_seq=101&limit=100'));
  });

  it('falls back on an older server without replacing new replies or duplicating events', async () => {
    const { result, transport } = await openRecent();
    const original = result.current.events;
    transport.mockRejectedValueOnce(new DeskApiError('Unsupported query', 422, 'INVALID_DESK_REQUEST'))
      .mockResolvedValueOnce({ thread, events: events(2, 80, 101, 204) });
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.events).toEqual(events(2, 80, 101, 204));
    expect(result.current.events.at(-1)).toBe(original.at(-1));
    expect(result.current.earlier).toBeUndefined();
    expect(transport.mock.calls.at(-1)?.[0]).toBe(path + 'after_seq=0&limit=100');
  });

  it('uses a single bounded legacy range on long chats during rollout', async () => {
    const older = events(...Array.from({ length: 101 }, (_, i) => 9800 + i));
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(page(true, 9901, 10000))
      .mockRejectedValueOnce(new DeskApiError('Old server', 422, 'INVALID_DESK_REQUEST'))
      .mockResolvedValueOnce({ thread, events: older, has_more: true });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.earlier?.before).toBe(9801);
    expect(result.current.events.length).toBe(102);
    expect(transport.mock.calls.at(-1)?.[0]).toBe(path + 'after_seq=9799&limit=101');
  });

  it('checks only legacy pending cards on the revealed page and preserves actual approvals', async () => {
    const older = events(...Array.from({ length: 101 }, (_, i) => 9800 + i));
    // The extra row is a lookahead. Its proposal should not be read.
    for (const i of [0, 98, 100]) older[i] = orderEvent(older[i].seq);
    const discarded = storedOrder(9898, 'rejected');
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce(page(true, 9901, 10000))
      .mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce({ thread, events: older })
      .mockResolvedValueOnce({ proposal: { ...discarded.proposal, quantity_mt: 'changed' } })
      .mockResolvedValueOnce(storedOrder(9900, 'pending'));
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.earlier?.before).toBe(9801);
    expect(result.current.events[97].artifacts[0]).toMatchObject({ status: 'rejected', quantity_mt: '2500' });
    expect(result.current.events[99].artifacts[0]).toMatchObject({ status: 'pending', proposal_id: 'p-9900', accepts_orders: true });
    expect(older[98].artifacts[0]).toMatchObject({ status: 'pending' });
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual([
      path + 'before_seq=9901&limit=100', path + 'after_seq=9799&limit=101',
      '/desk/proposals/p-9898', '/desk/proposals/p-9900',
    ]);
    for (const [, init] of transport.mock.calls.slice(4)) {
      expect(init).toEqual({ signal: expect.any(AbortSignal), cache: 'no-store' });
      expect(init.signal.aborted).toBe(false);
    }
  });

  it.each(['unsupported', 'offline', 'wrong thread', 'wrong event'])('keeps the page retryable when the lookup is %s', async (fault) => {
    const { result, transport } = await openRecent();
    const original = result.current.events;
    transport.mockRejectedValueOnce(unsupported()).mockResolvedValueOnce({ thread, events: [orderEvent(98)] });
    if (fault === 'wrong thread' || fault === 'wrong event') {
      const key = fault === 'wrong thread' ? 'thread_id' : 'event_id';
      transport.mockResolvedValueOnce({ proposal: { ...storedOrder(98, 'pending').proposal, [key]: 'other' } });
    } else {
      transport.mockRejectedValueOnce(fault === 'offline' ? new TypeError('Offline')
        : new DeskApiError('Unsupported', 404, 'PROPOSAL_NOT_FOUND'));
    }
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.events).toBe(original);
    expect(result.current.earlier).toMatchObject({ before: 101, loading: false, error: true });
    transport.mockResolvedValueOnce({ ...page(false), events: [orderEvent(98)] });
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.earlier).toBeUndefined();
    expect(result.current.events[0].artifacts[0]).toMatchObject({ status: 'pending' });
    expect(transport).toHaveBeenCalledTimes(6);
  });

  it('cancels sibling checks on a failed legacy lookup', async () => {
    const { result, transport } = await openRecent();
    const cancelled = vi.fn();
    transport.mockRejectedValueOnce(unsupported()).mockResolvedValueOnce({ thread, events: [orderEvent(96), orderEvent(98)] })
      .mockRejectedValueOnce(new TypeError('Offline'))
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          cancelled();
          reject(signal.reason);
        });
      }));
    await act(async () => { result.current.earlier!.load(); });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(result.current.earlier).toMatchObject({ before: 101, error: true });
  });

  it('retries the modern query once for a dense page instead of fetching every proposal', async () => {
    const { result, transport } = await openRecent();
    const cards = Array.from({ length: 50 }, (_, i) => orderEvent(i + 1));
    transport.mockRejectedValueOnce(unsupported()).mockResolvedValueOnce({ thread, events: cards })
      .mockRejectedValueOnce(unsupported());
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.earlier).toMatchObject({ before: 101, loading: false, error: true });
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual([
      path + 'before_seq=101&limit=100', path + 'after_seq=0&limit=100', path + 'before_seq=101&limit=100',
    ]);
  });

  it('uses the current projection when a forward fallback reaches a modern server', async () => {
    const { result, transport } = await openRecent();
    transport.mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce({ thread, events: [orderEvent(98)], has_more: false, max_event_page_size: 1000 });
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.events[0].artifacts[0]).toMatchObject({ status: 'pending' });
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('continues polling the question if a server omits its turn state', async () => {
    const question = deskEvent({ id: 'q', seq: 4, kind: 'user_text', turn_state: 'running' });
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ ...page(true), events: [question] })
      .mockResolvedValueOnce({ thread, events: [{ ...question, turn_state: undefined }, ...events(8)] })
      .mockResolvedValueOnce({ thread, events: [{ ...question, turn_state: 'interrupted' }, ...events(8)] });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.running).toBe('q'));
    await act(async () => { await result.current.refresh(); });
    await act(async () => { await result.current.refresh(); });
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(2).fill(path + 'after_seq=3&limit=200'));
    expect(result.current.running).toBeUndefined();
  });

  it('checks an older question that another tab just retried even if no new answer appears', async () => {
    const { result, transport } = await openRecent();
    const question = deskEvent({ id: 'q', seq: 4, kind: 'user_text', turn_state: 'running' });
    transport.mockResolvedValueOnce({ ...page(false), events: [question] })
      .mockResolvedValueOnce({ thread, events: [{ ...question, turn_state: 'interrupted' }, ...events(101, 204)] });
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.running).toBe('q');
    await act(async () => { await result.current.refresh(); });
    expect(transport.mock.calls.at(-1)?.[0]).toBe(path + 'after_seq=3&limit=200');
    expect(result.current.running).toBeUndefined();
    expect(result.current.events.map(e => e.seq)).toEqual([4, 101, 204]);
  });

  it.each(['new', 'visible'])('recovers a completed earlier retry whose reply is %s', async (where) => {
    const question = deskEvent({ id: 'q', seq: 4, kind: 'user_text', client_turn_id: 'original', turn_state: 'completed' });
    const reply = deskEvent({ id: 'answer', seq: where === 'new' ? 205 : 180, content: { reply_to: 'q', text: 'Done.' } });
    const later = deskEvent({ id: 'later', seq: 101, kind: 'user_text', turn_state: 'completed' });
    const otherReply = deskEvent({ id: 'other', seq: 204, content: { reply_to: 'later', text: 'Hi.' } });
    const visible = where === 'new' ? [later, otherReply] : [later, reply, otherReply];
    // A retry in another tab can finish after the first read and before opening older history.
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ ...page(true), events: visible })
      .mockResolvedValueOnce({ ...page(false), events: [question] })
      .mockResolvedValueOnce({ thread, events: [reply], has_more: false });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    await act(async () => { result.current.earlier!.load(); });
    const tail = where === 'new' ? [reply] : [];
    await waitFor(() => expect(result.current.events).toEqual([question, ...visible, ...tail]), { timeout: 2000 });
    expect(result.current.running).toBeUndefined();
    expect(transport.mock.calls.slice(3).map(([url]) => url))
      .toEqual(where === 'new' ? [path + 'after_seq=204&limit=200'] : []);
  });

  it('rechecks a running question discovered while a newer refresh is in flight', async () => {
    const { result, transport } = await openRecent();
    const pending = deferred<unknown>();
    const question = deskEvent({ id: 'q', seq: 4, kind: 'user_text', turn_state: 'running' });
    transport.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...page(false), events: [question] })
      .mockResolvedValueOnce({ thread, events: [{ ...question, turn_state: 'interrupted' }, ...events(101, 204, 205)] });

    const refreshing = result.current.refresh();
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.running).toBe('q');
    await act(async () => {
      pending.resolve({ thread, events: events(205) });
      await refreshing;
    });
    await act(async () => { await result.current.refresh(); });
    expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual([
      path + 'after_seq=204&limit=200', path + 'before_seq=101&limit=100', path + 'after_seq=3&limit=200',
    ]);
    expect(result.current.running).toBeUndefined();
    expect(result.current.events[0].turn_state).toBe('interrupted');
    expect(result.current.events.map((event) => event.seq)).toEqual([4, 101, 204, 205]);
  });

  it('removes an archived conversation instead of offering a retry', async () => {
    const { result, transport } = await openRecent();
    transport.mockRejectedValueOnce(new DeskApiError('Archived', 404, 'THREAD_NOT_FOUND'));
    await act(async () => { result.current.earlier!.load(); });
    expect(result.current.loadState).toBe('unavailable');
    expect(result.current.threads).toEqual([]);
    expect(result.current.earlier).toBeUndefined();
  });

  it.each(['sign out', 'unmount', 'reload'])('discards late earlier messages after %s', async (change) => {
    const generation = vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(1);
    const { api, transport, result, unmount } = await openRecent();
    // Resolve even when aborted, so the hook's own stale-response guard is exercised.
    const pending = deferred<Awaited<ReturnType<typeof api.threads.earlier>>>();
    const read = vi.spyOn(api.threads, 'earlier').mockReturnValueOnce(pending.promise);
    const load = result.current.earlier!.load;
    act(() => { load(); });
    const signal = read.mock.calls[0][2];
    expect(signal?.aborted).toBe(false);
    if (change === 'sign out') generation.mockReturnValue(2);
    if (change === 'unmount') unmount();
    if (change === 'reload') {
      transport.mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(page(true, 205));
      await act(async () => { await result.current.reload(); });
    }
    if (change !== 'sign out') expect(signal?.aborted).toBe(true);
    await act(async () => { pending.resolve({ thread, events: events(3), hasEarlier: false, earlierOrder: undefined }); });
    expect(result.current.events).toEqual(change === 'reload' ? events(205) : events(101, 204));
    act(() => { load(); });
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('useDeskThread initial history selection', () => {
  it.each(['list', 'recent', 'legacy', 'off-list'])('cancels the %s request when a different load takes over', async mode => {
    const stale = deferred<unknown>();
    const saved = { ...thread, recent_history: mode !== 'legacy' };
    const transport = vi.fn();
    if (mode !== 'list') transport.mockResolvedValueOnce({ threads: mode === 'off-list' ? [] : [saved] });
    transport.mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce(page(false, 8));
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api, { selectedId: thread.id, onCreated: vi.fn() }));
    const first = mode === 'list' ? 1 : 2;
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(first));
    const prior = transport.mock.calls[first - 1][1].signal;
    expect(prior.aborted).toBe(false);
    await act(async () => { await result.current.reload(); });
    expect(prior.aborted).toBe(true);
    expect(result.current.events).toEqual(events(8));
    await act(async () => { stale.resolve(mode === 'list' ? { threads: [thread] } : page(false, 1)); });
    expect(transport).toHaveBeenCalledTimes(first + 2);
    expect(result.current.events).toEqual(events(8));
    expect(result.current.loadState).toBe('ready');
  });

  it.each([400, 422])('falls back once when another server rejects the recent query with %i', async (status) => {
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
      .mockRejectedValueOnce(new DeskApiError('Unknown query', status, 'INVALID_DESK_REQUEST'))
      .mockResolvedValueOnce({ thread, events: events(1, 101, 204) });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    expect(transport.mock.calls.map(([url]) => url)).toEqual(['/desk/threads', recent, full]);
    expect(result.current.events).toEqual(events(1, 101, 204));
    expect(result.current.earlier).toBeUndefined();
  });

  it('does not issue a full read after an unrelated error', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
      .mockRejectedValueOnce(new DeskApiError('Unavailable', 403, 'ACCESS_DENIED'));
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('error'));
    expect(transport.mock.calls.map(([url]) => url)).toEqual(['/desk/threads', recent]);
  });

  it.each([undefined, false, 'true', true])('reads full history for an absent capability or a deep link (%s)', async (flag) => {
    const transport = vi.fn().mockResolvedValueOnce({ threads: [{ ...thread, recent_history: flag }] })
      .mockResolvedValueOnce({ thread, events: events(1, 101, 204) });
    const api = createDeskApi(transport);
    const needsHistory = vi.fn(() => flag === true);
    const { result } = renderHook(() => useDeskThread(api, { selectedId: thread.id, onCreated: vi.fn(), needsHistory }));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    if (flag === true) expect(needsHistory).toHaveBeenCalledWith(thread.id);
    expect(transport.mock.calls.map(([url]) => url)).toEqual(['/desk/threads', full]);
    expect(result.current.events).toEqual(events(1, 101, 204));
    expect(result.current.earlier).toBeUndefined();
  });

  it('reopens full history while a sent turn is in flight, then merges the answer once', async () => {
    const { api, result, transport, unmount } = await openRecent();
    const answer = deferred<unknown>();
    transport.mockReturnValueOnce(answer.promise).mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: events(1, 101, 204) });
    let sent!: Promise<boolean>;
    await act(async () => { sent = result.current.send({ text: 'Hello', mode: 'type' }, 'turn'); });
    unmount();

    const reopened = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(reopened.result.current.loadState).toBe('ready'));
    expect(transport.mock.calls.slice(3).map(([url]) => url)).toEqual(['/desk/threads', full]);
    expect(reopened.result.current.sending).toBe(true);
    expect(reopened.result.current.earlier).toBeUndefined();
    const user = deskEvent({ id: 'q', seq: 205, kind: 'user_text', client_turn_id: 'turn' });
    const reply = deskEvent({ id: 'a', seq: 206, content: { reply_to: user.id, text: 'Hi' } });
    await act(async () => {
      answer.resolve({ user_event: user, assistant_event: reply, artifacts: [], proposals: [] });
      await sent;
    });
    expect(reopened.result.current.sending).toBe(false);
    expect(reopened.result.current.events).toEqual([...events(1, 101, 204), user, reply]);
  });
});
