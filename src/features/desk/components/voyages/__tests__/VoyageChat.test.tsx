import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import type { DeskApi } from '../../../api/deskApi';
import type { BookingReminderArtifact, DeskCapabilities, VoyageAttentionArtifact, VoyageDraftArtifact } from '../../../api/deskTypes';
import { notifyVoyageChange, voyagesApi, type PhysicalRecap, type VoyageWatch } from '../../../api/voyages';
import { getAuthGeneration } from '../../../../../services/authToken';
import { DeskSession } from '../../DeskSession';
import { publishReceipt } from '../receiptUpdates';

const draft: VoyageDraftArtifact = {
  artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(),
  terms: {
    vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', quantity_mt: '500', delivery_window: '11–12 Jan',
    entry_usd_per_mt: '2000', hedge_period: 'Jan 2042', matched_long: true, target_usd_per_mt: '35',
    comparator: 'lt', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00Z',
  },
};
const watch: VoyageWatch = {
  ...draft.terms, watch_id: crypto.randomUUID(), revision: 1, status: 'active',
  remind_at: '2042-01-08T13:30:00Z', reminded_at: null,
};
const reminder: BookingReminderArtifact = {
  artifact_type: 'booking_reminder', artifact_id: crypto.randomUUID(), watch_id: watch.watch_id,
  revision: watch.revision, vessel: watch.vessel, port: watch.port, cutoff_at: watch.cutoff_at, timezone: watch.timezone,
};

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function session(artifact: BookingReminderArtifact | VoyageAttentionArtifact | VoyageDraftArtifact, text = '', flags: Partial<DeskCapabilities> = {}) {
  vi.stubGlobal('IntersectionObserver', undefined);
  const event = deskEvent({
    ...(artifact.artifact_type === 'booking_reminder' ? { kind: 'proactive_card' as const, mode: 'proactive' as const } : {}),
    content: { text }, artifacts: [artifact],
  });
  const sendTurn = vi.fn();
  const api = { threads: {
    list: async () => [{ id: event.thread_id, status: 'open' }], events: async () => [event], sendTurn,
  } } as unknown as DeskApi;
  await act(async () => {
    render(<DeskSession api={api} capabilities={capabilities({ watch_mode: 'manual', ...flags })} />);
  });
  return sendTurn;
}

const physical = {
  objective: 'physical' as const, vessel: 'Aurora', port: 'Rotterdam', product: 'Bio Methanol', quantity_mt: '500',
  delivery_window: '11–12 Jan', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00Z', heads_up_hours: 24,
};
const booked = {
  ...physical, watch_id: watch.watch_id, revision: 1, status: 'active' as const,
  remind_at: '2042-01-08T13:30:00Z', reminded_at: null,
};
const bookingDraft = { ...draft, terms: physical };
const hedgeCopy = /spread|swap|hedge|check quotes|价差|掉期|套保|核对报价/i;

const savedSpot = {
  ...bookingDraft, terms: { ...physical, delivery_window: 'SPOT' }, saved_watch: { ...booked, delivery_window: 'SPOT' },
};
const physicalRead: PhysicalRecap = { watch_id: booked.watch_id, revision: 1, objective: 'physical', last_check: null };
const currentOffer = () => ({
  market_product: 'BIO_METHANOL', delivery_point: booked.port, availability_window: 'SPOT', quantity_mt: '500.00',
  available_mt: '550', ask_usd_per_mt: '731.91', updated_at: new Date(Date.now() - 5_000).toISOString(),
  as_of: new Date(Date.now() - 1_000).toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString(), max_age_minutes: 10,
});

it.each(['en', 'zh'])('checks a saved SPOT booking only on request in %s, with no automatic price replay', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const read = vi.spyOn(voyagesApi, 'recap').mockResolvedValue({ ...physicalRead, physical_offer: currentOffer() });
  const create = vi.spyOn(voyagesApi, 'create');
  const send = await session(savedSpot, '', { physical_voyages: false, procurement_enabled: true });
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep this unfinished.' } });
  const check = await screen.findByTestId('voyage-check-offers');
  fireEvent(window, new Event('focus'));
  fireEvent(window, new Event('online'));
  expect(read).not.toHaveBeenCalled();
  check.focus();
  fireEvent.click(check);
  const result = await screen.findByTestId('voyage-physical-offer');
  expect(result.textContent).toContain('$731.91');
  expect(result.textContent).toContain(language === 'en' ? 'before delivery costs' : '未含配送费');
  expect(read).toHaveBeenCalledExactlyOnceWith(booked.watch_id, expect.any(AbortSignal));
  expect(document.activeElement).toBe(check);
  fireEvent(window, new Event('offline'));
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  fireEvent(window, new Event('online'));
  fireEvent(window, new Event('focus'));
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ ...physicalRead, physical_offer_status: 'no_match' } satisfies PhysicalRecap);
  fireEvent.click(check);
  await screen.findByText(i18n.t('desk:bookingNudge.offer.no_match'));
  expect(screen.getByTestId('voyage-draft').textContent).not.toContain('$731.91');
  expect(input).toHaveProperty('value', 'Keep this unfinished.');
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('lets the buyer follow up on the second deadline in %s without sending', async language => {
  await i18n.changeLanguage(language);
  const now = Date.now();
  const card: VoyageAttentionArtifact = {
    artifact_type: 'voyage_attention', artifact_id: crypto.randomUUID(),
    summary: {
      as_of: new Date(now).toISOString(), total: 2,
      items: ['Aurora', 'Vega'].map((vessel, index) => ({
        vessel, port: 'Singapore', timezone: 'UTC', priority: 'urgent', reminder: 'pending',
        cutoff_at: new Date(now + (16 + index * 12) * 60_000).toISOString(),
      })),
    },
  };
  const answer = language === 'en' ? 'Vega’s reminder is pending.' : 'Vega 的提醒还没发。';
  const send = await session(card, answer);
  expect(await screen.findByText(answer)).toBeTruthy();
  const panel = screen.getByTestId('voyage-attention');
  const details = panel.closest('details')!;
  expect(details.open).toBe(false);
  const editor = screen.getByRole('textbox');
  fireEvent.click(details.querySelector('summary')!);
  const question = (vessel: string) => i18n.t('desk:voyageAttention.check', { vessel });
  fireEvent.click(within(panel).getByRole('button', { name: question('Vega') }));
  expect(editor).toHaveProperty('value', i18n.t('desk:voyages.askQuotes', { vessel: 'Vega', port: 'Singapore' }) + ' ');
  expect(within(panel).queryByRole('button')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('opens the current voyage list from a %s physical deadline and checks only the chosen booking', async lang => {
  await i18n.changeLanguage(lang);
  await loadNamespace('desk');
  const now = Date.now();
  const first = {
    ...savedSpot.saved_watch,
    remind_at: new Date(now - 10 * 60_000).toISOString(), cutoff_at: new Date(now + 20 * 60_000).toISOString(),
  };
  const second = { ...first, watch_id: crypto.randomUUID(), vessel: 'Argo' };
  const item = { vessel: first.vessel, port: first.port, timezone: first.timezone, cutoff_at: first.cutoff_at,
    objective: 'physical' as const, priority: 'urgent' as const, reminder: 'sent' as const };
  const card: VoyageAttentionArtifact = {
    artifact_type: 'voyage_attention', artifact_id: crypto.randomUUID(),
    summary: { as_of: new Date(now).toISOString(), items: [item], total: 1 },
  };
  const list = vi.spyOn(voyagesApi, 'list').mockResolvedValue([first, second]);
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(second);
  const read = vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
    ...physicalRead, watch_id: second.watch_id, physical_offer: currentOffer(),
  });
  const send = await session(card, '', { physical_voyages: false, procurement_enabled: true });
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'Unsent' } });
  const summary = within(screen.getByTestId('voyage-attention'));
  fireEvent.click(summary.getByRole('button', { name: i18n.t('desk:voyages.viewSaved') }));
  const rows = await screen.findAllByTestId('voyage-row');
  expect(list).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), true);
  expect(get).not.toHaveBeenCalled();
  fireEvent.click(rows[1]);
  const panel = within(screen.getByTestId('voyage-dialog'));
  const check = await panel.findByTestId('voyage-check-offers');
  expect(get).toHaveBeenCalledExactlyOnceWith(second.watch_id, expect.any(AbortSignal));
  expect(panel.getByText(/Argo/)).toBeTruthy();
  expect(panel.queryByTestId('voyage-ask')).toBeNull();
  expect(panel.queryByTestId('voyage-check')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  check.focus();
  fireEvent.click(check);
  expect((await panel.findByTestId('voyage-physical-offer')).textContent).toContain('$731.91');
  expect(document.activeElement).toBe(check);
  expect(read).toHaveBeenCalledExactlyOnceWith(second.watch_id, expect.any(AbortSignal));
  expect(editor).toHaveProperty('value', 'Unsent');
  expect(send).not.toHaveBeenCalled();
});

it('explains an exact-date booking without accepting a broader SPOT offer on refresh', async () => {
  const read = vi.spyOn(voyagesApi, 'recap')
    .mockResolvedValueOnce({ ...physicalRead, physical_offer_status: 'needs_window' } satisfies PhysicalRecap)
    .mockResolvedValueOnce({ ...physicalRead, physical_offer: currentOffer() });
  await session({ ...bookingDraft, saved_watch: booked }, '', { physical_voyages: true, procurement_enabled: true });
  const check = await screen.findByTestId('voyage-check-offers');
  fireEvent.click(check);
  await screen.findByText(i18n.t('desk:bookingNudge.offer.needs_window'));
  fireEvent.click(check);
  await screen.findByText(i18n.t('desk:bookingNudge.offer.unavailable'));
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([{ quantity_mt: '450' }, { market_product: 'B30' }, { delivery_point: 'Busan' }])(
  'ignores an otherwise fresh price that does not match the saved receipt %o', async changes => {
    vi.spyOn(voyagesApi, 'recap').mockResolvedValue({ ...physicalRead, physical_offer: { ...currentOffer(), ...changes } });
    await session(savedSpot, '', { physical_voyages: true, procurement_enabled: true });
    fireEvent.click(await screen.findByTestId('voyage-check-offers'));
    await screen.findByText(i18n.t('desk:bookingNudge.offer.unavailable'));
    expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  },
);

it('drops an interrupted offer after a later pause, without offering refresh on the old revision', async () => {
  let finish!: (v: PhysicalRecap) => void;
  const read = vi.spyOn(voyagesApi, 'recap').mockReturnValue(new Promise(resolve => { finish = resolve; }));
  await session(savedSpot, '', { physical_voyages: true, procurement_enabled: true });
  fireEvent.click(await screen.findByTestId('voyage-check-offers'));
  act(() => notifyVoyageChange(booked.watch_id));
  expect(read.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => finish({ ...physicalRead, physical_offer: currentOffer() }));
  expect(screen.queryByTestId('voyage-check-offers')).toBeNull();
  expect(screen.queryByTestId('voyage-physical-offer')).toBeNull();
  expect(screen.getByTestId('voyage-open-saved')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
});

it.each([
  ['en', 'Does this timing work?'],
  ['en', 'I used the earlier cutoff for Rotterdam.'],
  ['zh', '这样安排可以吗？'],
  ['zh', '我用了鹿特丹较早的截止时间。'],
])('keeps Vela’s reply and shows the same swap condition in %s — %s', async (language, invitation) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const create = vi.spyOn(voyagesApi, 'create');
  const send = await session(draft, invitation);
  const save = await screen.findByTestId('voyage-save-draft');
  const group = save.closest<HTMLElement>('[role=group]')!;
  expect(group.textContent).toContain(invitation);
  const condition = i18n.t('desk:voyages.matchRequired', { quantity: '500' });
  expect(within(group).getAllByText(condition)).toHaveLength(1);
  expect(save.textContent).toBe(i18n.t('desk:voyages.confirmMatch'));
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('saves a physical booking in %s only after approval and preserves the draft on return', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const create = vi.spyOn(voyagesApi, 'create').mockResolvedValue(booked);
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(booked);
  const monitor = vi.spyOn(voyagesApi, 'monitor');
  const invitation = language === 'en' ? 'Does this timing work for you?' : '这样提醒你可以吗？';
  const send = await session(bookingDraft, invitation, { physical_voyages: true, book_monitoring: true });
  const save = await screen.findByRole('button', { name: language === 'en' ? 'Save reminder' : '保存提醒' });
  const card = screen.getByTestId('voyage-draft');
  expect(card.textContent).not.toMatch(hedgeCopy);
  for (const term of ['Aurora', 'Rotterdam', 'Bio Methanol', '500', '11–12 Jan', '15:00', '14:30', 'GMT+1']) {
    expect(card.textContent).toContain(term);
  }
  expect(card.closest('[role=group]')!.textContent?.match(/[?？]/g)).toHaveLength(1);
  expect(card.textContent).not.toContain(physical.timezone);
  expect(card.querySelector('time')?.title).toBe(physical.timezone);
  expect(screen.getByRole('textbox')).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  expect(get).not.toHaveBeenCalled();
  save.focus();
  fireEvent.click(save, { detail: 0 });
  const summary = await screen.findByTestId('voyage-saved-terms');
  expect(document.activeElement).toBe(summary);
  expect(create).toHaveBeenCalledExactlyOnceWith(physical, draft.artifact_id);
  expect(get).toHaveBeenCalledExactlyOnceWith(booked.watch_id, expect.any(AbortSignal));
  fireEvent.click(summary);
  expect(summary.closest('details')!.textContent).toContain('Bio Methanol');
  expect(summary.closest('details')!.textContent).toContain(physical.timezone);
  expect(summary.closest('details')!.textContent).toContain(invitation);
  expect(screen.getByTestId('voyage-draft').textContent).not.toMatch(hedgeCopy);
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep this unfinished.' } });
  fireEvent.click(screen.getByTestId('voyage-open-saved'));
  await screen.findByTestId('voyage-pause');
  expect(screen.getByRole('dialog').textContent).not.toMatch(hedgeCopy);
  expect(screen.queryByTestId('voyage-ask')).toBeNull();
  expect(screen.queryByTestId('voyage-check')).toBeNull();
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(input).toHaveProperty('value', 'Keep this unfinished.');
  expect(send).not.toHaveBeenCalled();
  expect(monitor).not.toHaveBeenCalled();
});

it.each<Partial<DeskCapabilities>>([
  {}, { physical_voyages: false }, { physical_voyages: true, watch_mode: 'off' },
  { physical_voyages: true, role: 'SUPPLIER' }, { physical_voyages: true, paused: true },
])('keeps this physical draft read only with %o', async flags => {
  const create = vi.spyOn(voyagesApi, 'create');
  await session(bookingDraft, '', flags);
  await screen.findByTestId('voyage-draft');
  expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it.each([true, false, undefined])('opens a stored receipt and uses the correct watch list when support is %s', async enabled => {
  const create = vi.spyOn(voyagesApi, 'create');
  vi.spyOn(voyagesApi, 'get').mockResolvedValue(booked);
  const other = { ...watch, watch_id: crypto.randomUUID(), vessel: 'Odyssey' };
  const list = vi.spyOn(voyagesApi, 'list').mockResolvedValue(enabled === undefined ? [other] : [booked, other]);
  await session({ ...bookingDraft, saved_watch: booked }, '', { physical_voyages: enabled });
  expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  expect(screen.queryByTestId('voyage-check-offers')).toBeNull();
  fireEvent.click(await screen.findByTestId('voyage-open-saved'));
  await screen.findByTestId('voyage-pause');
  expect(screen.queryByTestId('voyage-check-offers')).toBeNull();
  fireEvent.click(screen.getByTestId('voyage-back'));
  const rows = await screen.findAllByTestId('voyage-row');
  expect(rows).toHaveLength(enabled === undefined ? 1 : 2);
  expect(list.mock.calls).toEqual([enabled === undefined ? [expect.any(AbortSignal)] : [expect.any(AbortSignal), true]]);
  expect(create).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('updates the %s receipt through pause, resume and stop before the panel closes', async language => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const original = savedSpot.saved_watch;
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(original);
  const change = vi.spyOn(voyagesApi, 'change');
  const read = vi.spyOn(voyagesApi, 'recap');
  await session(savedSpot, '', { physical_voyages: true, procurement_enabled: true });
  const status = screen.getByTestId('voyage-draft').querySelector('[role=status]')!;
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep my draft' } });
  fireEvent.click(screen.getByTestId('voyage-open-saved'));
  for (const [action, result, revision] of [['pause', 'paused', 2], ['resume', 'active', 3], ['stop', 'stopped', 4]] as const) {
    const button = await screen.findByTestId('voyage-' + action);
    const next = { ...original, revision, status: result };
    change.mockResolvedValueOnce(next);
    if (action === 'stop') get.mockReturnValueOnce(new Promise(() => {}));
    else get.mockResolvedValueOnce(next);
    await act(async () => { fireEvent.click(button); });
    if (action === 'stop') {
      expect(status.textContent).toBe(i18n.t('desk:voyages.savedDraft'));
      await act(async () => { fireEvent.click(screen.getByTestId('voyage-confirm-stop')); });
    }
    expect(status.textContent).toBe(i18n.t('desk:voyages.' + (result === 'active' ? 'savedDraft' : result)));
    const receipt = within(screen.getByTestId('voyage-draft'));
    const panel = within(screen.getByTestId('voyage-dialog'));
    expect(Boolean(receipt.queryByTestId('voyage-check-offers'))).toBe(result === 'active');
    expect(Boolean(panel.queryByTestId('voyage-check-offers'))).toBe(result === 'active');
  }
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(status.textContent).toBe(i18n.t('desk:voyages.stopped'));
  expect(input).toHaveProperty('value', 'Keep my draft');
  expect(get).toHaveBeenCalledTimes(4);
  expect(read).not.toHaveBeenCalled();
  expect(change).toHaveBeenCalledTimes(3);
});

it('accepts only a newer receipt for this account and voyage, even when updates arrive out of order', async () => {
  const original = savedSpot.saved_watch;
  const owner = getAuthGeneration();
  const paused = { ...original, revision: 3, status: 'paused' as const };
  vi.spyOn(voyagesApi, 'get').mockResolvedValueOnce(paused);
  await session(savedSpot, '', { physical_voyages: true, procurement_enabled: true });
  const state = screen.getByTestId('voyage-draft').querySelector('[role=status]')!;
  await act(async () => { fireEvent.click(screen.getByTestId('voyage-open-saved')); });
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(state.textContent).toBe(i18n.t('desk:voyages.paused'));
  act(() => {
    publishReceipt(owner, { ...original, revision: 2 });
    publishReceipt(owner, { ...original, revision: 3 });
    publishReceipt(owner, { ...original, revision: 4, watch_id: crypto.randomUUID() });
    publishReceipt(owner + 1, { ...original, revision: 4 });
  });
  expect(state.textContent).toBe(i18n.t('desk:voyages.paused'));
  act(() => {
    publishReceipt(owner, { ...original, revision: 6, status: 'stopped' });
    publishReceipt(owner, { ...original, revision: 5 });
  });
  expect(state.textContent).toBe(i18n.t('desk:voyages.stopped'));
  expect(screen.queryByTestId('voyage-check-offers')).toBeNull();
});

it('manages an existing booking from its live reminder after creation is disabled', async () => {
  const read = vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
    watch_id: booked.watch_id, revision: 1, objective: 'physical', last_check: null,
  });
  const change = vi.spyOn(voyagesApi, 'change');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(booked);
  const review = vi.spyOn(voyagesApi, 'review');
  const monitor = vi.spyOn(voyagesApi, 'monitor');
  const send = await session(reminder, '', { physical_voyages: false, spread_monitoring: true });
  const details = await screen.findByTestId('voyage-reminder-details');
  expect(screen.queryByTestId('voyage-reminder')).toBeNull();
  expect(read).toHaveBeenCalledWith(booked.watch_id, expect.any(AbortSignal));
  fireEvent.click(details);
  for (const [action, status, revision] of [['pause', 'paused', 2], ['resume', 'active', 3], ['stop', 'stopped', 4]] as const) {
    const control = await screen.findByTestId('voyage-' + action);
    const result = { ...booked, status, revision };
    change.mockResolvedValue(result);
    get.mockResolvedValue(result);
    expect(screen.getByRole('dialog').textContent).not.toMatch(hedgeCopy);
    fireEvent.click(control);
    if (action === 'stop') {
      expect(change).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('dialog').textContent).not.toMatch(hedgeCopy);
      fireEvent.click(screen.getByTestId('voyage-confirm-stop'));
    }
    await screen.findByText(i18n.t('desk:voyages.' + status));
    expect(change).toHaveBeenLastCalledWith(booked.watch_id, action, revision - 1, expect.any(String));
  }
  expect(screen.queryByTestId('voyage-pause')).toBeNull();
  expect(review).not.toHaveBeenCalled();
  expect(monitor).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('goes from a chat reminder to its current terms and back to an editable question without sending', async () => {
  vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
    watch_id: watch.watch_id, revision: 1, comparator: 'lt', target_usd_per_mt: '35', last_check: null,
  });
  const list = vi.spyOn(voyagesApi, 'list');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(watch);
  const send = await session(reminder);
  fireEvent.click(await screen.findByTestId('voyage-reminder-details'));
  const ask = await screen.findByTestId('voyage-ask');
  expect(get).toHaveBeenCalledWith(watch.watch_id, expect.any(AbortSignal));
  expect(list).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').textContent).toContain('Aurora');
  const deadline = screen.getByRole('dialog').querySelector('time')!;
  expect(deadline.dateTime).toBe(watch.cutoff_at);
  expect(deadline.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(ask);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Check quotes for Aurora in Rotterdam. ');
  expect(send).not.toHaveBeenCalled();
});

it('opens a saved reply at its latest revision and preserves an unfinished chat message', async () => {
  vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, revision: 2, status: 'stopped' });
  const create = vi.spyOn(voyagesApi, 'create');
  const send = await session({ ...draft, saved_watch: watch });
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'My unfinished question' } });
  fireEvent.click(await screen.findByTestId('voyage-open-saved'));
  await within(screen.getByRole('dialog')).findByText(i18n.t('desk:voyages.stopped'));
  expect(within(screen.getByTestId('voyage-draft')).getByRole('status').textContent).toBe(i18n.t('desk:voyages.stopped'));
  expect(screen.queryByTestId('voyage-check')).toBeNull();
  expect(screen.queryByTestId('voyage-ask')).toBeNull();
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(input).toHaveProperty('value', 'My unfinished question');
  expect(send).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('keeps the original %s invitation in the saved terms and refreshes only the selected voyage', async lang => {
  await i18n.changeLanguage(lang);
  await loadNamespace('desk');
  const invitation = lang === 'en' ? 'Does this timing work?' : '这个时间可以吗？';
  const terms = { ...draft.terms, heads_up_hours: 24 };
  const saved = { ...watch, ...terms };
  const create = vi.spyOn(voyagesApi, 'create');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...saved, revision: 2, status: 'stopped' });
  const send = await session({ ...draft, terms, saved_watch: saved }, invitation);
  const summary = await screen.findByTestId('voyage-saved-terms');
  const disclosure = summary.closest('details')!;
  expect(disclosure.open).toBe(false);
  expect(screen.getByText(invitation).closest('details')).toBe(disclosure);
  expect(summary.closest('[data-desk-event-id]')?.getAttribute('data-desk-event-id')).toBe('event-1');
  fireEvent.click(summary);
  expect(disclosure.open).toBe(true);
  expect(disclosure.textContent).toContain('14:30');
  expect(get).not.toHaveBeenCalled();
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep this question.' } });
  fireEvent.click(screen.getByTestId('voyage-open-saved'));
  await within(screen.getByRole('dialog')).findByText(i18n.t('desk:voyages.stopped'));
  expect(within(screen.getByTestId('voyage-draft')).getByRole('status').textContent).toBe(i18n.t('desk:voyages.stopped'));
  expect(get).toHaveBeenCalledExactlyOnceWith(saved.watch_id, expect.any(AbortSignal));
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(input).toHaveProperty('value', 'Keep this question.');
  expect(disclosure.open).toBe(true);
  expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
