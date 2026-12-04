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

  it('accepts an artifact type that this client does not know; the renderer shows nothing for it', () => {
    expect(isValidDeskArtifact({ artifact_type: 'future_card', artifact_id: 'f-1' })).toBe(true);
  });
});
