import type { BidExecution, DeskProposal, OrderProposalArtifact } from './deskTypes';
import { sameTerms } from './proposalTerms';
import { utcInstant } from './utcInstant';

// Quantities and prices are in hundredths. Their product can contain a
// fraction of a cent, including when the displayed average rounds up.
function units(value: unknown, digits: number, minimum = 0) {
  if (typeof value !== 'string' || !/^\d{1,16}(\.\d{1,4})?$/.test(value)) return null;
  const [whole, part = ''] = value.split('.');
  if (part.length > digits || part.length < minimum) return null;
  return BigInt(whole + part.padEnd(digits, '0'));
}

/** A receipt proves placement. Only a consistent trade snapshot can prove a match. */
export function bidExecution(
  card: OrderProposalArtifact, orderId: string, proposal: DeskProposal,
): BidExecution | undefined {
  const row = proposal?.execution;
  if (!row || !orderId || card.side !== 'BID' || (card.order_id && card.order_id !== orderId)
    || proposal.id !== card.proposal_id || proposal.status !== 'confirmed' || proposal.order_id !== orderId
    || proposal.kind !== 'single_order' || proposal.ladder_group_id != null || proposal.ladder_row_index != null
    || proposal.order_recovery_required || !sameTerms(card, proposal)
    || row.order_id !== orderId || !utcInstant(row.as_of)
    || !['OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'EXPIRED'].includes(row.order_status)
    || !Number.isSafeInteger(row.order_version) || row.order_version <= 0
    || !Number.isSafeInteger(row.trade_count) || row.trade_count < 0) return;

  const limit = units(card.limit_price_usd, 2);
  const ordered = units(card.quantity_mt, 2);
  const matched = units(row.matched_quantity_mt, 2);
  const pending = units(row.pending_quantity_mt, 2);
  const remaining = units(row.remaining_quantity_mt, 2);
  const cost = units(row.matched_value_usd, 4, 2);
  if (!limit || !ordered || matched === null || pending === null || remaining === null || cost === null
    || matched + pending + remaining !== ordered || BigInt(row.trade_count) > matched
    || (row.order_status === 'FILLED' && remaining > 0n)
    || (row.order_status === 'OPEN' && remaining !== ordered)
    || (row.order_status === 'PARTIALLY_FILLED' && (!remaining || remaining === ordered))) return;

  if (!matched) {
    if (cost || row.trade_count || row.average_price_usd_per_mt !== null || row.below_limit_usd !== null) return;
  } else {
    const difference = matched * limit - cost;
    const average = (2n * cost + matched) / (2n * matched);
    if (!row.trade_count || cost < matched || difference < 0n
      || average !== units(row.average_price_usd_per_mt, 2, 2)
      || (difference ? units(row.below_limit_usd, 4, 2) !== difference : row.below_limit_usd !== null)) return;
  }
  return row;
}
