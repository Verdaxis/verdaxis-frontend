import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { AUTH_IDENTITY_CHANGED_EVENT, clearAccessToken, setAccessToken } from '../../../../../services/authToken';
import { deskActions, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import {
  notifyMonitorChange, validMonitor, waitingForPrice, type MonitorSnapshot, type SpreadMonitorArtifact,
} from '../../../api/spreadMonitor';
import { notifyVoyageChange, voyagesApi, type VoyageWatch } from '../../../api/voyages';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { DeskFeed } from '../../DeskFeed';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { ArtifactRenderer } from '../../artifacts/ArtifactRenderer';
import { SpreadMonitor } from '../SpreadMonitor';
import { bookingLabel } from '../bookingTime';
import { nextReading } from '../watchReading';
import { VoyageReply } from '../VoyageReply';
import { VoyagePanel } from '../VoyagePanel';

const base = {
  watch_id: crypto.randomUUID(), revision: 2, vessel: 'Aurora', port: 'Singapore',
  timezone: 'Asia/Singapore', cutoff_at: '2042-01-08T14:00:00Z',
};
const terms = {
  product: 'BIO_METHANOL', hedge_period: 'Jan 2042', delivery_window: '2042-01', quantity_mt: '500',
  entry_usd_per_mt: '2000', target_usd_per_mt: '35', comparator: 'lt' as const, matched_long: true as const,
};
const watch: VoyageWatch = {
  ...base, ...terms, status: 'active', remind_at: '2042-01-08T13:30:00Z', reminded_at: null,
};
const review: SpreadMonitorArtifact = {
  ...base, artifact_id: crypto.randomUUID(), artifact_type: 'spread_monitor', kind: 'review',
};
const off: MonitorSnapshot = {
  ...terms, ...base, version: 0, state: 'off', enabled: false, server_time: '2042-01-08T13:00:06Z',
};
const waiting: MonitorSnapshot = { ...off, enabled: true, state: 'waiting', reason: 'missing_both', version: 1 };
const pair: MonitorSnapshot = {
  ...off, enabled: true, state: 'inside', version: 1,
  physical_ask_usd_per_mt: '2068', delivery_usd_per_mt: '18', other_costs_usd_per_mt: '2',
  broker_fees_usd_per_mt: '1.5', exit_bid_usd_per_mt: '2060',
  spread_usd_per_mt: '28', effective_usd_per_mt: '2028', effective_total_usd: '1014000',
  swap_at: '2042-01-08T13:00:04Z', supply_at: '2042-01-08T13:00:02Z',
  observed_at: '2042-01-08T13:00:04Z', valid_until: '2042-01-08T13:01:02Z',
};
const draft = { artifact_type: 'voyage_draft' as const, artifact_id: crypto.randomUUID(), terms: { ...terms, ...base }, saved_watch: watch };
const show = (element: React.ReactNode, enabled = true) => (
  <DeskActionsProvider value={deskActions({ openVoyage: vi.fn(), spreadMonitoring: enabled })}>{element}</DeskActionsProvider>
);
beforeEach(async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('accepts only a dated, price-free reference for either artifact kind', () => {
  expect(isValidDeskArtifact(review)).toBe(true);
  expect(isValidDeskArtifact({ ...review, kind: 'crossing' })).toBe(true);
  for (const bad of [{ artifact_id: 'invalid' }, { revision: 0 }, { watch_id: '' }, { kind: 'start' },
    { cutoff_at: '2026-12-01' }, { spread_usd_per_mt: '10' }, { target_usd_per_mt: '35' }]) {
    expect(isValidDeskArtifact({ ...review, ...bad })).toBe(false);
  }
});

it('independently checks prices, fees, exact unrounded quantities and strict equality', () => {
  for (const data of [off, waiting, pair]) expect(validMonitor(data)).toBe(true);
  expect(validMonitor({ ...pair, target_usd_per_mt: '28', comparator: 'lte' })).toBe(true);
  expect(validMonitor({ ...pair, target_usd_per_mt: '28', state: 'outside' })).toBe(true);
  expect(validMonitor({ ...pair, quantity_mt: '1.000001', effective_total_usd: '2028.002028' })).toBe(true);
  for (const bad of [
    { state: 'other' }, { version: -1 }, { version: 1.1 }, { enabled: false }, { revision: -1 },
    { broker_fees_usd_per_mt: '2.000001' }, { other_costs_usd_per_mt: '3.5' }, { delivery_usd_per_mt: '0' },
    { effective_total_usd: '1014000.000000000001' }, { spread_usd_per_mt: 28 }, { comparator: 'gt' },
    { target_usd_per_mt: '28' }, { swap_at: '2042-01-08T12:59:46.999999Z', observed_at: pair.supply_at },
    { observed_at: pair.supply_at }, { server_time: pair.supply_at }, { valid_until: pair.server_time },
    { valid_until: '2042-01-08T13:01:02.000001Z' }, { cutoff_at: '2042-01-08T13:01:00Z' },
  ]) expect(validMonitor({ ...pair, ...bad }), JSON.stringify(bad)).toBe(false);
});

it('sends only a scoped revision and version to the authenticated endpoint', async () => {
  setAccessToken('synthetic');
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(off)).mockResolvedValueOnce(Response.json(waiting))
    .mockResolvedValueOnce(Response.json(waiting)).mockResolvedValueOnce(Response.json({ ...off, watch_id: crypto.randomUUID() }));
  vi.stubGlobal('fetch', fetcher);
  const command = { enabled: true, expected_revision: 2, expected_version: 0 };
  try {
    await voyagesApi.monitor(base.watch_id);
    await voyagesApi.monitor(base.watch_id, undefined, command);
    expect(fetcher.mock.calls.map(([url, init]) => [
      url.split('/api/desk/')[1], init.method ?? 'GET', init.cache, init.body && JSON.parse(init.body),
    ])).toEqual([
      ['watches/' + base.watch_id + '/monitor', 'GET', 'no-store', undefined],
      ['watches/' + base.watch_id + '/monitor', 'POST', 'no-store', command],
    ]);
    expect(fetcher.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer synthetic');
    await expect(voyagesApi.monitor(base.watch_id, undefined, { ...command, expected_version: 1 })).rejects.toThrow();
    await expect(voyagesApi.monitor(base.watch_id)).rejects.toThrow();
    await expect(voyagesApi.monitor('../orders')).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    clearAccessToken();
  }
});

it.each(['en', 'zh'])('requires explicit consent before enabling and stops separately in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(off)
    .mockResolvedValueOnce(waiting).mockResolvedValueOnce({ ...off, version: 2 });
  const change = vi.spyOn(voyagesApi, 'change');
  render(show(<VoyageReply artifact={draft} />));
  fireEvent.click(await screen.findByTestId('monitor-start'));
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('spread-monitor').textContent).toContain('Bio Methanol');
  expect(screen.getByTestId('spread-monitor').textContent).toContain('+$35');
  for (const party of language === 'en' ? ['dealer', 'supplier'] : ['交易商', '供应商']) {
    expect(screen.getByTestId('spread-monitor').textContent).toContain(party);
  }
  const button = screen.getByTestId('monitor-confirm');
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByTestId('monitor-waiting');
  expect(read).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal),
    { enabled: true, expected_revision: 2, expected_version: 0 });
  fireEvent.click(screen.getByTestId('monitor-stop'));
  await screen.findByTestId('monitor-start');
  expect(read).toHaveBeenCalledTimes(3);
  expect(read).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal),
    { enabled: false, expected_revision: 2, expected_version: 1 });
  expect(change).not.toHaveBeenCalled();
});

it('accepts a held monitor without any stale price or permission to enable it', () => {
  const { matched_long: _, ...prices } = terms;
  const held = { ...base, ...prices, version: off.version, server_time: off.server_time,
    coverage_hold_id: crypto.randomUUID(), state: 'coverage_hold', enabled: true };
  expect(validMonitor(held)).toBe(true);
  expect(validMonitor({ ...held, enabled: false })).toBe(true);
  expect(validMonitor({ ...held, mode: 'book', book_supported: true })).toBe(true);
  for (const patch of [
    { coverage_hold_id: undefined }, { coverage_hold_id: base.watch_id }, { state: 'off', enabled: false },
    { reference: {} }, { target_met: true }, { observed_at: pair.observed_at }, { physical_ask_usd_per_mt: '912' },
  ]) expect(validMonitor({ ...held, ...patch })).toBe(false);
});

it('retires only the stopped voyage without rereading the monitor on focus, polling or a late change', async () => {
  vi.useFakeTimers();
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  await act(async () => { render(show(<VoyageReply artifact={draft} />)); });
  act(() => notifyVoyageChange(crypto.randomUUID(), 'stopped'));
  expect(screen.getByTestId('monitor-live')).toBeTruthy();
  act(() => notifyVoyageChange(base.watch_id, 'stopped'));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    notifyVoyageChange(base.watch_id);
    vi.advanceTimersByTime(20_000);
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('monitor-start')).toBeNull();
});

it('removes prices at once on coverage change and allows only stopping a previously enabled monitor', async () => {
  vi.useFakeTimers();
  const held: MonitorSnapshot = { ...off, coverage_hold_id: crypto.randomUUID(), state: 'coverage_hold', enabled: true, version: 1 };
  let release!: (value: MonitorSnapshot) => void;
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ ...held, enabled: false, version: 2 }).mockResolvedValueOnce({ ...off, version: 2 });
  await act(async () => { render(show(<VoyageReply artifact={draft} />)); });
  expect(screen.getByTestId('monitor-live')).toBeTruthy();
  act(() => notifyVoyageChange(base.watch_id));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  await act(async () => release(held));
  expect(screen.getByTestId('monitor-coverage').textContent).toContain('on hold');
  expect(screen.queryByTestId('monitor-start')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(20_000); });
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => fireEvent.click(screen.getByTestId('monitor-stop')));
  expect(read).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal),
    { enabled: false, expected_revision: 2, expected_version: 1 });
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.queryByTestId('monitor-start')).toBeNull();
  await act(async () => notifyVoyageChange(base.watch_id));
  expect(screen.getByTestId('monitor-start')).toBeTruthy();
  expect(read).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), undefined);
});

it('allows a chat review to be dismissed without a write and hides disabled or inactive controls', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(off);
  const { rerender } = render(show(<ArtifactRenderer artifact={review} />, false));
  rerender(show(<SpreadMonitor source={{ ...watch, status: 'paused' }} />));
  expect(read).not.toHaveBeenCalled();
  rerender(show(<ArtifactRenderer artifact={review} />));
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it('renders only one live pair for repeated notices, keeps the event text historical and shows seconds', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  const notifications = [1, 2].map(seq => deskEvent({
    seq, id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive', content: { text: 'ignored fallback' },
    artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: 'crossing' }],
  }));
  render(show(<DeskFeed events={notifications} sending={false} />));
  expect(screen.getAllByTestId('monitor-crossing')).toHaveLength(2);
  const earlier = screen.getAllByTestId('monitor-crossing')[0];
  expect(earlier.closest('.desk-update')).toBeNull();
  expect(earlier.textContent).toBe('Aurora · Singapore spread met target');
  expect(earlier.parentElement?.querySelector('time')).toBeTruthy();
  const recent = screen.getAllByTestId('monitor-crossing')[1];
  expect(recent.textContent).toBe('Aurora · Singapore spread alert');
  expect(recent.closest('.desk-update-title')?.querySelector('time')?.dateTime).toBe(notifications[1].created_at);
  const live = await screen.findByTestId('monitor-live');
  expect(live.textContent).toContain('+$28/MT');
  expect(live.textContent).toContain('$2,028/MT');
  expect(live.textContent).toContain('21:00:04');
  expect(live.textContent).toContain('21:00:02');
  expect(live.querySelector('strong')?.textContent).toBe('Now +$28/MT, within target.');
  expect(screen.queryByText('ignored fallback')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(['en', 'zh'])('takes an older linked crossing to the same voyage in one deliberate tap in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  const alerts = [1, 2].map(seq => deskEvent({
    seq, id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive', content: { text: 'ignored' },
    artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: 'crossing' }],
  }));
  const later = deskEvent({ id: 'after', seq: 3, kind: 'user_text', content: { text: 'Separate request' }, artifacts: [] });
  render(show(<DeskFeed events={[...alerts, later]} linkedId={alerts[0].id} sending={false} />));
  const button = screen.getByRole('button', { name: i18n.t('desk:monitor.latest') });
  expect(button.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(alerts[0].id);
  expect(button.closest('[data-linked=true]')?.textContent).not.toContain('$28');
  const times = screen.getAllByTestId('monitor-crossing').map(node => node.parentElement?.querySelector('time')?.textContent);
  expect(times).toEqual(alerts.map(event => bookingLabel(event.created_at, base.timezone, language, true)));
  const viewport = screen.getByRole('log').parentElement!;
  const destination = screen.getAllByTestId('monitor-crossing')[1].closest<HTMLElement>('[data-desk-event-id]')!;
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ top: 56 } as DOMRect);
  vi.spyOn(destination, 'getBoundingClientRect').mockReturnValue({ top: 864 } as DOMRect);
  fireEvent.click(button);
  expect(await screen.findByTestId('monitor-live')).toBeTruthy();
  expect(document.activeElement?.getAttribute('data-desk-event-id')).toBe(alerts[1].id);
  expect(viewport.scrollTop).toBe(800);
  expect(read).toHaveBeenCalledTimes(1);
});

it('keeps the alert date without announcing a hit when the current price misses or disappears', async () => {
  const crossed = deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: 'crossing' }] });
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce({ ...pair, state: 'outside', spread_usd_per_mt: '36',
    physical_ask_usd_per_mt: '2076', effective_usd_per_mt: '2036', effective_total_usd: '1018000' })
    .mockResolvedValueOnce({ ...waiting, reason: 'withdrawn' });
  render(show(<DeskFeed events={[crossed]} sending={false} />));
  expect((await screen.findByTestId('monitor-live')).textContent).toContain('Now · +$36/MT is above target.');
  const notice = screen.getByTestId('monitor-crossing');
  expect(notice.textContent).toBe('Aurora · Singapore spread alert');
  expect(notice.parentElement?.querySelector('time')?.dateTime).toBe(crossed.created_at);
  await act(async () => notifyMonitorChange(base.watch_id, 'unavailable'));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.getByTestId('monitor-crossing')).toBe(notice);
  expect(notice.textContent).toBe('Aurora · Singapore spread alert');
  expect(screen.queryByText(/within target|met target|above target/)).toBeNull();
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
});

it('deducts round-trip delay, expires before the next poll and discards quotes on a failed read', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2042-01-08T12:00:00Z'));
  const read = vi.spyOn(voyagesApi, 'monitor')
    .mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({
      ...pair, valid_until: '2042-01-08T13:00:09Z',
    }), 800))).mockRejectedValueOnce(new Error('offline'));
  render(show(<SpreadMonitor source={watch} />));
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(screen.getByTestId('monitor-live')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(2200));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(2800));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Check status')).toBeTruthy();
});

it('drops both prices on a matching stream withdrawal, even across a stalled read', async () => {
  let late!: (value: MonitorSnapshot) => void;
  let current!: (value: MonitorSnapshot) => void;
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockImplementationOnce(() => new Promise(done => { late = done; }))
    .mockImplementationOnce(() => new Promise(done => { current = done; }));
  const { unmount } = render(show(<SpreadMonitor source={watch} />));
  await screen.findByTestId('monitor-live');
  act(() => notifyMonitorChange(crypto.randomUUID(), 'unavailable'));
  expect(read).toHaveBeenCalledTimes(1);
  act(() => window.dispatchEvent(new Event('focus')));
  act(() => notifyMonitorChange(base.watch_id, 'unavailable'));
  expect(read.mock.calls[1][1]?.aborted).toBe(true);
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.getByTestId('monitor-waiting').textContent).toContain('Waiting for fresh quotes');
  expect(screen.getByTestId('monitor-stop').hasAttribute('disabled')).toBe(false);
  await act(async () => late(pair));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  await act(async () => current({ ...waiting, reason: 'withdrawn' }));
  expect(screen.getByTestId('monitor-waiting').textContent).toContain('withdrawn');
  unmount();
  act(() => notifyMonitorChange(base.watch_id, 'unavailable'));
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls.every(call => !call[2])).toBe(true);
});

it('drops quote values from the waiting snapshot and preserves the buyer’s terms', () => {
  const cleared = waitingForPrice(pair, 'stale');
  expect(cleared).toMatchObject({ ...base, enabled: true, state: 'waiting', reason: 'stale',
    version: pair.version, target_usd_per_mt: '35', entry_usd_per_mt: '2000' });
  for (const key of Object.keys(pair).filter(key => !(key in waiting))) {
    expect(cleared).not.toHaveProperty(key);
  }
});

it('rechecks a changed voyage and retires controls when its revision changes', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair).mockResolvedValueOnce({ ...off, revision: 4 });
  render(show(<SpreadMonitor source={watch} />));
  await screen.findByTestId('monitor-live');
  act(() => notifyVoyageChange(base.watch_id));
  await waitFor(() => expect(screen.queryByTestId('spread-monitor')).toBeNull());
  expect(screen.queryByTestId('monitor-live')).toBeNull();
});

it('cancels a pending quote refresh and clears prices on identity changes', async () => {
  let resolve!: (snapshot: MonitorSnapshot) => void;
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  render(show(<SpreadMonitor source={watch} />));
  await screen.findByTestId('monitor-live');
  act(() => window.dispatchEvent(new Event('focus')));
  act(() => window.dispatchEvent(new CustomEvent(AUTH_IDENTITY_CHANGED_EVENT)));
  expect(read.mock.calls[1][1]?.aborted).toBe(true);
  await act(async () => resolve(pair));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
});

it('coalesces changes arriving during consent into a single read after the write settles', async () => {
  let finish!: (snapshot: MonitorSnapshot) => void;
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(off)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(waiting);
  render(show(<SpreadMonitor source={review} />));
  fireEvent.click(await screen.findByTestId('monitor-confirm'));
  act(() => {
    notifyVoyageChange(base.watch_id);
    notifyMonitorChange(base.watch_id, 'changed');
    notifyVoyageChange(base.watch_id);
  });
  expect(monitor).toHaveBeenCalledTimes(2);
  expect(monitor.mock.calls[1][1]?.aborted).toBe(false);
  await act(async () => finish(waiting));
  await screen.findByTestId('monitor-waiting');
  expect(monitor).toHaveBeenCalledTimes(3);
  expect(monitor.mock.calls[2][2]).toBeUndefined();
});

it('asks for fresh opt-in after a voyage pause and resume from the detail view', async () => {
  vi.spyOn(voyagesApi, 'list').mockResolvedValue([watch]);
  const paused: VoyageWatch = { ...watch, revision: 3, status: 'paused' };
  const resumed: VoyageWatch = { ...watch, revision: 4 };
  vi.spyOn(voyagesApi, 'get').mockResolvedValueOnce(watch).mockResolvedValueOnce(paused).mockResolvedValueOnce(resumed);
  vi.spyOn(voyagesApi, 'change').mockResolvedValueOnce(paused).mockResolvedValueOnce(resumed);
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockResolvedValueOnce({ ...off, revision: 4, version: 2 });
  render(show(<VoyagePanel onClose={vi.fn()} />));
  fireEvent.click(await screen.findByTestId('voyage-row'));
  await screen.findByTestId('monitor-live');
  expect(screen.getByText('Pausing this voyage stops spread monitoring.')).toBeTruthy();
  // Pause and resume each resolve a mutation followed by a separate
  // detail read. Flush both promises before inspecting the new controls.
  await act(async () => { fireEvent.click(screen.getByTestId('voyage-pause')); });
  expect(screen.getByTestId('voyage-resume')).toBeTruthy();
  expect(screen.queryByTestId('spread-monitor')).toBeNull();
  expect(screen.getByText(/After resuming this voyage/)).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByTestId('voyage-resume')); });
  expect(screen.getByTestId('monitor-start')).toBeTruthy();
  expect(monitor).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('monitor-stop')).toBeNull();
  expect(monitor.mock.calls.every(([, , command]) => command === undefined)).toBe(true);
});

it('polls only a visible watch and drops prices when the reader scrolls away', async () => {
  vi.useFakeTimers();
  let visible!: (value: boolean) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      visible = (isIntersecting) => callback([{ isIntersecting }]);
    }
    observe() {}
    disconnect() {}
  });
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  render(show(<SpreadMonitor source={watch} />));
  expect(monitor).not.toHaveBeenCalled();
  await act(async () => visible(true));
  expect(screen.getByTestId('monitor-live')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(monitor).toHaveBeenCalledTimes(2);
  act(() => visible(false));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(monitor).toHaveBeenCalledTimes(2);
  await act(async () => visible(true));
  expect(monitor).toHaveBeenCalledTimes(3);
});

it('offers a read-only status check after interrupted consent, never automatic resubmission', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(off)
    .mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(pair);
  render(show(<SpreadMonitor source={review} />));
  fireEvent.click(await screen.findByTestId('monitor-confirm'));
  fireEvent.click(await screen.findByText('Check status'));
  await screen.findByTestId('monitor-live');
  expect(monitor.mock.calls.filter(([, , command]) => command !== undefined)).toHaveLength(1);
});

const bookOff: MonitorSnapshot = { ...off, mode: 'book', book_supported: true };
const reference = { exit_bid_usd_per_mt: '2060', delivery_usd_per_mt: '18', other_costs_usd_per_mt: '2' };
const bookWaiting: MonitorSnapshot = {
  ...bookOff, enabled: true, state: 'waiting', reason: 'no_offer', version: 1,
  reference, reference_until: '2042-01-08T13:15:06Z',
};
const bookLive: MonitorSnapshot = {
  ...bookWaiting, ...reference, state: 'inside', observed_at: '2042-01-08T13:00:05Z',
  valid_until: '2042-01-08T13:00:20Z', physical_ask_usd_per_mt: '2068', spread_usd_per_mt: '28',
  effective_usd_per_mt: '2028', effective_total_usd: '1014000',
};
const quote = {
  artifact_type: 'voyage_quote' as const, artifact_id: crypto.randomUUID(), watch,
  quote: { ...reference, expected_revision: 2, physical_ask_usd_per_mt: '2068' },
  result: {
    watch_id: watch.watch_id, revision: 2, comparator: 'lt' as const, target_met: true,
    delivered_usd_per_mt: '2086', spread_usd_per_mt: '28', effective_usd_per_mt: '2028',
    effective_total_usd: '1014000', required_bid_usd_per_mt: '2053',
  },
};
const bookUI = (element: React.ReactNode, prefill: ((text: string) => void) | null = null) =>
  <DeskActionsProvider value={deskActions({ openVoyage: vi.fn(), bookMonitoring: true })}>
    <PriceQuestionContext.Provider value={prefill}>{element}</PriceQuestionContext.Provider>
  </DeskActionsProvider>;

const followUp: SpreadMonitorArtifact = {
  ...review, expected_enabled: true, expected_version: 1, question: { kind: 'delivery' },
};

it.each([
  ['en', false, '37', 'above target'],
  ['en', true, '35', 'at the limit'],
  ['zh', true, '35', '还需低于'],
] as const)('shows the current miss on reopen in %s (book %s, spread %s)', async (language, book, spread, verdict) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const current = {
    ...(book ? bookLive : pair), state: 'outside' as const,
    physical_ask_usd_per_mt: spread === '37' ? '2077' : '2075', spread_usd_per_mt: spread,
    effective_usd_per_mt: '20' + spread, effective_total_usd: spread === '37' ? '1018500' : '1017500',
  };
  expect(validMonitor(current)).toBe(true);
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(current);
  const notice = deskEvent({ id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: book ? 'book_crossing' : 'crossing' }] });
  const events = [
    notice,
    deskEvent({ seq: 2, id: crypto.randomUUID(), kind: 'user_text',
      content: { text: 'What changed?', spread_alert_id: notice.id } }),
    deskEvent({ seq: 3, id: crypto.randomUUID(), artifacts: [{ ...followUp, question: { kind: 'movement' } }] }),
  ];
  const feed = <DeskFeed events={events} sending={false} />;
  render(book ? bookUI(feed) : show(feed));
  const live = await screen.findByTestId('monitor-live');
  const headline = live.querySelector('strong')?.textContent;
  expect(headline).toContain(i18n.t(book ? 'desk:bookMonitor.estimate' : 'desk:monitor.now'));
  expect(headline).toContain('+$' + spread);
  expect(headline).toContain(verdict);
  expect(screen.getByTestId('monitor-answer').textContent).toBe(i18n.t('desk:spreadAnswer.noComparison'));
  expect(screen.queryByTestId('spread-movement')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(base.watch_id, expect.any(AbortSignal), undefined);
});

it('distinguishes a repeated snapshot, unchanged new quotes and offsetting price changes', async () => {
  const fresh = { ...pair, observed_at: '2042-01-08T13:00:05Z', supply_at: '2042-01-08T13:00:05Z' };
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair).mockResolvedValueOnce(pair)
    .mockResolvedValueOnce(fresh).mockResolvedValueOnce({ ...fresh, physical_ask_usd_per_mt: '2064',
      delivery_usd_per_mt: '22', observed_at: pair.server_time, supply_at: pair.server_time });
  render(show(<SpreadMonitor source={{ ...followUp, question: { kind: 'movement' } }} />));
  await screen.findByTestId('monitor-answer');
  const refresh = () => act(async () => { window.dispatchEvent(new Event('focus')); });
  await refresh();
  expect(screen.getByTestId('monitor-answer').textContent).toBe(i18n.t('desk:spreadAnswer.noComparison'));
  await refresh();
  expect(screen.getByTestId('monitor-answer').textContent).toBe(i18n.t('desk:spreadAnswer.noChange'));
  await refresh();
  expect(screen.getByTestId('monitor-answer').textContent).toBe(i18n.t('desk:spreadAnswer.offset'));
  expect(screen.getByTestId('spread-movement').textContent).toContain('-$4');
});

it('explains a fuel price drop offset by delivery without a follow-up, then clears private figures', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair).mockResolvedValueOnce({
    ...pair, physical_ask_usd_per_mt: '2064', delivery_usd_per_mt: '22',
    observed_at: pair.server_time, supply_at: pair.server_time,
  }).mockResolvedValueOnce(waiting);
  render(show(<SpreadMonitor source={{ ...review, kind: 'crossing' }} />));
  const margin = await screen.findByTestId('monitor-answer');
  expect(margin.textContent).toContain('$7/MT below target');
  expect(margin.textContent).toContain('$3,500');
  expect(margin.closest('details')).toBeNull();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  const move = screen.getByTestId('spread-movement');
  expect(move.closest('details')).toBeNull();
  expect(move.textContent).toContain('Fuel offer -$4/MT');
  expect(move.textContent).toContain('Delivery +$4/MT');
  expect(screen.getByTestId('monitor-answer').textContent).toBe(i18n.t('desk:spreadAnswer.offset'));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(screen.queryByTestId('spread-movement')).toBeNull();
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
});

it.each(['stopped', 'paused'] as const)('does not restart a %s booking from an older quote after reload', async status => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookLive);
  const receipt = { ...draft, saved_watch: { ...watch, revision: watch.revision + 1, status } };
  const events = [receipt, quote].map((artifact, seq) => deskEvent({
    seq: seq + 1, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [artifact],
  }));
  render(bookUI(<DeskFeed events={events} sending={false} />));
  expect(screen.getByTestId('voyage-draft').textContent).toContain(i18n.t('desk:voyages.' + status));
  expect(screen.getByTestId('voyage-quote').textContent).toContain('$2,028');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByTestId('monitor-live')).toBeNull();
});

it('ignores firm quote messages when checking the Verdaxis book', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookLive);
  render(bookUI(<SpreadMonitor source={watch} />));
  await screen.findByTestId('monitor-live');
  act(() => notifyMonitorChange(base.watch_id, 'unavailable'));
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  expect(screen.getByTestId('monitor-live').textContent).toContain('+$28/MT');
  expect(read).toHaveBeenCalledTimes(1);
  const expired = waitingForPrice(bookLive, 'expired');
  expect(expired.reference).toEqual(reference);
  expect(expired.reference_until).toBe(bookLive.reference_until);
  expect(expired).not.toHaveProperty('available_mt');
});

it('clears a revised pair at once and reads a burst of amendments once, even during focus changes', async () => {
  vi.useFakeTimers();
  const revised: MonitorSnapshot = {
    ...pair, state: 'outside', physical_ask_usd_per_mt: '2064', delivery_usd_per_mt: '30',
    spread_usd_per_mt: '36', effective_usd_per_mt: '2036', effective_total_usd: '1018000',
    observed_at: '2042-01-08T13:00:05Z', supply_at: '2042-01-08T13:00:05Z',
  };
  let late!: (snapshot: MonitorSnapshot) => void;
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
    .mockResolvedValue(revised);
  render(show(<SpreadMonitor source={watch} />));
  await act(async () => {});
  fireEvent.click(screen.getByTestId('monitor-breakdown'));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByTestId('monitor-breakdown').closest('details')?.open).toBe(true);
  act(() => notifyMonitorChange(crypto.randomUUID(), 'changed'));
  expect(screen.getByTestId('monitor-live').textContent).toContain('$1,014,000');
  act(() => window.dispatchEvent(new Event('focus')));
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  expect(read.mock.calls[1][1]?.aborted).toBe(true);
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(99));
  act(() => {
    for (let i = 0; i < 100; i++) notifyMonitorChange(base.watch_id, 'changed');
    window.dispatchEvent(new Event('focus'));
  });
  expect(read).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledTimes(3);
  const live = screen.getByTestId('monitor-live');
  expect(live.textContent).toContain('+$36/MT');
  expect(live.textContent).toContain('$4,000');
  expect(live.querySelector('details')?.open).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(250));
  await act(async () => late(pair));
  expect(live.textContent).toContain('$1,018,000');
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(read).toHaveBeenCalledTimes(4);
  expect(read.mock.calls.every(call => !call[2])).toBe(true);
});

it('lets a withdrawal bypass a queued amendment and forgets the old movement', async () => {
  vi.useFakeTimers();
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockResolvedValueOnce({ ...waiting, reason: 'withdrawn' })
    .mockResolvedValueOnce({ ...pair, delivery_usd_per_mt: '20', spread_usd_per_mt: '30',
      effective_usd_per_mt: '2030', effective_total_usd: '1015000' });
  render(show(<SpreadMonitor source={watch} />));
  await act(async () => {});
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  await act(async () => notifyMonitorChange(base.watch_id, 'unavailable'));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('monitor-waiting').textContent).toContain('withdrawn');
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(read).toHaveBeenCalledTimes(2);
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByTestId('monitor-live').textContent).toContain('+$30/MT');
  expect(screen.getByTestId('monitor-live').textContent).not.toContain('$1,000');
  expect(read).toHaveBeenCalledTimes(3);
});

it('recovers after a failed repricing read without asking the buyer to retry', async () => {
  vi.useFakeTimers();
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockRejectedValueOnce(new Error('transient network interruption'))
    .mockResolvedValueOnce({ ...pair, delivery_usd_per_mt: '20', spread_usd_per_mt: '30',
      effective_usd_per_mt: '2030', effective_total_usd: '1015000' });
  render(show(<SpreadMonitor source={watch} />));
  await act(async () => {});
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByText('Check status')).toBeTruthy();
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(read).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId('monitor-live').textContent).toContain('+$30/MT');
  expect(screen.getByTestId('monitor-live').textContent).not.toContain('$1,000');
  expect(read.mock.calls.every(call => !call[2])).toBe(true);
});

it.each(['leave', 'logout', 'stop'])('cancels a queued price change on %s', async action => {
  vi.useFakeTimers();
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockResolvedValueOnce({ ...off, version: 2 });
  const view = render(show(<SpreadMonitor source={watch} />));
  await act(async () => {});
  act(() => notifyMonitorChange(base.watch_id, 'changed'));
  if (action === 'stop') fireEvent.click(screen.getByTestId('monitor-stop'));
  if (action === 'logout') act(() => window.dispatchEvent(new CustomEvent(AUTH_IDENTITY_CHANGED_EVENT)));
  if (action === 'leave') view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(read).toHaveBeenCalledTimes(action === 'stop' ? 2 : 1);
  if (action === 'stop') expect(read.mock.calls[1][2]?.enabled).toBe(false);
  expect(screen.queryByTestId('monitor-live')).toBeNull();
});

it('explains a cheaper offer that lost ground to a delivery revision', () => {
  const old = nextReading(pair, 3, 15000);
  const updated = nextReading({ ...pair, physical_ask_usd_per_mt: '2064', delivery_usd_per_mt: '30',
    observed_at: '2042-01-08T13:00:05Z', spread_usd_per_mt: '36', effective_usd_per_mt: '2036',
    effective_total_usd: '1018000', state: 'outside' }, 3, 15000, old);
  expect(updated?.movement?.change).toMatchObject({
    changes: [{ name: 'fuel', amount: '-4' }, { name: 'delivery', amount: '12' }],
    spread: '8', bidFlat: true, total: '4000',
  });
});

it('keeps offsetting charges visible even if the bid and the spread held still', () => {
  const old = nextReading(pair, 3, 15000);
  const moved = nextReading({ ...pair, physical_ask_usd_per_mt: '2064',
    delivery_usd_per_mt: '22', observed_at: '2042-01-08T13:00:05Z' }, 3, 15000, old);
  expect(moved?.movement?.change).toMatchObject({
    changes: [{ name: 'fuel', amount: '-4' }, { name: 'delivery', amount: '4' }],
    bidFlat: true, costsFlat: true, total: '0',
  });
  const revised = nextReading({ ...pair, broker_fees_usd_per_mt: '1',
    observed_at: '2042-01-08T13:00:05Z' }, 3, 15000, old);
  expect(revised?.movement?.change).toMatchObject({
    changes: [{ name: 'other', amount: '0.5' }, { name: 'broker', amount: '-0.5' }],
    bidFlat: true, costsFlat: true, total: '0',
  });
});

it('counts a brokerage increase once and keeps it out of delivery', () => {
  const old = nextReading(pair, 3, 15000);
  const updated = nextReading({ ...pair, broker_fees_usd_per_mt: '1.500001', other_costs_usd_per_mt: '2.000001',
    observed_at: '2042-01-08T13:00:05Z', spread_usd_per_mt: '28.000001', effective_usd_per_mt: '2028.000001',
    effective_total_usd: '1014000.0005' }, 3, 15000, old);
  expect(updated?.movement?.change).toMatchObject({
    changes: [{ name: 'broker', amount: '0.000001' }], bidFlat: true, total: '0.000500',
  });
});

it('never reports a revised delivery assumption as a new order-book price', () => {
  const old = nextReading(bookLive, 3, 15000);
  const updated = nextReading({ ...bookLive, delivery_usd_per_mt: '19',
    reference: { ...reference, delivery_usd_per_mt: '19' }, spread_usd_per_mt: '29',
    effective_usd_per_mt: '2029', effective_total_usd: '1014500' }, 3, 15000, old);
  expect(updated?.movement).toBeUndefined();
});

it('distinguishes the physical move from the bid across one uninterrupted series', () => {
  const first = nextReading({ ...pair, spread_usd_per_mt: '42', exit_bid_usd_per_mt: '2038',
    physical_ask_usd_per_mt: '2060', observed_at: '2042-01-08T13:00:01Z' }, 3, 15000);
  const now = nextReading(pair, 3, 15000, first);
  expect(now?.movement?.change).toMatchObject({ costs: '8', bid: '22', total: '-7000' });
  expect(nextReading(pair, 3, 15000, now)?.movement).toEqual(now?.movement);
  for (const altered of [
    { version: 2 }, { watch_id: crypto.randomUUID() }, { revision: 3 }, { target_usd_per_mt: '30' },
    { quantity_mt: '250' }, { entry_usd_per_mt: '2020' }, { observed_at: '2042-01-08T13:00:00Z' },
  ]) {
    expect(nextReading({ ...pair, ...altered }, 3, 15000, first)?.movement).toBeUndefined();
  }
  expect(nextReading(pair, 4, 15000, first)?.movement).toBeUndefined();
  expect(nextReading(pair, 3, 0, first)).toBeUndefined();
  expect(nextReading(pair, 3, 15000, { ...first!, wall: Date.now() - 1 })?.movement).toBeUndefined();
  expect(nextReading(pair, 3, 15000, { ...first!, expires: performance.now() - 1 })?.movement).toBeUndefined();
  const otherBid = nextReading({ ...bookLive, exit_bid_usd_per_mt: '2046', spread_usd_per_mt: '42' }, 3, 15000);
  expect(nextReading(bookLive, 3, 15000, otherBid)?.movement).toBeUndefined();
});

it('permits only a read-only private question with no stored market value', () => {
  for (const question of [{ kind: 'bid' }, { kind: 'offer' }, { kind: 'delivery' }, { kind: 'margin' },
    { kind: 'delivery_increase', usd_per_mt: '7.000001' }]) {
    expect(isValidDeskArtifact({ ...followUp, question })).toBe(true);
  }
  for (const bad of [
    { expected_enabled: false }, { expected_version: 0 }, { expected_version: undefined },
    { reference }, { kind: 'crossing' }, { kind: 'book_crossing' },
    { question: { kind: 'delivery', bid: '2060' } }, { question: { kind: 'trade' } },
    { question: { kind: 'offer', physical_ask_usd_per_mt: '2068' } },
    { question: { kind: 'delivery_increase' } }, { question: { kind: 'delivery_increase', usd_per_mt: '-1' } },
    { question: { kind: 'delivery_increase', usd_per_mt: '7e2' } },
  ]) expect(isValidDeskArtifact({ ...followUp, ...bad })).toBe(false);
});

it('answers a supplier limit before a book offer arrives and clears it on expiry', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookWaiting)
    .mockResolvedValueOnce({ ...bookOff, version: 1 });
  render(bookUI(<SpreadMonitor source={{ ...followUp, question: { kind: 'offer' } }} />));
  const answer = await screen.findByTestId('monitor-answer');
  expect(answer.textContent).toContain('Below $2,093/MT delivered');
  expect(screen.getByTestId('monitor-waiting').textContent).toContain('full volume');
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.queryByTestId('monitor-answer')).toBeNull());
  expect(read.mock.calls.every(call => !call[2])).toBe(true);
});

it('does not compute a new supplier limit from a withdrawn firm bid', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pair)
    .mockResolvedValueOnce({ ...waiting, reason: 'withdrawn' });
  render(show(<SpreadMonitor source={{ ...followUp, question: { kind: 'offer' } }} />));
  expect((await screen.findByTestId('monitor-answer')).textContent).toContain('Below $2,093/MT delivered');
  act(() => notifyMonitorChange(base.watch_id, 'unavailable'));
  await waitFor(() => expect(screen.getByTestId('monitor-waiting').textContent).toContain('withdrawn'));
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
});

it.each(['firm', 'book'])('answers from the approved %s pair and drops the answer on withdrawal', async mode => {
  const book = mode === 'book';
  const monitor = vi.spyOn(voyagesApi, 'monitor')
    .mockResolvedValueOnce(book ? bookLive : pair)
    .mockResolvedValueOnce(book ? bookWaiting : waiting);
  render((book ? bookUI : show)(<SpreadMonitor source={followUp} history={<span>Past review</span>} />));
  const answer = await screen.findByTestId('monitor-answer');
  expect(answer.textContent).toBe('Delivery can rise by less than $7/MT ($3,500 total).');
  expect(screen.getByTestId('monitor-live').textContent).toContain('Vessel Aurora · ');
  expect(answer.closest('details')).toBeNull();
  expect(screen.queryByText('Past review')).toBeNull();
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
  expect(screen.queryByText(/3,500/)).toBeNull();
  expect(monitor.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it('never reapplies a hypothetical increase to a later approval', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookLive, version: 2 });
  render(bookUI(<SpreadMonitor source={{ ...followUp, question: { kind: 'delivery_increase', usd_per_mt: '7' } }} />));
  await screen.findByTestId('monitor-live');
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
});

it('accepts assumptions only on a review and never includes private prices in a crossing', () => {
  const crossing = { ...review, kind: 'book_crossing' };
  expect(isValidDeskArtifact(crossing)).toBe(true);
  expect(isValidDeskArtifact({ ...review, reference })).toBe(true);
  expect(isValidDeskArtifact({ ...crossing, reference })).toBe(false);
  expect(isValidDeskArtifact({ ...review, reference: { ...reference, other_costs_usd_per_mt: '2e2' } })).toBe(false);
  expect(isValidDeskArtifact({ ...review, reference: quote.quote })).toBe(false);
});

it('requires an exact order book, matching bid and costs, short freshness and a bounded reference', () => {
  for (const data of [bookOff, bookWaiting, bookLive, { ...bookLive, available_mt: '500' }]) expect(validMonitor(data)).toBe(true);
  for (const bad of [
    { available_mt: '499.999999' }, { available_mt: '500 MT' },
    { reference: undefined }, { reference: { ...reference, delivery_usd_per_mt: '17' } },
    { reference: { ...reference, exit_bid_usd_per_mt: '2059' } },
    { reference_until: '2042-01-08T13:15:06.000001Z' }, { reference_until: bookLive.server_time },
    { valid_until: '2042-01-08T13:00:20.000001Z' }, { valid_until: bookLive.server_time },
    { delivery_window: 'Jan 8 to 12' }, { book_supported: false }, { swap_at: pair.swap_at },
    { broker_fees_usd_per_mt: '0' }, { state: 'outside' }, { effective_total_usd: '1014001' },
  ]) expect(validMonitor({ ...bookLive, ...bad }), JSON.stringify(bad)).toBe(false);
  expect(validMonitor({ ...bookOff, delivery_window: 'Jan 8 to 12', book_supported: false })).toBe(true);
});

it.each(['en', 'zh'])('distinguishes an earlier quote that met target from a higher current offer in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const current: MonitorSnapshot = {
    ...bookLive, state: 'outside', physical_ask_usd_per_mt: '2082', spread_usd_per_mt: '42',
    effective_usd_per_mt: '2042', effective_total_usd: '1021000',
  };
  expect(validMonitor(current)).toBe(true);
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(current);
  const reply = deskEvent({ content: { text: 'Aurora', guard: { replaced: false, unverified: [] } }, artifacts: [quote] });
  render(bookUI(<DeskFeed events={[reply]} sending={false} />));
  const live = await screen.findByTestId('monitor-live');
  const summary = screen.getByTestId('voyage-quote').querySelector('summary')!;
  const rate = (amount: string) => i18n.t('desk:voyages.perTonne', { amount });
  expect(summary.textContent).toContain(i18n.t('desk:voyages.volume', { amount: watch.quantity_mt }));
  expect(summary.textContent).toContain(i18n.t('desk:voyages.quoteMet', { spread: rate('$28') }));
  expect(live.textContent).toContain(i18n.t('desk:bookMonitor.outside', { spread: rate('+$42') }));
});

it.each(['en', 'zh'])('uses only the quoted assumptions after explicit book consent in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookOff)
    .mockResolvedValueOnce(bookLive).mockResolvedValueOnce({ ...bookOff, version: 2 });
  render(bookUI(<VoyageReply artifact={quote} />));
  fireEvent.click(await screen.findByTestId('monitor-start'));
  const text = screen.getByTestId('spread-monitor').textContent;
  for (const term of ['Singapore', 'Bio Methanol', '$2,060', '$18', '$2', '15', language === 'zh' ? '2042年1月' : 'Jan 2042']) {
    expect(text).toContain(term);
  }
  expect(text).not.toContain(language === 'en' ? 'dealer' : '交易商');
  expect(monitor).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('monitor-confirm'));
  const live = await screen.findByTestId('monitor-live');
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    expected_revision: 2, expected_version: 0, enabled: true, reference,
  });
  expect(live.textContent).toContain(i18n.t('desk:bookMonitor.estimate'));
  expect(live.textContent).toContain(i18n.t('desk:bookMonitor.assumed'));
  expect(live.textContent).not.toContain(i18n.t('desk:monitor.included'));
  // The private quote and the currently visible book offer each keep
  // their own boundary in details, with no extra trading action.
  const limits = screen.getAllByTestId('delivery-limit');
  expect(limits).toHaveLength(2);
  for (const limit of limits) {
    expect(limit.textContent).toContain('$12,500');
    expect(limit.closest('details')?.open).toBe(false);
  }
  fireEvent.click(screen.getByTestId('monitor-stop'));
  await screen.findByTestId('monitor-start');
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    expected_revision: 2, expected_version: 1, enabled: false,
  });
});

it.each(['en', 'zh'])('lets the buyer decline applying a delivered quote’s zero delivery charge to all offers in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookOff);
  const delivered = { ...quote, quote: { ...quote.quote,
    physical_ask_usd_per_mt: quote.result.delivered_usd_per_mt, delivery_usd_per_mt: '0',
  } };
  const reply = deskEvent({ content: { text: 'Aurora', guard: { replaced: false, unverified: [] } }, artifacts: [delivered] });
  render(bookUI(<DeskFeed events={[reply]} sending={false} />));
  expect(screen.getByTestId('voyage-quote').querySelector('details')?.open).toBe(false);
  const start = { name: i18n.t('desk:bookMonitor.start') };
  fireEvent.click(await screen.findByRole('button', start));
  expect(screen.getByTestId('monitor-confirm').closest('details')).toBeNull();
  const rate = (amount: string) => i18n.t('desk:voyages.perTonne', { amount });
  expect(screen.getByTestId('spread-monitor').textContent).toContain(i18n.t('desk:bookMonitor.assumptions', {
    bid: rate('$2,060'), delivery: rate('$0'), other: rate('$2'),
  }));
  expect(screen.getByRole('button', { name: i18n.t('desk:bookMonitor.confirm') })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:monitor.cancel') }));
  expect(screen.getByRole('button', start)).toBeTruthy();
  expect(screen.queryByTestId('monitor-stop')).toBeNull();
  expect(monitor).toHaveBeenCalledTimes(1);
  expect(monitor.mock.calls[0][2]).toBeUndefined();
});

it('asks for missing assumptions in the composer and leaves an unsent draft alone', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookOff);
  const prefill = vi.fn();
  const { rerender } = render(bookUI(<ArtifactRenderer artifact={review} />, prefill));
  fireEvent.click(await screen.findByTestId('monitor-ask'));
  expect(prefill).toHaveBeenCalledWith('Watch Aurora’s spread in Singapore. ');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  rerender(bookUI(<ArtifactRenderer artifact={review} />));
  expect(screen.queryByTestId('monitor-ask')).toBeNull();
  expect(monitor).toHaveBeenCalledTimes(1);
});

it('asks for missing prices directly on the first reply without labelling it an earlier review', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookOff);
  const events = [deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'assistant_turn',
    content: { text: 'Here’s the spread watch.' }, artifacts: [{ ...review, expected_version: 0, expected_enabled: false }] })];
  render(bookUI(<DeskFeed events={events} sending={false} />, vi.fn()));
  expect(screen.queryByTestId('monitor-history')).toBeNull();
  await screen.findByText(i18n.t('desk:bookMonitor.need', { vessel: 'Aurora' }));
  expect(screen.queryByTestId('monitor-ask')).toBeNull();
  expect(screen.queryByTestId('monitor-history')).toBeNull();
});

it('keeps a private quote readable when its delivery window cannot be monitored', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookOff, book_supported: false });
  await act(async () => {
    render(bookUI(<VoyageReply artifact={quote} compactQuote />));
  });
  expect(monitor).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('voyage-quote').querySelector('summary')?.textContent).toContain('$28');
  expect(screen.getByTestId('spread-monitor').textContent).toBe('');
  expect(screen.queryByRole('button')).toBeNull();
});

it('does not infer a spot market for an unmatched delivery date', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookOff, book_supported: false, delivery_window: '8 Jan 2042' });
  render(bookUI(<ArtifactRenderer artifact={{ ...review, reference }} />, vi.fn()));
  await screen.findByText(i18n.t('desk:bookMonitor.unsupported'));
  expect(screen.queryByRole('button')).toBeNull();
});

it('drops a timed-out estimate and rechecks permission before allowing another review', async () => {
  vi.useFakeTimers();
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce({
    ...bookLive, reference_until: '2042-01-08T13:00:10Z', valid_until: '2042-01-08T13:00:10Z',
  }).mockResolvedValueOnce({ ...bookOff, version: 1 });
  render(bookUI(<ArtifactRenderer artifact={{ ...review, reference }} />));
  await act(async () => {});
  expect(screen.getByTestId('monitor-live')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.queryByTestId('monitor-stop')).toBeNull();
  expect(monitor.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it('never offers a book start from a firm-only quote and never treats a firm monitor as a book result', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  const { rerender } = render(show(<VoyageReply artifact={quote} />));
  expect(monitor).not.toHaveBeenCalled();
  rerender(bookUI(<ArtifactRenderer artifact={{ ...review, reference }} />));
  await waitFor(() => expect(screen.queryByTestId('spread-monitor')).toBeNull());
  expect(screen.queryByTestId('monitor-live')).toBeNull();
});

it('scopes book consent to the same owner endpoint with no physical price or mode parameter', async () => {
  setAccessToken('synthetic');
  const transport = vi.fn().mockResolvedValueOnce(Response.json(bookWaiting))
    .mockResolvedValueOnce(Response.json({ ...bookWaiting, reference: { ...reference, exit_bid_usd_per_mt: '2059' } }));
  vi.stubGlobal('fetch', transport);
  const command = { expected_revision: 2, expected_version: 0, enabled: true, reference };
  try {
    await voyagesApi.monitor(base.watch_id, undefined, command);
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual(command);
    await expect(voyagesApi.monitor(base.watch_id, undefined, command)).rejects.toThrow();
    await expect(voyagesApi.monitor(base.watch_id, undefined, { ...command, reference: quote.quote })).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(2);
  } finally {
    clearAccessToken();
  }
});

it('follows the private estimate after a crossing, without scrolling on manual disclosure', async () => {
  let resize!: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: typeof resize) { resize = onResize; }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookLive);
  const crossing = deskEvent({
    mode: 'proactive', kind: 'proactive_card', artifacts: [{ ...review, kind: 'book_crossing' }],
  });
  render(bookUI(<DeskFeed events={[crossing]} sending={false} />));
  const status = await screen.findByTestId('spread-monitor');
  const log = screen.getByRole('log');
  const viewport = log.parentElement!;
  let height = 4;
  let offset = 0;
  Object.defineProperty(status, 'offsetHeight', { get: () => height });
  Object.defineProperties(viewport, {
    clientHeight: { value: 320 },
    scrollHeight: { get: () => 316 + height },
    scrollTop: { get: () => offset, set: (next: number) => { offset = Math.min(next, height - 4); } },
  });
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toEqual(0);
  await screen.findByTestId('monitor-live');
  height = 234;
  // The delayed scroll from following lands after the estimate, before
  // ResizeObserver reports the new height. The user has not scrolled up.
  fireEvent.scroll(viewport);
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toEqual(230);
  fireEvent.click(screen.getByTestId('monitor-breakdown'));
  height = 432;
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toEqual(230);
});

it.each(['following', 'reading', 'reviewing'])(
  'restores a price between resize notifications while %s', async mode => {
    vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(waiting).mockResolvedValueOnce(pair);
    render(show(<>
      <div><div role="log"><SpreadMonitor source={watch} /></div></div>
      <textarea defaultValue="Keep this draft" />
      {mode === 'reviewing' && <div role="dialog" aria-modal="true" />}
    </>));
    await screen.findByTestId('monitor-waiting');
    const status = screen.getByTestId('spread-monitor');
    const viewport = screen.getByRole('log').parentElement!;
    const draft = screen.getByRole('textbox');
    draft.focus();
    // WebKit can shrink the viewport's scroll range, then restore it
    // within a frame, without ever reporting a resize to the feed.
    const priced = () => !!screen.queryByTestId('monitor-live');
    let top = mode === 'reading' ? 470 : 561;
    Object.defineProperty(status, 'offsetHeight', { get: () => priced() ? 176 : 103 });
    Object.defineProperties(viewport, {
      clientHeight: { value: 661 },
      scrollHeight: { get: () => priced() ? 1294 : 1222 },
      scrollTop: { get: () => top, set: (next: number) => { top = Math.min(next, viewport.scrollHeight - 661); } },
    });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(priced()).toBe(true);
    expect(viewport.scrollTop).toBe(mode === 'following' ? 633 : mode === 'reading' ? 470 : 561);
    expect(status.style.minHeight).toBe('');
    expect(document.activeElement).toBe(draft);
  },
);

const changedReference = { ...reference, exit_bid_usd_per_mt: '2061.2', other_costs_usd_per_mt: '3' };
const replacement = { ...review, expected_version: 1, expected_enabled: true, reference: changedReference };

it('validates the review version and whether an existing watch is required', () => {
  expect(isValidDeskArtifact(replacement)).toBe(true);
  for (const bad of [{ expected_version: -1 }, { expected_version: '1' }, { expected_version: 2.5 },
    { expected_enabled: 1 }, { expected_enabled: 'false' }]) {
    expect(isValidDeskArtifact({ ...replacement, ...bad })).toBe(false);
  }
});

it.each(['en', 'zh'])('shows only changed assumptions and replaces the active watch once in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookLive)
    .mockResolvedValueOnce({ ...bookWaiting, version: 2, reference: changedReference });
  render(bookUI(<ArtifactRenderer artifact={replacement} />));
  const summary = await screen.findByTestId('monitor-replacement');
  for (const term of ['Aurora', 'Bio Methanol', 'Singapore', '15', '+$35']) {
    expect(summary.textContent).toContain(term);
  }
  expect(screen.getByTestId('spread-monitor').textContent?.split('$2,060')).toHaveLength(2);
  expect(summary.textContent).toContain('$2,060');
  expect(summary.textContent).toContain('$2,061.2');
  expect(summary.textContent).not.toContain('$18');
  expect(summary.querySelectorAll('dd')).toHaveLength(2);
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  expect(monitor).toHaveBeenCalledTimes(1);
  const button = screen.getByTestId('monitor-confirm');
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByTestId('monitor-waiting');
  expect(monitor).toHaveBeenCalledTimes(2);
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: true, expected_enabled: true, expected_revision: 2, expected_version: 1, reference: changedReference,
  });
  expect(screen.queryByTestId('monitor-replacement')).toBeNull();
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
});

it.each(['saved', 'interrupted'])('holds the review space without old prices or a focus jump until a bid change is %s', async outcome => {
  let finish!: () => void;
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookLive)
    .mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'saved'
        ? resolve({ ...bookWaiting, version: 2, reference: changedReference })
        : reject(new Error('offline'));
    }));
  render(bookUI(<><ArtifactRenderer artifact={replacement} /><textarea aria-label="Draft" /></>));
  const confirm = await screen.findByTestId('monitor-confirm');
  const status = screen.getByTestId('spread-monitor');
  Object.defineProperty(status, 'offsetHeight', { value: 242 });
  confirm.focus();
  fireEvent.click(confirm);
  expect(status.style.minHeight).toBe('242px');
  expect(status.textContent).not.toContain('$2,060');
  expect(screen.queryByTestId('monitor-replacement')).toBeNull();
  const draft = screen.getByRole('textbox');
  draft.focus();
  fireEvent.change(draft, { target: { value: 'What if delivery changes?' } });
  await act(async () => finish());
  expect(status.style.minHeight).toBe('');
  if (outcome === 'saved') expect(screen.getByTestId('monitor-waiting')).toBeTruthy();
  else expect(screen.getByText('Check status')).toBeTruthy();
  expect(document.activeElement).toBe(draft);
  expect(screen.getByDisplayValue('What if delivery changes?')).toBe(draft);
  expect(monitor).toHaveBeenCalledTimes(2);
});

it('shows retained charges on a bid-only update and lets the buyer decline it without stopping', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookLive);
  render(bookUI(<ArtifactRenderer artifact={{ ...replacement, reference: { ...reference, exit_bid_usd_per_mt: '2049' } }} />));
  const summary = await screen.findByTestId('monitor-replacement');
  expect(summary.querySelector('small')?.textContent).toContain('$18');
  expect(summary.querySelector('small')?.textContent).toContain('$2');
  expect(summary.querySelectorAll('dd')).toHaveLength(1);
  fireEvent.click(await screen.findByTestId('monitor-cancel'));
  expect(document.activeElement).toBe(screen.getByTestId('spread-monitor'));
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.getByTestId('monitor-live').textContent).toContain('$28');
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  expect(monitor).toHaveBeenCalledTimes(1);
});

it.each([
  ['en', '500', '30', '$6,000 more', '21:15:06'],
  ['zh', '500', '30', '多了 $6,000', '21:15:06'],
  ['en', '250.5', '11', '$1,753.50 less', '21:15:06'],
  ['zh', '250.5', '11', '少了 $1,753.50', '21:15:06'],
  ['en', '250.5', '18.000001', '$0.0002505 more', '21:15:06'],
])('reviews a delivery change in %s for %s MT at %s with the original bid deadline', async (language, quantity, delivery, impact, until) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const original = { ...bookWaiting, quantity_mt: quantity };
  const revised = { ...reference, exit_bid_usd_per_mt: '2060.00', delivery_usd_per_mt: delivery };
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...original, version: 2, reference: revised });
  render(bookUI(<ArtifactRenderer artifact={{ ...replacement, reference: revised }} />));
  const summary = await screen.findByTestId('monitor-replacement');
  for (const term of ['Aurora', '$2,060', until, '$18', '$' + delivery, quantity, impact]) {
    expect(summary.textContent).toContain(term);
  }
  expect(summary.querySelector('small')?.textContent).toContain('$2/');
  expect(screen.getByRole('button', { name: i18n.t('desk:bookMonitor.keep') })).toBe(screen.getByTestId('monitor-cancel'));
  expect(summary.querySelectorAll('dd')).toHaveLength(1);
  expect(monitor).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId('monitor-confirm'));
  await screen.findByTestId('monitor-waiting');
  expect(screen.getByTestId('spread-monitor').textContent).toContain(until);
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: true, expected_enabled: true, expected_revision: 2, expected_version: 1, reference: revised,
  });
});

it.each(['approve', 'decline', 'lost reply before save', 'lost reply after save'])(
  'distinguishes proposed and active delivery on an empty book after %s', async decision => {
    const proposed = { ...reference, delivery_usd_per_mt: '30' };
    const saved = { ...bookWaiting, reference: proposed, version: 2 };
    const accepted = decision === 'approve' || decision === 'lost reply after save';
    const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookWaiting);
    if (decision.startsWith('lost')) monitor.mockRejectedValueOnce(new Error('lost reply'));
    monitor.mockResolvedValue(accepted ? saved : bookWaiting);
    const event = deskEvent({ id: crypto.randomUUID(), seq: 1, kind: 'assistant_turn',
      content: { text: 'Do these assumptions look right?' },
      artifacts: [{ ...replacement, reference: proposed }] });
    render(bookUI(<DeskFeed sending={false} events={[event]} />));
    fireEvent.click(await screen.findByTestId(decision === 'decline' ? 'monitor-cancel' : 'monitor-confirm'));
    if (decision.startsWith('lost')) fireEvent.click(await screen.findByText('Check status'));
    const waiting = await screen.findByTestId('monitor-waiting');
    const terms = waiting.nextElementSibling!.textContent;
    expect(terms).toContain(accepted ? '$30/MT' : '$18/MT');
    expect(terms).not.toContain(accepted ? '$18/MT' : '$30/MT');
    for (const value of ['$2,060/MT', '$2/MT', '21:15:06']) expect(terms).toContain(value);
    const history = screen.getByTestId('monitor-history') as HTMLDetailsElement;
    expect(history.open).toBe(false);
    expect(history.querySelector('summary')?.textContent).toContain('Proposed change');
    expect(history.textContent).toContain('$30/MT');
    expect(screen.queryByTestId('monitor-confirm')).toBeNull();
    expect(screen.getByTestId('monitor-stop')).toBeTruthy();
    expect(monitor.mock.calls.filter(([, , command]) => command)).toHaveLength(decision === 'decline' ? 0 : 1);
  },
);

it('withdraws an update after a different tab replaces the active assumptions', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookLive)
    .mockResolvedValueOnce({ ...bookWaiting, version: 2, reference: { ...reference, delivery_usd_per_mt: '10' } });
  render(bookUI(<ArtifactRenderer artifact={replacement} />));
  const confirm = await screen.findByTestId('monitor-confirm');
  act(() => window.dispatchEvent(new Event('focus')));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  fireEvent.click(confirm);
  expect(monitor.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it('keeps equivalent prices silent and prevents an expired review from restarting on reload', async () => {
  const same = { ...replacement, reference: { ...reference, exit_bid_usd_per_mt: '2060.00' } };
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookLive)
    .mockResolvedValue({ ...bookOff, version: 1 });
  const first = render(bookUI(<ArtifactRenderer artifact={same} />));
  await screen.findByTestId('monitor-live');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  first.unmount();
  for (const old of [same, replacement, { ...review, reference }, { ...same, expected_enabled: false, expected_version: 0 }]) {
    const reloaded = render(bookUI(<ArtifactRenderer artifact={old} />, vi.fn()));
    await screen.findByTestId('monitor-ask');
    expect(screen.queryByTestId('monitor-start')).toBeNull();
    expect(screen.queryByTestId('monitor-confirm')).toBeNull();
    reloaded.unmount();
  }
  expect(monitor.mock.calls.every(([, , command]) => !command)).toBe(true);
});

const timedReview = {
  ...review, reference: { ...reference, exit_bid_usd_per_mt: '900' },
  expected_enabled: false, expected_version: 0, review_until: '2042-01-08T13:05:06Z',
};
const timedWatch = { ...bookWaiting, reference: timedReview.reference, reference_until: timedReview.review_until };

it('accepts quote deadlines only on versioned reviews, including a request for missing prices', () => {
  expect(isValidDeskArtifact(timedReview)).toBe(true);
  expect(isValidDeskArtifact({ ...timedReview, reference: undefined })).toBe(true);
  expect(isValidDeskArtifact({ ...timedReview, review_until: base.cutoff_at })).toBe(true);
  for (const bad of [
    { expected_version: undefined }, { expected_enabled: undefined }, { review_until: null },
    { review_until: '2042-01-08T14:00:00.000001Z' }, { review_until: '2042-01-08T13:01:00' },
    { review_until: '2041-02-30T13:00:00Z' }, { reference: undefined, kind: 'book_crossing' },
    { ...followUp, reference: undefined },
  ]) expect(isValidDeskArtifact({ ...timedReview, ...bad })).toBe(false);
});

it.each(['en', 'zh'])('shows the original quote end in %s and sends the review ID only on consent', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce({ ...bookOff, server_time: '2042-01-08T13:03:06Z' })
    .mockResolvedValueOnce(timedWatch).mockResolvedValueOnce({ ...bookOff, version: 2 });
  render(bookUI(<SpreadMonitor source={timedReview} />, vi.fn()));
  const confirm = await screen.findByTestId('monitor-confirm');
  const text = screen.getByTestId('spread-monitor').textContent;
  for (const term of ['$900', '21:05:06', 'GMT+8']) expect(text).toContain(term);
  expect(text).not.toMatch(/15 min|15 分钟/);
  expect(confirm.textContent).toBe(i18n.t('desk:monitor.confirm'));
  fireEvent.click(confirm);
  await screen.findByTestId('monitor-waiting');
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: true, reference: timedReview.reference, review_id: timedReview.artifact_id,
    expected_revision: 2, expected_version: 0,
  });
  fireEvent.click(screen.getByTestId('monitor-stop'));
  await screen.findByTestId('monitor-ask');
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: false, expected_revision: 2, expected_version: 1,
  });
});

it('shows a timed price request until its server deadline, without enabling a firm monitor', async () => {
  vi.useFakeTimers();
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookOff, server_time: '2042-01-08T13:05:04Z' });
  const pending = { ...timedReview, reference: undefined };
  const { rerender } = render(show(<SpreadMonitor source={pending} />));
  expect(monitor).not.toHaveBeenCalled();
  rerender(bookUI(<SpreadMonitor source={pending} directReply />));
  await act(async () => {});
  const question = screen.getByTestId('monitor-question').textContent;
  expect(question).toContain('We have until 21:05:06');
  expect(question).toContain('swap bid');
  expect(question).not.toContain('I’ll watch');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.queryByTestId('monitor-question')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('That window has closed. What are the latest swap bid');
  expect(monitor).toHaveBeenCalledTimes(1);
});

it('charges read latency against the quote even when no monitor is polling', async () => {
  vi.useFakeTimers();
  let finish!: (value: MonitorSnapshot) => void;
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(bookUI(<SpreadMonitor source={timedReview} />));
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await act(async () => finish({ ...bookOff, server_time: '2042-01-08T13:05:04Z' }));
  expect(screen.getByTestId('monitor-confirm')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.queryByTestId('monitor-start')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('expired');
  expect(monitor).toHaveBeenCalledTimes(1);
});

it('checks elapsed time at click even if the timer has not fired', async () => {
  vi.useFakeTimers();
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookOff);
  render(bookUI(<SpreadMonitor source={timedReview} />));
  await act(async () => {});
  const confirm = screen.getByTestId('monitor-confirm');
  vi.setSystemTime(Date.now() + 300_000);
  fireEvent.click(confirm);
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('expired');
  expect(monitor).toHaveBeenCalledTimes(1);
});

it.each(['accept', 'decline', 'expire'])('can shorten an unchanged bid without refreshing it on %s', async decision => {
  vi.useFakeTimers();
  const short = { ...replacement, reference, review_until: '2042-01-08T13:00:09Z' };
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookWaiting)
    .mockResolvedValueOnce({ ...bookWaiting, version: 2, reference_until: short.review_until });
  render(bookUI(<SpreadMonitor source={short} />));
  await act(async () => {});
  const summary = screen.getByTestId('monitor-replacement');
  expect(summary.textContent).toContain('21:00:09');
  expect(summary.textContent).not.toContain('21:15:06');
  expect(summary.querySelector('dl')).toBeNull();
  if (decision === 'expire') await act(() => vi.advanceTimersByTimeAsync(3000));
  else await act(async () => { fireEvent.click(screen.getByTestId(decision === 'accept' ? 'monitor-confirm' : 'monitor-cancel')); });
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  expect(screen.getByTestId('monitor-waiting').nextElementSibling?.textContent)
    .toContain(decision === 'accept' ? '21:00:09' : '21:15:06');
  expect(Boolean(screen.queryByText(/still watching on the previous terms/))).toBe(decision === 'expire');
  expect(monitor).toHaveBeenCalledTimes(decision === 'accept' ? 2 : 1);
  if (decision === 'accept') expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: true, expected_enabled: true, reference, review_id: short.artifact_id,
    expected_revision: 2, expected_version: 1,
  });
});

it('retains an earlier existing deadline on a delivery change and suppresses equivalent later bids', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookWaiting, reference_until: '2042-01-08T13:01:00Z' });
  const later = { ...replacement, reference, review_until: timedReview.review_until };
  const { rerender } = render(bookUI(<SpreadMonitor source={later} />));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  rerender(bookUI(<SpreadMonitor source={{ ...later, artifact_id: crypto.randomUUID(),
    reference: { ...reference, delivery_usd_per_mt: '20' } }} />));
  const summary = await screen.findByTestId('monitor-replacement');
  expect(summary.textContent).toContain('21:01:00');
  expect(summary.textContent).not.toContain('21:05:06');
});

it('keeps the active deadline when a fresh timed bid is declined, even after the proposal expires', async () => {
  vi.useFakeTimers();
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookWaiting);
  const source = { ...replacement, review_until: '2042-01-08T13:00:08Z' };
  const { rerender } = render(bookUI(<SpreadMonitor source={{ ...source, review_until: 'bad date' }} />));
  expect(monitor).not.toHaveBeenCalled();
  rerender(bookUI(<SpreadMonitor source={source} />));
  await act(async () => {});
  const summary = screen.getByTestId('monitor-replacement').textContent;
  expect(summary).toContain('21:00:08');
  expect(summary).not.toContain('15 minutes');
  fireEvent.click(screen.getByTestId('monitor-cancel'));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.queryByText(/That bid has expired/)).toBeNull();
  expect(screen.getByTestId('monitor-waiting').nextElementSibling?.textContent).toContain('21:15:06');
  expect(monitor).toHaveBeenCalledTimes(1);
});

it.each(['lost', 'overlong'])('checks current status without replaying a timed approval after a %s response', async reason => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookOff);
  if (reason === 'lost') monitor.mockRejectedValueOnce(new Error('offline'));
  else monitor.mockResolvedValueOnce({ ...timedWatch, reference_until: '2042-01-08T13:05:06.000001Z' });
  monitor.mockResolvedValueOnce(timedWatch);
  render(bookUI(<SpreadMonitor source={timedReview} />));
  fireEvent.click(await screen.findByTestId('monitor-confirm'));
  fireEvent.click(await screen.findByText('Check status'));
  expect((await screen.findByTestId('monitor-waiting')).nextElementSibling?.textContent).toContain('21:05:06');
  expect(monitor.mock.calls.filter(([, , command]) => command)).toHaveLength(1);
});

it('opens an expired chat as a dated proposal, never a fresh approval', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookOff, server_time: timedReview.review_until });
  const event = deskEvent({ id: crypto.randomUUID(), seq: 1, kind: 'assistant_turn', artifacts: [timedReview] });
  render(bookUI(<DeskFeed events={[event]} sending={false} />));
  await screen.findByText(/That bid has expired/);
  const history = screen.getByTestId('monitor-history');
  expect(history.textContent).toContain('Proposed end time');
  expect(history.textContent).toContain('21:05:06');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  expect(screen.queryByTestId('monitor-start')).toBeNull();
});

it('starts a fresh versioned book review without the replacement flag', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookOff).mockResolvedValueOnce(bookWaiting);
  render(bookUI(<ArtifactRenderer artifact={{ ...review, reference, expected_version: 0, expected_enabled: false }} />));
  fireEvent.click(await screen.findByTestId('monitor-confirm'));
  await screen.findByTestId('monitor-waiting');
  expect(monitor).toHaveBeenLastCalledWith(base.watch_id, expect.any(AbortSignal), {
    enabled: true, expected_version: 0, expected_revision: 2, reference,
  });
});

it.each([
  ['en', 'lt', '35', 'above $2,053/MT'],
  ['zh', 'lt', '35', '高于 $2,053/公吨'],
  ['en', 'lte', '28', 'at least $2,060/MT'],
  ['zh', 'lte', '28', '至少为 $2,060/公吨'],
  ['en', 'lt', '28', 'above $2,060/MT'],
  ['en', 'lt', '-0.000001', 'above $2,088.000001/MT'],
  ['en', 'lt', '2088', 'Any positive swap bid'],
  ['en', 'lte', '2088.000001', 'Any positive swap bid'],
] as const)('shows an exact fresh-bid boundary in %s for %s %s', async (language, comparator, target, text) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const data = { ...bookLive, comparator, target_usd_per_mt: target,
    state: target.startsWith('-') || (target === '28' && comparator === 'lt') ? 'outside' : 'inside' };
  if (!validMonitor(data)) throw new Error('invalid book fixture');
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(data);
  render(bookUI(<SpreadMonitor source={{ ...review, kind: 'book_crossing' }} />));
  const bid = await screen.findByTestId('monitor-bid');
  expect(bid.textContent).toContain(text);
  expect(bid.closest('details')).toBeNull();
  expect(screen.getByTestId('monitor-live').textContent).toContain('$2,028');
  const terms = screen.getByTestId('monitor-breakdown').closest('details')!.textContent;
  for (const term of ['Bio Methanol', '500', '$2,000', '2042', '21:00:05', '21:15:06']) {
    expect(terms).toContain(term);
  }
});

it('shows one bid only on the latest crossing and preserves a superseded invitation as collapsed history', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(bookLive);
  const invitation = 'Do these assumptions look right?';
  const events = [
    deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'user_text', content: { text: 'Use my quotes' } }),
    deskEvent({ seq: 2, id: crypto.randomUUID(), kind: 'assistant_turn', content: { text: invitation },
      artifacts: [{ ...review, reference }] }),
    ...[3, 4].map(seq => deskEvent({ seq, id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive',
      artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: 'book_crossing' }] })),
  ];
  render(bookUI(<DeskFeed events={events} sending={false} />));
  expect(screen.getByText('Use my quotes')).toBeTruthy();
  const history = screen.getByTestId('monitor-history') as HTMLDetailsElement;
  expect(history.open).toBe(false);
  expect(history.querySelector('summary')?.textContent).toContain('Aurora');
  expect(history.querySelector('summary')?.textContent).toContain('Bid and costs');
  expect(history.querySelector('summary time')).toBeNull();
  expect(history.querySelector('time')?.dateTime).toBe(events[1].created_at);
  fireEvent.click(history.querySelector('summary')!);
  expect(history.open).toBe(true);
  expect(history.textContent).toContain(invitation);
  expect(history.textContent).toContain('$2,060');
  expect(history.textContent).toContain('$18');
  const bid = await screen.findByTestId('monitor-bid');
  expect(bid.closest('.desk-update')).toBe(screen.getAllByTestId('monitor-crossing')[1].closest('.desk-update'));
  const [earlier, recent] = screen.getAllByTestId('monitor-crossing');
  expect(earlier.textContent).toBe('Aurora · Singapore estimate met target');
  expect(recent.textContent).toBe('Aurora · Singapore estimated spread alert');
  expect(screen.getByTestId('monitor-live').querySelector('strong')?.textContent).toBe('Estimate now +$28/MT, within target.');
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(['en', 'zh'])('removes the target verdict when an estimated spread moves or loses its offer in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const crossed = deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...review, artifact_id: crypto.randomUUID(), kind: 'book_crossing' }] });
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookLive)
    .mockResolvedValueOnce({ ...bookLive, state: 'outside', physical_ask_usd_per_mt: '2076', spread_usd_per_mt: '36',
      effective_usd_per_mt: '2036', effective_total_usd: '1018000' })
    .mockResolvedValueOnce(bookWaiting);
  render(bookUI(<DeskFeed events={[crossed]} sending={false} />));
  const inside = language === 'zh' ? '预计达标' : 'within target';
  const title = language === 'zh' ? '预估价差提醒' : 'estimated spread alert';
  expect((await screen.findByTestId('monitor-live')).textContent).toContain(inside);
  const header = screen.getByTestId('monitor-crossing');
  expect(header.textContent).toBe('Aurora · Singapore ' + title);
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.getByTestId('monitor-live').textContent).toContain('+$36'));
  expect(screen.getByTestId('desk-proactive-card').textContent).not.toContain(inside);
  act(() => window.dispatchEvent(new Event('focus')));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  expect(screen.getByTestId('monitor-crossing').textContent).toBe('Aurora · Singapore ' + title);
  expect(screen.getByTestId('desk-proactive-card').textContent).not.toContain(inside);
});

it('removes a broker bid as soon as the offer ages out, even before the next poll', async () => {
  vi.useFakeTimers();
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue({ ...bookLive, valid_until: '2042-01-08T13:00:08Z' });
  render(bookUI(<SpreadMonitor source={{ ...review, kind: 'book_crossing' }} />));
  await act(async () => {});
  expect(screen.getByTestId('monitor-bid').textContent).toContain('$2,053');
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.queryByTestId('monitor-bid')).toBeNull();
  expect(screen.queryByTestId('delivery-limit')).toBeNull();
  expect(screen.getByTestId('spread-monitor').textContent).not.toContain('$2,053');
  expect(screen.getByTestId('monitor-stop')).toBeTruthy();
});

it('retires the invitation on confirmation and keeps the active comparison clear after reload', async () => {
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookOff).mockResolvedValue(bookWaiting);
  const text = 'Do these assumptions look right?';
  const events = [deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'assistant_turn', content: { text },
    artifacts: [{ ...review, reference, expected_version: 0, expected_enabled: false }] })];
  const open = () => render(bookUI(<DeskFeed events={events} sending={false} />));
  const first = open();
  const confirm = await screen.findByTestId('monitor-confirm');
  expect(screen.getByText(text).closest('details')).toBeNull();
  fireEvent.click(confirm);
  const active = async () => {
    await screen.findByTestId('monitor-waiting');
    const history = screen.getByTestId('monitor-history') as HTMLDetailsElement;
    expect(history.open).toBe(false);
    expect(history.contains(screen.getByText(text))).toBe(true);
    expect(screen.queryByTestId('monitor-confirm')).toBeNull();
    expect(screen.getByTestId('monitor-stop')).toBeTruthy();
  };
  await active();
  first.unmount();
  open();
  await active();
  expect(monitor.mock.calls.filter(([, , command]) => command)).toHaveLength(1);
});

it('accepts only a positive plain whole-stem increment in a scoped read-only question', () => {
  const question = { kind: 'delivery_total_increase', usd_total: '3500' };
  for (const usd_total of ['0.000001', '3500', '3500.00', '9999999999.999999', '10000000000', '10000000000.000000']) {
    expect(isValidDeskArtifact({ ...followUp, question: { ...question, usd_total } }), usd_total).toBe(true);
  }
  for (const usd_total of [undefined, 12, '', '0', '0.000000', '0001', '+1', '-1', '.1', '1.', '0.0000001',
    '1e3', '1,000', ' 1', '10000000000.000001', '10000000001', '100000000000']) {
    expect(isValidDeskArtifact({ ...followUp, question: { ...question, usd_total } }), String(usd_total)).toBe(false);
  }
  for (const extra of [{ usd_per_mt: '7' }, { effective_total_usd: '1017500' }, { bid: '2060' }]) {
    expect(isValidDeskArtifact({ ...followUp, question: { ...question, ...extra } })).toBe(false);
  }
  expect(isValidDeskArtifact({ ...followUp, question, reference })).toBe(false);
  expect(isValidDeskArtifact({ ...followUp, question, expected_enabled: false })).toBe(false);
});

it.each(['firm', 'book'])('requires a fresh %s pair for a whole-stem scenario and never changes consent', async mode => {
  const book = mode === 'book';
  const pending = book ? bookWaiting : waiting;
  const monitor = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(book ? bookLive : pair).mockResolvedValueOnce(pending);
  const source = { ...followUp, question: { kind: 'delivery_total_increase' as const, usd_total: '3500' } };
  render((book ? bookUI : show)(<SpreadMonitor source={source} />));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  const text = (await screen.findByTestId('monitor-answer')).textContent;
  expect(text).toContain('$1,017,500');
  expect(text).toContain('hits the limit');
  expect(screen.getByTestId('monitor-live').textContent).toContain('+$28/MT');
  act(() => window.dispatchEvent(new Event('focus')));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByText(/1,017,500/)).toBeNull();
  expect(monitor.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it.each(['en', 'zh'])('collapses an earlier whole-stem scenario to a price-free explanation in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  const events = [
    deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [
      { ...followUp, question: { kind: 'delivery_total_increase', usd_total: '3500' } },
    ] }),
    deskEvent({ seq: 2, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [
      { ...followUp, artifact_id: crypto.randomUUID(), question: { kind: 'bid' } },
    ] }),
  ];
  render(show(<DeskFeed events={events} sending={false} />));
  await screen.findByTestId('monitor-live');
  const history = screen.getByTestId('monitor-history') as HTMLDetailsElement;
  expect(history.open).toBe(false);
  expect(history.textContent).toContain(i18n.t('desk:spreadAnswer.pastTotalIncrease', { vessel: 'Aurora' }));
  expect(history.textContent).toContain(i18n.t('desk:spreadAnswer.basisTotalIncrease'));
  expect(history.textContent).not.toContain('$');
});

const supplierCheck: SpreadMonitorArtifact = {
  ...followUp, question: { kind: 'supplier_offer', basis: 'delivered', usd_per_mt: '2093' },
};

it('accepts only a scoped supplier offer with a known basis and a single positive USD/MT price', () => {
  const q = supplierCheck.question!;
  for (const basis of ['delivered', 'before_delivery']) {
    for (const usd_per_mt of ['0.000001', '2086.10', '100000']) {
      expect(isValidDeskArtifact({ ...supplierCheck, question: { ...q, basis, usd_per_mt } })).toBe(true);
    }
  }
  for (const bad of [
    { kind: 'supplier_offer', usd_per_mt: '2086' }, { kind: 'supplier_offer', basis: 'delivered' },
    { ...q, basis: 'ex_wharf' }, { ...q, basis: true }, { ...q, usd_total: '2086' },
    { ...q, delivery_usd_per_mt: '18' }, { ...q, exit_bid_usd_per_mt: '2060' },
    ...[2086, '-1', '0', '100000.000001', '1e3', '1.0000001', '2,086', ' 2086'].map(usd_per_mt => ({ ...q, usd_per_mt })),
  ]) expect(isValidDeskArtifact({ ...supplierCheck, question: bad })).toBe(false);
  expect(isValidDeskArtifact({ ...supplierCheck, reference })).toBe(false);
  expect(isValidDeskArtifact({ ...supplierCheck, expected_enabled: false })).toBe(false);
  expect(isValidDeskArtifact({ ...supplierCheck, kind: 'crossing' })).toBe(false);
});

it('can test a supplier quote against approved book assumptions before an offer arrives, until expiry', async () => {
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(bookWaiting)
    .mockResolvedValueOnce({ ...bookOff, version: 1 });
  render(bookUI(<SpreadMonitor source={supplierCheck} />));
  expect((await screen.findByTestId('monitor-answer')).textContent).toContain('No. The spread would hit $35/MT exactly.');
  expect(screen.getByTestId('monitor-offer-basis').textContent)
    .toBe('$2,093/MT delivered, $2/MT in fees and an assumed $2,060/MT swap bid.');
  expect(screen.getByTestId('monitor-waiting').textContent).toContain('watching the book');
  expect(screen.getByTestId('spread-monitor').textContent).toContain('Vessel Aurora · ');
  expect(screen.queryByTestId('monitor-live')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.queryByTestId('monitor-answer')).toBeNull());
  expect(screen.queryByTestId('monitor-offer-basis')).toBeNull();
  expect(read.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it.each(['firm', 'book'])('keeps a supplier scenario separate from the %s watch and stops using it on a new version', async mode => {
  const live = mode === 'book' ? bookLive : pair;
  const read = vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(live)
    .mockResolvedValueOnce({ ...live, version: 2 });
  render((mode === 'book' ? bookUI : show)(<SpreadMonitor source={supplierCheck} />));
  expect((await screen.findByTestId('monitor-answer')).textContent).toContain('$1,017,500');
  const watchText = screen.getByTestId('monitor-live').textContent;
  expect(watchText).toContain(mode === 'book' ? 'Current book estimate' : 'Current watch');
  expect(watchText).toContain('+$28/MT');
  expect(watchText).toContain('$1,014,000');
  expect(screen.queryByTestId('monitor-confirm')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.queryByTestId('monitor-answer')).toBeNull());
  expect(screen.queryByTestId('monitor-offer-basis')).toBeNull();
  expect(read.mock.calls.every(([, , command]) => !command)).toBe(true);
});

it('requires current firm prices and clears the proposed total immediately on withdrawal', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValueOnce(waiting).mockResolvedValueOnce(pair)
    .mockResolvedValueOnce({ ...waiting, reason: 'withdrawn' });
  render(show(<SpreadMonitor source={supplierCheck} />));
  await screen.findByTestId('monitor-waiting');
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
  act(() => window.dispatchEvent(new Event('focus')));
  await screen.findByTestId('monitor-answer');
  act(() => notifyMonitorChange(base.watch_id, 'unavailable'));
  await waitFor(() => expect(screen.getByTestId('monitor-waiting').textContent).toContain('withdrawn'));
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
  expect(screen.queryByTestId('monitor-offer-basis')).toBeNull();
  expect(screen.queryByText(/1,017,500/)).toBeNull();
});

it('collapses an older supplier check to a price-free explanation', async () => {
  vi.spyOn(voyagesApi, 'monitor').mockResolvedValue(pair);
  const events = [
    deskEvent({ seq: 1, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [supplierCheck] }),
    deskEvent({ seq: 2, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [
      { ...followUp, artifact_id: crypto.randomUUID(), question: { kind: 'bid' } },
    ] }),
  ];
  render(show(<DeskFeed events={events} sending={false} />));
  await screen.findByTestId('monitor-live');
  const history = screen.getByTestId('monitor-history') as HTMLDetailsElement;
  expect(history.open).toBe(false);
  expect(history.querySelector('summary')?.textContent).toBe('Supplier quote check');
  expect(history.querySelector('summary')?.getAttribute('aria-label')).toContain('Vessel Aurora');
  expect(history.textContent).toContain('Vessel Aurora · Singapore');
  expect(history.textContent).toContain('added delivery only if excluded');
  expect(history.textContent).not.toContain('$');
});

it('names both vessels on collapsed follow-ups when two watches share a conversation', () => {
  const second = { ...supplierCheck, artifact_id: crypto.randomUUID(), watch_id: crypto.randomUUID(),
    vessel: 'Orion', port: 'Rotterdam' };
  const events = [supplierCheck, second].map((artifact, index) => deskEvent({
    seq: index + 1, id: crypto.randomUUID(), kind: 'assistant_turn', artifacts: [artifact],
  }));
  render(show(<DeskFeed events={events} sending={false} />, false));
  const topics = screen.getAllByTestId('monitor-history').map(history => history.querySelector('summary')?.textContent);
  expect(topics).toEqual(['Supplier quote check · Vessel Aurora · Singapore',
    'Supplier quote check · Vessel Orion · Rotterdam']);
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
});
