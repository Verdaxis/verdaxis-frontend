import { describe, expect, it } from 'vitest';
import { isValidDeskArtifact } from '../artifactValidation';
import { ladderProposal, mandateProposal, orderProposal } from '../../__tests__/fixtures';

describe('isValidDeskArtifact', () => {
  it('accepts each artifact with the fields that its card reads', () => {
    expect(isValidDeskArtifact(orderProposal())).toBe(true);
    expect(isValidDeskArtifact(ladderProposal())).toBe(true);
    expect(isValidDeskArtifact(mandateProposal())).toBe(true);
  });

  it('refuses an artifact without a type or an ID', () => {
    expect(isValidDeskArtifact({ artifact_type: 'order_proposal', proposal_id: 'p-1' })).toBe(false);
    expect(isValidDeskArtifact({ artifact_id: 'a-1' })).toBe(false);
    expect(isValidDeskArtifact(null)).toBe(false);
    expect(isValidDeskArtifact([])).toBe(false);
  });

  it('refuses a known artifact whose card would crash on it', () => {
    expect(isValidDeskArtifact({ ...ladderProposal(), rows: [{ proposal_id: 'x' }] })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), proposal_id: 7 })).toBe(false);
    expect(isValidDeskArtifact({ artifact_type: 'execution_receipt', artifact_id: 'r-1' })).toBe(false);
  });

  it('drops a proposal whose card would call a string method on a number', () => {
    expect(isValidDeskArtifact({ ...orderProposal(), quantity_mt: 500 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), side: 1 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), market_product: null })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), delivery_point: undefined })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), availability_window: 202702 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), limit_price_usd: 748 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), total_value_usd: 1870000 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), expires_at: 0 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), status: 3 })).toBe(false);

    expect(isValidDeskArtifact({ ...ladderProposal(), ladder_group_id: 9 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), side: null })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), market_product: 30 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), delivery_point: {} })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), price_step_usd: 2.5 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), total_quantity_mt: 3000 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), compliance_profile_label: 7 })).toBe(false);
    const rows = ladderProposal().rows;
    expect(isValidDeskArtifact({ ...ladderProposal(), rows: [{ ...rows[0], error_message: 404 }] })).toBe(false);
  });

  it('accepts a proposal whose optional fields are null or absent', () => {
    const { limit_price_usd: _price, total_value_usd: _total, expires_at: _expires, ...bare } = orderProposal();
    expect(isValidDeskArtifact(bare)).toBe(true);
    expect(isValidDeskArtifact({ ...orderProposal(), limit_price_usd: null, order_id: null })).toBe(true);
    expect(isValidDeskArtifact({ ...ladderProposal(), compliance_profile_label: null })).toBe(true);
  });

  it('accepts an artifact type that this client does not know; the renderer shows nothing for it', () => {
    expect(isValidDeskArtifact({ artifact_type: 'future_card', artifact_id: 'f-1' })).toBe(true);
  });
});
