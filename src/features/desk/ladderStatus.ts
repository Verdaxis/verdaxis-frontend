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
import type { DeskApi } from './api/deskApi';
import type { DeskProposal, LadderProposalRow } from './api/deskTypes';

/** The largest page of proposals that the server returns. */
export const PROPOSAL_PAGE_LIMIT = 200;

/**
 * Reads the stored proposals of one ladder. The ladder filter returns its rows
 * even when the ladder is older than the newest page. A server without the
 * filter answers with the newest page, so only this ladder's rows are kept; a
 * caller treats a missing row as unknown. The request starts synchronously.
 */
export async function readLadderProposals(api: Pick<DeskApi, 'proposals'>, ladderGroupId: string): Promise<DeskProposal[]> {
  const proposals = await api.proposals.list({ ladder_group_id: ladderGroupId, limit: PROPOSAL_PAGE_LIMIT });
  return proposals.filter((proposal) => proposal.ladder_group_id === ladderGroupId);
}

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
  /**
   * Ends a confirm-all whose request was not sent. Nothing changed locally, so
   * the ladder takes the row updates that reads brought while it ran.
   */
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
  /** The ladders that the store holds: each one that a card has shown or confirmed. */
  ladderIds: () => string[];
  /**
   * Starts a read of the proposals. Call it immediately before the request
   * starts, and give the result to `applyProposals` with the response.
   */
  beginRead: () => LadderRead;
  /**
   * Applies fetched proposals to the ladders that the store holds. A ladder
   * stays as it is when its confirm-all is running or when it changed locally
   * after the read started. A row stays as it is when a read that started
   * later already updated it. In each case the proposals are older than what
   * the store knows. Proposals that miss a row of a ladder update the rows
   * that they include, but do not settle an unknown status.
   */
  applyProposals: (proposals: DeskProposal[], read: LadderRead) => void;
  subscribe: (listener: () => void) => () => void;
  clear: () => void;
}

/**
 * The row with the status that the server stores now. Terms do not change
 * after a proposal is made, so only the status and the order move.
 */
function withStoredStatus(row: LadderProposalRow, proposal: DeskProposal): LadderProposalRow {
  return {
    ...row,
    status: proposal.status,
    order_id: proposal.order_id ?? row.order_id ?? null,
    error_message: proposal.status === 'pending' ? row.error_message : null,
  };
}

/**
 * The rows with the status that the server stores now. Returns null when the
 * proposals do not include every row: the status of that row is unknown.
 */
export function applyStoredStatus(rows: LadderProposalRow[], proposals: DeskProposal[]): LadderProposalRow[] | null {
  const stored = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  if (!rows.every((row) => stored.has(row.proposal_id))) return null;
  return rows.map((row) => withStoredStatus(row, stored.get(row.proposal_id) as DeskProposal));
}

interface LadderEntry {
  status: LadderStatus;
  /** The local change number of the last confirm-all start or end of this ladder. */
  lastLocalMutationSeq: number;
  /**
   * The value of `lastLocalMutationSeq` before the running confirm-all
   * started. A confirm-all that was not sent changed nothing, so its release
   * goes back to it.
   */
  localMutationSeqBeforeConfirm: number;
  /**
   * The read number of the last read applied to each row, by proposal ID. A
   * row without one has taken no read. Per row, so that a newer read of one
   * row does not hide an older read of another row.
   */
  rowReadSeqs: ReadonlyMap<string, number>;
  /** Identifies the running confirm-all, or null when none runs. */
  confirmToken: symbol | null;
}

/** The newest stored state of a ladder row, and the read that brought it. */
interface ReadProposal {
  proposal: DeskProposal;
  read: LadderRead;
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

  /** True when the read started before a local change of the ladder, or while its confirm-all runs. */
  const isStale = (entry: LadderEntry, read: LadderRead) => (
    entry.confirmToken !== null || entry.lastLocalMutationSeq > read.localMutationSeq
  );

  /** Keeps the ladder rows of a read, unless a later read already brought a row. */
  const recordReadRows = (proposals: DeskProposal[], read: LadderRead) => {
    for (const proposal of proposals) {
      if (!proposal.ladder_group_id) continue;
      const known = readRows.get(proposal.id);
      if (known && known.read.readSeq > read.readSeq) continue;
      readRows.set(proposal.id, { proposal, read });
    }
  };

  /**
   * The ladder rows with each newest kept read that `accepts` allows and that
   * is newer than the read the row took last. A new map lets the entry change
   * without a write to the old one.
   */
  const withKeptReads = (
    rows: LadderProposalRow[],
    rowReadSeqs: ReadonlyMap<string, number>,
    accepts: (row: LadderProposalRow, kept: ReadProposal) => boolean,
  ) => {
    const nextReadSeqs = new Map(rowReadSeqs);
    const nextRows = rows.map((row) => {
      const kept = readRows.get(row.proposal_id);
      if (!kept || !accepts(row, kept) || kept.read.readSeq <= (rowReadSeqs.get(row.proposal_id) ?? 0)) return row;
      nextReadSeqs.set(row.proposal_id, kept.read.readSeq);
      return withStoredStatus(row, kept.proposal);
    });
    return { rows: nextRows, rowReadSeqs: nextReadSeqs };
  };

  /** Records the outcome of the confirm-all that `token` identifies, unless the store forgot it. */
  const finishConfirm = (ladderGroupId: string, token: symbol, outcome: LadderOutcome) => {
    const entry = entries.get(ladderGroupId);
    if (entry?.confirmToken !== token) return;
    localMutationSeq += 1;
    entries.set(ladderGroupId, {
      status: { rows: outcome.rows, statusUnknown: outcome.statusUnknown, inFlight: false },
      lastLocalMutationSeq: localMutationSeq,
      localMutationSeqBeforeConfirm: localMutationSeq,
      rowReadSeqs: entry.rowReadSeqs,
      confirmToken: null,
    });
    notify();
  };

  /**
   * Ends the confirm-all that `token` identifies without an outcome, unless
   * the store forgot it. Its request was not sent, so the ladder goes back to
   * its local state before the confirm-all, and a read that started after
   * that state applies: both the reads that arrived while the confirm-all ran
   * and the reads that arrive later.
   */
  const releaseConfirm = (ladderGroupId: string, token: symbol) => {
    const entry = entries.get(ladderGroupId);
    if (entry?.confirmToken !== token) return;
    const localSeq = entry.localMutationSeqBeforeConfirm;
    const merged = withKeptReads(entry.status.rows, entry.rowReadSeqs, (_row, kept) => (
      kept.read.localMutationSeq >= localSeq
    ));
    entries.set(ladderGroupId, {
      status: { rows: merged.rows, statusUnknown: entry.status.statusUnknown, inFlight: false },
      lastLocalMutationSeq: localSeq,
      localMutationSeqBeforeConfirm: localSeq,
      rowReadSeqs: merged.rowReadSeqs,
      confirmToken: null,
    });
    notify();
  };

  return {
    get: (ladderGroupId) => entries.get(ladderGroupId)?.status,
    beginConfirm: (ladderGroupId, rows) => {
      const entry = entries.get(ladderGroupId);
      if (entry?.confirmToken) return null;
      const token = Symbol(ladderGroupId);
      const known = entry?.status ?? { rows, statusUnknown: false };
      const localSeqBefore = entry?.lastLocalMutationSeq ?? 0;
      localMutationSeq += 1;
      entries.set(ladderGroupId, {
        status: { ...known, inFlight: true },
        lastLocalMutationSeq: localMutationSeq,
        localMutationSeqBeforeConfirm: localSeqBefore,
        rowReadSeqs: entry?.rowReadSeqs ?? new Map(),
        confirmToken: token,
      });
      notify();
      return {
        finish: (outcome) => finishConfirm(ladderGroupId, token, outcome),
        release: () => releaseConfirm(ladderGroupId, token),
      };
    },
    track: (ladderGroupId, rows) => {
      if (entries.has(ladderGroupId)) return;
      // A row that is no longer pending is final, so only a pending row takes a status from a read.
      const merged = withKeptReads(rows, new Map(), (row) => row.status === 'pending');
      // A final row of the artifact counts as a read that started after every
      // read that is on its way now, so none of them can put it back to
      // pending. A read that starts later still applies.
      nextReadSeq += 1;
      const rowReadSeqs = new Map(merged.rowReadSeqs);
      for (const row of merged.rows) {
        if (row.status !== 'pending') rowReadSeqs.set(row.proposal_id, nextReadSeq);
      }
      entries.set(ladderGroupId, {
        status: { rows: merged.rows, statusUnknown: false, inFlight: false },
        // Tracking is not a local change: a read that started earlier still applies to the pending rows.
        lastLocalMutationSeq: 0,
        localMutationSeqBeforeConfirm: 0,
        rowReadSeqs,
        confirmToken: null,
      });
      notify();
    },
    ladderIds: () => [...entries.keys()],
    beginRead: () => {
      nextReadSeq += 1;
      return { readSeq: nextReadSeq, localMutationSeq };
    },
    applyProposals: (proposals, read) => {
      recordReadRows(proposals, read);
      const listed = new Map(proposals.map((proposal) => [proposal.id, proposal]));
      let changed = false;
      for (const [ladderGroupId, entry] of entries) {
        if (isStale(entry, read)) continue;
        const rowReadSeqs = new Map(entry.rowReadSeqs);
        let appliedRowCount = 0;
        let missingRowCount = 0;
        const rows = entry.status.rows.map((row) => {
          // A read that started later already brought this row: its state is newer.
          if ((rowReadSeqs.get(row.proposal_id) ?? 0) > read.readSeq) return row;
          const proposal = listed.get(row.proposal_id);
          if (!proposal) {
            missingRowCount += 1;
            return row;
          }
          appliedRowCount += 1;
          rowReadSeqs.set(row.proposal_id, read.readSeq);
          return withStoredStatus(row, proposal);
        });
        // A list without a new row state of the ladder tells nothing about it.
        if (appliedRowCount === 0) continue;
        // A list that misses a row still shows the rows that it includes. It
        // cannot settle an unknown status, because the status of the missing
        // row is still unknown. A row that a later read brought is known: that
        // read also started after the last local change.
        entries.set(ladderGroupId, {
          ...entry,
          status: {
            rows,
            statusUnknown: missingRowCount === 0 ? false : entry.status.statusUnknown,
            inFlight: false,
          },
          rowReadSeqs,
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
