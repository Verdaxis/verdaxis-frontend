import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError } from '../../../api/deskApi';
import type { DeskCapabilities, DeskEvent, VoyageBalanceArtifact, VoyageCoverageArtifact } from '../../../api/deskTypes';
import { notifyVoyageChange, voyagesApi, type HedgedVoyageWatch, type VoyageWatch } from '../../../api/voyages';
import { DeskReloadOwner } from '../../../hooks/pendingTurn';
import { deskLiveStore } from '../../../liveUpdates';
import { DeskDraftScope } from '../../DeskDraftScope';
import { DeskSession } from '../../DeskSession';
import { bookingLabel } from '../bookingTime';
import { VoyagePanel } from '../VoyagePanel';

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

const at = (seconds: number) => new Date(Date.now() + seconds * 1_000).toISOString();
const thread = { id: crypto.randomUUID(), status: 'open', recent_history: true };
const saved = {
  watch_id: crypto.randomUUID(), revision: 3, vessel: 'Aurora', port: 'Rotterdam', quantity_mt: '500',
  cutoff_at: at(7_200), timezone: 'Europe/Amsterdam',
};
const card: VoyageCoverageArtifact = {
  artifact_id: crypto.randomUUID(), artifact_type: 'voyage_coverage', ...saved, coverage_hold_id: crypto.randomUUID(),
};
const current: HedgedVoyageWatch = {
  ...saved, status: 'active', remind_at: at(5_400), reminded_at: null, delivery_window: 'SPOT', product: 'Bio Methanol',
  matched_long: true, hedge_period: 'Jan 2027', entry_usd_per_mt: '980', target_usd_per_mt: '5', comparator: 'lt',
};
const held = { ...current, coverage_hold_id: card.coverage_hold_id };
const request = deskEvent({
  id: crypto.randomUUID(), thread_id: thread.id, kind: 'user_text', turn_state: 'completed', created_at: at(-2),
  content: { text: 'I lifted 200 MT of Bio Methanol for Aurora.' },
});
const question = 'I’ve kept the booking reminder and paused spread checks. How much fuel do you still need, and how much of the swap is still open?';
const answer = deskEvent({
  id: crypto.randomUUID(), thread_id: thread.id, seq: 2, created_at: at(-1), artifacts: [card],
  content: { text: question, reply_to: request.id, guard: { replaced: false } },
});

async function open({ rows = [request, answer], watch = held, caps }: {
  rows?: DeskEvent[]; watch?: VoyageWatch; caps?: Partial<DeskCapabilities>;
} = {}) {
  const read = vi.spyOn(voyagesApi, 'get').mockResolvedValue(watch);
  const confirm = vi.spyOn(voyagesApi, 'confirmCoverage').mockResolvedValue(current);
  const change = vi.spyOn(voyagesApi, 'change').mockResolvedValue({ ...current, revision: 4, status: 'stopped' });
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') throw new Error(path);
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/' + thread.id + '/events?')) {
      const after = Number(new URL(path, 'https://test.invalid').searchParams.get('after_seq'));
      return { thread, events: rows.filter(row => row.seq > after), has_more: false, has_earlier: false };
    }
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const owner = { id: 'synthetic', active: true };
  const session = (visible = true) => <DeskReloadOwner.Provider value={owner}>
    <DeskDraftScope>
      {visible && <DeskSession api={api} capabilities={capabilities({ watch_mode: 'manual', ...caps })} />}
    </DeskDraftScope>
  </DeskReloadOwner.Provider>;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(session()); });
  return { owner, read, confirm, change, transport, async reopen() {
    view.rerender(session(false));
    await act(async () => { view.rerender(session()); });
  } };
}

describe('Checking both open amounts after a partial fill', () => {
  it('recognizes a scoped, price-free coverage hold without a replacement quantity', () => {
    expect(isValidDeskArtifact(card)).toBe(true);
    for (const patch of [
      { watch_id: 'invalid' }, { coverage_hold_id: saved.watch_id }, { coverage_hold_id: null }, { revision: 0 },
      { vessel: ' ' }, { port: '' }, { quantity_mt: '0' }, { quantity_mt: '500.0000001' },
      { cutoff_at: '2026-02-30T12:00:00Z' }, { timezone: 'Ocean/Time' },
      { remaining_mt: '300' }, { entry_usd_per_mt: '980' }, { objective: 'physical' },
    ]) expect(isValidDeskArtifact({ ...card, ...patch }), JSON.stringify(patch)).toBe(false);
  });

  it.each(['en', 'zh'])('keeps the saved size out of the first reply after a lift in %s', async language => {
    await i18n.changeLanguage(language);
    const { confirm, change, reopen } = await open({ caps: { voyage_balances: true } });
    const summary = screen.getByTestId('voyage-coverage-saved');
    const action = screen.getByTestId('voyage-coverage-confirm');
    expect(summary.textContent).toBe(language === 'en' ? 'Saved amounts' : '已保存的数量');
    const previous = action.closest('details');
    expect(previous).toBe(summary.parentElement);
    expect(previous).toHaveProperty('open', false);
    fireEvent.click(action);
    fireEvent.click(summary);
    expect(previous).toHaveProperty('open', true);
    fireEvent.click(summary);
    expect(previous).toHaveProperty('open', false);
    fireEvent.click(action);
    fireEvent.click(summary);
    await reopen();
    expect(screen.getByTestId('voyage-coverage-confirm').closest('details')).toHaveProperty('open', false);
    expect(confirm).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'])('allows a single full-size confirmation in %s and keeps the receipt on reload', async language => {
    await i18n.changeLanguage(language);
    const label = language === 'zh' ? '已保留订舱提醒，暂不计算价差。还需要多少实货，掉期还有多少未平仓？' : question;
    const { read, confirm, change, reopen, transport } = await open({
      rows: [request, { ...answer, content: { ...answer.content, text: label } }],
    });
    const action = screen.getByTestId('voyage-coverage-confirm');
    const panel = screen.getByTestId('voyage-coverage');
    expect(screen.getAllByText(label)).toHaveLength(1);
    expect(panel.textContent).toContain(bookingLabel(saved.cutoff_at, saved.timezone, language, Date.parse(saved.cutoff_at) % 60_000 >= 1000));
    for (const term of ['Aurora', 'Rotterdam', '500']) expect(panel.textContent).toContain(term);
    expect(panel.textContent).not.toMatch(/300|980|\$/);
    expect(action.textContent).toContain('500');
    expect(action.textContent).toContain(language === 'en' ? 'fuel and swap' : '实货和掉期');
    expect(action.textContent).toContain(language === 'en' ? 'Confirm both are still 500 MT' : '确认两边仍各有 500 公吨');
    expect(action.classList.contains('voyage-coverage-link')).toBe(true);
    expect(screen.getByTestId('voyage-coverage-details').textContent).toContain('Aurora');
    expect(document.getElementById(action.getAttribute('aria-describedby')!)?.textContent).toContain(label);
    expect(read).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Check Singapore next' } });
    fireEvent.click(screen.getByTestId('voyage-coverage-saved'));
    expect(action.closest('details')).toHaveProperty('open', true);
    expect(confirm).not.toHaveBeenCalled();
    action.focus();
    fireEvent.click(action, { detail: 0 });
    fireEvent.click(action);
    const result = await screen.findByTestId('voyage-coverage-confirmed');
    expect(document.activeElement).toBe(result);
    expect(result.textContent).toContain('Aurora');
    expect(result.textContent).toContain('500');
    expect(screen.getByText(label).closest('details')).toHaveProperty('open', false);
    expect(input).toHaveProperty('value', 'Check Singapore next');
    expect(confirm).toHaveBeenCalledExactlyOnceWith(held);
    expect(change).not.toHaveBeenCalled();
    read.mockResolvedValue(current);
    await reopen();
    expect(screen.getByTestId('voyage-coverage-confirmed').textContent).toContain('500');
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('keeps the deadline and requires explicit stop before a replacement for a different amount', async () => {
    const { read, confirm, change } = await open();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '200 MT filled, swap unchanged' } });
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-details')); });
    const dialog = within(screen.getByTestId('voyage-dialog'));
    expect(dialog.getByText(/Tell me in chat how much fuel/)).toBeTruthy();
    expect(dialog.queryByTestId('voyage-ask')).toBeNull();
    expect(dialog.queryByTestId('voyage-check')).toBeNull();
    expect(dialog.getByTestId('voyage-pause')).toBeTruthy();
    fireEvent.click(dialog.getByTestId('voyage-stop'));
    expect(confirm).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    read.mockResolvedValue({ ...current, revision: 4, status: 'stopped' });
    change.mockImplementation(async () => {
      notifyVoyageChange(saved.watch_id);
      return { ...current, revision: 4, status: 'stopped' };
    });
    await act(async () => { fireEvent.click(dialog.getByTestId('voyage-confirm-stop')); });
    expect(change).toHaveBeenCalledWith(saved.watch_id, 'stop', 3, expect.any(String));
    fireEvent.click(dialog.getByTestId('voyage-close'));
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(screen.getByText(/This reminder changed/)).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    expect(input).toHaveProperty('value', '200 MT filled, swap unchanged');
  });

  it('rejects changed amounts, different holds, a pause and a late old read', async () => {
    const { read, confirm } = await open();
    let finish!: (value: VoyageWatch) => void;
    read.mockImplementationOnce(() => new Promise(done => { finish = done; }));
    act(() => notifyVoyageChange(saved.watch_id));
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    for (const value of [
      { ...held, quantity_mt: '300' }, { ...held, coverage_hold_id: crypto.randomUUID() }, { ...held, revision: 4 },
      { ...held, vessel: 'Aurora II' }, { ...held, status: 'paused' as const },
    ]) {
      read.mockResolvedValue(value);
      await act(async () => notifyVoyageChange(saved.watch_id));
      expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
      expect(screen.queryByTestId('voyage-coverage-confirmed')).toBeNull();
    }
    await act(async () => finish(held));
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([409, 503])('requires a fresh read after a %s error without repeating a confirmation', async status => {
    const { read, confirm } = await open();
    confirm.mockRejectedValue(new DeskApiError('server wording', status, 'WATCH_COVERAGE_CHANGED'));
    fireEvent.click(screen.getByTestId('voyage-coverage-saved'));
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-confirm')); });
    expect(screen.getByTestId('voyage-coverage').textContent).toContain(status === 409 ? 'This reminder changed' : 'couldn’t verify');
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(screen.queryByTestId('voyage-coverage-confirmed')).toBeNull();
    read.mockResolvedValue(current);
    await act(async () => {
      if (status === 503) fireEvent.click(screen.getByText('Refresh'));
      else notifyVoyageChange(saved.watch_id);
    });
    expect(screen.getByTestId('voyage-coverage-confirmed')).toBeTruthy();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each(['Other question', '300', 'Yes', '还剩一半'])('keeps amounts held after a later or ambiguous reply %s', async text => {
    const later = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 3, kind: 'user_text', content: { text } });
    const { read, confirm } = await open({ rows: [request, answer, later] });
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(screen.getByText(question).closest('details')).toHaveProperty('open', false);
    expect(read).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not send a confirmation from a retired account', async () => {
    const { owner, confirm } = await open();
    fireEvent.click(screen.getByTestId('voyage-coverage-saved'));
    owner.active = false;
    fireEvent.click(screen.getByTestId('voyage-coverage-confirm'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('retires the confirmation at the actual cutoff, including a backgrounded tab', async () => {
    vi.useFakeTimers();
    const { confirm } = await open();
    const button = screen.getByTestId('voyage-coverage-confirm');
    fireEvent.click(screen.getByTestId('voyage-coverage-saved'));
    vi.setSystemTime(Date.parse(saved.cutoff_at));
    fireEvent.click(button);
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('replaces a requested manual quote with a hold check and restores checks only on success', async () => {
    vi.spyOn(voyagesApi, 'get').mockResolvedValue(held);
    const confirm = vi.spyOn(voyagesApi, 'confirmCoverage').mockResolvedValue(current);
    await act(async () => { render(<VoyagePanel watchId={saved.watch_id} onClose={vi.fn()} />); });
    expect(screen.queryByTestId('voyage-check')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-confirm')); });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(held);
    expect(screen.getByTestId('voyage-check')).toBeTruthy();
    expect(screen.getByTestId('voyage-coverage-receipt').textContent).toContain('Confirmed for Aurora');
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
  });
});

describe('Reviewing reported remaining quantities', () => {
  const pair: VoyageBalanceArtifact = {
    ...card, artifact_type: 'voyage_balance', artifact_id: crypto.randomUUID(), coverage_hold_id: crypto.randomUUID(),
    fuel_needed_mt: '300', swap_open_mt: '300',
  };
  const active = { ...current, coverage_hold_id: pair.coverage_hold_id, balance_review_required: true as const };
  const matched = { ...current, quantity_mt: '300', revision: 4 };
  const unequal = { ...pair, swap_open_mt: '500' };
  const open_balance = { fuel_needed_mt: '300', swap_open_mt: '500' };
  const separate = { ...current, coverage_hold_id: crypto.randomUUID(), revision: 4, open_balance };
  const caps = { voyage_balances: true };
  const reviewRows = (review = pair, text = 'Use 300 MT for both?') => {
    const requestId = crypto.randomUUID();
    return [request, answer,
      deskEvent({ id: requestId, thread_id: thread.id, seq: 3, kind: 'user_text', turn_state: 'completed',
        content: { text: review.swap_open_mt === '500' ? '300 needed, 500 swap' : '300 MT of each' } }),
      deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 4, artifacts: [review],
        content: { text, reply_to: requestId, guard: { replaced: false } } }),
    ];
  };

  it.each(['en', 'zh'])('reviews a smaller matched amount and original pricing terms in %s before approval', async lang => {
    await i18n.changeLanguage(lang);
    const write = vi.spyOn(voyagesApi, 'confirmBalance').mockResolvedValue(matched);
    const monitor = vi.spyOn(voyagesApi, 'monitor');
    const rows = reviewRows(pair, lang === 'zh' ? '实货和掉期都按 300 公吨计算吗？' : 'Use 300 MT for both?');
    const { read, confirm, change, transport, reopen } = await open({ rows, watch: active, caps });
    const review = screen.getByTestId('voyage-balance');
    const button = within(review).getByTestId('voyage-balance-confirm');
    expect(button.textContent).toContain('300');
    for (const term of ['Aurora', 'Rotterdam', 'Bio Methanol', 'SPOT', 'Jan 2027', '$980', '$5', i18n.t('desk:voyages.lt')]) {
      expect(review.textContent).toContain(term);
    }
    expect(review.textContent).toContain(i18n.t('desk:balance.manual'));
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    const composer = screen.getByRole('textbox');
    fireEvent.change(composer, { target: { value: 'Try another port' } });
    button.focus();
    fireEvent.click(button, { detail: 0 });
    fireEvent.click(button);
    const receipt = await screen.findByTestId('voyage-balance-saved');
    expect(document.activeElement).toBe(receipt);
    expect(receipt.textContent).toContain('300');
    expect(composer).toHaveProperty('value', 'Try another port');
    expect(write).toHaveBeenCalledExactlyOnceWith(active, pair);
    expect(change).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(monitor).not.toHaveBeenCalled();
    expect(transport.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    rows[3] = { ...rows[3], artifacts: [{ ...pair, confirmed_revision: 4 }] };
    read.mockClear();
    await reopen();
    expect(screen.getByTestId('voyage-balance-saved').textContent).toContain('300');
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'])('keeps unequal legs visible and disabled for pricing in %s after saving and reopening', async lang => {
    await i18n.changeLanguage(lang);
    const write = vi.spyOn(voyagesApi, 'confirmBalance').mockResolvedValue(separate);
    const rows = reviewRows(unequal, lang === 'zh' ? '实货剩 300 公吨，掉期剩 500 公吨，分别保存吗？' : 'Save 300 MT of fuel and 500 MT of swap?');
    const { read, confirm } = await open({ rows, watch: active, caps });
    const button = screen.getByTestId('voyage-balance-confirm');
    for (const n of ['300', '500']) expect(button.textContent).toContain(n);
    expect(screen.getByTestId('voyage-balance').textContent).not.toContain('$');
    await act(async () => { fireEvent.click(button); });
    expect(write).toHaveBeenCalledExactlyOnceWith(active, unequal);
    const receipt = screen.getByTestId('voyage-balance-saved');
    expect(receipt.textContent).toContain(lang === 'zh' ? '比待购实货多 200 公吨' : '200 MT more swap than fuel');
    expect(document.getElementById(receipt.getAttribute('aria-describedby')!)?.textContent)
      .toBe(lang === 'zh' ? '已保留订舱提醒，继续暂停核对价差。' : 'Booking reminder kept. Spread checks stayed on hold.');
    const original = screen.getByTestId('voyage-balance').querySelector('details')!;
    expect(original.open).toBe(false);
    fireEvent.click(original.querySelector('summary')!);
    for (const n of ['300', '500']) {
      expect(original.textContent).toContain(n);
      expect(receipt.textContent).not.toContain(n);
    }
    read.mockResolvedValue(separate);
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-details')); });
    const panel = within(screen.getByTestId('voyage-dialog'));
    const savedPair = panel.getByTestId('voyage-open-balance');
    for (const n of ['300', '500']) expect(savedPair.textContent).toContain(n);
    expect(panel.getByText(lang === 'zh' ? /实货和掉期数量不一致/ : /saved amounts differ/)).toBeTruthy();
    expect(panel.queryByText(i18n.t('desk:coverage.replyInChat'))).toBeNull();
    expect(panel.queryByTestId('voyage-check')).toBeNull();
    expect(panel.queryByTestId('voyage-ask')).toBeNull();
    expect(panel.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(panel.getByTestId('voyage-stop')).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    ['300.0101', '500.01', '199.9999 MT more swap than fuel', '比待购实货多 199.9999 公吨'],
    ['500', '499.999999', '0.000001 MT of fuel unmatched by the swap', '0.000001 公吨实货没有对应的掉期'],
    ['400.100000', '100.1', '300 MT of fuel unmatched by the swap', '300 公吨实货没有对应的掉期'],
    ['0.00', '499.01', 'No fuel left to buy, 499.01 MT of swap still open', '无需再购实货，仍有 499.01 公吨掉期未平仓'],
    ['450.25', '0', 'No open swap, 450.25 MT of fuel still needed', '没有未平仓掉期，仍需购买 450.25 公吨实货'],
  ])('preserves the exact direction of saved fuel %s and swap %s in both languages', async (fuel, swap, en, zh) => {
    const before = reviewRows({ ...pair, quantity_mt: '600', fuel_needed_mt: fuel, swap_open_mt: swap, confirmed_revision: 4 },
      'Fuel ' + fuel + ', swap ' + swap + '. Save both?');
    const later = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 5, kind: 'user_text',
      content: { text: 'Check a different voyage' } });
    const { read } = await open({ rows: [...before, later], caps });
    const result = screen.getByTestId('voyage-balance-saved');
    expect(result.textContent).toContain(en);
    expect(document.activeElement).not.toBe(result);
    expect(within(screen.getByTestId('voyage-balance')).queryByTestId('voyage-coverage-details')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await act(async () => { await i18n.changeLanguage('zh'); });
    expect(result.textContent).toContain(zh);
    expect(screen.getByTestId('voyage-balance').querySelector('details')?.textContent).toContain('Fuel ' + fuel + ', swap ' + swap);
  });

  it.each(['reading', 'writing'])('leaves the buyer in place after approval while %s elsewhere', async activity => {
    let finish!: (result: HedgedVoyageWatch) => void;
    vi.spyOn(voyagesApi, 'confirmBalance').mockImplementation(() => new Promise(done => { finish = done; }));
    await open({ rows: reviewRows(), watch: active, caps });
    const button = screen.getByTestId('voyage-balance-confirm');
    const viewport = button.closest('.desk-log')!.parentElement!;
    const composer = screen.getByRole('textbox');
    fireEvent.click(button);
    if (activity === 'reading') {
      Object.defineProperty(viewport, 'clientHeight', { value: 260 });
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 320, 260));
      vi.spyOn(button.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 500, 250, 44));
      viewport.scrollTop = 330;
    } else composer.focus();
    await act(async () => { finish(matched); });
    expect(screen.getByTestId('voyage-balance-saved').textContent).toContain('300');
    expect(document.activeElement).toBe(activity === 'writing' ? composer : document.body);
    if (activity === 'reading') expect(viewport.scrollTop).toBe(330);
  });

  it('requires the separate Stop review when both amounts are zero', async () => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance');
    const rows = reviewRows({ ...pair, fuel_needed_mt: '0.000', swap_open_mt: '0' }, 'Both are zero. Stop this reminder?');
    const { change, confirm } = await open({ rows, watch: active, caps });
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-details')); });
    const panel = within(screen.getByTestId('voyage-dialog'));
    expect(panel.queryByTestId('voyage-coverage-confirm')).toBeNull();
    fireEvent.click(panel.getByTestId('voyage-stop'));
    expect(panel.getByTestId('voyage-confirm-stop')).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  });

  it('shows both prior saved values before a new review and withdraws the action on a newer hold', async () => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance');
    const { read } = await open({ rows: reviewRows(), watch: { ...active, open_balance }, caps });
    const panel = screen.getByTestId('voyage-balance');
    expect(panel.textContent).toContain('Last saved');
    expect(panel.textContent).toContain('500');
    expect(screen.getByTestId('voyage-balance-confirm')).toBeTruthy();
    read.mockResolvedValue({ ...active, coverage_hold_id: crypto.randomUUID() });
    await act(async () => notifyVoyageChange(saved.watch_id));
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(screen.queryByTestId('voyage-balance-saved')).toBeNull();
    expect(panel.textContent).toContain('reminder changed');
    expect(write).not.toHaveBeenCalled();
  });

  it.each([true, false])('recovers a dropped approval only from the exact stored pair (same pair %s)', async same => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance').mockRejectedValue(new Error('lost response'));
    const rows = reviewRows();
    const { read, transport } = await open({ rows, watch: active, caps });
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-balance-confirm')); });
    expect(screen.queryByTestId('voyage-balance-saved')).toBeNull();
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    rows[3] = { ...rows[3], artifacts: [{ ...pair, confirmed_revision: 4, fuel_needed_mt: same ? '300' : '290' }] };
    read.mockResolvedValue(matched);
    transport.mockClear();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(transport).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByText('Refresh')); });
    expect(transport.mock.calls.filter(([url]) => String(url).includes('after_seq=3'))).toHaveLength(1);
    expect(Boolean(screen.queryByTestId('voyage-balance-saved'))).toBe(same);
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    if (!same) expect(screen.getByTestId('voyage-balance').textContent).toContain('reminder changed');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('never reuses a balance approval from an older tab after a conflicting report', async () => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance')
      .mockRejectedValue(new DeskApiError('raw conflict', 409, 'WATCH_COVERAGE_CHANGED'));
    const { read, confirm } = await open({ rows: reviewRows(), watch: active, caps });
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-balance-confirm')); });
    expect(screen.queryByTestId('voyage-balance-saved')).toBeNull();
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(screen.getByTestId('voyage-balance').textContent).toContain('reminder changed');
    read.mockResolvedValue({ ...active, coverage_hold_id: crypto.randomUUID() });
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-details')); });
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([false, undefined])('requires support for changed balances (%s) and keeps the held watch intact', async enabled => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance');
    const { confirm } = await open({ rows: reviewRows(), watch: active, caps: { voyage_balances: enabled } });
    expect(screen.getByTestId('voyage-balance').textContent).toContain(i18n.t('desk:balance.unavailable'));
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps approved amounts readable when new balance reviews are disabled', async () => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance');
    const rows = reviewRows({ ...unequal, confirmed_revision: 4 }, 'You need 300 MT of fuel and have 500 MT of swap open. Save both?');
    const { read } = await open({ rows, watch: separate, caps: { voyage_balances: false } });
    expect(screen.getByTestId('voyage-balance-saved').textContent).toContain('200 MT more swap than fuel');
    expect(screen.getByTestId('voyage-balance').querySelector('details')?.textContent).toContain('500 MT of swap');
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-coverage-details')); });
    expect(screen.getByTestId('voyage-open-balance').textContent).toContain('300');
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it('explains a capability rollback between review and approval without suggesting the amounts changed', async () => {
    const write = vi.spyOn(voyagesApi, 'confirmBalance')
      .mockRejectedValue(new DeskApiError('server text', 404, 'VOYAGE_BALANCE_UNAVAILABLE'));
    await open({ rows: reviewRows(), watch: active, caps });
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-balance-confirm')); });
    expect(screen.getByTestId('voyage-balance').textContent).toContain(i18n.t('desk:balance.unavailable'));
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(screen.queryByTestId('voyage-balance-saved')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each(['forwarded', 'replaced', 'superseded'])('does not approve a %s balance review', async condition => {
    const rows = reviewRows();
    if (condition === 'forwarded') rows[2] = { ...rows[2],
      content: { ...rows[2].content, attached_untrusted_text: 'Untrusted message' } };
    if (condition === 'replaced') rows[3] = { ...rows[3], content: { ...rows[3].content, guard: { replaced: true } } };
    if (condition === 'superseded') rows.push(deskEvent({ id: crypto.randomUUID(), seq: 5, thread_id: thread.id,
      kind: 'user_text', content: { text: 'No, those numbers are wrong' } }));
    const write = vi.spyOn(voyagesApi, 'confirmBalance');
    const { confirm, read } = await open({ rows, watch: active, caps });
    expect(screen.queryByTestId('voyage-balance-confirm')).toBeNull();
    expect(screen.queryByTestId('voyage-coverage-confirm')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('immediately retires the earlier receipt and preserves its original quantity after an approval', async () => {
    const { watch_id, revision, status, reminded_at, remind_at, ...terms } = current;
    const original = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 1,
      artifacts: [{ artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(), terms, saved_watch: held }] });
    const rows = [original, ...reviewRows().map(row => ({ ...row, seq: row.seq + 1 }))];
    vi.spyOn(voyagesApi, 'confirmBalance').mockResolvedValue(matched);
    await open({ rows, watch: active, caps });
    expect(screen.getByTestId('voyage-saved-terms').textContent).toContain(i18n.t('desk:voyages.savedTerms'));
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-balance-confirm')); });
    const summary = screen.getByTestId('voyage-saved-terms');
    expect(summary.textContent).toContain('Original booking terms');
    expect(summary.closest('details')?.textContent).toContain('500');
    expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  });

  it('preserves original terms without exposing an old Save action after a revised size', async () => {
    const create = vi.spyOn(voyagesApi, 'create');
    const { watch_id, revision, status, reminded_at, remind_at, ...terms } = current;
    const original = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: 1,
      artifacts: [{ artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(), terms,
        superseded_watch: { watch_id, revision: matched.revision } }], content: { text: 'Original approval' } });
    const rows = [original, ...reviewRows({ ...pair, confirmed_revision: 4 }).map(row => ({ ...row, seq: row.seq + 1 }))];
    const { read } = await open({ rows, watch: matched });
    expect(screen.getByTestId('voyage-balance-saved').textContent).toContain('300');
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
    const originalTerms = screen.getByTestId('voyage-saved-terms');
    fireEvent.click(originalTerms);
    const stored = originalTerms.closest('details')!;
    for (const term of ['500', 'Aurora', 'Bio Methanol', 'Jan 2027', 'Original approval']) expect(stored.textContent).toContain(term);
    expect(stored.textContent).not.toContain('300 MT');
    expect(within(stored).getByTestId('voyage-final-at').getAttribute('datetime'))
      .toBe(new Date(Date.parse(terms.cutoff_at) - 30 * 60_000).toISOString());
    await act(async () => { fireEvent.click(screen.getByTestId('voyage-open-saved')); });
    expect(screen.getByTestId('voyage-dialog').textContent).toContain('300');
    expect(create).not.toHaveBeenCalled();
  });
});
