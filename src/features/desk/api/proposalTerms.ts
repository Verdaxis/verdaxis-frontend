import type { DeskProposal, OrderProposalArtifact } from './deskTypes';

// The card and proposal routes use the same exact decimal strings.
// A status check must never enable a different order from the one shown.
type OrderTerms = OrderProposalArtifact | DeskProposal;
export function sameTerms(card: OrderTerms, proposal: OrderTerms): boolean {
  return card.side === proposal.side && card.market_product === proposal.market_product
    && card.delivery_point === proposal.delivery_point && card.availability_window === proposal.availability_window
    && card.quantity_mt === proposal.quantity_mt
    && (card.limit_price_usd ?? null) === (proposal.limit_price_usd ?? null)
    && (card.total_value_usd ?? null) === (proposal.total_value_usd ?? null)
    && (card.expires_at ?? null) === (proposal.expires_at ?? null)
    && (card.compliance_profile_label ?? null) === (proposal.compliance_profile_label ?? null);
}
