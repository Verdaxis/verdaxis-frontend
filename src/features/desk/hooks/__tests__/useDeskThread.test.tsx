import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DeskApi } from '../../api/deskApi';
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
    const { result } = renderHook(() => useDeskThread(api, { current: null }));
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

  it('tries again after a creation that failed', async () => {
    const { api, raw } = apiWithNoThread();
    raw.threads.create
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(newThread('thread-retry'));
    const { result } = renderHook(() => useDeskThread(api, { current: null }));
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
