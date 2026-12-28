import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { notifyVoyageChange, voyagesApi } from '../../api/voyages';
import type { BookingAttention, LinkedDeadline } from '../../api/voyageAttention';
import { useClosingBooking } from '../useClosingBooking';

const row: LinkedDeadline = {
  watch_id: '19fae46a-6750-45b1-8d71-bd350107a704', revision: 3,
  vessel: 'Aurora', port: 'Rotterdam', timezone: 'Europe/Amsterdam',
  cutoff_at: '2027-01-08T14:00:00Z', priority: 'urgent', reminder: 'suppressed',
};
const view: BookingAttention = { as_of: '2027-01-08T13:40:00Z', total: 1, items: [row] };
const empty: BookingAttention = { ...view, total: 0, items: [] };
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  // Intentionally use a client clock well ahead of the port.
  vi.useFakeTimers({ now: Date.parse('2032-05-22T22:18:00Z') });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('uses the server interval, retires at cutoff, and never revives a failed recheck', async () => {
  const read = vi.spyOn(voyagesApi, 'attention').mockResolvedValueOnce(view).mockRejectedValue(new Error('offline'));
  const { result } = renderHook(() => useClosingBooking('buyer'));
  await flush();
  expect(result.current?.item).toEqual(row);
  await act(async () => vi.advanceTimersByTimeAsync(20 * 60_000 - 1));
  expect(result.current?.item).toEqual(row);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(result.current).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current).toBeUndefined();
});

it('asks again when a known cutoff enters the closing window, including across midnight', async () => {
  const soon = { ...row, cutoff_at: '2027-01-09T00:05:00Z' };
  const read = vi.spyOn(voyagesApi, 'attention')
    .mockResolvedValueOnce({ ...view, as_of: '2027-01-08T23:34:00Z', items: [{ ...soon, priority: 'today' }] })
    .mockResolvedValueOnce({ ...view, as_of: '2027-01-08T23:35:01Z', items: [soon] })
    .mockResolvedValue(empty);
  const { result } = renderHook(() => useClosingBooking('buyer'));
  await flush();
  expect(result.current).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(61_000));
  expect(result.current?.item).toEqual(soon);
  act(() => notifyVoyageChange(row.watch_id, 'stopped'));
  expect(result.current).toBeUndefined();
  await flush();
  expect(read).toHaveBeenCalledTimes(3);
  expect(result.current).toBeUndefined();
});

it('rejects overlapping stale reads on return and account change', async () => {
  let finish!: (v: BookingAttention) => void;
  const stale = new Promise<BookingAttention>(resolve => { finish = resolve; });
  const read = vi.spyOn(voyagesApi, 'attention').mockReturnValueOnce(stale)
    .mockResolvedValueOnce(empty).mockResolvedValueOnce(view);
  const { result, rerender, unmount } = renderHook(owner => useClosingBooking(owner), { initialProps: 'buyer-a' });
  await flush();
  rerender('buyer-b');
  await flush();
  expect(read.mock.calls[0][0]?.aborted).toBe(true);
  finish(view);
  await flush();
  expect(result.current).toBeUndefined();
  act(() => {
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('focus'));
  });
  await flush();
  expect(result.current?.owner).toBe('buyer-b');
  unmount();
  act(() => notifyVoyageChange(row.watch_id));
  await flush();
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls[2][0]?.aborted).toBe(true);
});

it('suppresses paused and passed items and never extends a cutoff by the read time', async () => {
  let finish!: (v: BookingAttention) => void;
  const slow = new Promise<BookingAttention>(resolve => { finish = resolve; });
  vi.spyOn(voyagesApi, 'attention')
    .mockResolvedValueOnce({ ...view, items: [{ ...row, priority: 'paused' }, { ...row, priority: 'passed' }] })
    .mockReturnValueOnce(slow);
  const { result } = renderHook(() => useClosingBooking('buyer'));
  await flush();
  expect(result.current).toBeUndefined();
  act(() => window.dispatchEvent(new Event('focus')));
  await flush();
  await act(async () => vi.advanceTimersByTimeAsync(1_001));
  finish({ ...view, as_of: '2027-01-08T13:59:59Z' });
  await flush();
  expect(result.current).toBeUndefined();
});
