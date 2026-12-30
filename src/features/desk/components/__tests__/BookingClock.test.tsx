import { createRef } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskEvent } from '../../__tests__/fixtures';
import { notifyVoyageChange, voyagesApi, type VoyageWatch } from '../../api/voyages';
import { BookingClock } from '../BookingClock';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows a scrolled deadline only for the matching active revision and removes it at expiry', async () => {
  vi.useFakeTimers();
  const cutoff_at = new Date(Date.now() + 120000).toISOString();
  const booking = { vessel: 'Aurora', cutoff_at, watch_id: crypto.randomUUID(), revision: 3 };
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...booking, status: 'active' } as VoyageWatch);
  const events = [deskEvent({ mode: 'proactive', artifacts: [{
    artifact_type: 'procurement_insight', topic: 'voyage', artifact_id: crypto.randomUUID(),
    observation: 'One offer', question: 'Compare?', booking,
  }] })];
  let change!: (above: boolean) => void;
  const observe = vi.fn();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: unknown[]) => void) {
      change = above => callback([{ isIntersecting: !above, boundingClientRect: { bottom: -1 } }]);
    }
    observe = observe;
    disconnect() {}
  });
  const session = createRef<HTMLDivElement>();
  render(<div className="desk-shell">
    <span className="desk-countdown" />
    <div ref={session}>
      <div data-vela-cutoff={cutoff_at} data-vela-watch={booking.watch_id}>Aurora</div>
      <div data-vela-cutoff={cutoff_at} data-vela-watch={crypto.randomUUID()}>Other</div>
      <BookingClock session={session} events={events} />
    </div>
  </div>);
  expect(observe).toHaveBeenCalledWith(screen.getByText('Aurora'));
  await act(async () => change(false));
  expect(get).not.toHaveBeenCalled();
  await act(async () => change(true));
  expect(screen.getByText('2 min to book')).toBeTruthy();
  get.mockResolvedValueOnce({ ...booking, revision: 4, status: 'active' } as VoyageWatch);
  await act(async () => notifyVoyageChange(booking.watch_id));
  expect(screen.queryByText(/min to book/)).toBeNull();
  await act(async () => change(true));
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(screen.getByText('1 min to book')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60000));
  expect(screen.queryByText(/min to book/)).toBeNull();
});
