import { describe, expect, it } from 'vitest';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../services/authToken';
import { createLadderStatusStore, deskLadderStatus } from '../ladderStatus';
import { ladderProposal, proposalRow } from './fixtures';

const ladderRows = () => ladderProposal().rows;
const storedRow = (id: string, status: 'pending' | 'confirmed' = 'pending') => ({
  ...proposalRow(id),
  ladder_group_id: 'ladder-1',
  status,
});

describe('ladder status store', () => {
  it('resolves an unknown status from fetched proposals that include every row', () => {
    const store = createLadderStatusStore();
    store.set('ladder-1', { rows: ladderRows(), statusUnknown: true });

    store.applyProposals([
      storedRow('ladder-row-1', 'confirmed'),
      storedRow('ladder-row-2'),
      storedRow('ladder-row-3', 'confirmed'),
    ]);

    const status = store.get('ladder-1');
    expect(status?.statusUnknown).toBe(false);
    expect(status?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'confirmed']);
  });

  it('keeps the status unknown when fetched proposals miss a row', () => {
    const store = createLadderStatusStore();
    const unknown = { rows: ladderRows(), statusUnknown: true };
    store.set('ladder-1', unknown);

    store.applyProposals([storedRow('ladder-row-1', 'confirmed'), storedRow('ladder-row-2')]);

    expect(store.get('ladder-1')).toBe(unknown);
  });

  it('does not add a ladder that no card has recorded', () => {
    const store = createLadderStatusStore();

    store.applyProposals([storedRow('ladder-row-1')]);

    expect(store.get('ladder-1')).toBeUndefined();
  });

  it.each(['verdaxis:auth-logout', AUTH_IDENTITY_CHANGED_EVENT])('forgets every ladder on %s', (event) => {
    deskLadderStatus.set('ladder-1', { rows: ladderRows(), statusUnknown: true });

    window.dispatchEvent(new CustomEvent(event));

    expect(deskLadderStatus.get('ladder-1')).toBeUndefined();
  });
});
