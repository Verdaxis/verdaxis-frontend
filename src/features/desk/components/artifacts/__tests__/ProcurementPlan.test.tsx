import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { buyerRecommendation, compliantCost, deskActions } from '../../../__tests__/fixtures';
import type { CompliantCostArtifact, ProcurementPlan } from '../../../api/deskTypes';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { ArtifactRenderer } from '../ArtifactRenderer';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

function setup(card: CompliantCostArtifact, overrides: Partial<DeskActions> = {}) {
  const actions = deskActions({ prepareReviewBid: vi.fn(async () => true), ...overrides });
  const suggest = vi.fn();
  render(
    <DeskActionsProvider value={actions}>
      <PriceQuestionContext.Provider value={suggest}>
        <ArtifactRenderer artifact={card} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>,
  );
  return { actions, suggest };
}

function splitPlan() {
  const card = buyerRecommendation();
  const plan = card.recommendation!;
  const [leg] = plan.legs;
  plan.allow_split = true;
  plan.action = 'review_split';
  plan.reason = 'split_for_coverage';
  plan.split_delivery_usd = '0.00';
  plan.legs = [
    { ...leg, size_mt: '999.999999999999999' },
    { ...leg, size_mt: '1000.000000000000001', offer_id: 'other' },
  ];
  return card;
}

const button = (name: string) => screen.getByRole('button', { name });
const prepare = () => screen.queryByRole('button', { name: 'Draft bid' });

describe('Procurement plan', () => {
  it('separates a full recommendation from a cheaper partial comparison and drafts only on request', async () => {
    const card = buyerRecommendation();
    expect(isValidDeskArtifact(card)).toBe(true);
    const { actions } = setup(card);
    expect(screen.getByText('Singapore · Bio Methanol · 2027-01')).toBeTruthy();
    expect(screen.getByText('2,000 MT × $775.00/MT')).toBeTruthy();
    expect(screen.getByText(/limit bid can fill in parts across sellers/)).toBeTruthy();
    const disclosure = screen.getByText('Compare offers & costs');
    expect(disclosure.closest('details')?.open).toBe(false);
    expect(screen.queryByRole('table', { hidden: true })).toBeNull();
    fireEvent.click(disclosure);
    expect(disclosure.closest('details')?.open).toBe(true);
    expect(await screen.findByText('300 of 2,000 MT available')).toBeTruthy();
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(screen.queryByText('$1,510,600.00')).toBeNull();
    expect(screen.getByText('$1,510,000.00')).toBeTruthy();
    expect(screen.getByText('est. with compliance')).toBeTruthy();
    expect(screen.getByText('Fuel alone would cost $1,550,000.00.')).toBeTruthy();
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
    const review = prepare()!;
    await act(async () => { fireEvent.click(review); });
    expect(review).toHaveProperty('disabled', true);
    fireEvent.click(review);
    expect(actions.prepareReviewBid).toHaveBeenCalledExactlyOnceWith(card.artifact_id);
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(actions.confirmProposal).not.toHaveBeenCalled();
  });

  it('puts viable volume ahead of a cheap partial without changing the saved unit cost ranking', async () => {
    const card = buyerRecommendation();
    card.options.push({
      ...card.options[0], rank: 2, available_quantity_mt: '2000', covers_requested_quantity: true,
      fuel_price_usd_per_mt: '775.00', total_compliant_usd_per_mt: '755.00', total_voyage_compliant_usd: '1510000.00',
    });
    const original = structuredClone(card);
    setup(card);
    fireEvent.click(screen.getByText('Compare offers & costs'));
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(within(rows[0]).getByText('$1,510,000.00')).toBeTruthy();
    expect(within(rows[1]).getByText('300 of 2,000 MT available')).toBeTruthy();
    expect(within(rows[1]).getByText('—')).toBeTruthy();
    expect(screen.queryByText('$1,510,600.00')).toBeNull();
    expect(card).toEqual(original);
  });

  it('opens the saved comparison by native disclosure and retains unsent values across folds', async () => {
    const { actions } = setup(buyerRecommendation());
    const summary = screen.getByText('Compare offers & costs');
    const details = summary.closest('details')!;
    summary.focus();
    details.open = true;
    const table = await screen.findByRole('table');
    expect(document.activeElement).toBe(summary);
    fireEvent.click(button('Edit assumptions'));
    const charge = screen.getByLabelText('EU ETS price (EUR/t)');
    fireEvent.change(charge, { target: { value: '81.65' } });
    fireEvent.click(summary);
    expect(details.open).toBe(false);
    expect(prepare()).toHaveProperty('disabled', true);
    fireEvent.click(summary);
    expect(screen.getByRole('table')).toBe(table);
    expect(screen.getByLabelText('EU ETS price (EUR/t)')).toHaveProperty('value', '81.65');
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
  });

  it('mounts only the chosen comparison when several historical plans are visible', async () => {
    const first = buyerRecommendation(true);
    const second = { ...buyerRecommendation(), artifact_id: 'current' };
    const actions = deskActions();
    render(<DeskActionsProvider value={actions}>
      <ArtifactRenderer artifact={first} />
      <ArtifactRenderer artifact={second} />
    </DeskActionsProvider>);
    const [older, newer] = screen.getAllByText('Compare offers & costs');
    expect(screen.getAllByTestId('desk-procurement-plan')).toHaveLength(2);
    expect(screen.queryByRole('table', { hidden: true })).toBeNull();
    fireEvent.click(older);
    expect(await screen.findByRole('table')).toBe(older.parentElement?.querySelector('table'));
    expect(newer.parentElement?.querySelector('table')).toBeNull();
    expect(actions.sendText).not.toHaveBeenCalled();
  });

  it('shows a split charge but leaves savings unverified without a full-volume offer', () => {
    const card = splitPlan();
    Object.assign(card.recommendation!, { split_delivery_usd: '50.00', min_net_savings_usd: '450.00' });
    setup(card);
    expect(screen.getByText('Includes $50.00 for the second delivery.')).toBeTruthy();
    expect(screen.getByText(/can’t verify your \$450.00 savings target/)).toBeTruthy();
    expect(screen.queryByText(/Net savings after delivery/)).toBeNull();
    expect(prepare()).toBeNull();
  });

  it('keeps unpriced transport visible when comparing alternative loading ports', () => {
    const card = buyerRecommendation();
    card.recommendation!.searched_points.push('Busan');
    setup(card);
    expect(screen.getByText(/extra transport or detour costs/)).toBeTruthy();
  });

  it.each([
    ['3500.00', 'less than $3,500.00'],
    [undefined, 'up to $3,499.99'],
  ])('separates an exact break-even from a safe whole-cent allowance (%s)', (threshold, copy) => {
    const card = buyerRecommendation();
    const plan = card.recommendation!;
    plan.searched_points.push('Rotterdam');
    plan.legs[0].delivery_point = 'Rotterdam';
    plan.port_comparison = {
      origin: 'Singapore', origin_total_usd: '1513500.00', max_extra_usd: '3499.99', break_even_usd: threshold,
    };
    expect(isValidDeskArtifact(card)).toBe(true);
    setup(card);
    const context = screen.getByText(/Singapore comes to/).textContent;
    expect(context).toContain('$1,513,500.00');
    expect(context).toContain(copy);
    expect(context).toContain('port fees and time');
    expect(prepare()).toBeTruthy();
  });

  it('rejects a break-even price that cannot be reconciled to the threshold', () => {
    const card = buyerRecommendation();
    card.recommendation!.port_comparison = {
      origin: 'Rotterdam', origin_total_usd: '1513500.00', max_extra_usd: '3500.00', break_even_usd: '3500.00',
    };
    expect(isValidDeskArtifact(card)).toBe(false);
  });

  it.each(['text: linked', 'ISO 8217:abc', ':12', '12:'])('does not send a non-standard colon in %s', specification => {
    const card = buyerRecommendation();
    card.recommendation!.specification = specification;
    const { actions } = setup(card);
    expect(screen.queryByRole('button', { name: 'Recheck prices' })).toBeNull();
    expect(actions.sendText).not.toHaveBeenCalled();
  });

  it('releases the button after a refused request and keeps retries bound to the saved recommendation', async () => {
    const card = buyerRecommendation();
    const review = vi.fn(async () => true).mockResolvedValueOnce(false);
    setup(card, { prepareReviewBid: review });
    await act(async () => { fireEvent.click(prepare()!); });
    expect(prepare()).toHaveProperty('disabled', false);
    await act(async () => { fireEvent.click(prepare()!); });
    expect(review.mock.calls).toEqual([[card.artifact_id], [card.artifact_id]]);
  });

  it('expires while the card is open, including a quote-age constraint tighter than the plan deadline', () => {
    vi.useFakeTimers();
    const card = buyerRecommendation();
    card.recommendation!.max_quote_age_minutes = 1;
    const { actions } = setup(card);
    act(() => { vi.advanceTimersByTime(39_999); });
    expect(prepare()).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(prepare()).toBeNull();
    expect(screen.getByText('These prices need a fresh check.')).toBeTruthy();
    expect(screen.queryByText('$1,510,000.00')).toBeNull();
    expect(screen.queryByText(/limit bid can fill/)).toBeNull();
    expect(button('Recheck prices')).toBeTruthy();
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
  });

  it('rechecks time on click when the browser held the expiry timer in the background', () => {
    vi.useFakeTimers();
    const card = buyerRecommendation();
    const { actions } = setup(card);
    const review = prepare()!;
    vi.setSystemTime(Date.parse(card.recommendation!.review_by));
    fireEvent.click(review);
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
    expect(prepare()).toBeNull();
  });

  it('keeps a stale plan readable and refreshes the original terms even when one port returned no quotes', async () => {
    const card = buyerRecommendation(true);
    Object.assign(card.recommendation!, {
      searched_points: ['Singapore', 'Rotterdam'], delivery_on: '2027-01-24',
      specification: 'ISO 8217:2017', max_quote_age_minutes: 60, allow_split: true,
      min_net_savings_usd: '150.00', split_delivery_usd: '23.00',
    });
    const { actions, suggest } = setup(card);
    expect(prepare()).toBeNull();
    fireEvent.click(screen.getByText('Compare offers & costs'));
    fireEvent.click(await screen.findByRole('button', { name: 'Try different costs' }));
    expect(actions.sendText).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button('Recheck prices')); });
    const question = suggest.mock.calls[0][0];
    for (const term of ['Singapore, Rotterdam', '2027-01-24', 'ISO 8217:2017', '60 minutes', 'USD 150.00', 'USD 23.00',
      '2000 MT', 'Bio Methanol', '2027 rules', '89.3368', '€70.00/t', 'EUR/USD 1.08']) expect(question).toContain(term);
    expect(actions.sendText).toHaveBeenCalledExactlyOnceWith(question, card.artifact_id);
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
  });

  it.each([
    ['partial total', (plan: ProcurementPlan) => { plan.max_covered_mt = '1999.999999999999999'; }],
    ['partial leg', (plan: ProcurementPlan) => { plan.legs[0].size_mt = '999.999999999999998'; }],
    ['duplicate offer', (plan: ProcurementPlan) => { plan.legs[1].offer_id = plan.legs[0].offer_id; }],
    ['unknown version', (plan: ProcurementPlan) => { plan.legs[0].offer_version = 0; }],
    ['two ports', (plan: ProcurementPlan) => { plan.legs[1].delivery_point = 'Rotterdam'; }],
    ['missing charge', (plan: ProcurementPlan) => { plan.split_delivery_usd = null; }],
    ['split forbidden', (plan: ProcurementPlan) => { plan.allow_split = false; }],
  ] as const)('does not recommend a split with %s', (_, change) => {
    const card = splitPlan();
    change(card.recommendation!);
    setup(card);
    expect(prepare()).toBeNull();
    expect(screen.queryByText(/It takes two offers/)).toBeNull();
    expect(screen.queryByText('est. with compliance')).toBeNull();
    expect(screen.getByText(/couldn’t verify the full quantity/)).toBeTruthy();
  });

  it('shows full split coverage for manual review only, even on an inconsistent server flag', () => {
    const card = splitPlan();
    setup(card);
    expect(screen.getByText('It takes two offers to cover 2,000 MT.')).toBeTruthy();
    expect(screen.getByText(/standard bid can’t capture all the terms/)).toBeTruthy();
    expect(prepare()).toBeNull();
  });

  it.each([{ delivery_on: '2027-01-24' }, { specification: 'ISO 8217' }, { limit_usd_per_mt: '775.01' }])(
    'withholds an ordinary bid for unsupported terms or a mismatched price (#$#)', terms => {
      const card = buyerRecommendation();
      Object.assign(card.recommendation!, terms);
      setup(card);
      expect(prepare()).toBeNull();
    },
  );

  it('checks a split fee without acting on the old charge, with inline errors for non-monetary values', async () => {
    const card = buyerRecommendation();
    Object.assign(card.recommendation!, { allow_split: true, split_delivery_usd: '345.00' });
    const { actions } = setup(card);
    fireEvent.click(screen.getByText('Try a different delivery charge'));
    const charge = screen.getByLabelText('Extra delivery charge (USD)');
    expect(prepare()).toHaveProperty('disabled', false);
    for (const value of ['0.003', '1000000.01', '-1', '1e3']) {
      fireEvent.change(charge, { target: { value } });
      fireEvent.click(button('Compare'));
      expect(document.activeElement).toBe(charge);
      expect(charge.getAttribute('aria-invalid')).toBe('true');
      expect(charge.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
      expect(actions.sendText).not.toHaveBeenCalled();
    }
    fireEvent.change(charge, { target: { value: ' 150.20 ' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(prepare()).toHaveProperty('disabled', true);
    await act(async () => { fireEvent.click(button('Compare')); });
    expect(actions.sendText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('USD 150.20'), card.artifact_id);
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
  });

  it('displays a wait recommendation without a bid even on an inconsistent server flag', () => {
    const card = buyerRecommendation();
    Object.assign(card.recommendation!, { action: 'wait', reason: 'insufficient_volume', max_covered_mt: '300', legs: [] });
    setup(card);
    expect(screen.queryByText('est. with compliance')).toBeNull();
    expect(screen.getByText(/300 MT of the 2,000 MT you need/)).toBeTruthy();
    expect(prepare()).toBeNull();
  });

  it.each([{ paused: true }, { prepareReviewBid: undefined }])('keeps an ineligible account read-only for review (#$#)', overrides => {
    setup(buyerRecommendation(), overrides);
    expect(prepare()).toBeNull();
    if (overrides.paused) expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps a Chinese estimate marked as manual review when the order cannot carry the terms', async () => {
    await i18n.changeLanguage('zh');
    await loadNamespace('desk', 'zh');
    const card = buyerRecommendation();
    card.recommendation!.can_prepare_bid = false;
    const { actions } = setup(card);
    const panel = within(screen.getByTestId('desk-procurement-plan'));
    expect(panel.getByText('预计含合规成本')).toBeTruthy();
    expect(panel.getByText(/无法包含所有这些条款/)).toBeTruthy();
    expect(panel.queryByRole('button', { name: '起草买单' })).toBeNull();
    await act(async () => { fireEvent.click(button('更新报价')); });
    expect(actions.sendText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('只考虑能满足全部采购量的单笔卖单'), card.artifact_id);
  });
});

describe('Cost assumptions', () => {
  it('keeps the original delivery window and uses only supported ports and positive assumptions', async () => {
    const card = { ...compliantCost(), availability_window: '2027-Q1' };
    const { actions } = setup(card);
    fireEvent.click(button('Edit assumptions'));
    const from = screen.getByLabelText('Departure port');
    const charge = screen.getByLabelText('EU ETS price (EUR/t)');
    fireEvent.change(from, { target: { value: 'unlisted' } });
    fireEvent.click(button('Recalculate'));
    expect(document.activeElement).toBe(from);
    fireEvent.change(from, { target: { value: '  busan  ' } });
    for (const value of ['0', '10000.000000000000001']) {
      fireEvent.change(charge, { target: { value } });
      fireEvent.click(button('Recalculate'));
      expect(document.activeElement).toBe(charge);
      expect(actions.sendText).not.toHaveBeenCalled();
    }
    fireEvent.change(charge, { target: { value: '10000' } });
    await act(async () => { fireEvent.click(button('Recalculate')); });
    expect(actions.sendText).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Busan.*2027-Q1.*10000/), card.artifact_id);
  });

  it('focuses the first invalid value, keeps exact edits on failure and closes only after a successful recalculation', async () => {
    const card = compliantCost();
    const sendText = vi.fn(async () => true).mockResolvedValueOnce(false);
    setup(card, { sendText });
    fireEvent.click(button('Edit assumptions'));
    const charge = screen.getByLabelText('EU ETS price (EUR/t)');
    const fx = screen.getByLabelText('EUR to USD');
    fireEvent.change(charge, { target: { value: 'invalid' } });
    fireEvent.change(fx, { target: { value: '0' } });
    fireEvent.click(button('Recalculate'));
    expect(document.activeElement).toBe(charge);
    expect(screen.getByRole('alert').id).toBe(charge.getAttribute('aria-describedby'));
    fireEvent.change(charge, { target: { value: ' 75.400 ' } });
    fireEvent.click(button('Recalculate'));
    expect(document.activeElement).toBe(fx);
    expect(sendText).not.toHaveBeenCalled();
    fireEvent.change(fx, { target: { value: '1.0900' } });
    await act(async () => { fireEvent.click(button('Recalculate')); });
    expect(fx.isConnected).toBe(true);
    expect(fx).toHaveProperty('value', '1.0900');
    await act(async () => { fireEvent.click(button('Recalculate')); });
    expect(fx.isConnected).toBe(false);
    const call = [expect.stringMatching(/EUR\/USD 1\.0900.*€75\.400\/t/), card.artifact_id];
    expect(sendText.mock.calls).toEqual([call, call]);
    expect(button('Try different costs')).toBeTruthy();
  });
});
