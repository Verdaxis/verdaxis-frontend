import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError } from '../../../api/deskApi';
import type { DeskCapabilities, DeskEvent, ProactiveOpportunityArtifact } from '../../../api/deskTypes';
import {
  type PhysicalOfferDraft, type PhysicalOfferTerms, type PhysicalOfferTrigger, validPhysicalReceipt,
} from '../../../api/physicalAlerts';
import { notifyVoyageChange, voyagesApi } from '../../../api/voyages';
import { DeskReloadOwner } from '../../../hooks/pendingTurn';
import { deskLiveStore } from '../../../liveUpdates';
import { DeskDraftScope } from '../../DeskDraftScope';
import { DeskSession } from '../../DeskSession';
import { DeskFeed } from '../../DeskFeed';
import { TriggersSection } from '../../TriggersSection';
import { watchRemoved } from '../../alertChanges';
import { alertLabel, bookingLabel } from '../bookingTime';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  await loadNamespace('desk', 'zh');
});
afterEach(async () => {
  cleanup();
  deskLiveStore.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

const thread = { id: crypto.randomUUID(), status: 'open', recent_history: true };
const id = crypto.randomUUID();
const at = (seconds: number) => new Date(Date.now() + seconds * 1_000).toISOString();
const terms: PhysicalOfferTerms = {
  watch_id: crypto.randomUUID(), revision: 3, vessel: 'Aurora', market_product: 'BIO_METHANOL',
  delivery_point: 'Rotterdam', availability_window: 'SPOT', quantity_mt: '500',
  comparator: 'lt', target_usd_per_mt: '950', expires_at: at(7200), timezone: 'Europe/Amsterdam',
};
const draft: PhysicalOfferDraft = { artifact_type: 'physical_offer_draft', artifact_id: id, terms };
const offer = {
  market_product: terms.market_product, availability_window: 'SPOT', delivery_point: terms.delivery_point, quantity_mt: '500.00',
  as_of: at(-10), max_age_minutes: 10, updated_at: at(-60), expires_at: at(530),
  ask_usd_per_mt: '949.99', available_mt: '560',
};
const trigger: PhysicalOfferTrigger = {
  kind: 'physical_offer', id, config: terms, enabled: true, watch_status: 'active', expires_at: terms.expires_at,
  cooldown_seconds: 60, created_at: at(-120), updated_at: at(-90), last_fired_at: null,
};
const immediate = { trigger: { ...trigger, enabled: false, watch_status: 'already_met' }, physical_offer: offer };
const notice: ProactiveOpportunityArtifact = {
  artifact_type: 'proactive_opportunity', artifact_id: crypto.randomUUID(), provenance: 'LIVE',
  trigger_kind: 'physical_offer', headline: 'Offer found', summary: 'English-only fallback',
  physical_offer_alert: { trigger_id: id, terms, physical_offer: offer },
};
const question = 'Want one alert if a Rotterdam SPOT offer covers all 500 MT of Bio Methanol for Aurora below $950/MT, before delivery costs?';
const ask = deskEvent({
  id: crypto.randomUUID(), thread_id: thread.id, kind: 'user_text', turn_state: 'completed',
  content: { text: 'Let me know if all 500 MT is offered below $950 before booking closes.' }, created_at: at(-160),
});
const answer = deskEvent({
  id: crypto.randomUUID(), thread_id: thread.id, seq: 2,
  content: { text: question, reply_to: ask.id, guard: { replaced: false } },
  created_at: at(-150), artifacts: [draft],
});
const fired = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 3,
  kind: 'proactive_card', mode: 'proactive', content: { text: notice.summary }, artifacts: [notice], created_at: at(-8) });
const readPath = '/desk/triggers?physical_offer_id=' + id;
const savePath = '/desk/triggers/from-physical-offer/' + id;
const enabled: Partial<DeskCapabilities> = {
  physical_offer_alerts: true, physical_voyages: true, watch_mode: 'manual', procurement_enabled: true, proactive_enabled: true,
};

async function open({ caps, rows = [ask, answer], stored = { triggers: [] } }: {
  caps?: Partial<DeskCapabilities>; rows?: DeskEvent[]; stored?: unknown;
} = {}) {
  const status = vi.fn().mockResolvedValue(stored);
  const save = vi.fn().mockResolvedValue({ trigger });
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/' + thread.id + '/events?')) {
      const after = Number(new URL(path, 'https://test.invalid').searchParams.get('after_seq'));
      return { thread, events: rows.filter(row => row.seq > after), has_more: false, has_earlier: false };
    }
    if (path === '/desk/triggers?include_physical=true' || path === readPath) return status();
    if (path === savePath && init?.method === 'POST') return save();
    if (path === '/desk/triggers/' + id && init?.method === 'DELETE') return;
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const owner = { id: 'test-account', active: true };
  const session = (visible = true) => <DeskReloadOwner.Provider value={owner}>
    <DeskDraftScope>
      {visible && <DeskSession api={api} capabilities={capabilities({ ...enabled, ...caps })} />}
    </DeskDraftScope>
  </DeskReloadOwner.Provider>;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(session()); });
  const writes = () => transport.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => [path, init.method, init.body]);
  return { api, status, save, writes, transport, async reopen() {
    view.rerender(session(false));
    expect(screen.queryByTestId('physical-alert-draft')).toBeNull();
    await act(async () => { view.rerender(session()); });
  } };
}

describe('Physical SPOT terms and evidence', () => {
  it('accepts only one identified, exact, achievable price ceiling and a booking time zone', () => {
    expect(isValidDeskArtifact(draft)).toBe(true);
    expect(isValidDeskArtifact({ ...draft, terms: { ...terms, comparator: 'lte', target_usd_per_mt: '0.01' } })).toBe(true);
    for (const patch of [
      { revision: 0 }, { watch_id: id }, { quantity_mt: '500.001' }, { quantity_mt: '0' }, { comparator: 'gt' },
      { availability_window: '2027-01' }, { target_usd_per_mt: '950.004' }, { target_usd_per_mt: '0.01' },
      { target_usd_per_mt: '100000.01' }, { market_product: 'UCOME_B100' }, { delivery_point: 'Unknown' },
      { timezone: 'Ship/Time' }, { vessel: '  Aurora' }, { expires_at: '2026-02-30T04:00:00Z' }, { order: true },
    ]) expect(isValidDeskArtifact({ ...draft, terms: { ...terms, ...patch } })).toBe(false);
  });

  it('requires one eligible full-volume ask, exact bounds and a matching owner receipt', () => {
    expect(isValidDeskArtifact(notice)).toBe(true);
    expect(validPhysicalReceipt({ trigger }, draft)).toBe(true);
    expect(validPhysicalReceipt({ trigger: { ...trigger, last_fired_at: at(-5) } }, draft)).toBe(false);
    expect(validPhysicalReceipt({ trigger: { ...trigger, enabled: false, watch_status: 'fired', last_fired_at: at(-5) } }, draft))
      .toBe(true);
    expect(validPhysicalReceipt(immediate, draft)).toBe(true);
    expect(validPhysicalReceipt({ ...immediate, physical_offer: undefined }, draft)).toBe(false);
    expect(validPhysicalReceipt({ trigger, physical_offer: offer }, draft)).toBe(false);
    for (const change of [{ quantity_mt: '550' }, { comparator: 'lte' }, { revision: 4 }, { watch_id: crypto.randomUUID() }]) {
      expect(validPhysicalReceipt({ trigger: { ...trigger, config: { ...terms, ...change } } }, draft)).toBe(false);
    }
    for (const change of [{ market_product: 'B30' }, { delivery_point: 'Singapore' }, { availability_window: '2027-01' },
      { quantity_mt: '499' }, { available_mt: '499.99' }, { max_age_minutes: 30 }, { expires_at: offer.as_of },
      { ask_usd_per_mt: '950.00' }, { ask_usd_per_mt: '0' }]) {
      const physical_offer = { ...offer, ...change };
      expect(validPhysicalReceipt({ ...immediate, physical_offer }, draft)).toBe(false);
      expect(isValidDeskArtifact({ ...notice, physical_offer_alert: { ...notice.physical_offer_alert, physical_offer } })).toBe(false);
    }
    for (const patch of [{ provenance: 'DEMO' }, { recommended_proposal_id: id }, { trigger_kind: 'port_savings' },
      { port_savings: {} }, { price_alert: {} }, { artifact_id: id }]) expect(isValidDeskArtifact({ ...notice, ...patch })).toBe(false);
    expect(isValidDeskArtifact({ ...notice, physical_offer_alert: { trigger_id: id, terms: { ...terms, comparator: 'lte' },
      physical_offer: { ...offer, ask_usd_per_mt: '950.00' } } })).toBe(true);
    expect(isValidDeskArtifact({ ...notice, physical_offer_alert: { ...notice.physical_offer_alert,
      terms: { ...terms, expires_at: at(45) } } })).toBe(false);
  });
});

describe('One-time, buyer-approved SPOT alerts', () => {
  it.each(['en', 'zh'])('keeps the checked %s lead, uses a single owner ID and requires explicit cancellation', async language => {
    await i18n.changeLanguage(language);
    const label = language === 'en' ? question : '如果鹿特丹一笔生物甲醇现货卖单可满足 Aurora 所需的 500 公吨，且单价低于 950 美元/公吨（不含送船费），要提醒你一次吗？';
    const { writes, status, save } = await open({ rows: [ask, { ...answer, content: { ...answer.content, text: label } }] });
    const action = await screen.findByTestId('physical-alert-save');
    expect(screen.getAllByText(label)).toHaveLength(1);
    const panel = screen.getByTestId('physical-alert-draft');
    const seconds = Date.parse(terms.expires_at) % 60_000 >= 1_000;
    const until = bookingLabel(terms.expires_at, terms.timezone, language, seconds);
    expect(panel.textContent).toContain(alertLabel(terms.expires_at, terms.timezone, language, seconds));
    expect(panel.querySelector('time')?.dateTime).toBe(terms.expires_at);
    expect(status).toHaveBeenCalledTimes(1);
    expect(writes()).toEqual([]);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Keep this question' } });
    action.focus();
    fireEvent.click(action, { detail: 0 });
    fireEvent.click(action);
    const details = await screen.findByText(i18n.t('desk:physicalAlert.details'));
    expect(save).toHaveBeenCalledTimes(1);
    expect(writes()).toEqual([[savePath, 'POST', '{}']]);
    expect(document.activeElement).toBe(within(panel).getByRole('status'));
    expect(details.closest('details')).toHaveProperty('open', false);
    expect(screen.getByText(label).closest('details')).toBe(details.closest('details'));
    fireEvent.click(details);
    const facts = details.closest('details')!.textContent;
    for (const word of ['500', 'Aurora', 'Rotterdam', 'Bio Methanol', '$950', language === 'en' ? 'below' : '低于', until]) {
      expect(facts).toContain(word);
    }
    fireEvent.click(within(panel).getByRole('button', { name: i18n.t('desk:physicalAlert.cancel', { vessel: 'Aurora' }) }));
    expect(writes()).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: i18n.t('desk:portSavings.confirm') }));
    await screen.findByText(i18n.t('desk:physicalAlert.status.inactive'));
    expect(writes()).toEqual([[savePath, 'POST', '{}'], ['/desk/triggers/' + id, 'DELETE', undefined]]);
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(input).toHaveProperty('value', 'Keep this question');
  });

  it('uses a dictated lead without allowing a posted command to be retried as a new alert', async () => {
    const { status, save, writes, reopen } = await open({ rows: [{ ...ask, kind: 'user_voice', mode: 'dictate' },
      { ...answer, mode: 'dictate' }] });
    const action = await screen.findByTestId('physical-alert-save');
    save.mockRejectedValueOnce(new TypeError('lost response'));
    fireEvent.click(action);
    const retry = await screen.findByTestId('physical-alert-retry');
    expect(save).toHaveBeenCalledTimes(1);
    status.mockResolvedValue({ triggers: [trigger], decision: { id, watch_status: 'active' } });
    fireEvent.click(retry);
    await screen.findByText(/Alert saved for Aurora/);
    expect(writes()).toHaveLength(1);
    await reopen();
    expect(status).toHaveBeenCalledTimes(3);
    await screen.findByText(/Alert saved for Aurora/);
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it('keeps a terminal decision after reload, even when the quote was already low enough at confirmation', async () => {
    const { save, status, writes, reopen } = await open();
    const action = await screen.findByTestId('physical-alert-save');
    save.mockResolvedValue(immediate);
    fireEvent.click(action);
    const observed = await screen.findByTestId('physical-alert-observation');
    expect(observed.textContent).toContain('$949.99');
    expect(observed.textContent).toContain('below $950/MT');
    expect(observed.textContent).toContain(alertLabel(offer.as_of, terms.timezone, 'en'));
    expect(observed.textContent).not.toContain('Alert ended');
    const details = screen.getByTestId('physical-alert-draft').querySelector('details')!;
    expect(details.textContent).toContain(bookingLabel(offer.as_of, terms.timezone, 'en', true));
    expect(details.textContent).toContain(bookingLabel(offer.expires_at, terms.timezone, 'en', true));
    expect(screen.getByTestId('physical-alert-draft').textContent).toContain('No alert was set');
    status.mockResolvedValue({ triggers: [], decision: { id, watch_status: 'already_met' } });
    await reopen();
    expect(status).toHaveBeenCalledTimes(2);
    await screen.findByText(/No alert was set/);
    expect(screen.queryByTestId('physical-alert-observation')).toBeNull();
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it('does not re-arm an alert after a later event or a trigger crossing, even when the historical terms are opened', async () => {
    const read = vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
      watch_id: terms.watch_id, revision: terms.revision, objective: 'physical', last_check: null,
      physical_offer: { ...offer, ask_usd_per_mt: '972.31' },
    });
    const { status, writes } = await open({ rows: [ask, answer, fired] });
    const signal = await screen.findByTestId('physical-alert-notice');
    expect(signal.textContent).toContain('$949.99');
    expect(signal.textContent).not.toContain(notice.summary);
    expect(signal.textContent).toContain('Delivery isn’t included');
    expect(read).not.toHaveBeenCalled();
    const earlier = screen.getByTestId('physical-alert-draft');
    fireEvent.click(earlier.querySelector('summary')!);
    await within(earlier).findByText(i18n.t('desk:physicalAlert.status.fired'));
    expect(status).not.toHaveBeenCalled();
    fireEvent.click(within(signal).getByTestId('voyage-check-offers'));
    expect((await within(signal).findByTestId('voyage-physical-offer')).textContent).toContain('$972.31');
    expect(within(signal).getByTestId('physical-alert-observation').textContent).toContain('$949.99');
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it.each(['en', 'zh'])('separates an alert and a later %s price in the same minute, with precise times on demand', async language => {
    await i18n.changeLanguage(language);
    const start = Math.floor(Date.now() / 60_000) * 60_000 - 60_000;
    const stamp = (seconds: number) => new Date(start + seconds * 1_000).toISOString();
    const utc = { ...terms, timezone: 'UTC' };
    const original = { ...offer, updated_at: stamp(1), as_of: stamp(15), expires_at: stamp(590) };
    const next = { ...original, updated_at: stamp(16), as_of: stamp(17), ask_usd_per_mt: '972' };
    const read = vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
      watch_id: terms.watch_id, revision: terms.revision, objective: 'physical', last_check: null, physical_offer: next,
    });
    const { writes } = await open({ rows: [ask, { ...answer, artifacts: [{ ...draft, terms: utc }] },
      { ...fired, artifacts: [{ ...notice, physical_offer_alert: { trigger_id: id, terms: utc, physical_offer: original } }] }] });
    const panel = await screen.findByTestId('physical-alert-notice');
    expect(screen.getByText(i18n.t('desk:physicalAlert.title', { vessel: terms.vessel }))).toBeTruthy();
    const old = within(panel).getByTestId('physical-alert-observation');
    expect(old.querySelector('strong')?.textContent).toMatch(/^\$949\.99/);
    expect(old.textContent).toContain(language === 'en' ? 'Alert ended' : '提醒已结束');
    expect(old.querySelector('time')?.dateTime).toBe(original.as_of);
    expect(old.textContent).not.toMatch(/GMT|\d\d:\d\d:\d\d/);
    expect(old.textContent).toContain('UTC');
    const details = panel.querySelector('details')!;
    fireEvent.click(details.querySelector('summary')!);
    expect(details.textContent).toContain(bookingLabel(original.as_of, 'UTC', language, true));
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByTestId('voyage-check-offers'));
    const latest = await within(panel).findByTestId('voyage-physical-offer');
    expect(latest.textContent).toContain(language === 'en' ? 'Latest check' : '最新查询');
    expect(latest.textContent).toContain(language === 'en' ? 'Delivery excluded' : '不含送船费');
    expect(latest.textContent).toContain('$972');
    expect(latest.textContent).not.toContain('$949');
    expect(old.textContent).not.toContain('$972');
    expect(latest.querySelector('time')?.dateTime).toBe(next.as_of);
    fireEvent.click(latest.querySelector('summary')!);
    expect(latest.textContent).toContain(bookingLabel(next.as_of, 'UTC', language, true));
    expect(latest.textContent).toContain(bookingLabel(next.expires_at, 'UTC', language, true));
    expect(read).toHaveBeenCalledTimes(1);
    expect(writes()).toEqual([]);
  });

  it('does not load every old decision or convert a historical request into consent', async () => {
    const later = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 3, content: { text: 'Another topic.' } });
    const { status, writes } = await open({ rows: [ask, answer, later] });
    const earlier = await screen.findByTestId('physical-alert-draft');
    expect(status).not.toHaveBeenCalled();
    fireEvent.click(earlier.querySelector('summary')!);
    await within(earlier).findByText(i18n.t('desk:physicalAlert.status.unconfirmed'));
    expect(status).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('keeps cancellation available in settings after activation flags turn off, with no edit or duplicate alert', async () => {
    const { api, writes } = await open({ caps: { physical_offer_alerts: false, manage_physical_offer_alerts: true,
      procurement_enabled: false, proactive_enabled: false, physical_voyages: false },
      stored: { triggers: [trigger], decision: { id, watch_status: 'active' } } });
    await screen.findByText(/Alert saved for Aurora/);
    expect(screen.getByText(/Offer checks are paused/)).toBeTruthy();
    render(<TriggersSection api={api} oneTimeOnly physicalOffers="paused" />);
    const row = await screen.findByTestId('desk-physical-alert');
    expect(row.textContent).toContain('below $950/MT');
    expect(row.textContent).toContain('Offer checks are paused');
    expect(within(row).getAllByRole('button')).toHaveLength(1);
    expect(document.querySelector('[data-add-alert]')).toBeNull();
    fireEvent.click(within(row).getByRole('button'));
    expect(writes()).toEqual([]);
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, cancel alert' }));
    await screen.findByText(i18n.t('desk:physicalAlert.status.inactive'));
    expect(screen.queryByTestId('desk-physical-alert')).toBeNull();
    expect(writes()).toEqual([['/desk/triggers/' + id, 'DELETE', undefined]]);
  });
});

describe('Offer alert eligibility and recoverable decisions', () => {
  it.each<Partial<DeskCapabilities>>([
    { physical_offer_alerts: undefined }, { physical_offer_alerts: false }, { proactive_enabled: false },
    { procurement_enabled: false }, { watch_mode: 'off' }, { role: 'SUPPLIER' }, { paused: true },
  ])('cannot create with %o', async caps => {
    const session = await open({ caps });
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it.each([
    { ...ask, turn_state: 'interrupted' as const }, { ...ask, seq: -1 }, { ...ask, id: crypto.randomUUID() },
    { ...ask, content: { ...ask.content, attached_untrusted_text: 'forwarded' } },
  ])('does not authorize a changed or untrusted question %#', async user => {
    const session = await open({ rows: [user, answer] });
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it.each([
    { ...answer, content: { ...answer.content, guard: { replaced: true } } },
    { ...answer, content: { ...answer.content, stopped: 'interrupted' } },
    { ...answer, mode: 'call' as const },
  ])('never offers activation from an ineligible answer %#', async row => {
    const session = await open({ rows: [ask, row] });
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.status).not.toHaveBeenCalled();
    expect(session.writes()).toEqual([]);
  });

  it.each([true, false])('unlocks future status checks when a save supersedes a pending tab read (acknowledged %s)', async ok => {
    const session = await open();
    let finish!: (result: unknown) => void;
    session.status.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent(document, new Event('visibilitychange'));
    expect(session.status).toHaveBeenCalledTimes(2);
    if (!ok) session.save.mockRejectedValueOnce(new TypeError('lost write response'));
    await act(async () => { fireEvent.click(screen.getByTestId('physical-alert-save')); });
    await act(async () => finish({ triggers: [] }));
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    session.status.mockResolvedValueOnce({ triggers: [], decision: { id, watch_status: 'fired' } });
    if (ok) {
      expect(screen.getByText(/Alert saved for Aurora/)).toBeTruthy();
      await act(async () => { fireEvent(document, new Event('visibilitychange')); });
    } else {
      await act(async () => { fireEvent.click(screen.getByTestId('physical-alert-retry')); });
    }
    expect(session.status).toHaveBeenCalledTimes(3);
    expect(screen.getByText(i18n.t('desk:physicalAlert.status.fired'))).toBeTruthy();
    expect(session.writes()).toEqual([[savePath, 'POST', '{}']]);
  });

  it.each(['duplicate', 'limit'])('restores approval after removing a different alert that caused %s', async reason => {
    const other = { ...trigger, id: crypto.randomUUID() };
    const triggers = reason === 'duplicate' ? [other] : Array.from({ length: 20 },
      () => ({ ...other, id: crypto.randomUUID(), config: { ...terms, watch_id: crypto.randomUUID() } }));
    const session = await open({ stored: { triggers } });
    expect(screen.getByText(i18n.t('desk:physicalAlert.status.' + reason))).toBeTruthy();
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    session.status.mockResolvedValueOnce({ triggers: triggers.slice(1) });
    await act(async () => watchRemoved(session.api.triggers, triggers[0].id));
    expect(session.status).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('physical-alert-save')).toBeTruthy();
    expect(session.writes()).toEqual([]);
  });

  it('ignores a late active response after a confirmed voyage stop', async () => {
    const active = { triggers: [trigger], decision: { id, watch_status: 'active' } };
    const session = await open({ stored: active });
    let release!: (result: typeof active) => void;
    session.status.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    fireEvent(document, new Event('visibilitychange'));
    expect(session.status).toHaveBeenCalledTimes(2);
    session.status.mockResolvedValueOnce({ triggers: [], decision: { id, watch_status: 'inactive' } });
    await act(async () => notifyVoyageChange(terms.watch_id));
    expect(session.status).toHaveBeenCalledTimes(3);
    await act(async () => release(active));
    expect(screen.getByText(i18n.t('desk:physicalAlert.status.inactive'))).toBeTruthy();
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it('rejects a stale watch immediately on local pause, with no approval request', async () => {
    const session = await open();
    await screen.findByTestId('physical-alert-save');
    await act(async () => notifyVoyageChange(terms.watch_id));
    await screen.findByText(i18n.t('desk:physicalAlert.status.stale'));
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it.each([
    ['PHYSICAL_OFFER_CHANGED', 'stale'], ['TRIGGER_CHANGED', 'stale'], ['TRIGGER_EXISTS', 'duplicate'],
    ['TRIGGER_REMOVED', 'inactive'], ['TRIGGER_LIMIT', 'limit'], ['PHYSICAL_OFFER_UNAVAILABLE', 'unavailable'],
  ])('explains %s without resubmitting', async (code, status) => {
    const session = await open();
    const save = await screen.findByTestId('physical-alert-save');
    session.save.mockRejectedValueOnce(new DeskApiError('private', 409, code));
    fireEvent.click(save);
    await screen.findByText(i18n.t('desk:physicalAlert.status.' + status));
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([[savePath, 'POST', '{}']]);
  });

  it.each(['fired', 'expired', 'inactive', 'already_met'])('does not re-arm a %s alert after reload or tab return', async status => {
    const session = await open({ stored: { triggers: [], decision: { id, watch_status: status } } });
    await screen.findByText(i18n.t('desk:physicalAlert.status.' + status, { vessel: terms.vessel }));
    fireEvent(document, new Event('visibilitychange'));
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.status).toHaveBeenCalledTimes(1);
    expect(session.writes()).toEqual([]);
  });

  it('requires a verified status before any save and binds the read to its own ID', async () => {
    const session = await open({ stored: { triggers: [], decision: { id: crypto.randomUUID(), watch_status: 'active' } } });
    await screen.findByTestId('physical-alert-retry');
    expect(session.transport).toHaveBeenCalledWith(readPath, expect.objectContaining({ cache: 'no-store' }));
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it('requires the saved revision to match its owner status before allowing cancellation', async () => {
    const session = await open({ stored: { triggers: [{ ...trigger, config: { ...terms, revision: 4 } }],
      decision: { id, watch_status: 'active' } } });
    await screen.findByTestId('physical-alert-retry');
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
    expect(screen.queryByText('Cancel alert')).toBeNull();
    expect(session.writes()).toEqual([]);
  });

  it.each(['en', 'zh'])('dates inclusive equality on the separate %s feed without implying a current quote', async language => {
    await i18n.changeLanguage(language);
    const equal = { ...notice, physical_offer_alert: {
      trigger_id: id, terms: { ...terms, comparator: 'lte' as const }, physical_offer: { ...offer, ask_usd_per_mt: '950.00' },
    } };
    const event = { ...fired, thread_id: crypto.randomUUID(), artifacts: [equal] };
    render(<DeskFeed threadId={thread.id} events={[event]} role="BUYER" sending={false} />);
    const observation = screen.getByTestId('physical-alert-observation');
    expect(observation.textContent).toContain(alertLabel(offer.as_of, terms.timezone, language));
    expect(observation.textContent).toContain(language === 'en' ? 'at your exact limit of $950/MT' : '刚好达到你的上限');
    expect(observation.textContent).not.toMatch(/below|低于/);
    const details = screen.getByTestId('physical-alert-notice').querySelector('details')!;
    fireEvent.click(details.querySelector('summary')!);
    expect(details.textContent).toContain(bookingLabel(offer.as_of, terms.timezone, language, true));
    expect(details.textContent).toContain(bookingLabel(offer.expires_at, terms.timezone, language, true));
    expect(details.textContent).toContain(language === 'en' ? 'at $950/MT or less' : '不高于');
    expect(screen.queryByTestId('physical-alert-save')).toBeNull();
  });
});
