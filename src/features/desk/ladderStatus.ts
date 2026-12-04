// The last known status of each ladder that a Desk card has shown.
//
// A tab switch unmounts the Desk thread, and the thread renders each ladder
// card again from its original artifact. Without this store, a card would then
// forget that a confirm-all ended with an unknown outcome and offer the stale
// terms of every row again. The store keeps the reconciled rows and the
// "status unknown" guard of each ladder until a successful status read
// replaces them. It also marks a confirm-all that is still running, so a card
// mounted again cannot start a second one. A card also tracks its ladder when
// it mounts, so a status change that the live feed reports, for example a row
// confirmed on another device, reaches a card whose ladder was never confirmed
// here. A change that arrives before any card shows its ladder is kept and
// applied when one does. The store holds one signed-in user's data, so it
// forgets every ladder on sign-out and on an identity change.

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
  /**
   * True from the moment a confirm-all starts until it and the status read
   * after a failure end. A card mounted again in this time must not start a
   * second confirm-all of the same rows.
   */
  inFlight: boolean;
}

/** The outcome of a confirm-all, recorded when it ends. */
export type LadderOutcome = Pick<LadderStatus, 'rows' | 'statusUnknown'>;

/**
 * The right to run the one confirm-all of a ladder. Call exactly one method.
 * After the store is cleared, for example on sign-out, both do nothing.
 */
export interface LadderConfirmClaim {
  /** Records the outcome and ends the confirm-all. */
  finish: (outcome: LadderOutcome) => void;
  /** Ends a confirm-all whose request was not sent; the rows stay as they were. */
  release: () => void;
}

/**
 * Taken by `beginRead` immediately before a request for proposals starts.
 * It lets `applyProposals` find out what happened while the request was on
 * its way.
 */
export interface LadderRead {
  /** Orders the reads: a later read has a larger number. */
  readSeq: number;
  /** The number of the latest local change when the read started. */
  localMutationSeq: number;
}

export interface LadderStatusStore {
  get: (ladderGroupId: string) => LadderStatus | undefined;
  /**
   * Starts a confirm-all of the ladder. Returns null when one is already
   * running. `rows` are the rows the card shows, recorded if the store does
   * not hold the ladder yet.
   */
  beginConfirm: (ladderGroupId: string, rows: LadderProposalRow[]) => LadderConfirmClaim | null;
  /**
   * Records a ladder that a card shows, with the rows of its artifact, so
   * later reads update it. Status changes that the store already received
   * for its rows are applied at once. A ladder that the store holds stays as
   * it is.
   */
  track: (ladderGroupId: string, rows: LadderProposalRow[]) => void;
  /**
   * Starts a read of the proposals. Call it immediately before the request
   * starts, and give the result to `applyProposals` with the response.
   */
  beginRead: () => LadderRead;
  /**
   * Applies fetched proposals to the ladders that the store holds. A ladder
   * stays as it is when its confirm-all is running, when it changed locally
   * after the read started, or when it shows a read that started later: in
   * each case the proposals are older than what the store knows. Proposals
   * that miss a row of a ladder update the rows that they include, but do not
   * settle an unknown status.
   */
  applyProposals: (proposals: DeskProposal[], read: LadderRead) => void;
  subscribe: (listener: () => void) => () => void;
  clear: () => void;
}

/** The rows after a read, and how many of them the read included. */
interface StoredStatusMerge {
  rows: LadderProposalRow[];
  includedRowCount: number;
  missingRowCount: number;
}

/**
 * Copies the status that the server stores now onto each row that the
 * proposals include. Terms do not change after a proposal is made, so only
 * the status and the order move. A row that the proposals miss stays as it is.
 */
function mergeStoredStatus(rows: LadderProposalRow[], proposals: DeskProposal[]): StoredStatusMerge {
  const stored = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  let includedRowCount = 0;
  const mergedRows = rows.map((row) => {
    const proposal = stored.get(row.proposal_id);
    if (!proposal) return row;
    includedRowCount += 1;
    return {
      ...row,
      status: proposal.status,
      order_id: proposal.order_id ?? row.order_id ?? null,
      error_message: proposal.status === 'pending' ? row.error_message : null,
    };
  });
  return { rows: mergedRows, includedRowCount, missingRowCount: rows.length - includedRowCount };
}

/**
 * The rows with the status that the server stores now. Returns null when the
 * proposals do not include every row: the status of that row is unknown.
 */
export function applyStoredStatus(rows: LadderProposalRow[], proposals: DeskProposal[]): LadderProposalRow[] | null {
  const merge = mergeStoredStatus(rows, proposals);
  return merge.missingRowCount === 0 ? merge.rows : null;
}

interface LadderEntry {
  status: LadderStatus;
  /** The local change number of the last confirm-all start or end of this ladder. */
  lastLocalMutationSeq: number;
  /** The read number of the last read applied to this ladder, or 0 when none was. */
  lastAppliedReadSeq: number;
  /** Identifies the running confirm-all, or null when none runs. */
  confirmToken: symbol | null;
}

/** The newest stored state of a ladder row, and the read that brought it. */
interface ReadProposal {
  proposal: DeskProposal;
  readSeq: number;
}

export function createLadderStatusStore(): LadderStatusStore {
  const entries = new Map<string, LadderEntry>();
  // The newest state of every ladder row that a read included, also of a
  // ladder that no card shows yet, by proposal ID.
  const readRows = new Map<string, ReadProposal>();
  const listeners = new Set<() => void>();
  // Two separate counters. A local change, such as the start or end of a
  // confirm-all, increases `localMutationSeq`, so a response can tell whether
  // a ladder changed after its request started. Each read increases
  // `nextReadSeq`, so of two reads that started without a local change between
  // them, the later one wins. Applying a read is not a local change: it must
  // not make a later read look older than the ladder.
  let localMutationSeq = 0;
  let nextReadSeq = 0;
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** Writes a local change to a ladder. A new status object lets React see it. */
  const writeLocal = (ladderGroupId: string, status: LadderStatus, confirmToken: symbol | null) => {
    localMutationSeq += 1;
    entries.set(ladderGroupId, {
      status,
      lastLocalMutationSeq: localMutationSeq,
      lastAppliedReadSeq: entries.get(ladderGroupId)?.lastAppliedReadSeq ?? 0,
      confirmToken,
    });
  };

  /** True when the read is older than what the store knows about the ladder. */
  const isStale = (entry: LadderEntry, read: LadderRead) => (
    entry.confirmToken !== null
    || entry.lastLocalMutationSeq > read.localMutationSeq
    || entry.lastAppliedReadSeq > read.readSeq
  );

  /** Keeps the ladder rows of a read, unless a later read already brought a row. */
  const recordReadRows = (proposals: DeskProposal[], read: LadderRead) => {
    for (const proposal of proposals) {
      if (!proposal.ladder_group_id) continue;
      const known = readRows.get(proposal.id);
      if (known && known.readSeq > read.readSeq) continue;
      readRows.set(proposal.id, { proposal, readSeq: read.readSeq });
    }
  };

  /** Ends the confirm-all that `token` identifies, unless the store forgot it. */
  const endConfirm = (ladderGroupId: string, token: symbol, outcome?: LadderOutcome) => {
    const entry = entries.get(ladderGroupId);
    if (entry?.confirmToken !== token) return;
    const { rows, statusUnknown } = outcome ?? entry.status;
    writeLocal(ladderGroupId, { rows, statusUnknown, inFlight: false }, null);
    notify();
  };

  return {
    get: (ladderGroupId) => entries.get(ladderGroupId)?.status,
    beginConfirm: (ladderGroupId, rows) => {
      const entry = entries.get(ladderGroupId);
      if (entry?.confirmToken) return null;
      const token = Symbol(ladderGroupId);
      const known = entry?.status ?? { rows, statusUnknown: false };
      writeLocal(ladderGroupId, { ...known, inFlight: true }, token);
      notify();
      return {
        finish: (outcome) => endConfirm(ladderGroupId, token, outcome),
        release: () => endConfirm(ladderGroupId, token),
      };
    },
    track: (ladderGroupId, rows) => {
      if (entries.has(ladderGroupId)) return;
      // A row that is no longer pending is final, so only a pending row takes a status from a read.
      const known = rows.flatMap((row) => (row.status === 'pending' ? readRows.get(row.proposal_id) ?? [] : []));
      const merge = mergeStoredStatus(rows, known.map((entry) => entry.proposal));
      entries.set(ladderGroupId, {
        status: { rows: merge.rows, statusUnknown: false, inFlight: false },
        // Tracking is not a local change: a read that started earlier still applies.
        lastLocalMutationSeq: 0,
        lastAppliedReadSeq: Math.max(0, ...known.map((entry) => entry.readSeq)),
        confirmToken: null,
      });
      notify();
    },
    beginRead: () => {
      nextReadSeq += 1;
      return { readSeq: nextReadSeq, localMutationSeq };
    },
    applyProposals: (proposals, read) => {
      recordReadRows(proposals, read);
      let changed = false;
      for (const [ladderGroupId, entry] of entries) {
        if (isStale(entry, read)) continue;
        const merge = mergeStoredStatus(entry.status.rows, proposals);
        // A list without a row of the ladder tells nothing about it.
        if (merge.includedRowCount === 0) continue;
        // A list that misses a row still shows the rows that it includes, and
        // it is newer than every read that started before it. It cannot settle
        // an unknown status, because the status of the missing row is still
        // unknown. Recording its read number makes the store refuse an older
        // complete list, which would otherwise settle the status with stale rows.
        const settlesStatus = merge.missingRowCount === 0;
        entries.set(ladderGroupId, {
          status: {
            rows: merge.rows,
            statusUnknown: settlesStatus ? false : entry.status.statusUnknown,
            inFlight: false,
          },
          lastLocalMutationSeq: entry.lastLocalMutationSeq,
          lastAppliedReadSeq: read.readSeq,
          confirmToken: null,
        });
        changed = true;
      }
      if (changed) notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear: () => {
      readRows.clear();
      if (entries.size === 0) return;
      entries.clear();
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
