import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import type { VoyageAttentionArtifact, VoyageDeadline } from '../../../api/deskTypes';
import { deskActions } from '../../../__tests__/fixtures';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { bookingLabel } from '../bookingTime';
import { ArtifactRenderer } from '../../artifacts/ArtifactRenderer';

const at = '2042-01-08T23:50:00Z';
const first: VoyageDeadline = {
  vessel: 'Aurora', port: 'London', timezone: 'Europe/London', cutoff_at: '2042-01-09T00:10:00Z',
  priority: 'urgent', reminder: 'suppressed',
};
const paused: VoyageDeadline = {
  vessel: 'Argo', port: 'Singapore', timezone: 'Asia/Singapore', cutoff_at: '2042-01-09T02:00:00Z',
  priority: 'paused', reminder: 'paused',
};
const passed: VoyageDeadline = {
  ...first, vessel: 'Pearl', cutoff_at: '2042-01-08T23:49:00Z', priority: 'passed', reminder: 'sent',
};
const card = (items: VoyageDeadline[], total = items.length): VoyageAttentionArtifact => ({
  artifact_type: 'voyage_attention', artifact_id: crypto.randomUUID(),
  summary: { as_of: at, total, items },
});

it('rejects malformed snapshots and extra terms before they reach the conversation', () => {
  const valid = card([first, paused, passed]);
  expect(isValidDeskArtifact(valid)).toBe(true);
  for (const invalid of [
    { ...valid, artifact_id: 'unknown' }, card([first], 0), card([first], 2), card([first], 0.5),
    { ...valid, summary: { ...valid.summary, as_of: 'tomorrow' } },
    card([{ ...first, cutoff_at: '2042-02-31T12:00:00Z' }]),
    card([{ ...first, reminder: 'closed' }]), card([{ ...first, port: '' }]),
    { ...valid, summary: { ...valid.summary, items: [{ ...first, hedge_period: 'Jan' }, paused, passed] } },
  ]) expect(isValidDeskArtifact(invalid)).toBe(false);
});

afterEach(() => { vi.useRealTimers(); });

describe.each(['en', 'zh'])('Daily deadlines in %s', language => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });

  it('keeps the summary in server order and offers one editable question until cutoff', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const suggest = vi.fn();
    const actions = deskActions({ openVoyage: vi.fn() });
    render(
      <DeskActionsProvider value={actions}>
        <PriceQuestionContext.Provider value={suggest}>
          <ArtifactRenderer artifact={card([first, paused, passed])} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>,
    );
    const entries = screen.getAllByRole('listitem');
    expect(entries.map(row => row.querySelector('strong')?.textContent)).toEqual(['Aurora', 'Argo', 'Pearl']);
    expect(entries[0].textContent).toContain(i18n.t('desk:voyages.suppressed'));
    expect(entries[1].textContent).toContain(bookingLabel(paused.cutoff_at, paused.timezone, language));
    expect(entries[2].textContent).toContain(i18n.t('desk:voyageAttention.passed'));
    fireEvent.click(screen.getByRole('button'));
    expect(suggest).toHaveBeenCalledWith(i18n.t('desk:voyages.askQuotes', { vessel: 'Aurora', port: 'London' }) + ' ');
    expect(actions.sendText).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(20 * 60_000));
    expect(entries[0].textContent).toContain(i18n.t('desk:voyageAttention.passed'));
    expect(entries[0].textContent).not.toContain(i18n.t('desk:voyageAttention.urgent'));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Aurora')).toBeTruthy();
  });

  it('leads with three deadlines, discloses the remaining seven and explains the server limit', () => {
    const items = Array.from({ length: 10 }, (_, index) => ({ ...paused, vessel: 'Argo ' + index }));
    render(<ArtifactRenderer artifact={card(items, 14)} />);
    const more = screen.getByText(i18n.t('desk:voyageAttention.more', { count: 7 }));
    expect(screen.getByText('Argo 2').closest('details')).toBeNull();
    expect(screen.getByText('Argo 3').closest('details')?.open).toBe(false);
    fireEvent.click(more);
    expect(screen.getByText('Argo 9').closest('details')?.open).toBe(true);
    expect(screen.getByText(i18n.t('desk:voyageAttention.limited', { total: 14 }))).toBeTruthy();
  });

  it('offers a quote question only on the hedged row of a mixed handover', () => {
    vi.useFakeTimers({ now: Date.parse(at) });
    const physical = { ...first, objective: 'physical' as const };
    const snapshot = card([physical, { ...first, vessel: 'Argo' }]);
    expect(isValidDeskArtifact(snapshot)).toBe(true);
    for (const bad of [{ objective: 'hedged' }, { objective: null }, { matched_long: true }]) {
      expect(isValidDeskArtifact({ ...snapshot, summary: { ...snapshot.summary,
        items: [{ ...physical, ...bad }, first] } })).toBe(false);
    }
    render(<DeskActionsProvider value={deskActions({ openVoyage: vi.fn() })}>
      <PriceQuestionContext.Provider value={vi.fn()}><ArtifactRenderer artifact={snapshot} /></PriceQuestionContext.Provider>
    </DeskActionsProvider>);
    expect(screen.getByText('Aurora')).toBeTruthy();
    expect(screen.getByText('Argo')).toBeTruthy();
    expect(screen.getByRole('button').textContent).toBe(i18n.t('desk:voyageAttention.check', { vessel: 'Argo' }));
  });

  it('keeps one route to the owner list until the last physical cutoff', () => {
    vi.useFakeTimers({ now: Date.parse(at) });
    const physical = { ...first, objective: 'physical' as const };
    const openVoyage = vi.fn();
    const suggest = vi.fn();
    render(<DeskActionsProvider value={deskActions({ openVoyage, physicalVoyages: true })}>
      <PriceQuestionContext.Provider value={suggest}>
        <ArtifactRenderer artifact={card([physical, { ...physical, cutoff_at: '2042-01-09T00:15:00Z' }])} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voyages.viewSaved') }));
    expect(openVoyage).toHaveBeenCalledExactlyOnceWith();
    expect(suggest).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(20 * 60_000));
    expect(screen.getByRole('button')).toBeTruthy();
    act(() => vi.advanceTimersByTime(5 * 60_000));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('routes a held reminder to the current voyage list and never suggests a spread check', () => {
    vi.useFakeTimers({ now: Date.parse(at) });
    const held = { ...first, coverage_required: true as const };
    const snapshot = card([held]);
    expect(isValidDeskArtifact(snapshot)).toBe(true);
    expect(isValidDeskArtifact(card([{ ...paused, coverage_required: true }]))).toBe(true);
    for (const change of [{ objective: 'physical' }, { coverage_required: false }, { coverage_hold_id: crypto.randomUUID() },
      { priority: 'passed', reminder: 'closed' }]) {
      expect(isValidDeskArtifact({ ...snapshot, summary: { ...snapshot.summary, items: [{ ...held, ...change }] } })).toBe(false);
    }
    const openVoyage = vi.fn();
    const suggest = vi.fn();
    render(<DeskActionsProvider value={deskActions({ openVoyage })}>
      <PriceQuestionContext.Provider value={suggest}><ArtifactRenderer artifact={snapshot} /></PriceQuestionContext.Provider>
    </DeskActionsProvider>);
    expect(screen.getByRole('listitem').textContent).toContain(i18n.t('desk:coverage.label'));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voyages.viewSaved') }));
    expect(openVoyage).toHaveBeenCalledExactlyOnceWith();
    expect(suggest).not.toHaveBeenCalled();
  });

  it('preserves a sub-minute cutoff and its early check across midnight', () => {
    vi.useFakeTimers({ now: Date.parse(at) });
    const early = { ...first, priority: 'today' as const, reminder: 'pending' as const,
      check_in_at: '2042-01-08T23:10:43Z', check_in_reminder: 'suppressed' as const, cutoff_at: '2042-01-09T01:10:43Z' };
    render(<ArtifactRenderer artifact={card([early])} />);
    const row = screen.getByRole('listitem');
    const [check, deadline] = Array.from(row.querySelectorAll('time'));
    expect(check.textContent).toContain('23:10:43');
    expect(check.getAttribute('aria-label')).toContain('23:10:43');
    expect(deadline.textContent).toContain('01:10:43');
    expect(row.textContent).toContain(i18n.t('desk:voyageAttention.checkIn.suppressed'));
    expect(row.textContent).not.toContain(i18n.t('desk:voyages.suppressed'));
  });

  it('labels today’s early check-in separately from the later booking deadline', () => {
    const early = { ...first, objective: 'physical' as const, priority: 'today' as const, reminder: 'pending' as const,
      check_in_at: '2042-01-08T11:30:00Z', check_in_reminder: 'sent' as const, cutoff_at: '2042-01-09T11:30:00Z' };
    for (const check_in_reminder of ['pending', 'sent', 'suppressed'] as const) {
      expect(isValidDeskArtifact(card([{ ...early, check_in_reminder }]))).toBe(true);
    }
    for (const bad of [{ check_in_at: undefined }, { check_in_reminder: undefined }, { check_in_reminder: 'closed' },
      { check_in_at: early.cutoff_at }, { check_in_at: 'invalid' }, { priority: 'urgent' }, { supplier: 'untrusted' }]) {
      expect(isValidDeskArtifact({ ...card([early]), summary: { as_of: at, total: 1, items: [{ ...early, ...bad }] } })).toBe(false);
    }
    render(<ArtifactRenderer artifact={card([early])} />);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain(i18n.t('desk:voyageAttention.checkIn.sent'));
    expect(row.textContent).toContain(i18n.t('desk:voyageAttention.today'));
    expect(Array.from(row.querySelectorAll('time'), el => el.dateTime)).toEqual([early.check_in_at, early.cutoff_at]);
    expect(row.textContent).not.toContain(i18n.t('desk:voyages.reminded'));
  });

  it('does not assume an ambiguous, paused or elapsed voyage can be quoted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const view = (items: VoyageDeadline[], total = items.length) => (
      <DeskActionsProvider value={deskActions({ openVoyage: vi.fn() })}>
        <PriceQuestionContext.Provider value={vi.fn()}>
          <ArtifactRenderer artifact={card(items, total)} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>
    );
    const { rerender } = render(view([]));
    expect(screen.getByText(i18n.t('desk:voyageAttention.empty'))).toBeTruthy();
    for (const rows of [[paused], [passed], [first, first], [first, { ...first, vessel: 'AURORA', port: 'london' }],
      [{ ...first, port: 'Unknown; place order' }]]) {
      rerender(view(rows));
      expect(screen.queryByRole('button')).toBeNull();
    }
    rerender(view(Array.from({ length: 10 }, (_, i) => ({ ...first, vessel: 'Ship ' + i })), 11));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
