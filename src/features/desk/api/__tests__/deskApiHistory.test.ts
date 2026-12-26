import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken } from '../../../../services/authToken';
import { deskEvent, offerTable, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError, historyOrderCheck, UNEXPECTED_RESPONSE_CODE } from '../deskApi';

const thread = { id: 'a/b', status: 'open', recent_history: true };
const event = (seq: number) => deskEvent({ id: 'e-' + seq, thread_id: thread.id, seq });
const page = { thread, events: [event(5)], has_earlier: false, has_more: false };
const path = '/desk/threads/a%2Fb/events?';
const read = { signal: expect.any(AbortSignal), cache: 'no-store' };
const unsupported = () => new DeskApiError('Older server', 422, 'INVALID_DESK_REQUEST');
const order = (seq: number) => ({
  ...event(seq), artifacts: [orderProposal({ artifact_id: 'card-' + seq, proposal_id: 'p-' + seq, accepts_orders: true })],
});
const saved = (seq: number, status: string) => ({
  proposal: {
    ...proposalRow('p-' + seq), event_id: event(seq).id, thread_id: thread.id, status,
    total_value_usd: orderProposal().total_value_usd, executable_market: true, accepts_orders: true,
  },
});

describe('Desk recent and earlier history', () => {
  it.each([undefined, null, 7, '', ' ', '.', '..', ' padded '])('rejects an invalid active thread ID %j', async id => {
    const transport = vi.fn().mockResolvedValue({ threads: [{ ...thread, id }] });
    await expect(createDeskApi(transport).threads.list()).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
  });

  it.each(['title', 'preview'])('rejects a malformed %s in the list and in an off-list selection', async field => {
    const invalid = { ...thread, [field]: { text: 'Unexpected' } };
    const transport = vi.fn().mockResolvedValueOnce({ threads: [invalid] })
      .mockResolvedValueOnce({ ...page, thread: invalid });
    const { threads } = createDeskApi(transport);
    await expect(threads.list()).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
    await expect(threads.history(thread.id)).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
  });

  it('allows missing and null labels for untitled conversations', async () => {
    const untitled = { ...thread, id: 'untitled', title: null, preview: null };
    const labeled = { ...thread, id: 'labeled', title: 'Draft', preview: 'First message' };
    const items = [thread, untitled, labeled];
    const transport = vi.fn().mockResolvedValueOnce({ threads: items })
      .mockResolvedValueOnce({ thread: untitled, events: [] });
    const { threads } = createDeskApi(transport);
    await expect(threads.list()).resolves.toEqual(items);
    await expect(threads.history(untitled.id)).resolves.toEqual({ thread: untitled, events: [] });
  });

  it.each(['forward', 'legacy range', 'legacy scan'])('rejects a foreign row during a %s read', async mode => {
    const transport = vi.fn();
    if (mode === 'legacy scan') transport.mockResolvedValueOnce({ thread, events: [event(997)] });
    transport.mockResolvedValueOnce({ thread, events: [{ ...event(5), thread_id: 'foreign' }] });
    const { threads } = createDeskApi(transport);
    const result = mode === 'forward' ? threads.history(thread.id)
      : threads.legacyEarlier(thread.id, mode === 'legacy scan' ? 1000 : 9, new AbortController().signal);
    await expect(result).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
  });

  it('opens at the newest 100 events in one read, then asks only for the preceding page', async () => {
    const recent = Array.from({ length: 100 }, (_, i) => event(i + 9_901));
    const earlier = [event(9_000), event(9_896)];
    const signal = new AbortController().signal;
    const transport = vi.fn()
      .mockResolvedValueOnce({ ...page, events: recent, has_earlier: true })
      .mockResolvedValueOnce({ ...page, events: earlier, has_earlier: true })
      .mockResolvedValueOnce({ ...page, events: [event(3)] });
    const { threads } = createDeskApi(transport);

    await expect(threads.recent(thread.id, signal)).resolves.toEqual({ thread, events: recent, hasEarlier: true });
    expect(transport).toHaveBeenCalledExactlyOnceWith(path + 'recent=true&limit=100', read);
    await expect(threads.earlier(thread.id, recent[0].seq, signal))
      .resolves.toEqual({ thread, events: earlier, hasEarlier: true });
    expect(transport).toHaveBeenLastCalledWith(path + 'before_seq=9901&limit=100', read);
    await expect(threads.earlier(thread.id, earlier[0].seq)).resolves.toEqual({
      thread, events: [event(3)], hasEarlier: false,
    });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('accepts empty chats and filters malformed artifacts on both reads', async () => {
    const valid = offerTable();
    const invalid = { ...valid, certified_only: 'false' };
    const transport = vi.fn()
      .mockResolvedValueOnce({ ...page, events: [] })
      .mockResolvedValue({ ...page, events: [{ ...event(5), artifacts: [invalid, valid] }] });
    const { threads } = createDeskApi(transport);

    await expect(threads.recent(thread.id)).resolves.toEqual({ thread, events: [], hasEarlier: false });
    expect((await threads.recent(thread.id)).events[0].artifacts).toEqual([valid]);
    expect((await threads.earlier(thread.id, 6)).events[0].artifacts).toEqual([valid]);
  });

  it.each(['recent', 'refresh'])('finishes a partial call when its reply commits between %s pages', async (mode) => {
    const question = deskEvent({
      ...event(4), kind: 'user_voice', mode: 'call', turn_state: 'running', content: { text: 'Read' },
    });
    const reply = {
      ...event(9), mode: 'call', content: { reply_to: question.id, heard: 'Read my trades', text: 'No trades.' },
    };
    const transport = vi.fn()
      .mockResolvedValueOnce({ ...page, events: [question, event(5)], has_more: true })
      .mockResolvedValueOnce({ thread, events: [reply], has_more: false });
    const { threads } = createDeskApi(transport);
    const signal = new AbortController().signal;
    const rows = mode === 'recent' ? (await threads.recent(thread.id, signal)).events
      : await threads.events(thread.id, 3, signal);
    expect(rows).toEqual([{ ...question, content: { text: 'Read my trades' } }, event(5), reply]);
    expect(question.content.text).toBe('Read');
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [, init] of transport.mock.calls) expect(init).toEqual(read);
  });

  it('continues a required full read at the last returned sequence, including a smaller-limit retry', async () => {
    const signal = new AbortController().signal;
    const transport = vi.fn()
      .mockResolvedValueOnce({ ...page, events: [event(2), event(8)], has_more: true, max_event_page_size: 1_000 })
      .mockRejectedValueOnce(new DeskApiError('Older server', 422, 'INVALID_DESK_REQUEST'))
      .mockResolvedValueOnce({ thread, events: [event(11)], has_more: true, max_event_page_size: 1_000 })
      .mockResolvedValueOnce({ thread, events: [event(15)] });

    await expect(createDeskApi(transport).threads.recent(thread.id, signal)).resolves.toEqual({
      thread, events: [2, 8, 11, 15].map(event), hasEarlier: false,
    });
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      path + 'recent=true&limit=100', path + 'after_seq=8&limit=1000',
      path + 'after_seq=8&limit=200', path + 'after_seq=11&limit=200',
    ]);
    for (const [, init] of transport.mock.calls) expect(init).toEqual(read);
  });

  it('checks only legacy pending orders when a modern replay continues on an older instance', async () => {
    const legacy = order(150);
    const rejected = saved(150, 'rejected');
    const transport = vi.fn()
      .mockResolvedValueOnce({ ...page, events: [order(100)], has_more: true, max_event_page_size: 1_000 })
      .mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce({ thread, events: [legacy, order(152)] })
      .mockResolvedValueOnce({ proposal: { ...rejected.proposal, quantity_mt: 'different' } })
      .mockResolvedValueOnce(saved(152, 'pending'));
    const { events } = await createDeskApi(transport).threads.recent(thread.id);
    expect(events[0]).toEqual(order(100));
    expect(events[1].artifacts[0]).toMatchObject({ status: 'rejected', quantity_mt: '2500' });
    expect(events[2]).toEqual(order(152));
    expect(legacy.artifacts[0].status).toBe('pending');
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      path + 'recent=true&limit=100', path + 'after_seq=100&limit=1000', path + 'after_seq=100&limit=200',
      '/desk/proposals/p-150', '/desk/proposals/p-152',
    ]);
  });

  it('verifies a rejected recent cursor and defers standalone checks without trusting the stored draft', async () => {
    const signal = new AbortController().signal;
    const original = { thread, events: [order(2)] };
    const confirmed = saved(2, 'confirmed');
    const transport = vi.fn().mockRejectedValueOnce(unsupported()).mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ proposal: { ...confirmed.proposal, order_id: 'order-1' } })
      .mockResolvedValueOnce(original);
    const { threads } = createDeskApi(transport);
    const replay = await threads.recent(thread.id, signal);
    expect(replay.events[0].artifacts[0]).toMatchObject({ status: 'confirmed', order_id: 'order-1' });
    expect(transport.mock.calls[1]).toEqual([path + 'limit=200', read]);
    expect(transport.mock.calls[2][1].cache).toBe('no-store');
    const [row] = await threads.events(thread.id, undefined, signal);
    expect(row.artifacts[0]).toEqual({ ...original.events[0].artifacts[0], status: 'unknown', accepts_orders: false,
      executable_market: false, order_id: null });
    expect(original.events[0].artifacts[0].status).toBe('pending');
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('defers at most four exact checks across all standalone pages, keeping older orders read-only', async () => {
    const first = Array.from({ length: 200 }, (_, i) => order(i + 1));
    const transport = vi.fn().mockResolvedValueOnce({ thread, events: first })
      .mockResolvedValueOnce({ thread, events: [event(201), order(202)] });
    const { events } = await createDeskApi(transport).threads.history(thread.id);
    const cards = events.flatMap(row => row.artifacts).filter(card => card.artifact_type === 'order_proposal');
    expect(cards).toHaveLength(201);
    expect(cards.every(card => card.status === 'unknown' && !card.accepts_orders && !card.executable_market)).toBe(true);
    expect(cards.filter(card => historyOrderCheck(card) === 'initial').map(card => card.proposal_id))
      .toEqual(['p-198', 'p-199', 'p-200', 'p-202']);
    expect(cards.slice(0, -4).every(card => historyOrderCheck(card) === 'visible')).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it.each(['recent', 'earlier'])('checks pending terms and replaces stale market flags on a legacy %s page', async (mode) => {
    const signal = new AbortController().signal;
    const transport = vi.fn();
    if (mode === 'recent') transport.mockRejectedValueOnce(unsupported());
    transport.mockResolvedValueOnce({ thread, events: [order(2), order(4), order(6), order(8)] });
    for (const [seq, flags] of [
      [2, { quantity_mt: '3000' }],
      [4, { executable_market: true, accepts_orders: false }],
      [6, { executable_market: undefined, accepts_orders: undefined }],
      [8, { executable_market: false, accepts_orders: true }],
    ] as const) {
      transport.mockResolvedValueOnce({ proposal: { ...saved(seq, 'pending').proposal, ...flags } });
    }
    const { threads } = createDeskApi(transport);
    const { events } = mode === 'recent'
      ? await threads.recent(thread.id, signal)
      : await threads.legacyEarlier(thread.id, 9, signal);
    expect(events.map(row => row.artifacts[0])).toMatchObject([
      { status: 'unknown', quantity_mt: '2500', accepts_orders: false },
      { status: 'pending', executable_market: true, accepts_orders: false },
      { status: 'pending', executable_market: false, accepts_orders: false },
      { status: 'pending', executable_market: false, accepts_orders: true },
    ]);
  });

  it('keeps initial history available and limits order checks across all legacy pages', async () => {
    const first = Array.from({ length: 200 }, (_, i) => order(i + 1));
    const transport = vi.fn().mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce({ thread, events: first })
      .mockResolvedValueOnce({ thread, events: [event(201), order(202)] })
      .mockRejectedValueOnce(new TypeError('Offline'))
      .mockRejectedValueOnce(new DeskApiError('Denied', 403, 'FORBIDDEN'))
      .mockResolvedValueOnce(saved(199, 'pending')) // A mismatched proposal cannot enable 200.
      .mockResolvedValueOnce(saved(202, 'pending'));
    const { events } = await createDeskApi(transport).threads.recent(thread.id);
    expect(events).toHaveLength(202);
    expect(events.slice(0, 200).every((row) => row.artifacts[0].artifact_type === 'order_proposal'
      && row.artifacts[0].status === 'unknown' && row.artifacts[0].order_id === null)).toBe(true);
    expect(events.slice(-2)).toEqual([event(201), order(202)]);
    expect(transport.mock.calls.slice(3).map(([url]) => url)).toEqual([
      '/desk/proposals/p-198', '/desk/proposals/p-199', '/desk/proposals/p-200', '/desk/proposals/p-202',
    ]);
  });

  it.each([
    { event_id: 'foreign' }, { thread_id: 'foreign' }, { id: 'foreign' }, { event_id: undefined },
    { ladder_group_id: 'g' }, { ladder_row_index: 0 }, { order_id: 'placed' }, { status: 'malformed' },
  ])('refuses an inconsistent card lookup %j', async (changes) => {
    const transport = vi.fn().mockResolvedValue({ proposal: { ...saved(2, 'pending').proposal, ...changes } });
    const { proposals } = createDeskApi(transport);
    await expect(proposals.getForEvent('p-2', thread.id, event(2).id)).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
  });

  it.each(['cancel', 'sign out'])('aborts a pending fallback lookup on %s', async (action) => {
    const controller = new AbortController();
    const transport = vi.fn().mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce({ thread, events: [order(2)] })
      .mockImplementationOnce(async (_url, { signal }) => {
        if (action === 'cancel') {
          controller.abort();
          expect(signal.aborted).toBe(true);
        } else clearAccessToken();
        return saved(2, 'pending');
      });
    const replay = createDeskApi(transport).threads.recent(thread.id, controller.signal);
    await expect(replay).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['wrong thread', { thread: { ...thread, id: 'other' } }],
    ['foreign event', { events: [{ ...event(2), thread_id: 'other' }] }],
    ['blank ID', { events: [{ ...event(2), id: ' ' }] }],
    ['duplicate ID', { events: [event(2), { ...event(5), id: event(2).id }] }],
    ['out-of-order sequences', { events: [event(5), event(2)] }],
    ['duplicate sequence', { events: [event(5), { ...event(5), id: 'new' }] }],
    ['invalid sequence', { events: [event(0)] }],
    ['fractional sequence', { events: [event(1.5)] }],
    ['oversized sequence', { events: [event(2_147_483_648)] }],
    ['oversized page', { events: Array.from({ length: 101 }, (_, i) => event(i + 1)) }],
    ['missing earlier flag', { has_earlier: undefined }],
    ['missing more flag', { has_more: undefined }],
    ['non-boolean earlier flag', { has_earlier: 'false' }],
    ['non-boolean more flag', { has_more: 0 }],
    ['both directions', { has_earlier: true, has_more: true }],
    ['empty earlier page with continuation', { events: [], has_earlier: true }],
    ['continuation before sequence one', { events: [event(1)], has_earlier: true }],
    ['empty forward page with continuation', { events: [], has_more: true }],
    ['invalid advertised limit', { max_event_page_size: -1 }],
  ] as const)('rejects %s', async (_reason, changes) => {
    const transport = vi.fn().mockResolvedValue({ ...page, ...changes });
    await expect(createDeskApi(transport).threads.recent(thread.id)).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('never follows a forward continuation or accepts events at or past the exclusive upper bound', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ ...page, has_more: true }).mockResolvedValue(page);
    const { threads } = createDeskApi(transport);
    for (const before of [6, 5, 4]) {
      await expect(threads.earlier(thread.id, before)).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
    }
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('refuses invalid cursors and IDs before sending', async () => {
    const transport = vi.fn();
    const { threads } = createDeskApi(transport);
    for (const before of [0, -1, 1.5, NaN, 2_147_483_648]) {
      await expect(threads.earlier(thread.id, before)).rejects.toThrow(RangeError);
    }
    await expect(threads.recent('')).rejects.toThrow(RangeError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects duplicate IDs across pages of a required full read', async () => {
    const transport = vi.fn().mockResolvedValueOnce({ ...page, has_more: true })
      .mockResolvedValueOnce({ thread, events: [{ ...event(6), id: event(5).id }], has_more: false });
    await expect(createDeskApi(transport).threads.recent(thread.id)).rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
  });

  it('keeps the unavailable-chat error for archived threads', async () => {
    const transport = vi.fn().mockResolvedValue({ ...page, thread: { ...thread, status: 'archived' } });
    await expect(createDeskApi(transport).threads.earlier(thread.id, 8)).rejects.toMatchObject({ code: 'THREAD_NOT_FOUND' });
  });

  it.each(['cancel', 'sign out'])('stops before the next request on %s, even when the transport resolves', async (action) => {
    const controller = new AbortController();
    const transport = vi.fn().mockResolvedValueOnce({ ...page, has_more: true });
    const { threads } = createDeskApi(transport);
    const pending = threads.recent(thread.id, controller.signal);
    if (action === 'cancel') controller.abort();
    else clearAccessToken();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(threads.earlier(thread.id, 8, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('Desk history deadlines', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const stalled = () => new Promise<never>(() => {});

  it.each(['list', 'earlier', 'continuation', 'legacy retry'])('bounds a stalled %s GET even if abort is ignored', async step => {
    const transport = vi.fn();
    if (step === 'continuation') transport.mockResolvedValueOnce({ thread, events: [event(1)], has_more: true });
    if (step === 'legacy retry') transport.mockRejectedValueOnce(new DeskApiError('Legacy', 400, 'INVALID_DESK_REQUEST'));
    transport.mockImplementation(stalled);
    const { threads } = createDeskApi(transport);
    const parent = new AbortController();
    const result = step === 'list' ? threads.list(parent.signal)
      : step === 'earlier' ? threads.earlier(thread.id, 8, parent.signal)
        : step === 'continuation' ? threads.history(thread.id, parent.signal) : threads.recent(thread.id, parent.signal);
    const timedOut = expect(result).rejects.toMatchObject({ status: 408 });
    await vi.advanceTimersByTimeAsync(11_999);
    const current = transport.mock.calls.at(-1)![1];
    expect(current).toEqual(read);
    expect(current.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(current.signal.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('renews the deadline for each page of a long conversation', async () => {
    const transport = vi.fn();
    for (const seq of [1, 2, 3]) {
      transport.mockImplementationOnce(() => new Promise(resolve => {
        setTimeout(() => resolve({ thread, events: [event(seq)], has_more: seq < 3 }), 9_000);
      }));
    }
    const result = createDeskApi(transport).threads.history(thread.id);
    await vi.advanceTimersByTimeAsync(27_000);
    await expect(result).resolves.toEqual({ thread, events: [1, 2, 3].map(event) });
    expect(transport.mock.calls.every(([, init]) => !init.signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['list', 'history', 'legacy retry', 'status'])('preserves cancellation of a stalled %s request', async step => {
    const parent = new AbortController();
    const transport = vi.fn();
    if (step === 'legacy retry') transport.mockRejectedValueOnce(unsupported());
    transport.mockImplementation(stalled);
    const { threads, proposals } = createDeskApi(transport);
    const pending = step === 'list' ? threads.list(parent.signal)
      : step === 'history' ? threads.history(thread.id, parent.signal)
        : step === 'status' ? proposals.getForEvent('p-2', thread.id, 'e-2', parent.signal)
          : threads.recent(thread.id, parent.signal);
    await vi.advanceTimersByTimeAsync(0);
    const reason = new Error('Left this conversation');
    parent.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(transport.mock.calls.at(-1)![1].signal.reason).toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves failed status checks read-only on startup and retryable on earlier pages', async () => {
    const legacy = { thread, events: [order(2)] };
    const transport = vi.fn().mockRejectedValueOnce(unsupported())
      .mockResolvedValueOnce(legacy).mockImplementationOnce(stalled)
      .mockResolvedValueOnce(legacy).mockImplementationOnce(stalled);
    const { threads } = createDeskApi(transport);
    const signal = new AbortController().signal;
    const recent = threads.recent(thread.id, signal);
    await vi.advanceTimersByTimeAsync(4_000);
    expect((await recent).events[0].artifacts[0]).toMatchObject({ status: 'unknown', accepts_orders: false });
    const earlier = expect(threads.legacyEarlier(thread.id, 8, signal)).rejects.toMatchObject({ status: 408 });
    await vi.advanceTimersByTimeAsync(4_000);
    await earlier;
    expect(transport.mock.calls[2][1].signal.aborted).toBe(true);
    expect(transport.mock.calls[4][1].signal.aborted).toBe(true);
    expect(signal.aborted).toBe(false);
  });
});
