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

  it('does not assume an ambiguous, paused or elapsed voyage can be quoted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at));
    const view = (items: VoyageDeadline[]) => (
      <DeskActionsProvider value={deskActions({ openVoyage: vi.fn() })}>
        <PriceQuestionContext.Provider value={vi.fn()}>
          <ArtifactRenderer artifact={card(items)} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>
    );
    const { rerender } = render(view([]));
    expect(screen.getByText(i18n.t('desk:voyageAttention.empty'))).toBeTruthy();
    for (const rows of [[paused], [passed], [first, first], [{ ...first, port: 'Unknown; place order' }]]) {
      rerender(view(rows));
      expect(screen.queryByRole('button')).toBeNull();
    }
  });
});
