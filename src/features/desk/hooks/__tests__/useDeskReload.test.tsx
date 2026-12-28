import type { PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authToken';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { deskEvent } from '../../__tests__/fixtures';
import { DeskReloadOwner, forgetPendingTurn, pendingAfterReload, rememberPendingTurn } from '../pendingTurn';
import { useDeskThread } from '../useDeskThread';

const A = { id: '11111111-1111-4111-8111-111111111111', status: 'open', recent_history: true };
const B = { id: '22222222-2222-4222-8222-222222222222', status: 'open', recent_history: true };
const turn = '44444444-4444-4444-8444-444444444444';
const owner = JSON.stringify(['one', 'org', 'BUYER', null]);
const question = deskEvent({ id: 'q', seq: 1, thread_id: A.id, kind: 'user_forwarded',
  client_turn_id: turn, turn_state: 'completed', content: { text: 'Compare', attached_untrusted_text: 'Private quote' } });
const reply = deskEvent({ id: 'a', seq: 2, thread_id: A.id, content: { text: 'Saved', reply_to: question.id } });
const router = { idx: 2, key: 'entry-2', usr: { tab: 'desk' } };
const currentAccount = { id: owner, active: true };
const wrapper = ({ children }: PropsWithChildren) => (
  <DeskReloadOwner.Provider value={currentAccount}>{children}</DeskReloadOwner.Provider>
);
const firstPage = (thread: typeof A, events = [question, reply]) => ({
  thread, events, has_earlier: false, has_more: false,
});

function startReload() {
  rememberPendingTurn(owner, A.id, turn);
  nextDocument();
}

// Simulate the next document, keeping only this entry's browser state.
function nextDocument() {
  vi.stubGlobal('performance', Object.create(performance, {
    timeOrigin: { value: Date.now() + 10 },
    getEntriesByType: { value: () => [{ type: 'reload' }] },
  }));
}

const original = history.state;
beforeEach(() => history.replaceState(router, ''));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(original, '');
});

describe('Returning to an open conversation', () => {
  async function open() {
    const transport = vi.fn().mockResolvedValueOnce({ threads: [A, B] }).mockResolvedValueOnce(firstPage(A));
    const api = createDeskApi(transport);
    const view = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    expect(view.result.current.events).toEqual([question, reply]);
    return { ...view, transport };
  }

  const show = () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

  it('waits for connectivity and reads only the unseen tail on each return', async () => {
    const { result, transport } = await open();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const visibility = () => document.dispatchEvent(new Event('visibilitychange'));
    const remote = { ...reply, id: 'remote', seq: 3 };
    transport.mockResolvedValueOnce({ thread: A, events: [remote] }).mockResolvedValueOnce({ thread: A, events: [] });
    visibility();
    hidden.mockReturnValue(false);
    visibility();
    expect(transport).toHaveBeenCalledTimes(2);
    online.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      show();
      visibility();
    });
    expect(result.current.events).toEqual([question, reply, remote]);
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      visibility();
      show();
      visibility();
    });
    expect(transport.mock.calls.slice(2).map(([path]) => path)).toEqual([
      `/desk/threads/${A.id}/events?after_seq=2&limit=200`,
      `/desk/threads/${A.id}/events?after_seq=3&limit=200`,
    ]);
  });

  it.each(['workspace change', 'sign-in', 'unmount'])('discards an outstanding return read on %s', async (reason) => {
    const { result, transport, unmount } = await open();
    let finish!: () => void;
    transport.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ thread: A, events: [{ ...reply, id: 'remote', seq: 3 }] });
    }));
    try {
      show();
      expect(transport).toHaveBeenCalledTimes(3);
      if (reason === 'unmount') unmount();
      else if (reason === 'sign-in') vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
      else currentAccount.active = false;
      await act(async () => { finish(); });
      expect(result.current.events).toEqual([question, reply]);
      if (reason === 'unmount') expect(transport.mock.calls[2][1].signal.aborted).toBe(true);
      show();
      expect(transport).toHaveBeenCalledTimes(3);
    } finally {
      currentAccount.active = true;
    }
  });
});

describe('Reload during an outstanding turn', () => {
  it('uses the current entry only on reload, preserves router state and never clears a newer turn', () => {
    rememberPendingTurn(owner, A.id, turn);
    expect(pendingAfterReload(owner)).toBeUndefined();
    startReload();
    expect(history.state).toMatchObject(router);
    expect(pendingAfterReload(owner)).toMatchObject({ threadId: A.id, clientTurnId: turn });
    for (const change of [['two', 'org', 'BUYER'], ['one', 'other', 'BUYER'], ['one', 'org', 'SUPPLIER']]) {
      expect(pendingAfterReload(JSON.stringify([...change, null]))).toBeUndefined();
    }
    forgetPendingTurn(owner, B.id);
    expect(pendingAfterReload(owner)).toBeTruthy();
    forgetPendingTurn(owner, turn);
    expect(history.state).toEqual(router);
  });

  it('expires the reference and ignores a denied browser history API', () => {
    startReload();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601_000);
    expect(pendingAfterReload(owner)).toBeUndefined();
    expect(history.state).toEqual(router);
    vi.spyOn(history, 'replaceState').mockImplementation(() => { throw new DOMException('Not allowed'); });
    expect(() => rememberPendingTurn(owner, A.id, turn)).not.toThrow();
    expect(pendingAfterReload(owner)).toBeUndefined();
  });

  it.each(['link', 'choice', 'archived', 'deleted'])('does not strand the reader after %s', async mode => {
    startReload();
    const available = mode === 'deleted' ? [B] : [B, mode === 'archived' ? { ...A, status: 'archived' } : A];
    const transport = vi.fn().mockResolvedValueOnce({ threads: available });
    if (mode === 'deleted') transport.mockRejectedValueOnce(new DeskApiError('Gone', 404, 'THREAD_NOT_FOUND'));
    transport.mockResolvedValueOnce(firstPage(B, []));
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api, {
      selectedId: mode === 'choice' ? B.id : undefined, linked: mode === 'link', onCreated: vi.fn(),
    }), { wrapper });
    await waitFor(() => expect(result.current.threadId).toBe(B.id));
    expect(result.current.recoveringTurnId).toBeUndefined();
    expect(transport).toHaveBeenCalledTimes(mode === 'deleted' ? 3 : 2);
    expect(transport.mock.calls.at(-1)?.[0]).toContain(B.id);
  });

  it('finds a previously interrupted turn older than the latest page, then releases the entry', async () => {
    startReload();
    const transport = vi.fn().mockResolvedValueOnce({ threads: [B, A] })
      .mockResolvedValueOnce({ ...firstPage(A, [reply]), has_earlier: true })
      .mockResolvedValueOnce({ thread: A, events: [question, reply], has_more: false });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api), { wrapper });
    await waitFor(() => expect(result.current.threadId).toBe(A.id));
    expect(result.current.events).toEqual([question, reply]);
    expect(result.current.recoveringTurnId).toBe(turn);
    expect(history.state).toEqual(router);
    expect(transport.mock.calls.map(([path]) => path)).toEqual(['/desk/threads',
      '/desk/threads/' + A.id + '/events?recent=true&limit=100', '/desk/threads/' + A.id + '/events?limit=200']);
  });

  it('still checks a saved legacy question which has no attempt state', async () => {
    vi.useFakeTimers();
    startReload();
    const legacy = { ...question, turn_state: undefined };
    const transport = vi.fn().mockResolvedValueOnce({ threads: [B, A] })
      .mockResolvedValueOnce({ thread: A, events: [legacy], has_more: false, has_earlier: false })
      .mockResolvedValueOnce({ thread: A, events: [reply], has_more: false });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    expect(result.current.running).toBe(turn);
    expect(result.current.checkingMessage).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current.events).toEqual([legacy, reply]);
    expect(result.current.running).toBeUndefined();
    expect(history.state).toEqual(router);
    expect(transport.mock.calls[2][0]).toContain('/events?after_seq=1');
  });

  async function openTurn() {
    let fail!: (error: Error) => void;
    const held = new Promise((_, reject) => { fail = reject; });
    const transport = vi.fn().mockResolvedValueOnce({ threads: [A] })
      .mockResolvedValueOnce(firstPage(A, [])).mockReturnValueOnce(held)
      .mockResolvedValue({ thread: A, events: [question, reply], has_more: false });
    const api = createDeskApi(transport);
    const view = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    let sent!: Promise<boolean>;
    await act(async () => {
      sent = view.result.current.send({ mode: 'forwarded', text: 'Compare', attached_untrusted_text: 'Private quote' }, turn);
    });
    expect(transport).toHaveBeenCalledTimes(3);
    return { ...view, fail, transport, sent };
  }

  it('drops a saved reply if the workspace changes during the slow check', async () => {
    vi.useFakeTimers();
    const { result, transport, fail, sent } = await openTurn();
    let finish!: () => void;
    transport.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(firstPage(A)); }));
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(transport).toHaveBeenCalledTimes(4);
    try {
      currentAccount.active = false;
      await act(async () => { finish(); });
      expect(result.current.events).toEqual([]);
      await act(async () => {
        fail(new DeskApiError('Lost response', 503, null));
        expect(await sent).toBe(false);
      });
      expect(transport).toHaveBeenCalledTimes(4);
      expect(result.current.events).toEqual([]);
      expect(result.current.sendError).toBeNull();
    } finally {
      currentAccount.active = true;
    }
  });

  it('does not repeat a failed slow check after another sign-in reconnects', async () => {
    vi.useFakeTimers();
    const { result, transport, fail, sent } = await openTurn();
    transport.mockRejectedValueOnce(new TypeError('Disconnected'));
    await act(() => vi.advanceTimersByTimeAsync(45_000));
    expect(transport).toHaveBeenCalledTimes(4);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await act(async () => {
      fail(new DeskApiError('Lost response', 503, null));
      expect(await sent).toBe(false);
    });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(result.current.events).toEqual([]);
    expect(result.current.sendError).toBeNull();
  });

  it.each([new TypeError('Lost response'), new DOMException('Leaving', 'AbortError')])(
    'leaves a cancelled POST for the next document to verify after pagehide (%s)', async error => {
      const first = await openTurn();
      await act(async () => {
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
        first.fail(error);
        expect(await first.sent).toBe(false);
      });
      expect(first.transport).toHaveBeenCalledTimes(3);
      expect(JSON.stringify(history.state)).not.toMatch(/Compare|Private quote/);
      first.unmount();
      nextDocument();
      expect(pendingAfterReload(owner)).toMatchObject({ threadId: A.id, clientTurnId: turn });

      const read = vi.fn().mockResolvedValueOnce({ threads: [B, A] }).mockResolvedValueOnce(firstPage(A));
      const api = createDeskApi(read);
      const next = renderHook(() => useDeskThread(api), { wrapper });
      await waitFor(() => expect(next.result.current.threadId).toBe(A.id));
      expect(next.result.current.events).toEqual([question, reply]);
      expect(history.state).toEqual(router);
      expect(read.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
    },
  );

  it('does not race the last pagehide listener when the cancelled send rejects first', async () => {
    vi.useFakeTimers();
    const { transport, fail, sent } = await openTurn();
    await act(async () => { fail(new TypeError('Lost connection')); });
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      await vi.advanceTimersByTimeAsync(0);
      expect(await sent).toBe(false);
    });
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('waits for a persisted pageshow before verifying a turn frozen in the back-forward cache', async () => {
    const { result, transport, fail, sent } = await openTurn();
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      fail(new TypeError('Lost response'));
    });
    act(() => { window.dispatchEvent(new PageTransitionEvent('pageshow')); });
    expect(transport).toHaveBeenCalledTimes(3);
    expect(result.current.sending).toBe(true);
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      expect(await sent).toBe(true);
    });
    expect(result.current.events).toEqual([question, reply]);
    expect(history.state).toEqual(router);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(transport.mock.calls.filter(([path]) => path.endsWith('/turns'))).toHaveLength(1);
  });

  it('checks a cancellation delivered only after the browser restores the page', async () => {
    const { result, transport, fail, sent } = await openTurn();
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      fail(new DOMException('Navigation', 'AbortError'));
      expect(await sent).toBe(true);
    });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(result.current.events).toEqual([question, reply]);
  });

  it('does not verify a cached turn under a different workspace on return', async () => {
    const { transport, fail, sent } = await openTurn();
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      fail(new TypeError('Lost response'));
    });
    try {
      currentAccount.active = false;
      await act(async () => {
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        expect(await sent).toBe(false);
      });
      expect(transport).toHaveBeenCalledTimes(3);
    } finally {
      currentAccount.active = true;
    }
  });

  it('still verifies a dropped response in a background tab that has not navigated', async () => {
    const { result, transport, fail, sent } = await openTurn();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      fail(new TypeError('Lost response'));
      expect(await sent).toBe(true);
    });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(result.current.events).toEqual([question, reply]);
  });

  it('observes a late commit even if the first verification read lost the race', async () => {
    vi.useFakeTimers();
    const transport = vi.fn().mockResolvedValueOnce({ threads: [A] })
      .mockResolvedValueOnce(firstPage(A, []))
      .mockRejectedValueOnce(new TypeError('Lost connection'))
      .mockResolvedValueOnce({ thread: A, events: [], has_more: false })
      .mockResolvedValueOnce({ thread: A, events: [question, reply], has_more: false });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    await act(async () => {
      const sent = result.current.send({
        mode: 'forwarded', text: 'Compare', attached_untrusted_text: 'Private quote',
      }, turn);
      await vi.advanceTimersByTimeAsync(0);
      expect(await sent).toBe(false);
    });
    expect(result.current.sendError).toBeTruthy();
    expect(JSON.stringify(history.state)).not.toMatch(/Compare|Private quote/);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current.events).toEqual([question, reply]);
    expect(result.current.sendError).toBeNull();
    expect(history.state).toEqual(router);
    expect(transport.mock.calls.filter(([path]) => path.endsWith('/turns'))).toHaveLength(1);
  });

  it('coalesces manual checks and releases a stalled check after its deadline', async () => {
    vi.useFakeTimers();
    startReload();
    const empty = { thread: A, events: [], has_more: false };
    const transport = vi.fn().mockResolvedValueOnce({ threads: [B, A] })
      .mockResolvedValueOnce(firstPage(A, [])).mockResolvedValue(empty);
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(result.current.checkManually).toBe(true);
    transport.mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce({ thread: A, events: [question, reply], has_more: false });
    act(() => {
      result.current.checkNow!();
      result.current.checkNow!();
    });
    expect(transport).toHaveBeenCalledTimes(6);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(transport.mock.calls[5][1].signal.aborted).toBe(true);
    await act(async () => { await result.current.checkNow!(); });
    expect(transport).toHaveBeenCalledTimes(7);
    expect(result.current.events).toEqual([question, reply]);
    expect(result.current.checkManually).toBe(false);
    expect(history.state).toEqual(router);
  });

  it.each([true, false])('checks a reload racing the first save without retrying the POST, eventual commit %s', async saved => {
    vi.useFakeTimers();
    startReload();
    const empty = { thread: A, events: [], has_more: false };
    const transport = vi.fn().mockResolvedValueOnce({ threads: [B, A] })
      .mockResolvedValueOnce(firstPage(A, [])).mockResolvedValueOnce(empty)
      .mockResolvedValue(saved ? { ...empty, events: [question, reply] } : empty);
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api), { wrapper });
    await act(async () => {});
    expect(result.current.checkingMessage).toBe(true);
    for (const wait of [1_000, 2_000, 4_000, 60_000]) await act(() => vi.advanceTimersByTimeAsync(wait));
    expect(transport).toHaveBeenCalledTimes(saved ? 4 : 5);
    expect(transport.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
    expect(result.current.events).toEqual(saved ? [question, reply] : []);
    expect(result.current.checkManually).toBe(!saved);
    expect(Boolean(pendingAfterReload(owner))).toBe(!saved);
    expect(result.current.retryLast).toBeUndefined();
  });
});
