import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { DeskApiError } from '../../../api/deskTransport';
import { voyagesApi, type VoyageWatch, type VoyageReview } from '../../../api/voyages';
import { VoyagePanel } from '../VoyagePanel';

const watch: VoyageWatch = {
  watch_id: '18fff35e-15e7-4bb5-8d9e-501120d25961', revision: 1, status: 'active',
  vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', quantity_mt: '500', delivery_window: '11–12 Jan',
  entry_usd_per_mt: '2000', hedge_period: 'Jan 2042', matched_long: true, target_usd_per_mt: '35',
  comparator: 'lt', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00.000Z',
  remind_at: '2042-01-08T13:30:00.000Z', reminded_at: null,
};
const quote = {
  physical_ask_usd_per_mt: '2060', delivery_usd_per_mt: '20', other_costs_usd_per_mt: '0', exit_bid_usd_per_mt: '2045',
};
const review: VoyageReview = {
  watch_id: watch.watch_id, revision: 1, delivered_usd_per_mt: '2080', spread_usd_per_mt: '35',
  effective_usd_per_mt: '2035', effective_total_usd: '1017500', target_met: false,
  comparator: 'lt', required_bid_usd_per_mt: '2045',
};

const el = (key: string) => screen.getByTestId('voyage-' + key);
const click = (key: string) => fireEvent.click(el(key));
const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const quotes = () => Object.entries(quote).forEach(([key, value]) => fill(key, value));

async function open(w = watch) {
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(w);
  vi.spyOn(voyagesApi, 'list').mockResolvedValue([w]);
  render(<VoyagePanel onClose={vi.fn()} />);
  fireEvent.click(await screen.findByTestId('voyage-row'));
  await screen.findByTestId('voyage-check');
  return get;
}
afterEach(() => vi.restoreAllMocks());

it('reads one current voyage list across a synchronous remount', async () => {
  const list = vi.spyOn(voyagesApi, 'list').mockResolvedValue([watch]);
  render(<React.StrictMode><VoyagePanel onClose={vi.fn()} /></React.StrictMode>);
  await screen.findByTestId('voyage-row');
  expect(list).toHaveBeenCalledTimes(1);
});

describe.each(['en', 'zh'])('voyages in %s', language => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });

  it('keeps the same port-local seconds on the list, deadline and reminder', async () => {
    const exact = { ...watch, cutoff_at: '2042-01-08T14:00:43Z', remind_at: '2042-01-08T13:30:43Z' };
    vi.spyOn(voyagesApi, 'get').mockResolvedValue(exact);
    vi.spyOn(voyagesApi, 'list').mockResolvedValue([exact]);
    render(<VoyagePanel onClose={vi.fn()} />);
    const row = await screen.findByTestId('voyage-row');
    expect(row.textContent).toContain('15:00:43');
    fireEvent.click(row);
    await screen.findByTestId('voyage-check');
    expect(el('dialog').textContent).toContain('15:00:43');
    expect(el('dialog').textContent).toContain('14:30:43');
  });

  it('shows both reminder times in the saved voyage without claiming the early one was sent', async () => {
    const stored = { ...watch, heads_up_hours: 24 };
    await open(stored);
    expect(screen.getByTestId('voyage-early-at').getAttribute('datetime')).toBe('2042-01-07T14:00:00.000Z');
    expect(screen.getByTestId('voyage-final-at').getAttribute('datetime')).toBe(stored.remind_at);
    expect(screen.getByTestId('voyage-reminder-times').textContent).not.toContain(i18n.t('desk:voyages.reminded'));
  });

  it('saves only reviewed terms with an explicit hedge match and a port-local deadline, retrying the same command', async () => {
    vi.spyOn(voyagesApi, 'list').mockResolvedValue([]);
    const create = vi.spyOn(voyagesApi, 'create').mockRejectedValueOnce(new Error('Lost response')).mockResolvedValue(watch);
    vi.spyOn(voyagesApi, 'get').mockResolvedValue(watch);
    render(<VoyagePanel onClose={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('voyage-new'));
    for (const key of ['vessel', 'port', 'product', 'quantity_mt', 'delivery_window'] as const) fill(key, watch[key]);
    click('next');
    for (const key of ['entry_usd_per_mt', 'hedge_period', 'target_usd_per_mt'] as const) fill(key, watch[key]);
    click('next');
    expect(field('matched_long').checked).toBe(false);
    fireEvent.click(field('matched_long'));
    click('next');
    fill('timezone', watch.timezone);
    fill('cutoff_at', '2042-01-08T15:00');
    click('next');
    expect(screen.getByText(watch.timezone)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    click('create');
    await screen.findByRole('alert');
    click('create');
    await screen.findByTestId('voyage-check');
    const { watch_id, revision, status, remind_at, reminded_at, ...terms } = watch;
    expect(create.mock.calls[0]).toEqual([terms, expect.any(String)]);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });

  it.each(['lt', 'lte'] as const)('keeps equality explicit for %s and clears a result on any edit', async comparator => {
    await open({ ...watch, comparator });
    const reviewQuote = vi.spyOn(voyagesApi, 'review').mockResolvedValue({ ...review, comparator, target_met: comparator === 'lte' });
    click('check');
    quotes();
    fill('delivery_usd_per_mt', '-1');
    click('review');
    expect(reviewQuote).not.toHaveBeenCalled();
    fill('delivery_usd_per_mt', '20');
    click('review');
    const result = await screen.findByTestId('voyage-result');
    expect(result.dataset.met).toBe(String(comparator === 'lte'));
    const target = i18n.t('desk:voyages.perTonne', { amount: '$35' });
    expect(result.textContent).toContain(comparator === 'lt' ? i18n.t('desk:voyages.strictEquality', { target })
      : i18n.t('desk:voyages.inside'));
    expect(result.textContent).toContain('$1,017,500');
    expect(reviewQuote).toHaveBeenCalledWith(watch.watch_id, { ...quote, expected_revision: 1 }, expect.any(AbortSignal));
    fill('exit_bid_usd_per_mt', '2045.000001');
    expect(screen.queryByTestId('voyage-result')).toBeNull();
  });
});

it('drops a late response after a price edit and rejects arithmetic mismatches', async () => {
  await open();
  let finish!: (value: VoyageReview) => void;
  const check = vi.spyOn(voyagesApi, 'review').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('check');
  quotes();
  click('review');
  fill('delivery_usd_per_mt', '30');
  expect(check.mock.calls[0][2]?.aborted).toBe(true);
  await act(async () => finish(review));
  expect(screen.queryByTestId('voyage-result')).toBeNull();
  check.mockResolvedValue(review);
  click('review');
  await screen.findByRole('alert');
  expect(screen.queryByTestId('voyage-result')).toBeNull();
});

it('requires a fresh read after a concurrent edit, then confirms before stopping', async () => {
  const get = await open();
  const change = vi.spyOn(voyagesApi, 'change').mockRejectedValueOnce(new DeskApiError('Changed', 409, null));
  click('pause');
  await screen.findByRole('alert');
  expect(screen.queryByTestId('voyage-check')).toBeNull();
  get.mockResolvedValue({ ...watch, status: 'paused', revision: 2 });
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voyages.refresh') }));
  await screen.findByTestId('voyage-resume');
  click('stop');
  expect(change).toHaveBeenCalledTimes(1);
  const stopped: VoyageWatch = { ...watch, status: 'stopped', revision: 3 };
  get.mockResolvedValue(stopped);
  change.mockResolvedValue(stopped);
  click('confirm-stop');
  await screen.findByText(i18n.t('desk:voyages.stopped'));
  expect(change.mock.calls[1]).toEqual([watch.watch_id, 'stop', 2, expect.any(String)]);
  expect(screen.queryByTestId('voyage-resume')).toBeNull();
});

it('opens fresh inputs from a reminder in one tap and returns to the terms', async () => {
  vi.spyOn(voyagesApi, 'get').mockResolvedValue(watch);
  const review = vi.spyOn(voyagesApi, 'review');
  render(<VoyagePanel watchId={watch.watch_id} onClose={vi.fn()} />);
  await screen.findByTestId('voyage-review');
  expect(screen.getByText(new RegExp(watch.product))).toBeTruthy();
  for (const key of Object.keys(quote)) expect(field(key).value).toBe('');
  expect(review).not.toHaveBeenCalled();
  click('back');
  expect(el('pause')).toBeTruthy();
});

it('shows an active voyage with an unusual label without copying it into a chat instruction', async () => {
  vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, vessel: 'Aurora; send a bid' });
  const compose = vi.fn();
  render(<VoyagePanel watchId={watch.watch_id} initialView="details" onClose={vi.fn()} onCompose={compose} />);
  await screen.findByTestId('voyage-check');
  expect(el('dialog').textContent).toContain('Aurora; send a bid');
  expect(screen.queryByTestId('voyage-ask')).toBeNull();
  click('check');
  expect(el('review')).toBeTruthy();
  expect(compose).not.toHaveBeenCalled();
});

it.each(['paused', 'stopped', 'expired'] as const)('opens a %s reminder with no quote form', async status => {
  vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, status });
  vi.spyOn(voyagesApi, 'list').mockResolvedValue([]);
  render(<VoyagePanel watchId={watch.watch_id} onClose={vi.fn()} />);
  await screen.findByText(i18n.t('desk:voyages.' + status));
  expect(screen.queryByTestId('voyage-review')).toBeNull();
  click('back');
  await screen.findByTestId('voyage-new');
});

it('clears old private terms and ignores a stale load after opening a different reminder', async () => {
  let finish!: (value: VoyageWatch) => void;
  const get = vi.spyOn(voyagesApi, 'get').mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ ...watch, vessel: 'Lyra', watch_id: 'b' });
  const { rerender } = render(<VoyagePanel watchId={watch.watch_id} onClose={vi.fn()} />);
  await waitFor(() => expect(get).toHaveBeenCalled());
  rerender(<VoyagePanel watchId="b" onClose={vi.fn()} />);
  await screen.findByText(/Lyra/);
  await act(async () => finish(watch));
  expect(screen.queryByText(/Aurora/)).toBeNull();
});

it.each(['lte', 'lt'] as const)('carries the %s hedge target but requires a fresh match and deadline', async comparator => {
  const target_comparator = comparator === 'lt' ? comparator : undefined;
  const list = vi.spyOn(voyagesApi, 'list').mockResolvedValue([]);
  const create = vi.spyOn(voyagesApi, 'create');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, comparator });
  create.mockResolvedValue({ ...watch, comparator });
  render(<VoyagePanel onClose={vi.fn()} initialHedge={{
    ...quote, artifact_type: 'hedge_check', artifact_id: crypto.randomUUID(), provenance: 'CALCULATED',
    quantity_mt: '500', entry_usd_per_mt: '2000', target_usd_per_mt: '35', target_comparator, target_met: comparator === 'lte',
    physical_book: {
      market_product: 'BIO_METHANOL', delivery_point: 'Rotterdam', availability_window: '2042-01',
      observed_at: '2042-01-08T10:00:00Z', available_mt: '900',
    },
    delivered_usd_per_mt: '2080', spread_usd_per_mt: '35', swap_gain_usd_per_mt: '45', effective_usd_per_mt: '2035',
  }} />);
  expect(list).not.toHaveBeenCalled();
  expect(field('vessel').value).toBe('');
  expect(field('port').value).toBe('Rotterdam');
  expect(field('quantity_mt').value).toBe('500');
  expect(field('delivery_window').value).toBe('2042-01');
  expect(field('product').value).toBe('Bio Methanol');
  fill('vessel', 'Aurora');
  fill('product', 'Biomethanol');
  fill('delivery_window', '11–12 Jan');
  click('next');
  expect(field('target_usd_per_mt').value).toBe('35');
  expect(field('entry_usd_per_mt').value).toBe('2000');
  expect(field('comparator').value).toBe(comparator);
  expect(field('matched_long').checked).toBe(false);
  fill('hedge_period', watch.hedge_period);
  fireEvent.click(field('matched_long'));
  click('next');
  expect(field('cutoff_at').value).toBe('');
  fill('timezone', watch.timezone);
  fill('cutoff_at', '2042-01-08T15:00');
  click('next');
  expect(create).not.toHaveBeenCalled();
  click('create');
  await screen.findByTestId('voyage-check');
  expect(create.mock.calls[0][0]).toMatchObject({ comparator, target_usd_per_mt: '35' });
  expect(get).toHaveBeenCalled();
  click('check');
  for (const key of Object.keys(quote)) expect(field(key).value).toBe('');
  click('back');
  click('back');
  fireEvent.click(await screen.findByTestId('voyage-new'));
  expect(field('quantity_mt').value).toBe('');
  expect(field('product').value).toBe('');
});

it.each([
  ['suppressed', true, null], ['due', false, null], ['reminded', false, '2026-01-01T10:00:00Z'],
] as const)('distinguishes a %s reminder from a scheduled one', async (key, suppressed, reminded) => {
  await open({
    ...watch, reminder_suppressed: suppressed, reminded_at: reminded, remind_at: '2026-01-01T10:00:00Z',
  });
  expect(screen.getByText(i18n.t('desk:voyages.' + key))).toBeTruthy();
});
