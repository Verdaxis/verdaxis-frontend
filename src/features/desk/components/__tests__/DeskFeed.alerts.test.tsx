import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskActions, deskEvent, orderProposal } from '../../__tests__/fixtures';
import type { DeskArtifact, ProactiveOpportunityArtifact } from '../../api/deskTypes';
import { DeskActionsProvider } from '../DeskActionsContext';
import { DeskFeed } from '../DeskFeed';

const opportunity: ProactiveOpportunityArtifact = {
  artifact_type: 'proactive_opportunity', artifact_id: 'alert', trigger_kind: 'price_below',
  headline: 'Price alert', summary: 'B30 in Singapore fell below $750/MT.', provenance: 'LIVE',
};

// policy.rs stores the rule name independently in the proposal and alert.
function lastLook(side: 'BID' | 'ASK' = 'BID', rule = 'Singapore bio methanol') {
  const terms = `${side} 250.5 t at 905.25 USD/t in BIO_METHANOL at Singapore`;
  const order = orderProposal({
    proposal_id: '01329f91-057e-4eb7-a61b-0d1eacf21733', side, market_product: 'BIO_METHANOL',
    availability_window: 'SPOT', quantity_mt: '250.5', limit_price_usd: '905.25', total_value_usd: '226765.13',
    source_text: `Mandate ${rule} asks for your last look on ${terms}.`,
  });
  const review = {
    ...opportunity, trigger_kind: 'mandate_last_look', headline: 'Last-Look approval needed',
    summary: `${terms} reaches the last-look size of ${rule}. Confirm or discard it.`,
    recommended_proposal_id: order.proposal_id,
  };
  return { review, order };
}

function alert(text: string, artifacts: DeskArtifact[], created_at = '2026-12-31T23:59:00Z') {
  const event = deskEvent({ kind: 'proactive_card', mode: 'proactive', content: { text }, artifacts, created_at });
  return (
    <DeskActionsProvider value={deskActions()}>
      <DeskFeed events={[event]} sending={false} />
    </DeskActionsProvider>
  );
}

describe.each(['en', 'zh'])('Desk alerts in %s', (language) => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });

  it('shows a repeated summary once with its source, keeping any separate event text', () => {
    const { rerender } = render(alert(opportunity.summary, [opportunity]));
    expect(screen.getAllByText(opportunity.summary)).toHaveLength(1);
    const card = within(screen.getByTestId('artifact-proactive-opportunity'));
    expect(card.getByText(opportunity.summary)).toBeTruthy();
    expect(card.getByText(i18n.t('desk:provenance.LIVE.label'))).toBeTruthy();

    const detail = 'B30 in Singapore fell below $745/MT.';
    rerender(alert(detail, [opportunity]));
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.getByText(opportunity.summary)).toBeTruthy();
    rerender(alert(detail, []));
    expect(screen.getByText(detail)).toBeTruthy();
  });

  it('uses the local date with year, keeps the original instant and omits invalid dates', () => {
    const instant = '2026-12-31T23:59:00Z';
    const { rerender } = render(alert(opportunity.summary, [], instant));
    const wrapper = screen.getByTestId('desk-proactive-card');
    const time = wrapper.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    expect(time.textContent).toBe(new Date(instant).toLocaleString(language, {
      dateStyle: 'medium', timeStyle: 'short',
    }));
    expect(time.textContent).toContain(String(new Date(instant).getFullYear()));
    rerender(alert(opportunity.summary, [], 'not-a-time'));
    expect(wrapper.querySelector('time')).toBeNull();
    expect(screen.getByText(opportunity.summary)).toBeTruthy();
  });

  it('shows a single headline and preserves source and savings on a combined alert', () => {
    const saved = { ...opportunity, summary: opportunity.headline, savings_usd_per_mt: '12.50' };
    render(alert(saved.headline, [saved]));
    const contents = screen.getByTestId('desk-proactive-card');
    expect(screen.getAllByText(saved.headline)).toHaveLength(1);
    expect(screen.getByRole('heading', { name: saved.headline })).toBeTruthy();
    expect(contents.querySelector('[data-provenance="LIVE"]')).toBeTruthy();
    expect(contents.textContent).toContain('12.50');
    expect(screen.queryByText(i18n.t('desk:opportunity.subtitle'))).toBeNull();
  });

  it('records why a review arose and leaves current status and actions on the order', () => {
    const { review, order } = lastLook();
    const { rerender } = render(alert(review.summary, [review, order]));
    const notice = screen.getByTestId('artifact-proactive-opportunity');
    const original = notice.textContent;
    expect(within(notice).getByText(i18n.t('desk:priceCheck.source'))).toBeTruthy();
    expect(within(notice).getByRole('heading', { name: i18n.t('desk:opportunity.reviewTitle') })).toBeTruthy();
    expect(original).toContain(i18n.t('desk:opportunity.reviewReason', { rule: 'Singapore bio methanol' }));
    expect(screen.getByRole('button', { name: i18n.t('desk:actions.reviewAndConfirm') })).toBeTruthy();
    for (const status of ['confirmed', 'rejected', 'expired'] as const) {
      rerender(alert(review.summary, [review, { ...order, status, order_id: status === 'confirmed' ? 'order-1' : null }]));
      expect(screen.getByTestId('artifact-proactive-opportunity').textContent).toBe(original);
      expect(screen.queryByText(review.summary)).toBeNull();
      expect(screen.queryByText(review.headline)).toBeNull();
      const proposal = within(screen.getByTestId('artifact-order-proposal'));
      expect(proposal.queryAllByRole('button')).toHaveLength(0);
      expect(proposal.getByText(i18n.t(`desk:status.${status}`))).toBeTruthy();
      expect(proposal.getByText(order.source_text)).toBeTruthy();
      if (status === 'confirmed') expect(proposal.getByText(/order-1/)).toBeTruthy();
      for (const term of ['BID', 'Bio Methanol', 'Singapore', 'SPOT', '$226,765.13',
        i18n.t('desk:terms.quantityMt', { quantity: '250.5' }), i18n.t('desk:proposal.perMt', { price: '$905.25' })]) {
        expect(proposal.getByText(term)).toBeTruthy();
      }
    }
  });

  it('keeps a supplier’s whole rule label and any separate note', () => {
    const rule = '供应 A. Confirm or discard it. & B $t(status.pending)';
    const { review, order } = lastLook('ASK', rule);
    render(alert('Additional freight terms apply.', [review, order]));
    expect(screen.getByTestId('artifact-proactive-opportunity').textContent).toContain(rule);
    expect(screen.queryByText(review.headline)).toBeNull();
    expect(screen.getByText('Additional freight terms apply.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: i18n.t('desk:proposal.draftOffer') })).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:proposal.awaitingReview'))).toBeTruthy();
  });

  it('keeps custom or uncertain Last Look alerts verbatim', () => {
    const { review, order } = lastLook();
    const { rerender } = render(alert(review.summary, [review]));
    const cases: [ProactiveOpportunityArtifact, ...DeskArtifact[]][] = [
      [review],
      [review, { ...order, proposal_id: 'other' }],
      [review, { ...order, source_text: order.source_text.replace('methanol', 'methanol 2') }],
      [review, { ...order, limit_price_usd: '905.26' }],
      [review, { ...order, quantity_mt: '250.50' }],
      [review, { ...order, side: 'ASK' }],
      [review, { ...order, delivery_point: 'Rotterdam' }],
      [review, { ...order, availability_window: '2027-02' }],
      [{ ...review, summary: review.summary.replace('250.5', '250.50') },
        { ...order, quantity_mt: '250.50', source_text: order.source_text.replace('250.5', '250.50') }],
      [review, order, { ...order, artifact_id: 'other' }],
      [{ ...review, trigger_kind: 'price_below' }, order],
      [{ ...review, headline: 'Check the delivery date first' }, order],
      [{ ...review, summary: review.summary + ' Freight excluded.' }, order],
      [{ ...review, summary: review.summary.replace('250.5', '250.6') }, order],
      [{ ...review, provenance: 'DEMO' }, order],
      [{ ...review, savings_usd_per_mt: '1.00' }, order],
    ];
    for (const cards of cases) {
      rerender(alert(cards[0].summary, cards));
      const notice = within(screen.getByTestId('artifact-proactive-opportunity'));
      expect(notice.getByText(cards[0].headline)).toBeTruthy();
      expect(notice.getByText(cards[0].summary)).toBeTruthy();
    }
  });

  it('points to Orders only when the recommended proposal is absent from this alert', () => {
    const order = orderProposal();
    const review = {
      ...opportunity, trigger_kind: 'mandate_last_look', headline: 'Last-Look approval needed',
      summary: 'Confirm or discard this order.', recommended_proposal_id: order.proposal_id,
    };
    const hint = i18n.t('desk:opportunity.proposalReady');
    const { rerender } = render(alert(review.summary, [review, order]));
    expect(screen.getByRole('button', { name: i18n.t('desk:actions.reviewAndConfirm') })).toBeTruthy();
    expect(screen.queryByText(hint)).toBeNull();
    rerender(alert(review.summary, [orderProposal({ status: 'rejected' }), review]));
    expect(screen.getByText(i18n.t('desk:status.rejected'))).toBeTruthy();
    expect(screen.queryByText(hint)).toBeNull();
    rerender(alert(review.summary, [review, orderProposal({ proposal_id: 'other' })]));
    expect(screen.getByText(hint)).toBeTruthy();
    rerender(alert(review.summary, [review]));
    expect(screen.getByText(hint)).toBeTruthy();
  });
});
