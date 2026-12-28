import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authToken';
import { createDeskApi, type DeskApi } from '../../api/deskApi';
import { deskEvent } from '../../__tests__/fixtures';
import { useDeskThread } from '../useDeskThread';

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const newThread = (id: string) => ({ id, title: 'Desk', status: 'open' as const, created_at: '', updated_at: '' });

function apiWithNoThread() {
  const api = {
    threads: {
      list: vi.fn(async () => []),
      events: vi.fn(async () => []),
      create: vi.fn(),
      sendTurn: vi.fn(),
    },
  };
  return { api: api as unknown as DeskApi, raw: api };
}

describe('useDeskThread ensureThread', () => {
  it('makes one thread for calls that start before the first one finishes', async () => {
    const { api, raw } = apiWithNoThread();
    const creation = deferred<ReturnType<typeof newThread>>();
    raw.threads.create.mockReturnValueOnce(creation.promise);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));

    let first: Promise<string> = Promise.resolve('');
    let second: Promise<string> = Promise.resolve('');
    act(() => {
      first = result.current.ensureThread();
      second = result.current.ensureThread();
    });
    await act(async () => {
      creation.resolve(newThread('thread-new'));
    });

    await expect(first).resolves.toBe('thread-new');
    await expect(second).resolves.toBe('thread-new');
    expect(raw.threads.create).toHaveBeenCalledTimes(1);
    expect(result.current.threadId).toBe('thread-new');
  });

  it('never submits a previous account’s draft if sign-in changes during thread creation', async () => {
    const { api, raw } = apiWithNoThread();
    const creation = deferred<ReturnType<typeof newThread>>();
    raw.threads.create.mockReturnValueOnce(creation.promise);
    const generation = vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(1);
    try {
      const first = renderHook(() => useDeskThread(api));
      await waitFor(() => expect(first.result.current.loadState).toBe('ready'));
      let sent!: Promise<boolean>;
      act(() => { sent = first.result.current.send({ text: 'My trades', mode: 'type' }); });
      first.unmount();
      generation.mockReturnValue(2);
      const next = renderHook(() => useDeskThread(api));
      await waitFor(() => expect(next.result.current.loadState).toBe('ready'));
      creation.resolve(newThread('previous'));
      await expect(sent).resolves.toBe(false);
      expect(raw.threads.sendTurn).not.toHaveBeenCalled();
      expect(next.result.current.threadId).toBeNull();
      expect(next.result.current.events).toEqual([]);
    } finally {
      generation.mockRestore();
    }
  });

  it('tries again after a creation that failed', async () => {
    const { api, raw } = apiWithNoThread();
    raw.threads.create
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(newThread('thread-retry'));
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));

    await act(async () => {
      await expect(result.current.ensureThread()).rejects.toThrow('offline');
    });
    await act(async () => {
      await expect(result.current.ensureThread()).resolves.toBe('thread-retry');
    });
    expect(raw.threads.create).toHaveBeenCalledTimes(2);
  });
});

describe('useDeskThread refresh', () => {
  it('finds a retried draft after a second tab added a later question and the retry lost its response', async () => {
    const thread = newThread('thread-1');
    const question = deskEvent({
      id: 'question', seq: 1, kind: 'user_text', client_turn_id: 'original', turn_state: 'interrupted',
    });
    const later = deskEvent({ id: 'later', seq: 2, kind: 'user_text', client_turn_id: 'newer', turn_state: 'completed' });
    const laterReply = deskEvent({ id: 'later-reply', seq: 3, content: { reply_to: later.id, text: 'Later reply' } });
    const recovered = deskEvent({ id: 'answer', seq: 4, content: { reply_to: question.id, text: 'Recovered' } });
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [question, later, laterReply] })
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockImplementationOnce(async (path: string) => {
        const after = Number(new URL(path, 'https://example.test').searchParams.get('after_seq'));
        const events = [{ ...question, turn_state: 'completed' }, later, laterReply, recovered];
        return { thread, events: events.filter((event) => event.seq > after) };
      });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    // Superseded questions are only retried from their own saved draft or card.
    expect(result.current.retryLast).toBeUndefined();
    await act(async () => {
      await expect(result.current.send({ text: 'Hello', mode: 'type' }, 'original')).resolves.toBe(true);
    });
    expect(result.current.events.map((event) => event.id)).toEqual(['question', 'later', 'later-reply', 'answer']);
    expect(result.current.sendError).toBeNull();
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('refreshes from the earliest unfinished voice message, even across an intervening text turn', async () => {
    const thread = newThread('thread-1');
    const history = Array.from({ length: 75 }, (_, index) => deskEvent({ id: String(index), seq: index + 1 }));
    const voice = deskEvent({ id: 'voice', seq: 76, kind: 'user_voice', mode: 'call', content: { text: 'Can I' } });
    const question = deskEvent({ id: 'question', seq: 77, kind: 'user_text' });
    const reply = deskEvent({ id: 'reply', seq: 78, content: { reply_to: question.id, text: 'Yes' } });
    const final = { ...voice, content: { text: 'Can I see the latest trades?' } };
    const answer = deskEvent({ id: 'answer', seq: 79, mode: 'call', content: { reply_to: voice.id, text: 'Trades' } });
    const slow = deferred<unknown>();
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [...history, voice] })
      .mockResolvedValueOnce({ user_event: question, assistant_event: reply, artifacts: [], proposals: [] })
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ thread, events: [final, question, reply, answer] })
      .mockResolvedValueOnce({ thread, events: [] });
    const api = createDeskApi(transport);
    const { result } = renderHook(() => useDeskThread(api));
    await waitFor(() => expect(result.current.loadState).toBe('ready'));
    const first = result.current.events[0];
    await act(async () => { await result.current.send({ text: 'Continue', mode: 'type' }); });
    const earlierRead = result.current.refresh();
    await act(async () => { await result.current.refresh(); });
    await act(async () => {
      slow.resolve({ thread, events: [voice, question, reply] });
      await earlierRead;
    });
    await act(async () => { await result.current.refresh(); });

    expect(transport.mock.calls.slice(-3).map(([path]) => new URL(path, 'https://example.test').searchParams.get('after_seq')))
      .toEqual(['75', '75', '79']);
    expect(result.current.events[0]).toBe(first);
    expect(result.current.events.slice(75)).toEqual([final, question, reply, answer]);
  });
});
