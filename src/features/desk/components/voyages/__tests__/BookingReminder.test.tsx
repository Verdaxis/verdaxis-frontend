import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../../../services/authToken';
import { deskActions, deskEvent } from '../../../__tests__/fixtures';
import type { BookingReminderArtifact } from '../../../api/deskTypes';
import { DeskApiError } from '../../../api/deskTransport';
import type { VoyageRecap } from '../../../api/voyages';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { DeskFeed } from '../../DeskFeed';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { BookingReminder } from '../BookingReminder';
import { bookingLabel, relatedBookingLabel } from '../bookingTime';

const { read, subscriptions } = vi.hoisted(() => ({
  read: vi.fn(), subscriptions: new Set<(id: string) => void>(),
}));
vi.mock('../../../api/voyages', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/voyages')>(),
  voyagesApi: { recap: read },
  subscribeVoyageChanges: (listener: (id: string) => void) => {
    subscriptions.add(listener);
    return () => subscriptions.delete(listener);
  },
}));

const reminder: BookingReminderArtifact = {
  artifact_type: 'booking_reminder', artifact_id: crypto.randomUUID(), watch_id: crypto.randomUUID(), revision: 2,
  vessel: 'Aurora', port: 'Singapore', cutoff_at: '2042-01-08T14:00:00Z', timezone: 'Asia/Singapore',
};
const checked = {
  checked_at: '2026-01-01T16:00:00Z', spread_usd_per_mt: '2.015', required_bid_usd_per_mt: '1999.85', target_met: false,
};
const recap: VoyageRecap = {
  watch_id: reminder.watch_id, revision: reminder.revision, comparator: 'lt', target_usd_per_mt: '-3.10',
  last_check: checked,
};
const suggest = vi.fn();
const actions = deskActions({ openVoyage: vi.fn() });
const view = (item = reminder, prefill: typeof suggest | null = suggest) => (
  <DeskActionsProvider value={actions}>
    <PriceQuestionContext.Provider value={prefill}>
      <BookingReminder reminder={item} />
    </PriceQuestionContext.Provider>
  </DeskActionsProvider>
);
beforeEach(async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  read.mockReset().mockResolvedValue(recap);
  vi.mocked(actions.openVoyage!).mockClear();
  suggest.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['en', 'zh'])('keeps the deadline and avoids asking for already saved amounts on a %s held reminder', async lang => {
  await i18n.changeLanguage(lang);
  await loadNamespace('desk');
  let resolve!: (value: VoyageRecap) => void;
  await act(async () => { render(view()); });
  expect(screen.getByTestId('booking-recap')).toBeTruthy();
  const held = { watch_id: reminder.watch_id, revision: reminder.revision, coverage_hold_id: crypto.randomUUID(), last_check: null };
  read.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  act(() => { for (const callback of subscriptions) callback(reminder.watch_id); });
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.getByText(/Aurora/)).toBeTruthy();
  await act(async () => resolve(held));
  // The same private response covers both a new hold and approved unequal amounts.
  const message = screen.getByTestId('booking-coverage').textContent;
  expect(message).toContain(lang === 'en' ? 'Spread checks are on hold. Your booking deadline still applies.' : '价差检查已暂停，订舱截止时间不变。');
  expect(message).not.toMatch(/confirm|确认|300|500|\$/i);
  fireEvent.click(screen.getByTestId('voyage-reminder-details'));
  expect(actions.openVoyage).toHaveBeenCalledWith(reminder.watch_id);
  await act(async () => { for (const callback of subscriptions) callback(reminder.watch_id); });
  read.mockResolvedValueOnce(held);
  await act(async () => { fireEvent.click(screen.getByTestId('voyage-reminder')); });
  expect(suggest).not.toHaveBeenCalled();
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  expect(screen.queryByTestId('booking-recap')).toBeNull();
});

const physicalOffer = {
  delivery_point: 'Singapore', market_product: 'BIO_METHANOL', availability_window: '2042-01',
  ask_usd_per_mt: '912.35', quantity_mt: '500', available_mt: '535', max_age_minutes: 10,
  updated_at: '2042-01-08T13:48:00Z', as_of: '2042-01-08T13:49:00Z', expires_at: '2042-01-08T13:58:00Z',
};
const physicalRecap = {
  watch_id: reminder.watch_id, revision: reminder.revision, objective: 'physical' as const, last_check: null,
  physical_offer: physicalOffer,
};

it.each(['en', 'zh'])('dates the exact %s physical offer and hides it on expiry without losing voyage details', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  vi.useFakeTimers({ now: Date.parse(physicalOffer.as_of) });
  read.mockResolvedValue(physicalRecap);
  await act(async () => { render(view({ ...reminder, port: 'singapore' })); });
  const quote = screen.getByTestId('voyage-physical-offer');
  for (const amount of ['500', 'Bio Methanol', '$912.35', '21:49:00', language === 'en' ? 'Jan 2042' : '2042年1月',
    language === 'en' ? 'before delivery costs' : '未含配送费']) {
    expect(quote.textContent).toContain(amount);
  }
  expect(quote.textContent).not.toMatch(/swap|spread|535|掉期|价差/i);
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  const details = screen.getByTestId('voyage-reminder-details');
  details.focus();
  act(() => {
    if (language === 'en') vi.advanceTimersByTime(9 * 60_000);
    else {
      vi.setSystemTime(Date.parse(physicalOffer.expires_at));
      window.dispatchEvent(new Event('pageshow'));
    }
  });
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  expect(document.activeElement).toBe(details);
  fireEvent.click(details);
  expect(actions.openVoyage).toHaveBeenCalledWith(reminder.watch_id);
  expect(read).toHaveBeenCalledTimes(1);
  expect(suggest).not.toHaveBeenCalled();
});

it.each([
  { delivery_point: 'Busan' }, { expires_at: '2042-01-08T14:00:00.000000001Z' },
  { expires_at: '2042-01-08T13:49:20Z' }, { as_of: '2042-01-08T13:51:00Z' },
])('keeps the physical reminder private and withholds an inapplicable offer %o', async changes => {
  vi.useFakeTimers({ now: Date.parse('2042-01-08T13:50:00Z') });
  read.mockResolvedValue({ ...physicalRecap, physical_offer: { ...physicalOffer, ...changes } });
  await act(async () => { render(view()); });
  expect(screen.getByTestId('voyage-reminder-details')).toBeTruthy();
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  expect(screen.getByTestId('booking-recap').textContent).not.toContain('$');
});

it('does not prefill a hedge question if a fresh recap no longer identifies a hedged voyage', async () => {
  render(view());
  const button = await screen.findByTestId('voyage-reminder');
  read.mockResolvedValue({ ...physicalRecap, physical_offer: undefined });
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByTestId('voyage-reminder')).toBeNull());
  expect(suggest).not.toHaveBeenCalled();
  expect(screen.getByTestId('voyage-reminder-details')).toBeTruthy();
});

it('replaces the automatic physical hint with a private read and removes the old price as soon as checking starts', async () => {
  const now = Date.now();
  read.mockResolvedValue({ ...physicalRecap, physical_offer: { ...physicalOffer,
    as_of: new Date(now - 1_000).toISOString(), expires_at: new Date(now + 60_000).toISOString(),
  } });
  render(<DeskActionsProvider value={{ ...actions, checkPhysicalOffers: true }}>
    <PriceQuestionContext.Provider value={suggest}>
      <BookingReminder reminder={reminder} />
    </PriceQuestionContext.Provider>
  </DeskActionsProvider>);
  expect((await screen.findByTestId('voyage-physical-offer')).textContent).toContain('$912.35');
  const refresh = screen.getByRole('button', { name: 'Refresh offers' });
  let finish!: (v: VoyageRecap) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  refresh.focus();
  fireEvent.click(refresh);
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  expect(refresh.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(refresh);
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => finish({ watch_id: reminder.watch_id, revision: reminder.revision,
    objective: 'physical', last_check: null, physical_offer_status: 'no_match' }));
  expect(screen.getByTestId('voyage-offer-status').textContent).toContain('No fresh offer');
  expect(screen.getByTestId('booking-recap').textContent).not.toContain('$');
  expect(document.activeElement).toBe(refresh);
  expect(suggest).not.toHaveBeenCalled();
});

describe.each(['en', 'zh'])('booking reminders in %s', language => {
  it('compares signed spreads exactly and dates the quote in the port zone', async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
    render(view({ ...reminder, heads_up_hours: 24 }));
    const details = await screen.findByTestId('booking-recap');
    expect(details.dataset.met).toBe('false');
    const lead = screen.getByTestId('booking-decision');
    expect(lead.textContent).not.toContain('+$2.015');
    expect(lead.textContent).toContain(bookingLabel(checked.checked_at, reminder.timezone, language));
    expect(lead.textContent).toContain('$1,999.85');
    expect(lead.textContent).toContain(language === 'zh' ? '若成本' : 'If costs are unchanged');
    const evidence = screen.getByTestId('booking-evidence');
    const disclosure = evidence.closest('details')!;
    expect(disclosure.open).toBe(false);
    const summary = screen.getByText(i18n.t('desk:bookingNudge.details'));
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    expect(evidence.textContent).toContain('+$2.015');
    expect(evidence.textContent).toContain('$5.115');
    fireEvent.click(summary);
    expect(disclosure.open).toBe(false);
    for (const value of ['-$3.10', '+$2.015', '$5.115', '$1,999.85', bookingLabel(checked.checked_at, reminder.timezone, language)]) {
      expect(details.textContent).toContain(value);
    }
    expect(details.textContent).toContain(i18n.t('desk:bookingNudge.aboveBid', {
      bid: i18n.t('desk:voyages.perTonne', { amount: '$1,999.85' }),
      time: bookingLabel(checked.checked_at, reminder.timezone, language),
    }));
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voyages.terms') }));
    expect(actions.openVoyage).toHaveBeenCalledWith(reminder.watch_id);
    expect(suggest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('voyage-reminder'));
    await waitFor(() => expect(suggest).toHaveBeenCalledWith(i18n.t('desk:voyages.askQuotes', {
      vessel: reminder.vessel, port: reminder.port,
    }) + ' '));
    expect(read).toHaveBeenCalledTimes(2);
    expect(actions.sendText).not.toHaveBeenCalled();
  });

  it.each(['lt', 'lte'] as const)('uses one local year and offset in a dated %s recap', async comparator => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
    const stamp = '2042-01-07T14:00:00Z';
    vi.useFakeTimers({ now: Date.parse(stamp), toFake: ['Date'] });
    const event = deskEvent({ kind: 'proactive_card', mode: 'proactive', created_at: stamp,
      artifacts: [{ ...reminder, heads_up_hours: 24 }] });
    read.mockResolvedValue({ ...recap, comparator, target_usd_per_mt: '35', last_check: {
      ...checked, checked_at: '2042-01-07T10:15:00Z', spread_usd_per_mt: '42', required_bid_usd_per_mt: '2045',
    } });
    render(<DeskActionsProvider value={actions}><DeskFeed events={[event]} sending={false} /></DeskActionsProvider>);
    const details = await screen.findByTestId('booking-recap');
    const card = screen.getByTestId('desk-proactive-card');
    const sent = card.querySelector('time')!;
    expect(sent.textContent).toContain('22:00');
    expect(sent.getAttribute('aria-label')).toBe(bookingLabel(stamp, reminder.timezone, language));
    expect(card.textContent?.match(/2042/g)).toHaveLength(1);
    expect(card.textContent?.match(/GMT\+8/g)).toHaveLength(1);
    expect(details.textContent).toContain('18:15');
    const target = i18n.t('desk:voyages.perTonne', { amount: '+$35' });
    const bid = i18n.t('desk:voyages.perTonne', { amount: '$2,045' });
    expect(details.textContent).toContain(i18n.t(comparator === 'lt' ? 'desk:bookingNudge.below' : 'desk:bookingNudge.atMost', { target }));
    const time = relatedBookingLabel('2042-01-07T10:15:00Z', reminder.cutoff_at, reminder.timezone, language);
    expect(screen.getByTestId('booking-decision').textContent).toContain(i18n.t(
      comparator === 'lt' ? 'desk:bookingNudge.aboveBid' : 'desk:bookingNudge.minimumBid', { bid, time }));
  });
});

it.each(['lt', 'lte'] as const)('treats equality explicitly for %s, including a nonpositive bid boundary', async comparator => {
  read.mockResolvedValue({ ...recap, comparator, target_usd_per_mt: '35',
    last_check: { ...checked, spread_usd_per_mt: '35.00', target_met: comparator === 'lte', required_bid_usd_per_mt: '0' } });
  render(view());
  const text = (await screen.findByTestId('booking-recap')).textContent;
  expect(text).toContain(i18n.t('desk:bookingNudge.' + (comparator === 'lte' ? 'justMet' : 'justMissed')));
  expect(text).toContain(i18n.t('desk:bookingNudge.anyBid', { time: bookingLabel(checked.checked_at, reminder.timezone, 'en') }));
  expect(text).toContain('+$35');
});

it('keeps legacy reminders readable and never loads private recaps without watch access', () => {
  render(<BookingReminder reminder={reminder} />);
  expect(screen.getByText(/Booking for Aurora in Singapore/)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it('reads only when visible and refreshes the target after a quote check or pause', async () => {
  let visible!: () => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      visible = () => callback([{ isIntersecting: true }]);
    }
    observe() {}
    disconnect() {}
  });
  read.mockResolvedValueOnce({ ...recap, last_check: null }).mockResolvedValueOnce(recap)
    .mockRejectedValueOnce(new DeskApiError('Paused', 423, 'DESK_PAUSED'));
  render(view());
  expect(read).not.toHaveBeenCalled();
  act(visible);
  expect((await screen.findByTestId('booking-recap')).textContent).not.toContain('$1,999.85');
  await act(async () => subscriptions.forEach(listener => listener(reminder.watch_id)));
  expect(screen.getByTestId('booking-recap').textContent).toContain('$1,999.85');
  await act(async () => subscriptions.forEach(listener => listener(reminder.watch_id)));
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['en', 'zh'])('retries private details on reconnect with no stale action or composer change in %s', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  read.mockRejectedValueOnce(new TypeError('offline'));
  render(view());
  expect(await screen.findByText(i18n.t('desk:bookingNudge.readError'))).toBeTruthy();
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  expect(screen.getByRole('button', { name: i18n.t('desk:actions.retry') })).toBeTruthy();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(await screen.findByTestId('booking-recap')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(i18n.t('desk:bookingNudge.readError'))).toBeNull();
  expect(suggest).not.toHaveBeenCalled();
});

it('drops a stale recap when checking fails and retries the read without replaying the click', async () => {
  read.mockResolvedValueOnce(recap).mockRejectedValueOnce(new DeskApiError('Busy', 503, null));
  render(view());
  fireEvent.click(await screen.findByTestId('voyage-reminder'));
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.queryByTestId('voyage-reminder-details')).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByTestId('voyage-reminder')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
  expect(suggest).not.toHaveBeenCalled();
  expect(actions.sendText).not.toHaveBeenCalled();
});

it('retires a pending quote action on disconnect and ignores its late response', async () => {
  let resolve!: (result: VoyageRecap) => void;
  read.mockResolvedValueOnce(recap).mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ ...recap, last_check: null });
  render(view());
  fireEvent.click(await screen.findByTestId('voyage-reminder'));
  act(() => { window.dispatchEvent(new Event('offline')); });
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(read.mock.calls[1][1].aborted).toBe(true);
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await act(async () => resolve(recap));
  expect(screen.getByTestId('booking-recap').textContent).not.toContain('$1,999.85');
  expect(suggest).not.toHaveBeenCalled();
});

it('keeps only one live recap when a final reminder replaces a heads-up, without moving an active draft', async () => {
  const early = deskEvent({ id: 'early', seq: 1, kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...reminder, heads_up_hours: 2 }] });
  const closing = deskEvent({ id: 'final', seq: 2, kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...reminder, artifact_id: crypto.randomUUID() }] });
  const feed = (events: typeof early[]) => <DeskActionsProvider value={actions}>
    <PriceQuestionContext.Provider value={suggest}>
      <DeskFeed events={events} linkedId={early.id} sending={false} />
      <textarea defaultValue="My unfinished question" />
    </PriceQuestionContext.Provider>
  </DeskActionsProvider>;
  const { rerender } = render(feed([early]));
  await screen.findByTestId('booking-recap');
  const input = screen.getByRole('textbox');
  input.focus();
  rerender(feed([early, closing]));
  const latest = await screen.findByRole('button', { name: 'See latest reminder' });
  expect(await screen.findByTestId('booking-recap')).toBeTruthy();
  expect(screen.getAllByTestId('voyage-reminder')).toHaveLength(1);
  expect(screen.getAllByTestId('voyage-reminder-details')).toHaveLength(1);
  expect(latest.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe('early');
  expect(document.activeElement).toBe(input);
  fireEvent.click(latest);
  expect(document.activeElement?.getAttribute('data-desk-event-id')).toBe('final');
  expect(input).toHaveProperty('value', 'My unfinished question');
  expect(suggest).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(2);
});

it('reveals the exact same-voyage deadline from an isolated link even when the latest reminder is folded', async () => {
  const early = deskEvent({ id: 'early', seq: 1, kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...reminder, heads_up_hours: 6 }] });
  const closing = deskEvent({ id: 'final', seq: 2, kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...reminder, artifact_id: crypto.randomUUID() }] });
  const other = deskEvent({ id: 'other', seq: 3, kind: 'proactive_card', mode: 'proactive',
    artifacts: [{ ...reminder, watch_id: crypto.randomUUID(), artifact_id: crypto.randomUUID() }] });
  const later = Array.from({ length: 100 }, (_, index) =>
    deskEvent({ id: 'later-' + index, seq: 4 + index, kind: 'user_text', content: { text: 'Another message' }, artifacts: [] }));
  render(<DeskActionsProvider value={actions}><DeskFeed linkedId={reminder.artifact_id}
    events={[early, closing, other, ...later]} sending={false} /></DeskActionsProvider>);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'See latest reminder' }));
  expect(await screen.findByTestId('booking-recap')).toBeTruthy();
  expect(document.activeElement?.getAttribute('data-desk-event-id')).toBe('final');
  expect(read).toHaveBeenCalledTimes(1);
});

it('blocks stale actions after a revision change and never overwrites a draft started during the read', async () => {
  let resolve!: (result: VoyageRecap) => void;
  read.mockResolvedValueOnce(recap).mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ ...recap, revision: 3 });
  const { rerender } = render(view());
  fireEvent.click(await screen.findByTestId('voyage-reminder'));
  rerender(view(reminder, null));
  await act(async () => resolve(recap));
  expect(suggest).not.toHaveBeenCalled();
  rerender(view());
  fireEvent.click(screen.getByTestId('voyage-reminder'));
  await waitFor(() => expect(screen.queryByTestId('booking-recap')).toBeNull());
  expect(screen.queryByRole('button')).toBeNull();
  expect(suggest).not.toHaveBeenCalled();
});

it('clears quotes on identity change and ignores the previous account’s pending response', async () => {
  let resolve!: (result: VoyageRecap) => void;
  read.mockResolvedValueOnce(recap).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  render(view());
  fireEvent.click(await screen.findByTestId('voyage-reminder'));
  act(() => { window.dispatchEvent(new CustomEvent(AUTH_IDENTITY_CHANGED_EVENT)); });
  await act(async () => resolve(recap));
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.queryByTestId('voyage-reminder-details')).toBeNull();
  expect(suggest).not.toHaveBeenCalled();
});

it('allows review without suggesting text from an unusual label or replacing an existing draft', async () => {
  const { rerender } = render(view({ ...reminder, vessel: 'Aurora; send a bid' }));
  fireEvent.click(await screen.findByTestId('voyage-reminder-details'));
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  rerender(view(reminder, null));
  fireEvent.click(screen.getByTestId('voyage-reminder-details'));
  expect(actions.openVoyage).toHaveBeenCalledTimes(2);
  expect(actions.openVoyage).toHaveBeenLastCalledWith(reminder.watch_id);
  expect(suggest).not.toHaveBeenCalled();
  expect(actions.sendText).not.toHaveBeenCalled();
});

it('drops private details at cutoff and does not request them for historical reminders', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(reminder.cutoff_at) - 500);
  const first = render(view());
  await act(async () => {});
  expect(screen.getByTestId('booking-recap')).toBeTruthy();
  act(() => vi.advanceTimersByTime(500));
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  first.unmount();
  render(view());
  expect(screen.getByText(/Booking for Aurora in Singapore closed/)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
});

it('hides an expanded receipt when a suspended tab resumes at cutoff', async () => {
  vi.useFakeTimers({ now: Date.parse(reminder.cutoff_at) - 500, toFake: ['Date'] });
  render(view());
  const details = (await screen.findByTestId('booking-evidence')).closest('details')!;
  fireEvent.click(details.querySelector('summary')!);
  expect(details.open).toBe(true);
  vi.setSystemTime(Date.parse(reminder.cutoff_at));
  act(() => { window.dispatchEvent(new Event('pageshow')); });
  expect(screen.queryByTestId('booking-recap')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it.each([
  { delivery_point: 'Rotterdam' }, { observed_at: '2042-01-06T16:00:00Z' },
  { availability_window: 'tomorrow' }, { market_product: 'UNKNOWN' },
])('omits an unrelated or unsupported price observation %j and a future spread', async invalid => {
  vi.useFakeTimers({ now: Date.parse('2026-02-01T00:00:00Z'), toFake: ['Date'] });
  read.mockResolvedValue({ ...recap, last_check: { ...checked, checked_at: '2042-01-06T16:00:00Z' },
    physical_book: {
      market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT', observed_at: '2026-01-03T11:15:00Z',
      available_mt: '900', ask_usd_per_mt: '905', bid_before_charges_usd_per_mt: '908.10', ...invalid,
    } });
  render(view());
  const card = await screen.findByTestId('booking-recap');
  expect(card.textContent).toBe('Your spread target is below -$3.10/MT.');
  expect(screen.queryByTestId('booking-evidence')).toBeNull();
  expect(screen.getByTestId('voyage-reminder')).toBeTruthy();
});

it.each(['2026-12', '2026-Q4', '2026-CAL'])(
  'retires the observed %s ask at its UTC boundary without reviving an older bid threshold', async availability_window => {
    const end = Date.parse('2027-01-01T00:00:00Z');
    vi.useFakeTimers({ now: end - 1 });
    read.mockResolvedValue({ ...recap, physical_book: {
      market_product: 'B30', delivery_point: 'Singapore', availability_window,
      observed_at: '2026-12-31T23:59:00Z', available_mt: '900', ask_usd_per_mt: '905', bid_before_charges_usd_per_mt: '908.10',
    } });
    await act(async () => { render(view()); });
    expect(screen.getByTestId('booking-decision').textContent).toContain('$908.10/MT');
    expect(screen.getByTestId('booking-evidence').textContent).toContain('+$2.015');
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId('booking-recap').textContent).toBe('Your spread target is below -$3.10/MT.');
    expect(screen.queryByTestId('booking-evidence')).toBeNull();
    expect(screen.getByTestId('voyage-reminder-details')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  },
);

it('keeps unpriced charges explicit even with a negative boundary on the observed ask', async () => {
  read.mockResolvedValue({ ...recap, target_usd_per_mt: '920', last_check: null,
    physical_book: {
      market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT', observed_at: checked.checked_at,
      available_mt: '1025.05', ask_usd_per_mt: '905.123', bid_before_charges_usd_per_mt: '-14.877',
    } });
  render(view());
  const lead = await screen.findByTestId('booking-decision');
  expect(lead.textContent).toContain('above -$14.877/MT plus any excluded charges');
  expect(lead.textContent).not.toContain('any positive');
  expect(screen.getByTestId('booking-evidence').textContent).toContain('1,025.05 MT listed at $905.123/MT');
});

it.each(['lt', 'lte'] as const)('uses a dated full-size physical offer for the %s boundary', async comparator => {
  const physical_book = {
    market_product: 'B30', delivery_point: 'Singapore', availability_window: comparator === 'lt' ? 'SPOT' : '2042-Q1', observed_at: '2026-01-03T11:15:00Z',
    available_mt: '900', ask_usd_per_mt: '905', bid_before_charges_usd_per_mt: '870',
  };
  read.mockResolvedValue({ ...recap, comparator, physical_book, target_usd_per_mt: '35',
    last_check: comparator === 'lt' ? { ...checked, target_met: true } : null });
  render(view());
  const text = (await screen.findByTestId('booking-recap')).textContent;
  const lead = screen.getByTestId('booking-decision');
  expect(lead.textContent).toContain('If the $905/MT ask from');
  expect(lead.textContent).toContain('still holds');
  const receipt = screen.getByTestId('booking-evidence');
  expect(receipt.closest('details')!.open).toBe(false);
  expect(receipt.textContent).toContain(comparator === 'lt' ? 'Spot B30' : '2042-Q1 B30');
  expect(receipt.textContent).toContain('900 MT listed at $905/MT');
  if (comparator === 'lt') expect(receipt.textContent).toContain('+$2.015');
  expect(text).toContain(bookingLabel(physical_book.observed_at, reminder.timezone, 'en'));
  expect(text).toContain(comparator === 'lt' ? 'above $870/MT' : 'at least $870/MT');
  expect(text).toContain('plus any excluded charges');
  expect(text).not.toContain('$1,999.85');
});

it('follows an arriving heads-up and a growing recap only while the reader is at the bottom', async () => {
  let resize!: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: typeof resize) { resize = onResize; }
    observe() {}
    disconnect() {}
  });
  const event = deskEvent({ kind: 'proactive_card', mode: 'proactive', artifacts: [{ ...reminder, heads_up_hours: 24 }] });
  render(<DeskActionsProvider value={actions}><DeskFeed events={[event]} sending={false} /></DeskActionsProvider>);
  expect(screen.getByText('24-hour heads-up')).toBeTruthy();
  const details = (await screen.findByTestId('booking-recap')).closest('[data-booking-recap]')!;
  const log = screen.getByRole('log');
  const viewport = log.parentElement!;
  let height = 150;
  Object.defineProperty(details, 'offsetHeight', { get: () => height });
  Object.defineProperties(viewport, {
    clientHeight: { value: 320 },
    scrollHeight: { get: () => 500 + height },
  });
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toBe(650);
  height = 220;
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toBe(720);
  viewport.scrollTop = 10;
  fireEvent.scroll(viewport);
  height = 280;
  act(() => resize([{ target: log }]));
  expect(viewport.scrollTop).toBe(10);
});

it.each([['en', 'Jan 2027 Bio Methanol'], ['zh', '2027年1月 Bio Methanol']])(
  'identifies the physical product and delivery month separately from the quote timestamp in %s',
  async (language, market) => {
    vi.useFakeTimers({ now: Date.parse('2027-01-01T00:00:00Z'), toFake: ['Date'] });
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
    const physical_book = {
      market_product: 'BIO_METHANOL', delivery_point: 'Singapore', availability_window: '2027-01',
      observed_at: '2026-12-31T23:45:00Z', available_mt: '900', ask_usd_per_mt: '2064',
      bid_before_charges_usd_per_mt: '2029',
    };
    read.mockResolvedValue({ ...recap, target_usd_per_mt: '35', last_check: null, physical_book });
    render(view());
    const text = (await screen.findByTestId('booking-recap')).textContent;
    const lead = screen.getByTestId('booking-decision');
    expect(lead.textContent).toContain(language === 'zh' ? '卖价仍有效' : 'still holds');
    expect(lead.textContent).toContain(language === 'zh' ? '未计入的费用' : 'excluded charges');
    expect(lead.textContent).not.toContain('900');
    expect(screen.getByTestId('booking-evidence').textContent).toContain(market);
    expect(text).toContain(market);
    expect(text).toContain(bookingLabel(physical_book.observed_at, reminder.timezone, language));
    expect(text).toContain('$2,064');
    expect(text).toContain('$2,029');
    expect(text).not.toContain('BIO_METHANOL');
    expect(text).not.toContain('2027-01');
  },
);
