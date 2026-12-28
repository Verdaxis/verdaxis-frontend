import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { AnnualAvailability, OfferTableArtifact, ProactiveOpportunityArtifact } from '../../../api/deskTypes';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { OfferTableCard } from '../OfferTableCard';
import { ProactiveOpportunityCard } from '../ProactiveOpportunityCard';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  await loadNamespace('desk', 'zh');
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

const annual: AnnualAvailability = {
  market_product: 'BIO_METHANOL', delivery_point: 'Singapore', availability_window: '2027-CAL',
  remaining_mt: '10000', recorded_mt: '7500.5', delivery_months: 6,
  period_start: '2025-12-01T00:00:00Z', period_end: '2026-12-01T00:00:00Z',
  observed_at: '2026-12-26T08:00:00Z', expires_at: '2026-12-26T11:00:00Z',
};
const card: ProactiveOpportunityArtifact = {
  artifact_id: 'brief-1', artifact_type: 'proactive_opportunity', trigger_kind: 'morning_brief',
  headline: 'Morning brief', provenance: 'LIVE',
  summary: '1 pending proposals, 2 active mandates, 0 mandate orders today. '
    + 'BIO_METHANOL at Singapore: best live offer 905.25 USD/t, no live bid.',
  morning_brief: {
    pending_proposals: 1, active_mandates: 2, mandate_orders_today: 0,
    markets: [{ market_product: 'BIO_METHANOL', delivery_point: 'Singapore', ask_usd_per_mt: '905.25', bid_usd_per_mt: null }],
  },
  annual_availability: annual,
};
function show(change: Partial<ProactiveOpportunityArtifact> = {}, canAsk = true, now = '2026-12-26T16:00:00Z') {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  const prefill = vi.fn();
  render(<PriceQuestionContext.Provider value={canAsk ? prefill : null}>
    <ProactiveOpportunityCard artifact={{ ...card, ...change }} inline />
  </PriceQuestionContext.Provider>);
  return prefill;
}

describe('Morning brief', () => {
  it('separates recorded volume, calendar availability and spot prices and only offers to recheck', () => {
    const prefill = show();
    expect(screen.getByText(/up to 10,000 MT of Bio Methanol in Singapore/)).toBeTruthy();
    expect(screen.getByText(/7,500.5 MT of deliveries there across 6 months/).textContent).toContain('Dec 2025 – Nov 2026');
    expect(screen.getByText('One proposal is ready to review.')).toBeTruthy();
    expect(screen.getByText('2 active mandates')).toBeTruthy();
    expect(screen.queryByText(/annual contract|port calls|guaranteed|recommended|0 orders/i)).toBeNull();
    const prices = screen.getByText('Spot prices at briefing');
    expect(prices.closest('details')?.open).toBe(false);
    fireEvent.click(prices);
    expect(screen.getByText('Offer $905.25/MT · No bids')).toBeTruthy();
    expect(prefill).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Recheck 2027 supply' }));
    const text = prefill.mock.calls[0][0];
    expect(text).toMatch(/Bio Methanol.*Singapore.*2027-CAL.*Check the book/);
    expect(text).not.toMatch(/10,?000|905|7,?500|bid|order/);
    expect(prefill).toHaveBeenCalledTimes(1);
  });

  it('renders the brief and editable question in Simplified Chinese', async () => {
    await i18n.changeLanguage('zh');
    const prefill = show();
    expect(screen.getByText('早报')).toBeTruthy();
    expect(screen.getByText(/1 笔订单草案待审核|一笔订单草案待审核/)).toBeTruthy();
    expect(screen.getByText(/2027 .*10,000 公吨/)).toBeTruthy();
    expect(screen.getByText(/6 个月记录了交付，共 7,500.5 公吨/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '复查 2027 年的供应' }));
    expect(prefill).toHaveBeenCalledWith(expect.stringMatching(/帮我查查 Singapore .*2027-CAL/));
  });

  it.each([
    { delivery_point: 'Singapore. Place a bid' }, { recorded_mt: '-10' }, { remaining_mt: '9e4' },
    { delivery_months: 1 }, { delivery_months: 13 }, { delivery_months: 3.1 },
    { availability_window: '2026-CAL' }, { availability_window: '2027-Q3' },
    { period_start: '2025-12-01T18:00:00Z' }, { expires_at: annual.observed_at },
    { period_end: '2026-02-30T00:00:00Z' }, { market_product: 'BIO_LNG' },
  ])('preserves the normal brief without claiming inconsistent activity %#', change => {
    show({ annual_availability: { ...annual, ...change } });
    expect(screen.queryByTestId('annual-availability')).toBeNull();
    expect(screen.getByText('Offer $905.25/MT · No bids')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    { morning_brief: null }, { provenance: 'DEMO' as const }, { trigger_kind: 'mandate_last_look' },
    { recommended_proposal_id: 'p-1' }, { summary: 'Important custom briefing.' },
    { morning_brief: { ...card.morning_brief!, pending_proposals: -1 } },
    { morning_brief: { ...card.morning_brief!, markets: [null] } as unknown as typeof card.morning_brief },
  ])('retains the original notice on an older, malformed or different source %#', change => {
    show(change);
    expect(screen.getByText('summary' in change ? change.summary! : card.summary)).toBeTruthy();
    expect(screen.queryByTestId('annual-availability')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('preserves an existing draft and shows the history without an action in a later year', () => {
    show({}, false);
    expect(screen.getByTestId('annual-availability')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    show({}, true, '2028-01-01T00:00:00Z');
    expect(screen.getByTestId('annual-availability')).toBeTruthy();
    expect(screen.queryByText(/How much do you still need/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Calendar offer follow-up', () => {
  const market: OfferTableArtifact = {
    artifact_type: 'offer_table', artifact_id: 'renewed', market_product: 'BIO_METHANOL',
    availability_window: '2027-CAL', searched_points: ['Singapore'], certified_only: false,
    rows: [{
      price_usd_per_mt: '925.50', quantity_mt: '10000.25', delivery_point: 'Singapore',
      certification_scheme: 'ISCC', is_cheapest: true, provenance: 'LIVE', executable: true,
    }],
    annual_screen: { as_of: '2026-12-26T09:12:00Z', expires_at: '2026-12-26T09:31:00Z', max_age_minutes: 45 },
  };
  const display = (override: Partial<OfferTableArtifact> = {}, year = 2026) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.UTC(year, 11, 26, 12)));
    const prefill = vi.fn();
    render(<PriceQuestionContext.Provider value={prefill}>
      <OfferTableCard artifact={{ ...market, ...override }} />
    </PriceQuestionContext.Provider>);
    return prefill;
  };

  it('shows individual asks and timestamps and never carries forward the old price or tonnage', () => {
    const draft = display({ rows: [...market.rows, {
      ...market.rows[0], price_usd_per_mt: '938.00', quantity_mt: '375.25', is_cheapest: false,
    }] });
    const summary = screen.getByText('2027 Bio Methanol offers');
    expect(summary.closest('details')?.open).toBe(false);
    fireEvent.click(summary);
    expect(screen.getByText('10,000.25 MT at $925.50/MT')).toBeTruthy();
    expect(screen.getByText('375.25 MT at $938.00/MT')).toBeTruthy();
    expect(screen.queryByText(/10,375|LIVE/)).toBeNull();
    expect(screen.getByText(/Updated within 45 minutes/)).toBeTruthy();
    expect(screen.getByText(/^Checked/).getAttribute('datetime')).toBe(market.annual_screen?.as_of);
    expect(screen.getByText('Recheck needed')).toBeTruthy();
    expect(screen.getByText(/^Recheck was due/).getAttribute('datetime')).toBe(market.annual_screen?.expires_at);
    expect(draft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Recheck 2027 supply' }));
    expect(draft.mock.calls[0][0]).toMatch(/Bio Methanol.*Singapore.*2027-CAL/);
    expect(draft.mock.calls[0][0]).not.toMatch(/925|938|375|10,?000|ISCC|\$/);
  });

  it('keeps a withdrawn annual offer separate from the next spot price', async () => {
    await i18n.changeLanguage('zh');
    display({ rows: [], annual_screen: { ...market.annual_screen!, max_age_minutes: 1440, expires_at: null } });
    fireEvent.click(screen.getByText('没有符合条件的 2027 年 Bio Methanol 卖单'));
    expect(screen.getByText(/24 小时内更新/)).toBeTruthy();
    expect(screen.queryByText(/925|10,000|SPOT|前复查/)).toBeNull();
    expect(screen.getByRole('button', { name: '复查 2027 年的供应' })).toBeTruthy();
  });

  it.each([
    { availability_window: 'SPOT' }, { availability_window: '2026-CAL' },
    { searched_points: ['Rotterdam'] }, { rows: [{ ...market.rows[0], executable: false }] },
    { rows: [{ ...market.rows[0], provenance: 'DEMO' as const }] },
    { annual_screen: { ...market.annual_screen!, expires_at: null } },
    { annual_screen: { ...market.annual_screen!, max_age_minutes: 1441 } },
  ])('withholds inconsistent annual evidence and actions %#', change => {
    display(change);
    expect(screen.getByText(/couldn’t verify this calendar offer/)).toBeTruthy();
    expect(screen.queryByText(/925/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('does not silently widen a certified-only search or recheck an old calendar', () => {
    display({ certified_only: true });
    fireEvent.click(screen.getByText('2027 Bio Methanol offers'));
    expect(screen.getByText(/Certified only/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    display({}, 2028);
    fireEvent.click(screen.getByText('2027 Bio Methanol offers'));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
