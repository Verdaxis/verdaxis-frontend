import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError } from '../../../api/deskApi';
import type { DeskCapabilities, DeskEvent, DeskTurnInput, ProactiveOpportunityArtifact } from '../../../api/deskTypes';
import { type PortComparisonArtifact, type PortComparisonEvidence, validPortBaseline } from '../../../api/portComparison';
import {
  portSavingsDeadline, type PortSavingsTrigger, validSavingsReceipt, watchSource,
} from '../../../api/portSavings';
import { directPortReply, isPortTurnId, matchesPortReply, newPortTurnId } from '../../../api/portReply';
import { notifyVoyageChange } from '../../../api/voyages';
import { DeskReloadOwner } from '../../../hooks/pendingTurn';
import { deskLiveStore } from '../../../liveUpdates';
import { DeskDraftScope } from '../../DeskDraftScope';
import { DeskSession } from '../../DeskSession';
import { TriggersSection } from '../../TriggersSection';
import { terms, planned, alternate, result, evidence } from './portFixture';

// Pin only the fixture clock. React and the request promises still use real timers.
const now = Date.parse('2026-12-26T16:10:06Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
});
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
const asOf = new Date(now - 30_000).toISOString();
const updated = new Date(now - 60_000).toISOString();
const expires = new Date(now + 600_000).toISOString();
const fresh = { updated_at: updated, expires_at: expires };
const quote: PortComparisonEvidence = {
  ...evidence, as_of: asOf, planned: { ...planned, ...fresh }, alternate: { ...alternate, ...fresh },
};
const met: PortComparisonEvidence = {
  ...quote, alternate: { ...alternate, ...fresh, ask_usd_per_mt: '1996' },
  result: { ...result, alternate_delivered_usd_per_mt: '2021', alternate_total_usd: '1035000',
    net_savings_usd: '5000', meets_target: true },
};
const until = new Date(portSavingsDeadline(quote)).toISOString();
const card: PortComparisonArtifact = { artifact_type: 'port_comparison', artifact_id: id, comparison: quote };
const ask = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, kind: 'user_text', turn_state: 'completed',
  content: { text: 'Can I save $5,000 by diverting?' }, created_at: updated });
const answer = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 2,
  content: { text: 'Busan costs $7,000 less.', reply_to: ask.id, guard: { replaced: false } },
  created_at: asOf, artifacts: [card] });
const trigger: PortSavingsTrigger = {
  kind: 'port_savings', id, config: terms, enabled: true, watch_status: 'active', expires_at: until,
  cooldown_seconds: 60, created_at: asOf, updated_at: asOf, last_fired_at: null,
};
const notice: ProactiveOpportunityArtifact = {
  artifact_type: 'proactive_opportunity', artifact_id: crypto.randomUUID(), provenance: 'LIVE',
  trigger_kind: 'port_savings', headline: 'Savings target met', summary: 'English fallback',
  port_savings: { trigger_id: id, expires_at: until, comparison: met },
};
const start = 'Alert me once';
const savePath = '/desk/triggers/from-comparison/' + id;
const enabled = { port_savings: true, procurement_enabled: true, proactive_enabled: true };

async function open({ caps, rows = [ask, answer], triggers = [], deleted }: {
  caps?: Partial<DeskCapabilities>; rows?: DeskEvent[]; triggers?: unknown[]; deleted?: PortSavingsTrigger;
} = {}) {
  const list = vi.fn<() => Promise<{ triggers: unknown[]; decision?: unknown }>>(async () => ({ triggers }));
  const submit = vi.fn<() => Promise<unknown>>(async () => ({ trigger }));
  const post = vi.fn(async (request: DeskTurnInput) => {
    const user_event = deskEvent({ ...ask, seq: 3, id: crypto.randomUUID(), client_turn_id: request.client_turn_id,
      content: { text: request.text, port_comparison_id: request.port_comparison_id } });
    const assistant_event = deskEvent({ ...answer, seq: 4, id: crypto.randomUUID(), artifacts: [],
      content: { reply: 'I checked both ports again.', reply_to: user_event.id } });
    return { user_event, assistant_event, artifacts: [], proposals: [] };
  });
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/' + thread.id + '/events?')) {
      const after = Number(new URL(path, 'https://test.invalid').searchParams.get('after_seq'));
      return { thread, events: rows.filter(row => row.seq > after), has_more: false, has_earlier: false };
    }
    if (path.endsWith('/turns') && init?.method === 'POST') return post(JSON.parse(String(init.body)));
    if (path === '/desk/triggers' || path === '/desk/triggers?comparison_id=' + id) return list();
    if (path === savePath && init?.method === 'POST') return submit();
    if (path === '/desk/triggers/' + id && init?.method === 'DELETE') return deleted && { deleted };
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const owner = { id: 'test-account', active: true };
  const session = (show = true) => <DeskReloadOwner.Provider value={owner}>
    <DeskDraftScope>
      {show && <DeskSession api={api} capabilities={capabilities({ ...enabled, ...caps })} />}
    </DeskDraftScope>
  </DeskReloadOwner.Provider>;
  // DeskSession loads the thread, the reply and its owner-only status
  // in sequence. Let React finish those mocks before querying a receipt.
  const view = render(session());
  await act(async () => {});
  const writes = () => transport.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET')
    .map(([path, init]) => [path, init.method, init.body]);
  return {
    api, list, submit, writes, post,
    async reopen() {
      view.rerender(session(false));
      view.rerender(session());
      await act(async () => {});
    },
  };
}

describe('Owner-only one-time port savings', () => {
  it('requires a fresh source, explicit positive goal and a complete unmodified paired reply', () => {
    const source = (overrides: Partial<DeskEvent> = {}, request = ask) => watchSource([request, { ...answer, ...overrides }], thread.id);
    expect(source()).toBe(card);
    expect(source({ mode: 'dictate' }, { ...ask, mode: 'dictate', kind: 'user_voice' })).toBe(card);
    expect(source({ mode: 'call' })).toBeUndefined();
    expect(source({ content: { ...answer.content, guard: { replaced: true } } })).toBeUndefined();
    expect(source({ content: { ...answer.content, stopped: 'interrupted' } })).toBeUndefined();
    expect(source({ content: { ...answer.content, guard: undefined } })).toBeUndefined();
    expect(source({ thread_id: 'other' })).toBeUndefined();
    expect(source({ artifacts: [card, card] })).toBeUndefined();
    expect(source({}, { ...ask, kind: 'user_forwarded' })).toBeUndefined();
    expect(source({}, { ...ask, content: { attached_untrusted_text: 'save alert' } })).toBeUndefined();
    expect(watchSource([ask, answer, ask], thread.id)).toBeUndefined();
    expect(watchSource([answer, ask, answer], thread.id)).toBeUndefined();
    const savings = (comparison: PortComparisonEvidence) => source({ artifacts: [{ ...card, comparison }] });
    expect(savings(met)).toBeUndefined();
    expect(savings({ ...quote, result: { ...result, max_alternate_ask_usd_per_mt: null } })).toBeUndefined();
    const missing = { ...quote, alternate: null, result: null };
    expect(savings(missing)).toBeTruthy();
    for (const floor of [undefined, null, '0']) {
      expect(savings({ ...missing, terms: { ...terms, min_net_savings_usd: floor } })).toBeUndefined();
    }
  });

  it('shows the exact target before consent and only posts the saved ID and fixed UTC expiry once', async () => {
    const { list, writes, reopen } = await open();
    const button = await screen.findByRole('button', { name: start }, { timeout: 4_000 });
    expect(screen.getByText(/I can alert you if Shanghai saves at least \$5,000 by/)).toBeTruthy();
    expect(writes()).toEqual([]);
    const field = screen.getByLabelText('Message');
    fireEvent.change(field, { target: { value: 'Yes, remind me' } });
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(writes()).toEqual([]);
    fireEvent.change(field, { target: { value: '' } });
    const current = screen.getByRole('button', { name: start });
    current.focus();
    fireEvent.click(current);
    fireEvent.click(current);
    await screen.findByText(/I’ll alert you once if Shanghai saves at least \$5,000 by/);
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(within(screen.getByTestId('port-savings-action')).getByRole('status'));
    expect(writes()).toEqual([[savePath, 'POST', JSON.stringify({ expires_at: until })]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    list.mockResolvedValue({ triggers: [trigger] });
    await reopen();
    await screen.findByText(/I’ll alert you once/);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it.each([{ port_savings: undefined }, { procurement_enabled: false }, { proactive_enabled: false }, { paused: true }])(
    'does not probe the account or invite a save when unavailable %j', async caps => {
      const { list } = await open({ caps });
      await screen.findByTestId('artifact-port-comparison');
      expect(list).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: start })).toBeNull();
    },
  );

  it.each([
    { ...quote, terms: { ...terms, min_net_savings_usd: undefined }, alternate: null, result: null },
    { ...quote, as_of: new Date(now - 86_400_000).toISOString(), planned: null, alternate: null, result: null },
  ])('keeps old or goal-less rechecks editable without a watch', async comparison => {
    const rows = [ask, { ...answer, artifacts: [{ ...card, comparison }] }];
    const { list } = await open({ rows });
    await screen.findByRole('button', { name: 'Recheck both ports' });
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { triggers: [{ ...trigger, id: crypto.randomUUID() }], reason: /You have an alert/ },
    { triggers: Array.from({ length: 20 }, (_, i) => ({ id: String(i), kind: 'morning_brief' })), reason: /20 alerts/ },
  ])('honors a matching route and shared capacity before save', async ({ triggers, reason }) => {
    const { writes } = await open({ triggers });
    await screen.findByText(reason);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('checks the list after a lost response and requires another explicit click on an empty result', async () => {
    const { list, submit, writes } = await open();
    submit.mockRejectedValueOnce(new TypeError('lost response'));
    fireEvent.click(await screen.findByRole('button', { name: start }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check alert status' }));
    const retry = await screen.findByRole('button', { name: start });
    expect(submit).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    await screen.findByText(/I’ll alert you once/);
    expect(writes()).toEqual(Array(2).fill([savePath, 'POST', JSON.stringify({ expires_at: until })]));
  });

  it('recovers an accepted but interrupted write without repeating it', async () => {
    const { list, submit } = await open();
    submit.mockRejectedValueOnce(new TypeError('lost response'));
    fireEvent.click(await screen.findByRole('button', { name: start }));
    let finish!: (value: { triggers: PortSavingsTrigger[] }) => void;
    list.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const check = await screen.findByRole('button', { name: 'Check alert status' });
    const row = screen.getByTestId('port-savings-action');
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ height: 152 } as DOMRect);
    check.focus();
    fireEvent.click(check);
    expect(row.style.minHeight).toBe('152px');
    expect(within(row).getByRole('status').textContent).toBe('Checking alert status…');
    expect(within(row).queryByRole('button')).toBeNull();
    finish({ triggers: [trigger] });
    const confirmed = await screen.findByText(/I’ll alert you once/);
    expect(document.activeElement).toBe(confirmed);
    expect(row.style.minHeight).toBe('');
    expect(submit).toHaveBeenCalledOnce();
  });

  it('stops showing a pending save when the visible deadline expires during the request', async () => {
    const { submit } = await open();
    let finish!: (receipt: unknown) => void;
    submit.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(await screen.findByRole('button', { name: start }));
    await screen.findByText(/Checking both ports/);
    vi.setSystemTime(Date.parse(until));
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText(/alert window has ended/);
    finish({ trigger });
    expect(screen.queryByRole('button', { name: start })).toBeNull();
  });

  it('keeps the fresh result that already meets the floor separate from the older prices', async () => {
    const { submit } = await open();
    submit.mockResolvedValue({ trigger: { ...trigger, enabled: false, watch_status: 'already_met' }, comparison: met });
    fireEvent.click(await screen.findByRole('button', { name: start }));
    await screen.findByText('When you asked, Shanghai was $5,000 cheaper. No alert was set.');
    expect(screen.getByText('Quotes when you asked for an alert')).toBeTruthy();
    const updatedPrices = within(screen.getByTestId('port-savings-action')).getByTestId('port-fuel-offers');
    expect(updatedPrices.textContent).toContain('Shanghai $1,996/MT');
    expect(updatedPrices.textContent).not.toContain('$2,020');
    expect(screen.getByText(/500 MT offered at \$1,996/)).toBeTruthy();
    expect(screen.getByText(/500 MT offered at \$2,020/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: start })).toBeNull();
  });

  it.each([
    ['PORT_COMPARISON_CHANGED', /comparison has changed/],
    ['TRIGGER_CHANGED', /comparison has changed/],
    ['TRIGGER_REMOVED', /alert has ended/],
    ['PORT_SAVINGS_UNAVAILABLE', /can’t set an alert/],
    ['TRIGGER_LIMIT', /20 alerts/],
    ['TRIGGER_EXISTS', /You have an alert/],
  ] as const)('handles a refused save %s without resubmitting it', async (code, reason) => {
    const { submit } = await open();
    submit.mockRejectedValue(new DeskApiError(code, 409, code));
    fireEvent.click(await screen.findByRole('button', { name: start }));
    await screen.findByText(reason);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe('Saved port alerts and immutable observations', () => {
  it('rejects a different trigger, terms, deadline, mixed provenance and contradictory savings', () => {
    const valid = (receipt: unknown) => validSavingsReceipt(receipt, id, until, terms);
    expect(valid({ trigger })).toBe(true);
    expect(valid({ trigger: { ...trigger, id: crypto.randomUUID() } })).toBe(false);
    expect(valid({ trigger: { ...trigger, config: { ...terms, extra_hours: '18' } } })).toBe(false);
    expect(valid({ trigger: { ...trigger, expires_at: expires } })).toBe(false);
    expect(valid({ trigger, comparison: met })).toBe(false);
    const already = { ...trigger, watch_status: 'already_met', enabled: false };
    expect(valid({ trigger: already, comparison: met })).toBe(true);
    expect(valid({ trigger: already })).toBe(false);
    expect(valid({ trigger: already, comparison: quote })).toBe(false);
    expect(isValidDeskArtifact(notice)).toBe(true);
    for (const update of [
      { trigger_kind: 'price_below' }, { provenance: 'DEMO' }, { recommended_proposal_id: crypto.randomUUID() },
      { artifact_id: id }, { port_savings: undefined }, { price_alert: {} },
      { port_savings: { ...notice.port_savings, comparison: quote } },
      { port_savings: { ...notice.port_savings, expires_at: asOf } },
      { port_savings: { ...notice.port_savings, trigger_id: 'invalid' } },
    ]) expect(isValidDeskArtifact({ ...notice, ...update })).toBe(false);
  });

  it.each([
    ['inactive', /alert has ended/],
    ['already_met', /target was already met/],
    ['expired', /alert window has ended/],
    ['fired', /already reached its target/],
  ] as const)('does not reoffer a terminal %s decision after reload', async (watch_status, message) => {
    const { list, writes, reopen } = await open();
    await screen.findByRole('button', { name: start });
    list.mockResolvedValue({ triggers: [], decision: { id, watch_status } });
    await reopen();
    await screen.findByText(message);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(screen.queryByText(/Shanghai was .* cheaper/)).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
    expect(writes()).toEqual([]);
  });

  it.each([
    { id: crypto.randomUUID(), watch_status: 'inactive' },
    { id, watch_status: 'other' }, { id, watch_status: 'active' },
  ])('requires a matching status and saved terms before claiming an active alert', async decision => {
    const { list, reopen } = await open();
    // This test checks the decision, after the session has finished
    // hydrating the book and the independent alert-status request.
    await screen.findByTestId('port-savings-action', {}, { timeout: 5_000 });
    expect(screen.getByRole('button', { name: start })).toBeTruthy();
    list.mockResolvedValue({ triggers: [], decision });
    await reopen();
    await screen.findByRole('button', { name: 'Check alert status' });
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(screen.queryByText(/I’ll alert you once/)).toBeNull();
  });

  it('does not acknowledge a mixed save result, even after an HTTP success', async () => {
    const { submit } = await open();
    submit.mockResolvedValue({ trigger: { ...trigger, id: crypto.randomUUID() } });
    fireEvent.click(await screen.findByRole('button', { name: start }));
    await screen.findByRole('button', { name: 'Check alert status' });
    expect(screen.queryByText(/I’ll alert you once/)).toBeNull();
  });

  it.each(['en', 'zh'])('shows the original saving and a fresh editable check in %s, no second invitation', async lang => {
    await i18n.changeLanguage(lang);
    deskLiveStore.addFeedEvents([deskEvent({
      id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
      created_at: new Date().toISOString(), artifacts: [notice], content: { text: notice.summary },
    })]);
    const { writes } = await open();
    const alert = await screen.findByTestId('port-savings-notice');
    await screen.findByTestId('artifact-port-comparison');
    expect(screen.queryByText(notice.summary)).toBeNull();
    expect(alert.textContent).toContain(lang === 'zh' ? '净省 $5,000' : 'saves $5,000 over Busan');
    const prices = screen.getByTestId('port-fuel-offers');
    expect(alert.contains(prices)).toBe(true);
    expect(prices.closest('details')).toBeNull();
    expect(prices.textContent).toContain(lang === 'zh' ? 'Busan 每公吨 $2,060' : 'Busan $2,060/MT');
    expect(prices.textContent).toContain(lang === 'zh' ? 'Shanghai 每公吨 $1,996' : 'Shanghai $1,996/MT');
    expect(prices.textContent).not.toContain('$2,020');
    expect(alert.querySelector('details')?.open).toBe(false);
    expect(screen.getAllByRole('button', { name: lang === 'zh' ? '重查两港报价' : 'Recheck both ports' })).toHaveLength(1);
    expect(alert.parentElement?.querySelector('time')?.dateTime).toBe(met.as_of);
    expect(screen.queryByTestId('port-savings-action')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: lang === 'zh' ? '重查两港报价' : 'Recheck both ports' }));
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field.value).toContain('Shanghai');
    expect(field.value).not.toMatch(/1,?996|2,?060|2,?020/);
    expect(writes()).toEqual([]);
  });

  it.each([true, false])('offers cancellation only and retires the receipt when owner settings remove the alert (restricted=%s)', async oneTimeOnly => {
    const { api, writes } = await open({ triggers: [trigger] });
    await screen.findByText(/I’ll alert you once/);
    expect(screen.queryByRole('button', { name: /Cancel alert/ })).toBeNull();
    render(<TriggersSection api={api} oneTimeOnly={oneTimeOnly} />);
    const row = await screen.findByTestId('desk-port-savings');
    expect(row.textContent).toContain('500 MT Bio Methanol · Busan vs Shanghai');
    expect(row.textContent).toContain('12 h at $1,000/h');
    expect(within(row).queryByRole('switch')).toBeNull();
    expect(within(row).queryByText('Edit')).toBeNull();
    expect(!!document.querySelector('[data-add-alert]')).toBe(!oneTimeOnly);
    const cancel = () => fireEvent.click(within(row).getByRole('button', { name: /Cancel alert for/ }));
    cancel();
    fireEvent.click(within(row).getByRole('button', { name: 'Keep alert' }));
    expect(writes()).toEqual([]);
    cancel();
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, cancel alert' }));
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(writes()).toEqual([['/desk/triggers/' + id, 'DELETE', undefined]]);
    await screen.findByText(/alert has ended/);
  });
});

describe('Short comparison rechecks', () => {
  const caps = { port_comparison_replies: true };
  const label = 'Recheck both ports';
  const button = () => screen.findByRole('button', { name: label });
  const clientTurnId = newPortTurnId();
  const request = { text: label, mode: 'type' as const, port_comparison_id: id, client_turn_id: clientTurnId };
  const interrupted = deskEvent({ ...ask, seq: 3, id: crypto.randomUUID(), client_turn_id: clientTurnId,
    content: { text: label, port_comparison_id: id }, turn_state: 'interrupted' });

  it.each(['en', 'zh'])('moves one short check to the matching live alert without copying any prices (%s)', async lang => {
    await i18n.changeLanguage(lang);
    const text = lang === 'zh' ? '重查两港报价' : label;
    deskLiveStore.addFeedEvents([deskEvent({
      id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
      created_at: new Date().toISOString(), artifacts: [notice], content: { text: notice.summary },
    })]);
    const { post, writes } = await open({ caps });
    const alert = await screen.findByTestId('port-savings-notice');
    await screen.findByTestId('artifact-port-comparison');
    const direct = await within(alert).findByRole('button', { name: text });
    expect(screen.getAllByRole('button', { name: text })).toHaveLength(1);
    expect(direct.hasAttribute('data-port-send')).toBe(true);
    expect(writes()).toEqual([]);
    fireEvent.click(direct);
    fireEvent.click(direct);
    await screen.findByText('I checked both ports again.');
    expect(post).toHaveBeenCalledExactlyOnceWith({
      mode: 'type', text, port_comparison_id: id, client_turn_id: expect.any(String),
    });
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
  });

  it('keeps one visible pair of prices and one recheck after returning to a newer answer', async () => {
    const stamp = (seconds: number) => new Date(Date.parse(asOf) + seconds * 1000).toISOString();
    const fresh = { ...card, artifact_id: crypto.randomUUID(), comparison: { ...quote, as_of: stamp(13) } };
    const checked = deskEvent({ ...ask, seq: 3, id: crypto.randomUUID(), client_turn_id: clientTurnId,
      content: { text: label, port_comparison_id: id }, created_at: stamp(12) });
    const current = deskEvent({ ...answer, seq: 4, id: crypto.randomUUID(), artifacts: [fresh],
      content: { ...answer.content, reply_to: checked.id }, created_at: stamp(14) });
    deskLiveStore.addFeedEvents([deskEvent({
      id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
      created_at: stamp(5), artifacts: [notice], content: { text: notice.summary },
    })]);
    const { writes } = await open({ caps, rows: [ask, answer, checked, current] });
    const alert = await screen.findByTestId('port-savings-notice');
    await waitFor(() => expect(screen.queryAllByTestId('artifact-port-comparison')).toHaveLength(2));
    expect(alert.parentElement?.querySelector('time')?.textContent).toContain('UTC');
    expect(alert.querySelector('summary')?.textContent).toContain('Earlier quotes');
    expect(within(alert).queryByTestId('port-fuel-offers')).toBeNull();
    expect(screen.getAllByTestId('port-fuel-offers')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: label })).toHaveLength(1);
    expect(alert.contains(await button())).toBe(false);
    expect(writes()).toEqual([]);
  });

  it('keeps an unrelated alert editable instead of sending the wrong pair', async () => {
    const unmatched = { ...notice, port_savings: { expires_at: until, comparison: met, trigger_id: crypto.randomUUID() } };
    deskLiveStore.addFeedEvents([deskEvent({
      id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
      created_at: new Date().toISOString(), artifacts: [unmatched], content: { text: notice.summary },
    })]);
    const { post } = await open({ caps });
    const alert = await screen.findByTestId('port-savings-notice');
    await screen.findByTestId('artifact-port-comparison');
    const editable = within(alert).getByRole('button', { name: label });
    expect(editable.hasAttribute('data-port-send')).toBe(false);
    fireEvent.click(editable);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('Shanghai');
    expect(post).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'])('sends only the localized question bound to the current comparison %s', async lang => {
    await i18n.changeLanguage(lang);
    const text = lang === 'zh' ? '重查两港报价' : label;
    const { post } = await open({ caps });
    const direct = await screen.findByRole('button', { name: text });
    expect(direct.hasAttribute('data-port-send')).toBe(true);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(direct);
    fireEvent.click(direct);
    await screen.findByText('I checked both ports again.');
    expect(post).toHaveBeenCalledExactlyOnceWith({
      mode: 'type', text, port_comparison_id: id, client_turn_id: expect.any(String),
    });
    expect(isPortTurnId(post.mock.calls[0][0].client_turn_id)).toBe(true);
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
  });

  it('leaves the original costs editable in the disclosure while hiding all actions over a draft', async () => {
    const { writes } = await open({ caps });
    const current = await button();
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.click(screen.getByText('Quotes and costs'));
    fireEvent.click(screen.getByRole('button', { name: 'Change costs' }));
    expect(field.value).toContain('$9000 for fuel');
    expect(field.value).not.toMatch(/2,?060|2,?020/);
    expect(current.isConnected).toBe(false);
    expect(screen.queryByRole('button', { name: 'Change costs' })).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('does not create an autonomous alert from a voyage and marks the separate SPOT editor', async () => {
    const voyage = { ...card, voyage_linked: true };
    const { list } = await open({ caps, rows: [ask, { ...answer, artifacts: [voyage] }] });
    expect((await button()).hasAttribute('data-port-send')).toBe(true);
    fireEvent.click(screen.getByText('Quotes and costs'));
    expect(screen.getByRole('button', { name: 'Compare separately (SPOT)' })).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { caps: {} },
    { caps, rows: [ask, { ...answer, created_at: new Date(now - 900_000).toISOString() }] },
    { caps, rows: [ask, answer, { ...ask, seq: 3, id: crypto.randomUUID() }] },
    { caps, rows: [{ ...ask, content: { attached_untrusted_text: 'From a supplier' } }, answer] },
    { caps, rows: [ask, { ...answer, content: { text: 'Answer without evidence' } }] },
  ])('uses an editable explicit question on older, untrusted or superseded evidence', async input => {
    const { post } = await open(input);
    const explicit = await button();
    expect(explicit.hasAttribute('data-port-send')).toBe(false);
    fireEvent.click(explicit);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('500 MT of Bio Methanol');
    expect(post).not.toHaveBeenCalled();
  });

  it('switches to explicit review after a competing tab and never retries stale text', async () => {
    const { post } = await open({ caps });
    post.mockRejectedValueOnce(new DeskApiError('moved', 409, 'PORT_COMPARISON_CHANGED'));
    fireEvent.click(await button());
    await screen.findByText(/That comparison has changed/);
    const explicit = await button();
    expect(explicit.hasAttribute('data-port-send')).toBe(false);
    fireEvent.click(explicit);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('500 MT of Bio Methanol');
    expect(post).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Review unanswered message' })).toBeNull();
  });

  it('uses the same ID, text and reference after an unconfirmed network response', async () => {
    const { post } = await open({ caps });
    post.mockRejectedValueOnce(new TypeError('lost'));
    fireEvent.click(await button());
    fireEvent.click(await screen.findByRole('button', { name: 'Review unanswered message' }));
    expect(screen.getByRole('textbox')).toHaveProperty('value', '');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Try again' }));
    await screen.findByText('I checked both ports again.');
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][0]).toEqual(post.mock.calls[0][0]);
    expect(post.mock.calls[1][0].port_comparison_id).toBe(id);
  });

  it('preserves the saved turn after restoring an interrupted request in another language', async () => {
    await i18n.changeLanguage('zh');
    const { post } = await open({ caps, rows: [ask, answer, interrupted] });
    const retry = await screen.findByRole('button', { name: i18n.t('actions.retry', { ns: 'desk' }) });
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await screen.findByText('I checked both ports again.');
    expect(post).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('does not replay a missing or malformed binding as a plain request', async () => {
    const dropped = { ...interrupted, content: { text: label } };
    const { post } = await open({ caps, rows: [ask, answer, dropped] });
    await screen.findByTestId('artifact-port-comparison');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(matchesPortReply(interrupted, request)).toBe(true);
    expect(matchesPortReply(dropped, request)).toBe(false);
    expect(matchesPortReply(interrupted, { ...request, port_comparison_id: crypto.randomUUID() })).toBe(false);
    expect(matchesPortReply(interrupted, { ...request, annual_brief_id: id })).toBe(false);
    expect(matchesPortReply(interrupted, { ...request, text: 'Make a bid' })).toBe(false);
    expect(matchesPortReply(interrupted, { ...request, mode: 'dictate' })).toBe(false);
  });
});

describe('Changes since the actual alert start', () => {
  const base = { as_of: updated, planned_ask_usd_per_mt: '2060', alternate_ask_usd_per_mt: '2020', net_savings_usd: '-7000' };
  const crossing = async (baseline: unknown, comparison = met) => {
    const snapshot = { ...notice.port_savings, comparison, baseline };
    const observed = { ...notice, port_savings: snapshot };
    if (!isValidDeskArtifact(observed)) throw new Error('Invalid test crossing');
    deskLiveStore.addFeedEvents([deskEvent({
      id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
      created_at: new Date().toISOString(), artifacts: [observed], content: { text: notice.summary },
    })]);
    await open();
    return screen.findByTestId('port-savings-notice');
  };

  it.each([
    [base, 'Shanghai’s offer fell $24/MT.'],
    [{ ...base, planned_ask_usd_per_mt: '2036', alternate_ask_usd_per_mt: '1996' }, 'Busan’s offer rose $24/MT.'],
    [{ ...base, planned_ask_usd_per_mt: '2040', alternate_ask_usd_per_mt: '2000' }, 'Since you set the alert, the price gap shifted $24/MT in Shanghai’s favor.'],
    [{ ...base, alternate_ask_usd_per_mt: null, net_savings_usd: null }, 'An offer in Shanghai covered all 500 MT.'],
    [{ ...base, planned_ask_usd_per_mt: null, net_savings_usd: null }, 'An offer in Busan covered all 500 MT.'],
    [{ ...base, planned_ask_usd_per_mt: null, alternate_ask_usd_per_mt: null, net_savings_usd: null }, 'Both ports had offers for all 500 MT.'],
  ] as const)('explains the verified change without assuming the old chat prices %j', async (prior, lead) => {
    const alert = await crossing(prior);
    const copy = alert.querySelector('p')!.textContent;
    expect(copy).toContain(lead);
    expect(copy).toContain('saves $5,000');
    expect(copy).toContain('exactly your target');
    expect(alert.querySelectorAll('details')).toHaveLength(1);
    expect(alert.querySelector('details')?.open).toBe(false);
    expect(alert.querySelector('details')?.textContent).toContain('When set on');
    expect(alert.querySelector('details')?.textContent).toContain('Excludes compliance costs');
  });

  it.each(['en', 'zh'])('states the exact target on a better-than-required detour in %s', async lang => {
    await i18n.changeLanguage(lang);
    const alert = await crossing(base, {
      ...met, terms: { ...terms, min_net_savings_usd: '4500' },
      result: { ...met.result!, max_alternate_ask_usd_per_mt: '1997.00' },
    });
    const text = alert.querySelector('p')!.textContent;
    expect(text).toContain(lang === 'zh' ? '自设置提醒以来，Shanghai 的报价每公吨降了 $24' : 'Since you set the alert, Shanghai’s offer fell $24/MT');
    expect(text).toContain(lang === 'zh' ? '超过了 $4,500 的目标' : 'above your $4,500 target');
  });

  it('hides a malformed baseline while preserving the checked crossing and aging the disclosure', async () => {
    const prior = { ...base, net_savings_usd: '7000' };
    expect(validPortBaseline(prior, met)).toBe(false);
    expect(validPortBaseline({ ...base, as_of: expires }, met)).toBe(false);
    expect(validPortBaseline({ ...base, as_of: new Date(Date.parse(asOf) - 86400000).toISOString() }, met)).toBe(false);
    expect(validPortBaseline({ ...base, planned_ask_usd_per_mt: '0' }, met)).toBe(false);
    expect(validPortBaseline({ ...base, alternate_ask_usd_per_mt: '1996', net_savings_usd: '5000' }, met)).toBe(false);
    const alert = await crossing(prior);
    expect(alert.textContent).toContain('At those prices, Shanghai saves $5,000 over Busan');
    expect(alert.textContent).not.toContain('When set on');
    expect(alert.textContent).not.toMatch(/fell|rose|shifted/);
    expect(alert.querySelector('summary')?.textContent).toBe('Quotes at alert');
    vi.setSystemTime(Date.parse(expires));
    fireEvent(document, new Event('visibilitychange'));
    await within(alert).findByText('Earlier quotes');
  });
});

describe('Savings alerts tied to a named voyage', () => {
  const caps = { port_voyage_savings: true, port_comparison_replies: true };
  const cutoff = Math.floor(now / 60_000) * 60_000 + 4 * 3_600_000 + 43_000;
  const expiry = new Date(cutoff - 43_000).toISOString();
  const voyage = { vessel: 'Aurora', timezone: 'Asia/Kathmandu', cutoff_at: new Date(cutoff).toISOString() };
  const linked = { ...card, voyage_linked: true, voyage };
  const rows = [ask, { ...answer, artifacts: [linked] }];
  const active = { ...trigger, voyage, expires_at: expiry };
  const local = new Date(expiry).toLocaleTimeString('en-GB', {
    timeZone: voyage.timezone, hour: '2-digit', minute: '2-digit',
  });
  const atAlert = { trigger_id: id, comparison: met, expires_at: expiry, voyage };
  const event = (snapshot: typeof atAlert) => deskEvent({
    id: crypto.randomUUID(), thread_id: 'feed', mode: 'proactive', kind: 'proactive_card',
    created_at: new Date().toISOString(), artifacts: [{ ...notice, port_savings: snapshot }], content: { text: notice.summary },
  });

  it('checks the exact public context and never treats a detached source as a standalone alert', () => {
    expect(isValidDeskArtifact(linked)).toBe(true);
    expect(watchSource(rows, thread.id)).toBeUndefined();
    expect(watchSource(rows, thread.id, true)).toBe(linked);
    expect(watchSource([ask, { ...answer, artifacts: [{ ...card, voyage_linked: true }] }], thread.id, true)).toBeUndefined();
    for (const raw of [
      { ...card, voyage }, { ...linked, voyage_linked: false }, { ...linked, voyage: null },
      { ...linked, voyage: { ...voyage, watch_id: crypto.randomUUID() } },
      { ...linked, voyage: { ...voyage, timezone: 'Invalid/Port' } },
      { ...linked, voyage: { ...voyage, timezone: '+08:00' } },
      { ...linked, voyage: { ...voyage, vessel: ' Aurora' } },
      { ...linked, voyage: { ...voyage, cutoff_at: '2027-02-30T09:00:00Z' } },
    ]) expect(isValidDeskArtifact(raw), JSON.stringify(raw)).toBe(false);
    expect(portSavingsDeadline(quote, voyage)).toBe(Date.parse(expiry));
    const later = { ...voyage, cutoff_at: new Date(cutoff + 86_400_000).toISOString() };
    expect(portSavingsDeadline(quote, later)).toBe(Date.parse(until));
    expect(validSavingsReceipt({ trigger: active }, id, expiry, terms, voyage)).toBe(true);
    expect(validSavingsReceipt({ trigger: active }, id, expiry, terms)).toBe(false);
    for (const other of [undefined, later, { ...voyage, vessel: 'Nova' }, { ...voyage, timezone: 'UTC' }]) {
      expect(validSavingsReceipt({ trigger: { ...active, voyage: other } }, id, expiry, terms, voyage)).toBe(false);
    }
    const after = new Date(cutoff + 1).toISOString();
    expect(validSavingsReceipt({ trigger: { ...active, expires_at: after } }, id, after, terms, voyage)).toBe(false);
    expect(isValidDeskArtifact({ ...notice, port_savings: { ...atAlert, expires_at: after } })).toBe(false);
    expect(isValidDeskArtifact({ ...notice, port_savings: { ...atAlert, voyage: { ...voyage, revision: 2 } } })).toBe(false);
  });

  it.each([{ port_savings: false }, { port_voyage_savings: false }, { port_voyage_savings: undefined },
    { proactive_enabled: false }, { procurement_enabled: false }, { paused: true }])(
    'does not initiate named approval without both capabilities and an active Desk %j', async patch => {
      const { list, writes } = await open({ caps: { ...caps, ...patch }, rows });
      await screen.findByTestId('artifact-port-comparison');
      expect(list).not.toHaveBeenCalled();
      expect(screen.queryByTestId('port-savings-action')).toBeNull();
      expect(writes()).toEqual([]);
    },
  );

  it.each(['en', 'zh'])('quotes the voyage deadline in its own zone and only sends one explicit approval in %s', async lang => {
    await i18n.changeLanguage(lang);
    const { list, submit, writes, reopen } = await open({ caps, rows });
    submit.mockResolvedValue({ trigger: active });
    const button = await screen.findByRole('button', { name: lang === 'zh' ? '提醒我一次' : start });
    const info = document.getElementById(button.getAttribute('aria-describedby')!)!;
    for (const text of ['Aurora', 'Shanghai', '$5,000', local, 'GMT+5:45']) expect(info.textContent).toContain(text);
    expect(writes()).toEqual([]);
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText(lang === 'zh' ? /我会提醒你一次/ : /I’ll alert you once/);
    expect(writes()).toEqual([[savePath, 'POST', JSON.stringify({ expires_at: expiry })]]);
    expect(document.activeElement?.textContent).toContain('Aurora');
    list.mockResolvedValue({ triggers: [active], decision: { id, watch_status: 'active' } });
    await reopen();
    await screen.findByText(lang === 'zh' ? /我会提醒你一次/ : /I’ll alert you once/);
    expect(screen.getByTestId('port-savings-action').textContent).toContain(local);
    expect(writes()).toHaveLength(1);
  });

  it.each(['en', 'zh'])('cancels only the verified named alert after confirmation, preserving the draft in %s', async lang => {
    await i18n.changeLanguage(lang);
    const zh = lang === 'zh';
    const { list, writes, reopen } = await open({ caps, rows, triggers: [active] });
    const receipt = screen.getByTestId('port-savings-action');
    const cancel = () => within(receipt).getByRole('button', {
      name: zh ? '取消 Aurora 在 Busan 与 Shanghai 的比价提醒' : 'Cancel alert for Aurora, Busan vs Shanghai',
    });
    fireEvent.click(cancel());
    fireEvent.click(within(receipt).getByRole('button', { name: zh ? '保留提醒' : 'Keep alert' }));
    expect(writes()).toEqual([]);
    const draft = zh ? '核对船期' : 'Check the schedule';
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: draft } });
    fireEvent.click(cancel());
    const confirm = within(receipt).getByRole('button', { name: zh ? '确认取消提醒' : 'Yes, cancel alert' });
    confirm.focus();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const ended = zh ? 'Aurora 的这条提醒已结束。' : 'This alert has ended for Aurora.';
    expect(await within(receipt).findByText(ended)).toBe(document.activeElement);
    expect(within(receipt).queryByRole('button')).toBeNull();
    expect(field).toHaveProperty('value', draft);
    expect(list).toHaveBeenCalledOnce();
    list.mockResolvedValue({ triggers: [], decision: { id, watch_status: 'inactive' } });
    await reopen();
    expect(screen.getByText(ended)).toBeTruthy();
    expect(within(screen.getByTestId('port-savings-action')).queryByRole('button')).toBeNull();
    expect(writes()).toEqual([['/desk/triggers/' + id, 'DELETE', undefined]]);
  });

  it('reports an alert that already fired while its cancellation was awaiting confirmation', async () => {
    const { writes } = await open({ caps, rows, triggers: [active],
      deleted: { ...active, enabled: false, watch_status: 'fired', last_fired_at: asOf } });
    const receipt = within(screen.getByTestId('port-savings-action'));
    fireEvent.click(receipt.getByRole('button', { name: /Cancel alert for Aurora/ }));
    fireEvent.click(receipt.getByRole('button', { name: 'Yes, cancel alert' }));
    await receipt.findByText(/already reached its target/);
    expect(receipt.queryByRole('button')).toBeNull();
    expect(writes()).toEqual([['/desk/triggers/' + id, 'DELETE', undefined]]);
  });

  it('keeps the active decision in sync with voyage changes without rearming it', async () => {
    const { list, writes } = await open({ caps, rows, triggers: [active] });
    await screen.findByText(/I’ll alert you once/);
    list.mockResolvedValue({ triggers: [], decision: { id, watch_status: 'inactive' } });
    notifyVoyageChange(crypto.randomUUID());
    await screen.findByText(/This alert has ended for Aurora/);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('rechecks an approval overtaken by a voyage pause before showing a saved confirmation', async () => {
    const { list, submit, writes } = await open({ caps, rows });
    let finish!: (receipt: unknown) => void;
    submit.mockReturnValue(new Promise(done => { finish = done; }));
    fireEvent.click(await screen.findByRole('button', { name: start }));
    await screen.findByText(/Checking both ports/);
    list.mockResolvedValue({ triggers: [], decision: { id, watch_status: 'inactive' } });
    notifyVoyageChange(crypto.randomUUID());
    finish({ trigger: active });
    await screen.findByText(/This alert has ended for Aurora/);
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/I’ll alert you once/)).toBeNull();
    expect(writes()).toEqual([[savePath, 'POST', JSON.stringify({ expires_at: expiry })]]);
  });

  it('rejects detached submissions before any write and handles a changed saved voyage', async () => {
    const { api, submit, writes } = await open({ caps, rows });
    const button = await screen.findByRole('button', { name: start });
    await expect(api.triggers.fromComparison({ ...linked, voyage: undefined }, expiry)).rejects.toThrow();
    await expect(api.triggers.fromComparison({ ...card, voyage }, expiry)).rejects.toThrow();
    expect(writes()).toEqual([]);
    submit.mockRejectedValue(new DeskApiError('server', 409, 'PORT_COMPARISON_CHANGED'));
    fireEvent.click(button);
    await screen.findByText(/Check the voyage and compare both ports again/);
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(writes()).toHaveLength(1);
  });

  it('never accepts another voyage or missing voyage terms as a receipt for this comparison', async () => {
    const { list, submit } = await open({ caps, rows });
    submit.mockResolvedValue({ trigger: { ...active, voyage: { ...voyage, vessel: 'Other' } } });
    fireEvent.click(await screen.findByRole('button', { name: start }));
    const check = await screen.findByRole('button', { name: 'Check alert status' });
    list.mockResolvedValue({ triggers: [{ ...trigger, expires_at: expiry }], decision: { id, watch_status: 'active' } });
    fireEvent.click(check);
    await screen.findByText(/Check the voyage and compare both ports again/);
    expect(screen.queryByText(/I’ll alert you once/)).toBeNull();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it.each(['en', 'zh'])('dates an already-met comparison without reporting a purchase (%s)', async lang => {
    await i18n.changeLanguage(lang);
    const { submit } = await open({ caps, rows });
    submit.mockResolvedValue({ trigger: { ...active, watch_status: 'already_met', enabled: false }, comparison: met });
    fireEvent.click(await screen.findByRole('button', { name: lang === 'zh' ? '提醒我一次' : start }));
    await screen.findByText(lang === 'zh' ? '申请提醒时，Aurora 改靠 Shanghai 可净省 $5,000。没有设置提醒。'
      : 'When you asked, Shanghai was $5,000 cheaper for Aurora. No alert was set.');
    const saved = screen.getByTestId('port-savings-action');
    expect(saved.textContent).toContain('GMT+5:45');
    expect(saved.textContent).toContain(lang === 'zh' ? '没有设置提醒' : 'No alert was set');
    expect(saved.textContent).not.toMatch(/already saved|latest check|刚才核对时/);
    // The closed alert offers only the two geographic links, no further action.
    expect(within(saved).getAllByRole('button').map(button => button.getAttribute('aria-label')))
      .toEqual(['Busan', 'Shanghai'].map(port => i18n.t('desk:portMap.open', { port })));
  });

  it('explains an expired opt-in and avoids network activity even when the original comparison was recent', async () => {
    const late = { ...linked, voyage: { ...voyage, cutoff_at: asOf } };
    const { list, writes } = await open({ caps, rows: [ask, { ...answer, artifacts: [late] }] });
    await screen.findByText(/alert window for Aurora ended/);
    expect(screen.queryByText('Recheck both ports')).toBeNull();
    expect(screen.getByRole('button', { name: 'Compare separately (SPOT)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: start })).toBeNull();
    expect(list).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it('allows cancellation after rollback and identifies the vessel without claiming active monitoring', async () => {
    const { api, writes } = await open({ caps: { port_voyage_savings: false }, rows, triggers: [active] });
    render(<TriggersSection api={api} oneTimeOnly portVoyageSavings={false} />);
    const row = await screen.findByTestId('desk-port-savings');
    for (const text of ['Aurora', 'Checks paused', '$5,000', local, 'GMT+5:45']) expect(row.textContent).toContain(text);
    expect(within(row).queryByRole('switch')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: /Cancel alert for Aurora/ }));
    expect(writes()).toEqual([]);
    fireEvent.click(within(row).getByRole('button', { name: 'Yes, cancel alert' }));
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(writes()).toEqual([['/desk/triggers/' + id, 'DELETE', undefined]]);
  });

  it.each(['en', 'zh'])('dates the observed saving, booking cutoff and single recheck for the correct vessel in %s', async lang => {
    await i18n.changeLanguage(lang);
    const hit = event(atAlert);
    expect(isValidDeskArtifact(hit.artifacts[0])).toBe(true);
    deskLiveStore.addFeedEvents([hit]);
    const { post } = await open({ caps, rows });
    const saved = await screen.findByTestId('port-savings-notice');
    expect(saved.querySelector('p')?.textContent).toContain(lang === 'zh' ? '净省 $5,000' : 'would save $5,000');
    expect(saved.querySelector('strong')?.textContent).toBe('$5,000');
    expect(saved.textContent).toContain(lang === 'zh' ? '刚好达到你的目标' : 'Exactly your target');
    expect(saved.querySelector('p')?.textContent).toContain('Aurora');
    expect(saved.parentElement?.querySelector('time')?.textContent).toContain('GMT+5:45');
    expect(saved.textContent).toContain(local + ':43');
    expect(saved.textContent).not.toContain('UTC');
    expect(saved.querySelectorAll('details')).toHaveLength(1);
    const evidence = saved.querySelector('details')!;
    expect(evidence.open).toBe(false);
    expect(evidence.textContent).toContain(local + ':43');
    expect(evidence.textContent).toContain('$2,060');
    expect(evidence.textContent).toContain('$1,996');
    expect(evidence.textContent).toContain('Verdaxis');
    expect(saved.querySelector('[data-testid=port-fuel-offers]')).toBeNull();
    const timing = within(saved).getByTestId('port-savings-validity');
    expect(timing.textContent).toContain(lang === 'zh' ? '报价有效至' : 'Quotes valid until');
    expect(timing.textContent).toContain('22:05:06');
    expect(timing.textContent).not.toContain('GMT');
    expect(screen.queryByTestId('port-savings-action')).toBeNull();
    const text = lang === 'zh' ? '重查两港报价' : 'Recheck both ports';
    const recheck = await within(saved).findByRole('button', { name: text });
    expect(recheck.hasAttribute('data-port-send')).toBe(true);
    fireEvent.click(recheck);
    await screen.findByText('I checked both ports again.');
    expect(post).toHaveBeenCalledExactlyOnceWith({
      mode: 'type', text, port_comparison_id: id, client_turn_id: expect.any(String),
    });
  });

  it.each(['en', 'zh'])('ages the live estimate on an exact offer boundary without disturbing the open evidence or recheck (%s)', async lang => {
    await i18n.changeLanguage(lang);
    deskLiveStore.addFeedEvents([event(atAlert)]);
    const { writes } = await open({ caps, rows });
    const saved = screen.getByTestId('port-savings-notice');
    const detail = saved.querySelector('details')!;
    fireEvent.click(detail.querySelector('summary')!);
    const refresh = within(saved).getByRole('button', { name: lang === 'zh' ? '重查两港报价' : 'Recheck both ports' });
    expect(refresh.hasAttribute('data-port-send')).toBe(true);
    refresh.focus();
    vi.setSystemTime(Date.parse(expires) - 1);
    fireEvent(document, new Event('visibilitychange'));
    expect(saved.textContent).toContain(lang === 'zh' ? '按这次报价' : 'would save');
    vi.setSystemTime(Date.parse(expires));
    fireEvent(window, new Event('pageshow'));
    expect(saved.textContent).toContain(lang === 'zh' ? '报价已过期' : 'Quotes expired');
    expect(saved.querySelector('p')?.textContent).toContain(lang === 'zh' ? '提醒时' : 'At the alert');
    expect(saved.querySelector('strong')?.textContent).toBe('$5,000');
    expect(saved.textContent).not.toContain(lang === 'zh' ? '可净省' : 'would save');
    expect(detail.open).toBe(true);
    expect(detail.textContent).toContain('$1,996');
    expect(document.activeElement).toBe(refresh);
    expect(writes()).toEqual([]);
  });

  it('keeps the savings estimate conditional and explains its goal and verified movement without exposing the price table', async () => {
    const comparison = { ...met, terms: { ...terms, min_net_savings_usd: '4500' },
      result: { ...met.result!, max_alternate_ask_usd_per_mt: '1997.00' } };
    const baseline = { as_of: updated, planned_ask_usd_per_mt: '2060', alternate_ask_usd_per_mt: '2020', net_savings_usd: '-7000' };
    const targetHit = { ...atAlert, comparison, baseline };
    const hit = event(targetHit);
    expect(isValidDeskArtifact(hit.artifacts[0])).toBe(true);
    deskLiveStore.addFeedEvents([hit]);
    await open({ caps, rows });
    const saved = screen.getByTestId('port-savings-notice');
    expect(saved.querySelector('p')?.textContent).toBe('For Aurora, Shanghai would save $5,000 over Busan at these prices.');
    expect(saved.textContent).toContain('Above your $4,500 target. Since you set the alert, Shanghai’s offer fell $24/MT.');
    const detail = saved.querySelector('details')!;
    expect(detail.textContent).toContain('When set on');
    expect(detail.textContent).toContain('500 MT Bio Methanol');
    expect(detail.textContent).toContain('Excludes compliance costs');
    expect(detail.textContent).toContain('Booking cutoff');
    expect(detail.textContent).toContain('Minimum net savings $4,500');
    expect(detail.open).toBe(false);
  });

  it('uses the earlier booking deadline while the quote window is still open, then reports the cutoff on return', async () => {
    const end = new Date(now + 2 * 60_000).toISOString();
    const snapshot = { ...atAlert, voyage: { ...voyage, cutoff_at: end }, expires_at: end };
    deskLiveStore.addFeedEvents([event(snapshot)]);
    const source = { ...linked, voyage: snapshot.voyage };
    const { writes } = await open({ caps, rows: [ask, { ...answer, artifacts: [source] }] });
    const saved = screen.getByTestId('port-savings-notice');
    const timing = within(saved).getByTestId('port-savings-validity');
    expect(timing.textContent).toBe('Booking cutoff 21:57:06.');
    vi.setSystemTime(Date.parse(end));
    fireEvent(document, new Event('visibilitychange'));
    expect(timing.textContent).toBe('Booking cutoff passed.');
    expect(saved.textContent).not.toContain('would save');
    expect(writes()).toEqual([]);
  });

  it('dates a delayed alert by the prices observed before a partial lift, even without a newer price', async () => {
    const request = deskEvent({ ...ask, id: crypto.randomUUID(), seq: 3,
      created_at: new Date(now - 10_000).toISOString(), content: { text: 'I lifted 200 MT for Aurora.' } });
    const review = deskEvent({ ...answer, id: crypto.randomUUID(), seq: 4,
      created_at: new Date(now - 5_000).toISOString(), content: { text: 'How much is open?', reply_to: request.id },
      artifacts: [{ artifact_type: 'voyage_coverage', ...voyage, port: terms.planned_port, quantity_mt: '500',
        artifact_id: crypto.randomUUID(), watch_id: crypto.randomUUID(), coverage_hold_id: crypto.randomUUID(), revision: 2 }] });
    deskLiveStore.addFeedEvents([event(atAlert)]);
    const { writes } = await open({ caps, rows: [...rows, request, review] });
    const saved = await screen.findByTestId('port-savings-notice');
    expect(saved.textContent).toContain('At the alert, Shanghai was $5,000 cheaper');
    expect(saved.textContent).toContain('This estimate was for 500 MT.');
    expect(saved.textContent).not.toMatch(/would save|Quotes valid until|Newer comparison/);
    expect(saved.querySelector('button')).toBeNull();
    expect(screen.queryByTestId('port-fuel-offers')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it.each(['late delivery', 'normal order'])('prefers a newer same-voyage comparison even on %s', async order => {
    const delivered = event(atAlert);
    delivered.created_at = new Date(now - (order === 'late delivery' ? 0 : 20_000)).toISOString();
    const compared = new Date(now - 5_000).toISOString();
    const request = deskEvent({ ...ask, id: crypto.randomUUID(), seq: 3, created_at: compared });
    const next = { ...linked, artifact_id: crypto.randomUUID(), comparison: { ...quote, as_of: compared } };
    const reply = deskEvent({ ...answer, id: crypto.randomUUID(), seq: 4, created_at: compared,
      content: { ...answer.content, reply_to: request.id }, artifacts: [next] });
    deskLiveStore.addFeedEvents([delivered]);
    const { writes } = await open({ caps, rows: [...rows, request, reply] });
    const saved = screen.getByTestId('port-savings-notice');
    expect(saved.querySelector('p')?.textContent).toContain('At the alert, Shanghai was $5,000 cheaper');
    expect(saved.textContent).toContain('Newer comparison in this chat');
    expect(saved.textContent).not.toContain('would save');
    expect(within(saved).queryByRole('button')).toBeNull();
    const currentPrice = screen.getByTestId('port-fuel-offers');
    expect(currentPrice.textContent).toContain('$2,020');
    const latest = within(currentPrice.closest<HTMLElement>('[data-testid="artifact-port-comparison"]')!);
    // A mismatched last feed item cannot authorize a short direct send.
    if (order === 'late delivery') {
      expect(screen.queryByRole('button', { name: 'Recheck both ports' })).toBeNull();
      expect(latest.getByRole('button', { name: 'Compare separately (SPOT)' }).hasAttribute('data-port-send')).toBe(false);
    } else {
      expect(latest.getByRole('button', { name: 'Recheck both ports' }).hasAttribute('data-port-send')).toBe(true);
    }
    expect(saved.querySelector('details')?.textContent).toContain('$1,996');
    expect(writes()).toEqual([]);
  });

  it.each([['before observation', Date.parse(asOf) - 500, 'Recorded quotes only.'],
    ['after expiry', Date.parse(expires) + 1, 'Quotes expired.']] as const)(
    'keeps an observation historical on reload %s', async (_reason, clock, status) => {
      vi.setSystemTime(clock);
      deskLiveStore.addFeedEvents([event(atAlert)]);
      const { writes } = await open({ caps, rows });
      const saved = screen.getByTestId('port-savings-notice');
      expect(saved.querySelector('p')?.textContent).toContain('At the alert');
      expect(within(saved).getByTestId('port-savings-validity').textContent).toBe(status);
      expect(saved.textContent).not.toContain('would save');
      expect(writes()).toEqual([]);
    },
  );

  it('retains the full date and new UTC offset when quote validity crosses a repeated clock hour', async () => {
    vi.setSystemTime(new Date('2026-10-25T00:57:00Z'));
    const timing = { updated_at: '2026-10-25T00:54:00Z', expires_at: '2026-10-25T01:05:00Z' };
    const comparison = { ...met, as_of: '2026-10-25T00:56:00Z',
      planned: { ...met.planned!, ...timing }, alternate: { ...met.alternate!, ...timing } };
    const end = '2026-10-25T02:00:00Z';
    const snapshot = { ...atAlert, comparison, expires_at: end,
      voyage: { ...voyage, timezone: 'Europe/Amsterdam', cutoff_at: end } };
    deskLiveStore.addFeedEvents([event(snapshot)]);
    await open({ caps, rows: [] });
    const saved = screen.getByTestId('port-savings-notice');
    expect(saved.parentElement?.querySelector('time')?.textContent).toContain('02:56:00 GMT+2');
    const valid = within(saved).getByTestId('port-savings-validity');
    expect(valid.textContent).toContain('Oct 25, 2026');
    expect(valid.textContent).toContain('02:05:00 GMT+1');
  });

  it('cannot bind a feed notice to a different vessel, a legacy voyage, or an unrelated non-voyage comparison', () => {
    expect(directPortReply(rows, thread.id, event(atAlert))?.card).toBe(linked);
    expect(directPortReply(rows, thread.id, event({ ...atAlert, voyage: { ...voyage, vessel: 'Nova' } }))).toBeUndefined();
    expect(directPortReply([ask, answer], thread.id, event(atAlert))).toBeUndefined();
    const older = [ask, { ...answer, artifacts: [{ ...card, voyage_linked: true }] }];
    expect(directPortReply(older, thread.id, event(atAlert))).toBeUndefined();
  });
});
