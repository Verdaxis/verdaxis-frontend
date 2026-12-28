import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import type { DeskEvent, VoyageDraftArtifact, VoyageQuoteArtifact } from '../../../api/deskTypes';
import { voyagesApi } from '../../../api/voyages';
import { DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { DeskFeed } from '../../DeskFeed';
import { VoyageReply } from '../VoyageReply';
import { BookingDeadline } from '../VoyageFields';

const draft = {
  artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(),
  terms: {
    vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', quantity_mt: '500', delivery_window: '11–12 Jan',
    entry_usd_per_mt: '2000', hedge_period: 'Jan 2042', matched_long: true, target_usd_per_mt: '35',
    comparator: 'lt', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00.000Z',
  },
} satisfies VoyageDraftArtifact;
const watch = {
  ...draft.terms, watch_id: crypto.randomUUID(), revision: 1, status: 'active' as const,
  remind_at: '2042-01-08T13:30:00.000Z', reminded_at: null,
};
const quote: VoyageQuoteArtifact = {
  artifact_type: 'voyage_quote', artifact_id: crypto.randomUUID(), watch,
  quote: {
    physical_ask_usd_per_mt: '2060', delivery_usd_per_mt: '20', other_costs_usd_per_mt: '0',
    exit_bid_usd_per_mt: '2052', expected_revision: 1,
  },
  result: {
    watch_id: watch.watch_id, revision: 1, delivered_usd_per_mt: '2080', spread_usd_per_mt: '28',
    effective_usd_per_mt: '2028', effective_total_usd: '1014000', target_met: true,
    comparator: 'lt', required_bid_usd_per_mt: '2045',
  },
};
const actions = { openVoyage: vi.fn() } as unknown as DeskActions;
const show = (artifact: VoyageDraftArtifact = draft) => (
  <DeskActionsProvider value={actions}><VoyageReply artifact={artifact} /></DeskActionsProvider>
);

afterEach(() => vi.restoreAllMocks());

it('shows the exact booking cutoff once in UTC and names a local port zone', () => {
  const deadline = (timezone: string, cutoff_at: string) =>
    <dl><BookingDeadline terms={{ ...draft.terms, timezone, cutoff_at }} /></dl>;
  const { container, rerender } = render(deadline('UTC', '2042-01-08T14:00:23Z'));
  expect(container.textContent).toContain('14:00:23');
  expect(container.textContent?.match(/UTC/g)).toHaveLength(1);
  expect(container.querySelector('time')?.getAttribute('dateTime')).toBe('2042-01-08T14:00:23Z');
  rerender(deadline('Europe/Amsterdam', draft.terms.cutoff_at));
  expect(container.textContent).toContain('15:00');
  expect(container.textContent).not.toContain('15:00:00');
  expect(container.querySelector('small')?.textContent).toBe('Europe/Amsterdam');
});

it('checks all draft, quote, revision and result fields before rendering the reply', () => {
  expect(isValidDeskArtifact(draft)).toBe(true);
  expect(isValidDeskArtifact(quote)).toBe(true);
  for (const bad of [
    { ...draft, artifact_id: 'invalid' },
    { ...draft, terms: { ...watch } },
    { ...draft, terms: { ...draft.terms, timezone: 'Unknown/Clock' } },
    { ...draft, terms: { ...draft.terms, matched_long: false } },
    { ...draft, terms: { ...draft.terms, target_usd_per_mt: '100000.000001' } },
    { ...quote, watch: { ...watch, status: 'paused' } },
    { ...quote, quote: { ...quote.quote, expected_revision: 2 } },
    { ...quote, quote: { ...quote.quote, delivery_usd_per_mt: '' } },
    { ...quote, quote: { ...quote.quote, entry_usd_per_mt: '2000' } },
    { ...quote, result: { ...quote.result, target_met: false } },
    { ...quote, result: { ...quote.result, watch_id: crypto.randomUUID() } },
    { ...quote, result: { ...quote.result, effective_total_usd: '1014000.000001' } },
  ]) expect(isValidDeskArtifact(bad)).toBe(false);
});

it('requires the selected lead time to match the saved watch and the prior result to match its comparator', () => {
  const terms = { ...draft.terms, heads_up_hours: 24 };
  expect(isValidDeskArtifact({ ...draft, terms, saved_watch: { ...watch, heads_up_hours: 24 } })).toBe(true);
  expect(isValidDeskArtifact({ ...draft, terms, saved_watch: watch })).toBe(false);
  for (const heads_up_hours of [0, 169, 1.5, '24']) {
    expect(isValidDeskArtifact({ ...draft, terms: { ...terms, heads_up_hours } })).toBe(false);
  }
  const previous_check = { checked_at: '2042-01-04T12:00:00Z',
    spread_usd_per_mt: '35', required_bid_usd_per_mt: '2044.25', target_met: false };
  expect(isValidDeskArtifact({ ...quote, previous_check })).toBe(true);
  for (const change of [{ checked_at: 'bad' }, { spread_usd_per_mt: 'no' }, { target_met: true }]) {
    expect(isValidDeskArtifact({ ...quote, previous_check: { ...previous_check, ...change } })).toBe(false);
  }
});

describe.each(['en', 'zh'])('voyage chat in %s', lang => {
  beforeAll(async () => {
    await i18n.changeLanguage(lang);
    await loadNamespace('desk');
  });

  it('submits once on explicit action, replays the same command and shows the current status', async () => {
    const create = vi.spyOn(voyagesApi, 'create').mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(watch);
    const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, revision: 2, status: 'stopped' });
    const { unmount } = render(show());
    const text = screen.getByTestId('voyage-draft').textContent!;
    for (const detail of ['Aurora', 'Rotterdam', 'Biomethanol', '500', 'Jan 2042', '$2,000', '$35', '15:00', 'GMT+1']) {
      expect(text).toContain(detail);
    }
    expect(text).not.toContain(watch.timezone);
    expect(screen.getByTestId('voyage-draft').querySelector('time')?.title).toBe(watch.timezone);
    expect(text).toContain(i18n.t('desk:voyages.matchRequired', { quantity: '500' }));
    expect(create).not.toHaveBeenCalled();
    const button = screen.getByTestId('voyage-save-draft');
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByRole('alert');
    expect(create).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voyages.viewSaved') }));
    expect(actions.openVoyage).toHaveBeenLastCalledWith();
    unmount();
    render(show());
    fireEvent.click(screen.getByTestId('voyage-save-draft'));
    fireEvent.click(await screen.findByTestId('voyage-open-saved'));
    expect(actions.openVoyage).toHaveBeenLastCalledWith(watch.watch_id);
    expect(screen.getByText(i18n.t('desk:voyages.stopped'))).toBeTruthy();
    expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
    const saved = screen.getByTestId('voyage-draft').textContent!;
    expect(saved).not.toContain(i18n.t('desk:voyages.matchRequired', { quantity: '500' }));
    expect(saved).toContain('$2,000');
    expect(get).toHaveBeenCalledWith(watch.watch_id, expect.any(AbortSignal));
    expect(create.mock.calls).toEqual([[draft.terms, draft.artifact_id], [draft.terms, draft.artifact_id]]);
  });

  it('does not offer a save from a disabled or expired draft', () => {
    const { rerender } = render(<VoyageReply artifact={draft} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(show({ ...draft, terms: { ...draft.terms, cutoff_at: '2015-01-01T00:00:00Z' } }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows both port-local reminders through a DST transition and after saving', async () => {
    const terms = { ...draft.terms, cutoff_at: '2042-03-30T14:00:00.000Z', heads_up_hours: 24 };
    const stored = { ...watch, ...terms, remind_at: '2042-03-30T13:30:00.000Z' };
    const create = vi.spyOn(voyagesApi, 'create').mockResolvedValue(stored);
    vi.spyOn(voyagesApi, 'get').mockResolvedValue(stored);
    render(show({ ...draft, terms }));
    const verify = () => {
      const early = screen.getByTestId('voyage-early-at');
      const last = screen.getByTestId('voyage-final-at');
      expect(early.getAttribute('datetime')).toBe('2042-03-29T14:00:00.000Z');
      expect(last.getAttribute('datetime')).toBe(stored.remind_at);
      expect(early.textContent).toContain('15:00');
      expect(early.textContent).toContain('GMT+1');
      expect(last.textContent).toContain('15:30');
      expect(last.textContent).not.toContain('GMT');
      expect(last.getAttribute('aria-label')).toContain('GMT+2');
    };
    verify();
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('voyage-save-draft'));
    await screen.findByTestId('voyage-open-saved');
    expect(create).toHaveBeenCalledWith(terms, draft.artifact_id);
    verify();
  });

  it('gives both reminders one date only when they share the same local day and offset', () => {
    const terms = { ...draft.terms, timezone: 'UTC', heads_up_hours: 2 };
    const { rerender } = render(show({ ...draft, terms }));
    const deadline = screen.getByTestId('voyage-draft').querySelector('time')!;
    expect(deadline.textContent?.match(/UTC/g)).toHaveLength(1);
    expect(deadline.textContent).not.toContain('GMT');
    const early = screen.getByTestId('voyage-early-at');
    const last = () => screen.getByTestId('voyage-final-at');
    expect(early.textContent).toContain(lang === 'en' ? 'Jan 8' : '1月8日');
    expect(early.textContent).toContain('12:00');
    expect(last().textContent).toBe('13:30');
    expect(last().getAttribute('aria-label')).toContain('2042');
    expect(last().getAttribute('aria-label')).toContain('UTC');
    rerender(show({ ...draft, terms: { ...terms, heads_up_hours: 24 } }));
    expect(last().textContent).toContain(lang === 'en' ? 'Jan 8' : '1月8日');
  });

  it.each(['lt', 'lte'] as const)('keeps an exact %s receipt after keyboard approval and history reload', async comparator => {
    const terms = { ...draft.terms, heads_up_hours: 24, comparator, target_usd_per_mt: '-3.123456' };
    const stored = { ...watch, ...terms };
    const create = vi.spyOn(voyagesApi, 'create').mockResolvedValue(stored);
    const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(stored);
    const pending = render(show({ ...draft, terms }));
    const button = screen.getByTestId('voyage-save-draft');
    const reminders = screen.getByTestId('voyage-reminder-times');
    expect(reminders.textContent).toContain('15:00');
    expect(reminders.textContent).toContain('14:30');
    expect(reminders.textContent).not.toMatch(/2042|GMT/);
    expect(screen.queryByTestId('voyage-saved-terms')).toBeNull();
    expect(screen.getByTestId('voyage-draft').textContent).toContain(i18n.t('desk:voyages.' + comparator));
    expect(create).not.toHaveBeenCalled();
    button.focus();
    fireEvent.click(button, { detail: 0 });
    const summary = await screen.findByTestId('voyage-saved-terms');
    expect(document.activeElement).toBe(summary);
    expect(summary.closest('details')).toHaveProperty('open', false);
    expect(screen.getByRole('status').textContent).toBe(i18n.t('desk:voyages.savedDraft'));
    expect(screen.getByTestId('voyage-open-saved').closest('details')).toBeNull();
    pending.unmount();
    render(show({ ...draft, terms, saved_watch: stored }));
    const receipt = screen.getByTestId('voyage-draft');
    const expanded = screen.getByTestId('voyage-saved-terms');
    const details = expanded.closest('details')!;
    expect(details.open).toBe(false);
    const visible = receipt.cloneNode(true) as HTMLElement;
    visible.querySelector('details')!.remove();
    for (const value of ['Aurora', 'Rotterdam', '15:00', '2042', 'GMT+1']) expect(visible.textContent).toContain(value);
    for (const value of ['500', 'Biomethanol', '$2,000', '14:30', '-$3.123456']) expect(visible.textContent).not.toContain(value);
    fireEvent.click(expanded);
    expect(details.open).toBe(true);
    for (const value of ['500', 'Biomethanol', '11–12 Jan', '$2,000', 'Jan 2042', '-$3.123456', watch.timezone,
      i18n.t('desk:voyages.' + comparator)]) expect(details.textContent).toContain(value);
    expect(screen.getByTestId('voyage-early-at').getAttribute('datetime')).toBe('2042-01-07T14:00:00.000Z');
    expect(screen.getByTestId('voyage-final-at').getAttribute('datetime')).toBe(watch.remind_at);
    expect(screen.getByTestId('voyage-final-at').getAttribute('aria-label')).toContain('GMT+1');
    fireEvent.click(expanded);
    expect(details.open).toBe(false);
    expect(create).toHaveBeenCalledExactlyOnceWith(terms, draft.artifact_id);
    expect(get).toHaveBeenCalledOnce();
  });

  it('keeps a single closing reminder accessible when a skipped reminder changes the receipt', () => {
    render(show({ ...draft, saved_watch: { ...watch, reminder_suppressed: true } }));
    expect(screen.getByRole('status').textContent).toBe(i18n.t('desk:voyages.suppressed'));
    fireEvent.click(screen.getByTestId('voyage-saved-terms'));
    expect(screen.queryByTestId('voyage-early-at')).toBeNull();
    expect(screen.getByTestId('voyage-final-at').getAttribute('datetime')).toBe(watch.remind_at);
  });

  it('keeps seconds in precise stored deadlines and both reminders', () => {
    const terms = { ...draft.terms, cutoff_at: '2042-01-08T14:00:23Z', heads_up_hours: 24 };
    const stored = { ...watch, ...terms, remind_at: '2042-01-08T13:30:23Z' };
    render(show({ ...draft, terms, saved_watch: stored }));
    const deadline = screen.getByTestId('voyage-draft').querySelector('time')!;
    expect(deadline.textContent).toContain('15:00:23');
    fireEvent.click(screen.getByTestId('voyage-saved-terms'));
    expect(screen.getByTestId('voyage-early-at').textContent).toContain('15:00:23');
    expect(screen.getByTestId('voyage-final-at').textContent).toContain('14:30:23');
  });

  it('retires the early check-in 45 minutes before cutoff and keeps the final reminder', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(draft.terms.cutoff_at) - 46 * 60_000);
      const terms = { ...draft.terms, heads_up_hours: 1 };
      render(show({ ...draft, terms }));
      const label = () => screen.getByTestId('voyage-reminder-times').textContent;
      expect(label()).toContain(lang === 'zh' ? '现在' : 'due now');
      act(() => vi.advanceTimersByTime(60_000));
      expect(label()).toContain(lang === 'zh' ? '只来得及' : 'only time');
      expect(screen.getByTestId('voyage-final-at').textContent).toContain('14:30');
      act(() => vi.advanceTimersByTime(15 * 60_000));
      expect(label()).toBe(i18n.t('desk:voyageFollowup.dueNow'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('compares exact spreads, keeps prior evidence separate and leaves a first check alone', () => {
    const previous_check = {
      checked_at: '2042-01-04T12:00:00Z', spread_usd_per_mt: '35.000001',
      required_bid_usd_per_mt: '2044.25', target_met: false,
    };
    const { rerender } = render(<VoyageReply artifact={quote} />);
    expect(screen.queryByTestId('voyage-spread-change')).toBeNull();
    rerender(<VoyageReply artifact={{ ...quote, previous_check }} />);
    const text = screen.getByTestId('voyage-spread-change').textContent;
    for (const value of ['$28', '$35.000001', '$7.000001', '$7/', '$35/', '$2,028']) expect(text).toContain(value);
    expect(text).toContain(lang === 'zh' ? '低' : 'down');
    const detail = screen.getByTestId('voyage-quote').querySelector('details')!.textContent;
    expect(detail).toContain('13:00');
    expect(detail).toContain('$2,044.25');
    expect(detail).toContain('$2,045');
    rerender(<VoyageReply artifact={{ ...quote, previous_check: { ...previous_check, target_met: true, spread_usd_per_mt: '28.0' } }} />);
    expect(screen.getByTestId('voyage-spread-change').textContent).toContain(lang === 'zh' ? '相同' : 'same');
  });

  it('keeps signed direction across zero and a miss on an exact strict target', () => {
    const previous_check = {
      checked_at: '2042-01-04T12:00:00Z', spread_usd_per_mt: '-0.000001',
      required_bid_usd_per_mt: '2044.25', target_met: true,
    };
    const equal = { ...quote, previous_check,
      quote: { ...quote.quote, exit_bid_usd_per_mt: '2045' },
      result: { ...quote.result, spread_usd_per_mt: '35', effective_usd_per_mt: '2035',
        effective_total_usd: '1017500', target_met: false },
    };
    render(<VoyageReply artifact={equal} />);
    const text = screen.getByTestId('voyage-spread-change').textContent;
    expect(text).toContain('-$0.000001');
    expect(text).toContain('$35.000001');
    expect(text).toContain(lang === 'zh' ? '高' : 'up');
    expect(text).toContain(i18n.t('desk:voyages.strictEquality', {
      target: i18n.t('desk:voyages.perTonne', { amount: '$35' }),
    }));
    expect(screen.getByTestId('voyage-quote').querySelector('p + p')?.textContent).toContain('$2,045');
  });

  it('compares signed negative spreads against an inclusive target without treating a larger magnitude as a rise', () => {
    const negative: VoyageQuoteArtifact = {
      ...quote,
      watch: { ...watch, target_usd_per_mt: '-5', comparator: 'lte' },
      previous_check: { checked_at: '2042-01-04T12:00:00Z', spread_usd_per_mt: '-2',
        required_bid_usd_per_mt: '2084', target_met: false },
      quote: { ...quote.quote, exit_bid_usd_per_mt: '2085' },
      result: { ...quote.result, spread_usd_per_mt: '-5', effective_usd_per_mt: '1995',
        required_bid_usd_per_mt: '2085', effective_total_usd: '997500', comparator: 'lte', target_met: true },
    };
    expect(isValidDeskArtifact(negative)).toBe(true);
    render(<VoyageReply artifact={negative} />);
    const comparison = screen.getByTestId('voyage-spread-change').textContent;
    expect(comparison).toContain(lang === 'zh' ? '低' : 'down');
    expect(comparison).toContain('$3/');
    expect(comparison).toContain(i18n.t('desk:voyageFollowup.exact', {
      target: i18n.t('desk:voyages.perTonne', { amount: '-$5' }),
    }));
  });

  it('lets Vela lead a checked quote and keeps the previous calculation one tap away', () => {
    const text = lang === 'en' ? 'The better bid covers the increase.' : '掉期买价上涨，足以抵消涨幅。';
    const previous_check = { checked_at: '2042-01-04T12:00:00Z', spread_usd_per_mt: '42',
      required_bid_usd_per_mt: '2045', target_met: false };
    const reply = deskEvent({ content: { text, guard: { replaced: false, unverified: [] } }, artifacts: [{ ...quote, previous_check }] });
    render(<DeskFeed events={[reply]} sending={false} />);
    expect(screen.getByText(text).closest('details')).toBeNull();
    const section = screen.getByTestId('voyage-quote');
    const details = section.querySelector('details')!;
    const summary = details.querySelector('summary')!;
    expect(details.open).toBe(false);
    const spread = i18n.t('desk:voyages.perTonne', { amount: '$28' });
    for (const value of [watch.vessel, watch.port, i18n.t('desk:voyages.volume', { amount: watch.quantity_mt }),
      i18n.t('desk:voyages.quoteMet', { spread })]) {
      expect(summary.textContent).toContain(value);
    }
    expect(section.querySelector(':scope > p')).toBeNull();
    expect(screen.getByTestId('voyage-spread-change').closest('details')).toBe(details);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    for (const value of ['$42/', '$14/', '$2,028/', '$2,045/', '$1,014,000']) expect(details.textContent).toContain(value);
  });

  it('keeps the bid threshold visible for a miss at a strict boundary', () => {
    const equal = { ...quote,
      quote: { ...quote.quote, exit_bid_usd_per_mt: '2045' },
      result: { ...quote.result, spread_usd_per_mt: '35', effective_usd_per_mt: '2035',
        effective_total_usd: '1017500', target_met: false },
    };
    expect(isValidDeskArtifact(equal)).toBe(true);
    render(<VoyageReply artifact={equal} />);
    const answer = screen.getByTestId('voyage-quote');
    expect(answer.dataset.met).toBe('false');
    expect(answer.querySelector('p + p')?.textContent).toContain('$2,045');
    const strict = i18n.t('desk:voyages.strictEquality', {
      target: i18n.t('desk:voyages.perTonne', { amount: '$35' }),
    });
    expect(answer.querySelector('p')?.textContent).toContain(strict);
  });

  it.each([
    ['lt', '35', '2045', '$2,045', 'quoteAtLimit'],
    ['lt', '34.999999', '2045.000001', '$2,045.000001', 'quoteMissed'],
    ['lte', '-5', '2085', '$2,085', 'quoteMissed'],
  ] as const)('keeps the exact %s %s miss visible with or without a previous check', (comparator, target, bid, amount, verdict) => {
    const prior = { checked_at: '2042-01-04T12:00:00Z', spread_usd_per_mt: '-6',
      required_bid_usd_per_mt: '2050', target_met: true };
    const rate = (amount: string) => i18n.t('desk:voyages.perTonne', { amount });
    const text = lang === 'en' ? 'That bid falls short.' : '这个买价还差一点。';
    for (const previous_check of [undefined, prior]) {
      const card: VoyageQuoteArtifact = {
        ...quote, previous_check, watch: { ...watch, comparator, target_usd_per_mt: target },
        quote: { ...quote.quote, exit_bid_usd_per_mt: '2045' },
        result: { ...quote.result, comparator, required_bid_usd_per_mt: bid, spread_usd_per_mt: '35',
          effective_usd_per_mt: '2035', effective_total_usd: '1017500', target_met: false },
      };
      expect(isValidDeskArtifact(card)).toBe(true);
      const reply = deskEvent({ mode: previous_check ? 'type' : 'dictate', artifacts: [card],
        content: { text, guard: { replaced: false, unverified: [] } } });
      const { unmount } = render(<DeskFeed events={[reply]} sending={false} />);
      expect(screen.getByText(text).closest('details')).toBeNull();
      const receipt = screen.getByTestId('voyage-quote');
      const details = receipt.querySelector('details')!;
      const summary = details.querySelector('summary')!;
      expect(details.open).toBe(false);
      expect(summary.textContent).toContain(watch.vessel);
      expect(summary.textContent).toContain(i18n.t('desk:voyages.' + verdict, { spread: rate('$35') }));
      expect(receipt.querySelector(':scope > p')?.textContent).toBe(i18n.t(
        comparator === 'lt' ? 'desk:voyageFollowup.strict' : 'desk:voyageFollowup.inclusive', { bid: rate(amount) }));
      fireEvent.click(summary);
      expect(details.open).toBe(true);
      expect(details.textContent).toContain(i18n.t(
        comparator === 'lt' ? 'desk:voyages.bidAbove' : 'desk:voyages.bidAtLeast', { bid: rate(amount) }));
      if (verdict === 'quoteAtLimit') expect(details.textContent).toContain(i18n.t('desk:voyages.strictEquality', { target: rate('$35') }));
      expect(details.textContent).toContain('$1,017,500');
      expect(screen.queryByTestId('voyage-spread-change')?.closest('details')).toBe(previous_check ? details : undefined);
      unmount();
    }
  });

  it('shows the buyer’s historical spread with its boundary and evidence', () => {
    render(<VoyageReply artifact={quote} />);
    const answer = screen.getByTestId('voyage-quote');
    expect(answer.dataset.met).toBe('true');
    expect(answer.querySelector('details')?.textContent).toContain('$2,045');
    expect(answer.querySelector('p')?.textContent).toContain('$35');
    for (const value of ['$28', '$2,028', '$2,045', '$1,014,000', '$2,052', '$2,060']) {
      expect(answer.textContent).toContain(value);
    }
    expect(screen.queryByRole('button')).toBeNull();
  });
});

it('keeps the full quote visible without a standalone, completed and checked chat answer', () => {
  const content = { text: 'Aurora', guard: { replaced: false, unverified: [] } };
  const unverified = { replaced: false, unverified: ['amount'] };
  const cases: Partial<DeskEvent>[] = [
    { content: { text: 'Aurora' } }, { content: { ...content, text: '  ' } },
    { content: { ...content, guard: { replaced: false } } },
    { content: { ...content, guard: { replaced: true, unverified: [] } } }, { content: { ...content, guard: unverified } },
    { turn_state: 'interrupted' }, { content: { ...content, stopped: 'limit' } },
    { kind: 'proactive_card', mode: 'proactive' }, { artifacts: [quote, draft] },
  ];
  const { rerender } = render(<></>);
  for (const patch of cases) {
    const event = deskEvent({ artifacts: [quote], content, ...patch });
    rerender(<DeskFeed events={[event]} sending={false} />);
    expect(screen.getByTestId('voyage-quote').querySelector(':scope > p')?.textContent).toContain('$2,028');
  }
});

it('does not read a saved result into a different draft after navigation', async () => {
  let resolve!: (value: typeof watch) => void;
  vi.spyOn(voyagesApi, 'create').mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const get = vi.spyOn(voyagesApi, 'get');
  const { rerender } = render(show());
  fireEvent.click(screen.getByTestId('voyage-save-draft'));
  rerender(show({ ...draft, artifact_id: crypto.randomUUID() }));
  await act(async () => resolve(watch));
  expect(get).not.toHaveBeenCalled();
  expect(screen.queryByTestId('voyage-open-saved')).toBeNull();
});

it('accepts only a matching stored watch and adopts a newer status on the same draft', () => {
  const saved = { ...draft, saved_watch: { ...watch, cutoff_at: '2042-01-08T14:00:00Z' } };
  expect(isValidDeskArtifact(saved)).toBe(true);
  for (const bad of [{ quantity_mt: '499' }, { port: 'Antwerp' }, { comparator: 'lte' }, { status: 'unknown' }]) {
    expect(isValidDeskArtifact({ ...draft, saved_watch: { ...watch, ...bad } })).toBe(false);
  }
  const create = vi.spyOn(voyagesApi, 'create');
  const { rerender } = render(show());
  rerender(show(saved));
  expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  expect(screen.getByTestId('voyage-open-saved')).toBeTruthy();
  rerender(show({ ...saved, saved_watch: { ...watch, status: 'paused', revision: 2 } }));
  expect(screen.getByRole('status').textContent).toBe(i18n.t('desk:voyages.paused'));
  rerender(show({ ...saved, saved_watch: { ...watch, status: 'expired', revision: 3 } }));
  expect(screen.getByRole('status').textContent).toBe(i18n.t('desk:voyages.expired'));
  expect(create).not.toHaveBeenCalled();
});
