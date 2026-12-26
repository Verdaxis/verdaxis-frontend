import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError } from '../../../api/deskApi';
import type { DeskCapabilities, DeskEvent, VoyageCoverageArtifact } from '../../../api/deskTypes';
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
    expect(action.textContent).toContain(language === 'en' ? 'Both still 500 MT' : '两边仍各有 500 公吨');
    expect(action.classList.contains('voyage-coverage-link')).toBe(true);
    expect(screen.getByTestId('voyage-coverage-details').textContent).toContain('Aurora');
    expect(document.getElementById(action.getAttribute('aria-describedby')!)?.textContent).toContain(label);
    expect(read).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Check Singapore next' } });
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
    owner.active = false;
    fireEvent.click(screen.getByTestId('voyage-coverage-confirm'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it('retires the confirmation at the actual cutoff, including a backgrounded tab', async () => {
    vi.useFakeTimers();
    const { confirm } = await open();
    const button = screen.getByTestId('voyage-coverage-confirm');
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
