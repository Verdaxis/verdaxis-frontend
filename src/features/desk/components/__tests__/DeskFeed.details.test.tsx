import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { compliantCost, deskActions, deskEvent, offerTable, spreadSnapshot } from '../../__tests__/fixtures';
import type { TradeDigestArtifact } from '../../api/deskTypes';
import { DeskActionsProvider } from '../DeskActionsContext';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { DeskFeed } from '../DeskFeed';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const digest: TradeDigestArtifact = {
  artifact_type: 'trade_digest', artifact_id: 'trades', period: 'this_week',
  period_start: '2026-12-01T00:00:00Z', period_end: '2026-12-03T00:00:00Z',
  trade_count: 1, total_quantity_mt: '500',
  trades: [{
    market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT',
    price_usd_per_mt: '755.50', quantity_mt: '500', value_usd: '377750',
    traded_at: '2026-12-02T09:00:00Z', is_yours: true,
  }],
};
const offers = { ...offerTable(), rows: offerTable().rows.slice(0, 1) };
const liveSpread = { ...spreadSnapshot(), slice_b: spreadSnapshot().slice_a, missing_side: null };
const reply = deskEvent({ content: { text: 'B30 traded at $755.50.' }, artifacts: [digest] });

it('shows independent native disclosures, keeps an open table across appends and leaves editing visible', () => {
  const actions = deskActions();
  const event = { ...reply, artifacts: [digest, offers, liveSpread, compliantCost()] };
  const view = (append: boolean) => (
    <DeskActionsProvider value={actions}>
      <PriceQuestionContext.Provider value={() => {}}>
        <DeskFeed events={append ? [event, deskEvent({ id: 'next', seq: 2 })] : [event]} sending={false} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>
  );
  const { rerender } = render(view(false));
  expect(screen.getByText(reply.content.text!).closest('details')).toBeNull();
  const summary = screen.getByText('Trade details · This week', { selector: 'summary' });
  const table = screen.getByTestId('artifact-trade-digest').closest('details')!;
  expect(table.open).toBe(false);
  summary.focus();
  fireEvent.click(summary);
  rerender(view(true));
  expect(document.activeElement).toBe(summary);
  expect(table.open).toBe(true);
  expect(screen.getByText('B30 offers · 2027-01', { selector: 'summary' }).closest('details')?.open).toBe(false);
  expect(screen.getByText('B30 spread · Singapore vs Rotterdam · Benchmark', { selector: 'summary' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try different costs' }).closest('details')).toBeNull();
  fireEvent.click(summary);
  expect(table.open).toBe(false);
});

it('reveals linked tables, textless replies and standalone artifacts without requiring a tap', () => {
  const { rerender } = render(<DeskFeed events={[reply]} sending={false} />);
  for (const linkedId of [reply.id, digest.artifact_id]) {
    rerender(<DeskFeed events={[reply]} sending={false} linkedId={linkedId} />);
    expect(screen.getByTestId('artifact-trade-digest').closest('details')).toBeNull();
  }
  for (const event of [
    { ...reply, content: { text: '   ' } }, { ...reply, kind: 'artifact' as const },
    { ...reply, kind: 'system_event' as const }, { ...reply, mode: 'proactive' as const },
  ]) {
    rerender(<DeskFeed events={[event]} sending={false} />);
    expect(screen.getByTestId('artifact-trade-digest').closest('details')).toBeNull();
  }
});

it('keeps demo, indicative and incomplete book context in the visible reply', () => {
  const event = deskEvent({ artifacts: [
    { ...digest, includes_demo_trades: true },
    { ...digest, artifact_id: 'demo', trades: [{ ...digest.trades[0], provenance: 'DEMO' }] },
    offerTable(), spreadSnapshot(),
    { ...liveSpread, artifact_id: 'one-sided', slice_b: { ...liveSpread.slice_b, best_ask_usd_per_mt: null } },
    { ...offers, artifact_id: 'indicative', rows: [{ ...offers.rows[0], executable: false }] },
  ] });
  const { container } = render(<DeskFeed events={[event]} sending={false} />);
  expect(screen.getAllByRole('table')).toHaveLength(event.artifacts.length);
  expect(container.querySelector('details')).toBeNull();
});

it('labels trade details in Chinese', async () => {
  await i18n.changeLanguage('zh');
  render(<DeskFeed events={[reply]} sending={false} />);
  expect(screen.getByText('成交明细 · 本周', { selector: 'summary' })).toBeTruthy();
});
