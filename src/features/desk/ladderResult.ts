import type { DeskProposal, LadderConfirmResult, LadderProposalArtifact, LadderProposalRow } from './api/deskTypes';
import { compareDecimals, sumLadderValueUsd } from './format';

const sameAmount = (actual: unknown, expected: string) => (
  typeof actual === 'string' && compareDecimals(actual, expected) === 0
);

function sameMarket(expected: LadderProposalArtifact, actual: LadderProposalArtifact | DeskProposal) {
  return actual.ladder_group_id === expected.ladder_group_id
    && actual.side === expected.side && actual.market_product === expected.market_product
    && actual.delivery_point === expected.delivery_point
    && (actual.compliance_profile_label ?? null) === (expected.compliance_profile_label ?? null);
}

function matchesRow(
  expected: LadderProposalRow,
  actual: LadderProposalRow | DeskProposal,
  actualValue: unknown,
) {
  if (actual.availability_window !== expected.availability_window
    || !sameAmount(actual.quantity_mt, expected.quantity_mt)
    || !sameAmount(actual.limit_price_usd, expected.limit_price_usd)
    || !sameAmount(actualValue, expected.value_usd)) return false;
  switch (actual.status) {
    case 'confirmed':
    case 'auto_executed':
      return typeof actual.order_id === 'string' && actual.order_id.trim().length > 0;
    case 'pending':
    case 'expired':
    case 'rejected':
      return actual.order_id == null;
    default:
      return false;
  }
}

/** A history replacement under the same group ID must preserve the reviewed terms. */
export function sameLadderTerms(reviewed: LadderProposalArtifact, latest: LadderProposalArtifact) {
  return sameMarket(reviewed, latest) && reviewed.rows.length === latest.rows.length
    && reviewed.draft_count === latest.draft_count && sameAmount(latest.price_step_usd, reviewed.price_step_usd)
    && sameAmount(latest.total_quantity_mt, reviewed.total_quantity_mt)
    && sameAmount(latest.total_value_usd, reviewed.total_value_usd)
    && reviewed.rows.every((row, index) => {
      const current = latest.rows[index];
      return current.proposal_id === row.proposal_id && matchesRow(row, current, current.value_usd);
    });
}

function sameStoredIdentity(artifact: LadderProposalArtifact, proposal: DeskProposal, index: number) {
  return proposal.kind === 'order_ladder' && proposal.ladder_row_index === index
    && proposal.id === artifact.rows[index].proposal_id && sameMarket(artifact, proposal);
}

export interface LadderTermChange {
  proposalId: string;
  field: 'quantity' | 'price' | 'both';
}

/** Describe a mismatch without adopting the new terms or treating them as settled. */
export function changedStoredTerm(artifact: LadderProposalArtifact, proposal: DeskProposal): LadderTermChange | undefined {
  const index = artifact.rows.findIndex((row) => row.proposal_id === proposal.id);
  const row = artifact.rows[index];
  const { quantity_mt, limit_price_usd } = proposal;
  if (!row || !artifact.ladder_group_id?.trim() || !row.proposal_id?.trim() || !row.availability_window?.trim()
    || !sameStoredIdentity(artifact, proposal, index) || row.status !== 'pending' || row.order_id != null
    || row.availability_window !== proposal.availability_window || proposal.status !== 'pending' || proposal.order_id != null
    || typeof quantity_mt !== 'string' || typeof limit_price_usd !== 'string'
    || compareDecimals(quantity_mt, '0') !== 1 || compareDecimals(limit_price_usd, '0') !== 1) return;
  const total = sumLadderValueUsd([{ quantity_mt, limit_price_usd }]);
  if (total === null || !sameAmount(proposal.total_value_usd, total)) return;
  const quantity = compareDecimals(quantity_mt, row.quantity_mt);
  const price = compareDecimals(limit_price_usd, row.limit_price_usd);
  if (quantity === null || price === null || (!quantity && !price)) return;
  return { proposalId: row.proposal_id, field: quantity && price ? 'both' : quantity ? 'quantity' : 'price' };
}

/** Expiry is projected from a pending proposal, even while placement commits. */
export function settlesExpiry(row: LadderProposalRow, next: LadderProposalRow | DeskProposal) {
  return row.status === 'expired' && row.order_id == null
    && (next.status === 'confirmed' || next.status === 'auto_executed')
    && typeof next.order_id === 'string' && Boolean(next.order_id.trim());
}

/** Status reads may be partial and unsorted. Never use one group's terms for another. */
export function matchesStoredRow(artifact: LadderProposalArtifact, proposal: DeskProposal, index: number) {
  const row = artifact.rows[index];
  if (row.status !== 'pending' && row.status !== 'unknown' && !settlesExpiry(row, proposal)
    && (proposal.status !== row.status || (row.order_id != null && proposal.order_id !== row.order_id))) return false;
  return sameStoredIdentity(artifact, proposal, index)
    && matchesRow(row, proposal, proposal.total_value_usd);
}

/**
 * A fresh artifact contains the full group, but only attempted rows have
 * outcomes. Keep the reviewed order and exact decimal text. A conflict needs
 * a status read before another group-wide confirmation.
 */
export function applyConfirmResult(
  artifact: LadderProposalArtifact,
  reviewed: LadderProposalRow[],
  result: LadderConfirmResult,
): LadderProposalRow[] | null {
  const fresh = result.artifact;
  if (result.ladder_group_id !== artifact.ladder_group_id || fresh?.artifact_type !== 'ladder_proposal'
    || !sameMarket(artifact, fresh) || !Array.isArray(fresh.rows) || !Array.isArray(result.rows)
    || result.rows.length > reviewed.length || result.rows.some((outcome) => !outcome?.proposal_id)
    || fresh.rows.length !== reviewed.length || fresh.draft_count !== reviewed.length
    || !sameAmount(fresh.total_quantity_mt, artifact.total_quantity_mt)
    || !sameAmount(fresh.total_value_usd, artifact.total_value_usd)
    // confirm_ladder rebuilds the step from the first two prices, or zero for one row.
    || !sameAmount(fresh.price_step_usd, reviewed.length === 1 ? '0' : artifact.price_step_usd)) return null;

  const outcomes = new Map(result.rows.map((outcome) => [outcome.proposal_id, outcome]));
  const confirmed = result.rows.filter((outcome) => outcome.status === 'confirmed').length;
  if (outcomes.size !== result.rows.length || confirmed !== result.confirmed_count
    || result.failed_count !== result.rows.length - confirmed) return null;
  const rows: LadderProposalRow[] = [];
  for (const [index, row] of reviewed.entries()) {
    const next = fresh.rows[index];
    const outcome = outcomes.get(row.proposal_id);
    if (next?.proposal_id !== row.proposal_id || !matchesRow(row, next, next.value_usd)) return null;
    if (row.status !== 'pending' && (outcome || row.status !== next.status
      || (row.order_id != null && row.order_id !== next.order_id))) return null;
    if (outcome) {
      outcomes.delete(row.proposal_id);
      if (outcome.status === 'confirmed') {
        if (next.status !== 'confirmed' || outcome.order_id !== next.order_id
          || outcome.error_code != null || outcome.error_message != null) return null;
      } else if (outcome.status !== 'failed' || outcome.order_id != null
        || (outcome.error_code != null && typeof outcome.error_code !== 'string')
        || (outcome.error_message != null && typeof outcome.error_message !== 'string')) return null;
    } else if (next.status === 'pending') return null;

    rows.push({
      ...row,
      status: next.status,
      order_id: next.order_id ?? null,
      // Retain only what the card needs to explain a refusal or an unknown outcome.
      error_code: next.status === 'pending' ? outcome?.error_code || 'UNKNOWN' : null,
      error_message: null,
    });
  }
  return outcomes.size === 0 ? rows : null;
}
