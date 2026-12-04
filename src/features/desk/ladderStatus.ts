// The last known status of each ladder that a Desk card has shown.
//
// A tab switch unmounts the Desk thread, and the thread renders each ladder
// card again from its original artifact. Without this store, a card would then
// forget that a confirm-all ended with an unknown outcome and offer the stale
// terms of every row again. The store keeps the reconciled rows and the
// "status unknown" guard of each ladder until a successful status read
// replaces them. It holds one signed-in user's data, so it forgets every
// ladder on sign-out and on an identity change.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskProposal, LadderProposalRow } from './api/deskTypes';

export interface LadderStatus {
  rows: LadderProposalRow[];
  /**
   * True when a confirm-all failed after its request was sent and the stored
   * status of the rows could not be read again. Another confirmation then
   * waits for a successful refresh.
   */
  statusUnknown: boolean;
}

export interface LadderStatusStore {
  get: (ladderGroupId: string) => LadderStatus | undefined;
  set: (ladderGroupId: string, status: LadderStatus) => void;
  /** Applies already-fetched proposals to the ladders that the store holds. */
  applyProposals: (proposals: DeskProposal[]) => void;
  subscribe: (listener: () => void) => () => void;
  clear: () => void;
}

/**
 * The rows with the status that the server stores now. Terms do not change
 * after a proposal is made, so only the status and the order move. Returns
 * null when the proposals do not include every row: the status of that row is
 * unknown.
 */
export function applyStoredStatus(rows: LadderProposalRow[], proposals: DeskProposal[]): LadderProposalRow[] | null {
  const stored = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const refreshedRows: LadderProposalRow[] = [];
  for (const row of rows) {
    const proposal = stored.get(row.proposal_id);
    if (!proposal) return null;
    refreshedRows.push({
      ...row,
      status: proposal.status,
      order_id: proposal.order_id ?? row.order_id ?? null,
      error_message: proposal.status === 'pending' ? row.error_message : null,
    });
  }
  return refreshedRows;
}

export function createLadderStatusStore(): LadderStatusStore {
  const statusByLadder = new Map<string, LadderStatus>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    get: (ladderGroupId) => statusByLadder.get(ladderGroupId),
    set: (ladderGroupId, status) => {
      statusByLadder.set(ladderGroupId, status);
      notify();
    },
    applyProposals: (proposals) => {
      let changed = false;
      for (const [ladderGroupId, status] of statusByLadder) {
        const refreshedRows = applyStoredStatus(status.rows, proposals);
        // A partial list leaves the ladder as it is: a missing row's status is unknown.
        if (!refreshedRows) continue;
        statusByLadder.set(ladderGroupId, { rows: refreshedRows, statusUnknown: false });
        changed = true;
      }
      if (changed) notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => {
      if (statusByLadder.size === 0) return;
      statusByLadder.clear();
      notify();
    },
  };
}

/** The store that the Desk shares across its tabs for the signed-in user. */
export const deskLadderStatus = createLadderStatusStore();

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, deskLadderStatus.clear);
  }
}
