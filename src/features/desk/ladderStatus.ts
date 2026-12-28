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
// applied when one does. Forget ladders on sign-out and account changes.

import { AUTH_IDENTITY_CHANGED_EVENT } from '../../services/authToken';
import type { DeskApi } from './api/deskApi';
import type { DeskProposal, LadderProposalArtifact, LadderProposalRow } from './api/deskTypes';
import { changedStoredTerm, matchesStoredRow, sameLadderTerms, settlesExpiry, type LadderTermChange } from './ladderResult';
import { onDeskLiveOwnerChange } from './liveOwner';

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
  /** A reload lost this group's placement response. A background list cannot authorize a retry. */
  interrupted?: { threadId: string; eventId: string };
  /** Matching receipts to display while the claim still owns its reviewed rows. */
  progressRows?: LadderProposalRow[];
  /**
   * A retry waits for a complete, matching read after an uncertain result
   * or when a restored partially settled ladder still shows original terms.
   */
  statusUnknown: boolean;
  termChange?: LadderTermChange;
  /** A restored or streamed partial result may need a read before review. */
  reviewCheck?: 'needed' | 'running';
  /**
   * True from the moment a confirm-all starts until it and the status read
   * after a failure end. A card mounted again in this time must not start a
   * second confirm-all of the same rows.
   */
  inFlight: boolean;
}

/** The outcome of a confirm-all, recorded when it ends. */
export type LadderOutcome = Pick<LadderStatus, 'rows' | 'statusUnknown' | 'termChange'>;

/**
 * The right to run the one confirm-all of a ladder. Call exactly one method.
 * After the store is cleared, for example on sign-out, both do nothing.
 */
export interface LadderConfirmClaim {
  /** False when the claim no longer belongs to this account. */
  finish: (outcome: LadderOutcome) => boolean;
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
  /** Recheck the reviewed rows, including buffered reads, before using an assertion. */
  reviewIsCurrent: (ladderGroupId: string, reviewed: LadderStatus) => boolean;
  /** Claims the first review read across mounts. Finish after applying its response. */
  beginReviewCheck: (ladderGroupId: string) => (() => boolean) | null;
  /**
   * Starts a confirm-all of the ladder. Returns null when one is already
   * running. `rows` are the rows the card shows, recorded if the store does
   * not hold the ladder yet.
   */
  beginConfirm: (ladderGroupId: string, rows: LadderProposalRow[]) => LadderConfirmClaim | null;
  /**
   * Records a ladder that a card shows, with the rows of its artifact, so
   * later reads update it. Status changes that the store already received
   * for its rows are applied at once. A new artifact can withdraw pending
   * rows, but cannot reopen rows that have already settled.
   */
  track: (ladderGroupId: string, rows: LadderProposalRow[], artifact?: LadderProposalArtifact,
    interrupted?: LadderStatus['interrupted']) => void;
  /** The ladders that the store holds: each one that a card has shown or confirmed. */
  ladderIds: () => string[];
  /**
   * Starts a read of the proposals. Call it immediately before the request
   * starts, and give the result to `applyProposals` with the response.
   */
  beginRead: () => LadderRead;
  /**
   * Buffers reads during confirmation. A read started before confirmation
   * ended may settle a pending row, but cannot unlock a retry of other rows.
   * Partial reads update only the rows they include.
   */
  applyProposals: (proposals: DeskProposal[], read: LadderRead, explicitGroup?: string) => void;
  subscribe: (listener: () => void) => () => void;
  clear: () => void;
}

/**
 * The row with the status that the server stores now. Terms do not change
 * after a proposal is made, so only the status and the order move.
 */
function withStoredStatus(row: LadderProposalRow, proposal: DeskProposal): LadderProposalRow {
  if (row.status === 'rejected') return row;
  if (row.status !== 'pending' && row.status !== 'unknown' && proposal.status === 'pending') return row;
  if ((row.status === 'confirmed' || row.status === 'auto_executed')
    && (proposal.status !== row.status || (row.order_id && row.order_id !== proposal.order_id))) return row;
  return {
    ...row,
    status: proposal.status,
    order_id: proposal.order_id ?? row.order_id ?? null,
    error_code: proposal.status === 'pending' ? row.error_code : undefined,
    error_message: proposal.status === 'pending' ? row.error_message : null,
  };
}

/** A single receipt says nothing about the terms still awaiting approval. */
function hasOlderPendingTerms(rows: LadderProposalRow[], reads: ReadonlyMap<string, number>) {
  let latest = 0;
  for (const row of rows) {
    if (row.status === 'confirmed' || row.status === 'auto_executed') {
      latest = Math.max(latest, reads.get(row.proposal_id) ?? 0);
    }
  }
  return rows.some(row => row.status === 'pending' && (reads.get(row.proposal_id) ?? 0) < latest);
}

/** A stale pending row cannot undo a confirmation or withdrawal. */
function withFinalRows(rows: LadderProposalRow[], known: LadderProposalRow[], verified = false): LadderProposalRow[] {
  const final = new Map(known.filter((row) => row.status !== 'pending').map((row) => [row.proposal_id, row]));
  if (final.size === 0) return rows;
  return rows.map((row) => {
    const update = final.get(row.proposal_id);
    if (!update) return row;
    if (row.status === 'pending') return update;
    return verified && settlesExpiry(row, update)
      ? { ...row, status: update.status, order_id: update.order_id, error_code: undefined, error_message: null } : row;
  });
}

/** A receipt already seen on a different row cannot identify this order. */
function matchesInterruptedRow(source: LadderStatus['interrupted'], rows: LadderProposalRow[], proposal: DeskProposal) {
  if (!source) return true;
  return proposal.thread_id === source.threadId && proposal.event_id === source.eventId
    && rows.every(row => !row.order_id || (row.proposal_id === proposal.id
      ? proposal.order_id === row.order_id && proposal.status === row.status : proposal.order_id !== row.order_id));
}

/** Only unchanged proposals can replace the reviewed status, even after a manual refresh. */
function checkedProposals(artifact: LadderProposalArtifact | undefined, proposals: DeskProposal[], known?: LadderStatus) {
  const stored = new Map<string, DeskProposal>();
  const invalid = new Set<string>();
  for (const proposal of proposals) {
    if (artifact) {
      const index = artifact.rows.findIndex((row) => row.proposal_id === proposal.id);
      if (index < 0 && proposal.ladder_group_id !== artifact.ladder_group_id) continue;
      if (index < 0 || stored.has(proposal.id) || !matchesStoredRow(artifact, proposal, index)
        || (known?.interrupted && (!matchesInterruptedRow(known.interrupted, known.rows, proposal)
          || (proposal.order_id && proposals.some(other => other !== proposal && other.order_id === proposal.order_id))))) {
        invalid.add(proposal.id);
      }
    }
    stored.set(proposal.id, proposal);
  }
  for (const id of invalid) stored.delete(id);
  // Only identify a single mismatch in a complete, unambiguous read.
  let termChange: LadderTermChange | undefined;
  if (artifact && invalid.size === 1 && stored.size + 1 === artifact.rows.length
    && artifact.rows.length === artifact.draft_count) {
    const mismatches = proposals.filter((proposal) => invalid.has(proposal.id));
    if (mismatches.length === 1 && (!known?.interrupted || matchesInterruptedRow(known.interrupted, known.rows, mismatches[0]))) {
      termChange = changedStoredTerm(artifact, mismatches[0]);
    }
  }
  return { stored, invalid, termChange };
}

/** Preserve independently verified settlements while locking any changed pending rows. */
export function applyStoredStatus(
  artifact: LadderProposalArtifact,
  rows: LadderProposalRow[],
  proposals: DeskProposal[],
): LadderOutcome | null {
  const { stored, invalid, termChange } = checkedProposals(artifact, proposals);
  if (!invalid.size && stored.size !== rows.length) return null;
  return {
    rows: rows.map((row) => {
      const proposal = stored.get(row.proposal_id);
      return proposal ? withStoredStatus(row, proposal) : row;
    }),
    statusUnknown: invalid.size > 0,
    termChange,
  };
}

interface LadderEntry {
  /** Reviewed market and row terms, retained across card remounts. */
  artifact?: LadderProposalArtifact;
  /** A read started before a conflicting list cannot resolve that conflict. */
  invalidReadSeq?: number;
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
  let clearedThrough = 0;
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** Keeps the ladder rows of a read, unless a later read already brought a row. */
  const recordReadRows = (proposals: DeskProposal[], read: LadderRead) => {
    for (const proposal of proposals) {
      if (!proposal.ladder_group_id) continue;
      const known = readRows.get(proposal.id);
      if (known && known.read.readSeq > read.readSeq) continue;
      if (known && known.proposal.status !== 'pending' && proposal.status === 'pending') continue;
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
    artifact?: LadderProposalArtifact,
    interrupted?: LadderStatus['interrupted'],
  ) => {
    let invalidReadSeq = 0;
    const nextReadSeqs = new Map(rowReadSeqs);
    const nextRows = rows.map((row, index) => {
      const kept = readRows.get(row.proposal_id);
      if (!kept) return row;
      const previous = rowReadSeqs.get(row.proposal_id) ?? 0;
      // A history remount can project expiry after a successful placement
      // was buffered. Still verify its full identity and terms below.
      if (!settlesExpiry(row, kept.proposal) && (!accepts(row, kept) || kept.read.readSeq <= previous)) return row;
      if ((artifact && !matchesStoredRow(artifact, kept.proposal, index))
        || (interrupted && (!matchesInterruptedRow(interrupted, rows, kept.proposal)
          || (kept.proposal.order_id && rows.some(other => other !== row
            && readRows.get(other.proposal_id)?.proposal.order_id === kept.proposal.order_id))))) {
        invalidReadSeq = Math.max(invalidReadSeq, kept.read.readSeq);
        return row;
      }
      nextReadSeqs.set(row.proposal_id, Math.max(previous, kept.read.readSeq));
      return withStoredStatus(row, kept.proposal);
    });
    return { rows: nextRows, rowReadSeqs: nextReadSeqs, invalidReadSeq };
  };

  /** Records the outcome of the confirm-all that `token` identifies, unless the store forgot it. */
  const finishConfirm = (ladderGroupId: string, token: symbol, outcome: LadderOutcome) => {
    const entry = entries.get(ladderGroupId);
    if (entry?.confirmToken !== token) return false;
    // Other devices can settle a row after the server took its confirm-all
    // snapshot. Keep both history withdrawals and buffered final statuses.
    const { rows, rowReadSeqs, invalidReadSeq } = withKeptReads(
      withFinalRows(outcome.rows, entry.status.progressRows ?? entry.status.rows, Boolean(entry.artifact && !entry.invalidReadSeq)),
      entry.rowReadSeqs,
      // A pending read started during confirmation cannot prove the result,
      // but a change to those terms must still block a retry.
      (row, { proposal, read }) => row.status === 'pending'
        && (proposal.status !== 'pending' || read.localMutationSeq >= entry.lastLocalMutationSeq),
      entry.artifact, entry.status.interrupted,
    );
    const statusUnknown = (outcome.statusUnknown || invalidReadSeq > 0) && rows.some((row) => row.status === 'pending');
    localMutationSeq += 1;
    entries.set(ladderGroupId, {
      artifact: entry.artifact,
      status: {
        rows, statusUnknown, inFlight: false,
        interrupted: statusUnknown ? entry.status.interrupted : undefined,
        termChange: statusUnknown && !invalidReadSeq ? outcome.termChange : undefined,
      },
      lastLocalMutationSeq: localMutationSeq,
      localMutationSeqBeforeConfirm: localMutationSeq,
      rowReadSeqs,
      confirmToken: null,
    });
    notify();
    return true;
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
    ), entry.artifact, entry.status.interrupted);
    const invalidReadSeq = Math.max(merged.invalidReadSeq, entry.invalidReadSeq ?? 0);
    const check = entry.artifact && !invalidReadSeq && hasOlderPendingTerms(merged.rows, merged.rowReadSeqs);
    entries.set(ladderGroupId, {
      artifact: entry.artifact,
      invalidReadSeq,
      status: {
        rows: merged.rows, statusUnknown: Boolean(invalidReadSeq || check), inFlight: false,
        interrupted: entry.status.interrupted,
        reviewCheck: !entry.status.interrupted && check ? 'needed' : undefined,
      },
      lastLocalMutationSeq: localSeq,
      localMutationSeqBeforeConfirm: localSeq,
      rowReadSeqs: merged.rowReadSeqs,
      confirmToken: null,
    });
    notify();
  };

  return {
    get: (ladderGroupId) => entries.get(ladderGroupId)?.status,
    reviewIsCurrent: (ladderGroupId, reviewed) => {
      const entry = entries.get(ladderGroupId);
      if (!entry || entry.status !== reviewed || reviewed.statusUnknown || entry.invalidReadSeq) return false;
      const merged = withKeptReads(reviewed.rows, entry.rowReadSeqs, (_row, kept) => (
        kept.read.localMutationSeq >= entry.localMutationSeqBeforeConfirm
      ), entry.artifact, reviewed.interrupted);
      return !merged.invalidReadSeq && merged.rows.every((row, index) => row.status === reviewed.rows[index].status);
    },
    beginReviewCheck: (ladderGroupId) => {
      const entry = entries.get(ladderGroupId);
      if (entry?.status.reviewCheck !== 'needed') return null;
      const trackedAt = nextReadSeq;
      entries.set(ladderGroupId, { ...entry, status: { ...entry.status, reviewCheck: 'running' } });
      notify();
      return () => {
        const current = entries.get(ladderGroupId);
        if (clearedThrough >= trackedAt || current?.status.reviewCheck !== 'running') return false;
        const status = { ...current.status, reviewCheck: undefined };
        entries.set(ladderGroupId, { ...current, status });
        notify();
        return !status.statusUnknown && status.rows.some((row) => row.status === 'pending');
      };
    },
    beginConfirm: (ladderGroupId, rows) => {
      const entry = entries.get(ladderGroupId);
      if (entry?.confirmToken || entry?.status.statusUnknown || entry?.status.reviewCheck) return null;
      const token = Symbol(ladderGroupId);
      const known = entry?.status ?? { rows, statusUnknown: false };
      const localSeqBefore = entry?.lastLocalMutationSeq ?? 0;
      localMutationSeq += 1;
      entries.set(ladderGroupId, {
        artifact: entry?.artifact,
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
    track: (ladderGroupId, rows, artifact, interrupted) => {
      const known = entries.get(ladderGroupId);
      if (known) {
        known.artifact ??= artifact;
        const verified = artifact && known.artifact && sameLadderTerms(known.artifact, artifact);
        if (known.confirmToken && verified === false) {
          known.invalidReadSeq = ++nextReadSeq;
        }
        // A voice turn can expire after the pending ladder appeared. An
        // older proposal read must not reopen the withdrawn rows.
        const updated = withFinalRows(known.status.rows, rows, verified);
        const changed = updated.filter((row, i) => row !== known.status.rows[i]);
        if (changed.length === 0) return;
        nextReadSeq += 1;
        const rowReadSeqs = new Map(known.rowReadSeqs);
        for (const row of changed) rowReadSeqs.set(row.proposal_id, nextReadSeq);
        const statusUnknown = known.status.statusUnknown && updated.some((row) => row.status === 'pending');
        const status = { ...known.status, rows: updated, statusUnknown };
        if (status.progressRows) status.progressRows = withFinalRows(updated, status.progressRows, verified);
        entries.set(ladderGroupId, { ...known, rowReadSeqs, status });
        notify();
        return;
      }
      // The stream may have opened before history. Only keep matching receipts,
      // even if history projected expiry while a commit was in progress.
      const merged = withKeptReads(rows, new Map(), row => row.status === 'pending', artifact, interrupted);
      // A final row of the artifact counts as a read that started after every
      // read that is on its way now, so none of them can put it back to
      // pending. A read that starts later still applies.
      nextReadSeq += 1;
      const rowReadSeqs = new Map(merged.rowReadSeqs);
      for (const row of merged.rows) {
        if (row.status !== 'pending') rowReadSeqs.set(row.proposal_id, nextReadSeq);
      }
      // History projects settlement but preserves original quantities. Before a
      // partial retry, use a matching feed list or check the group on review.
      const partialHistory = artifact && rows.some((row) => row.status !== 'pending')
        && merged.rows.some((row) => row.status === 'pending')
        && !rows.every((row, index) => {
          const proposal = readRows.get(row.proposal_id)?.proposal;
          return proposal && matchesStoredRow(artifact, proposal, index);
        });
      const needsCheck = artifact && !merged.invalidReadSeq
        && (partialHistory || hasOlderPendingTerms(merged.rows, merged.rowReadSeqs));
      entries.set(ladderGroupId, {
        artifact,
        invalidReadSeq: merged.invalidReadSeq,
        status: {
          rows: merged.rows,
          interrupted,
          statusUnknown: interrupted ? merged.rows.some(row => row.status === 'pending')
            : merged.invalidReadSeq > 0 || Boolean(needsCheck),
          reviewCheck: !interrupted && needsCheck ? 'needed' : undefined,
          inFlight: false,
        },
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
    applyProposals: (proposals, read, explicitGroup) => {
      if (read.readSeq <= clearedThrough) return;
      recordReadRows(proposals, read);
      let changed = false;
      for (const [ladderGroupId, entry] of entries) {
        const { stored: listed, invalid, termChange } = checkedProposals(entry.artifact, proposals, entry.status);
        if (entry.confirmToken) {
          // A per-ID cache cannot represent a duplicate or an extra group member.
          // Retain that conflict until the owner of this claim releases it.
          if (read.localMutationSeq >= entry.localMutationSeqBeforeConfirm
            && [...invalid].some(id => (entry.rowReadSeqs.get(id) ?? 0) <= read.readSeq)) {
            entry.invalidReadSeq = Math.max(entry.invalidReadSeq ?? 0, read.readSeq);
          }
          // Only project receipts checked against this claim's terms. A
          // different store or a conflicting row must never supply a badge.
          if (entry.artifact && listed.size) {
            const before = entry.status.progressRows ?? entry.status.rows;
            const progressRows = before.map(row => {
              const placed = listed.get(row.proposal_id);
              if (!placed || (placed.status !== 'confirmed' && placed.status !== 'auto_executed')
                || (row.status !== 'pending' && !settlesExpiry(row, placed))
                || (entry.rowReadSeqs.get(row.proposal_id) ?? 0) > read.readSeq) return row;
              return withStoredStatus(row, placed);
            });
            if (progressRows.some((row, i) => row !== before[i])) {
              entry.status = { ...entry.status, progressRows };
              changed = true;
            }
          }
          continue;
        }
        const stale = entry.lastLocalMutationSeq > read.localMutationSeq || (entry.invalidReadSeq ?? 0) > read.readSeq;
        const rowReadSeqs = new Map(entry.rowReadSeqs);
        const conflict = !stale && [...invalid].some((id) => (rowReadSeqs.get(id) ?? 0) <= read.readSeq);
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
          // A delayed response can still prove a row was settled. Its
          // pending rows say nothing about the outcome of a newer attempt.
          if (stale && (row.status !== 'pending' || proposal.status === 'pending')) return row;
          appliedRowCount += 1;
          rowReadSeqs.set(row.proposal_id, read.readSeq);
          return withStoredStatus(row, proposal);
        });
        // A list without a new row state of the ladder tells nothing about it.
        if (appliedRowCount === 0 && !conflict) continue;
        // A list that misses a row still shows the rows that it includes. It
        // cannot settle an unknown status, because the status of the missing
        // row is still unknown. A row that a later read brought is known: that
        // read also started after the last local change.
        const olderTerms = entry.artifact && hasOlderPendingTerms(rows, rowReadSeqs);
        const interrupted = entry.status.interrupted;
        const check = entry.status.reviewCheck
          ?? (!interrupted && olderTerms && !entry.status.statusUnknown ? 'needed' : undefined);
        const incomplete = missingRowCount > 0 || (check != null && listed.size !== rows.length);
        // Group placement runs in row order. Even a full background list of
        // pending rows can precede the next commit. Require one explicit read.
        const needsRefresh = !!interrupted && (explicitGroup !== ladderGroupId || invalid.size > 0
          || appliedRowCount !== rows.length || listed.size !== entry.artifact?.draft_count);
        const statusUnknown = (conflict || olderTerms || (entry.status.statusUnknown && (stale || incomplete || needsRefresh)))
          && rows.some((row) => row.status === 'pending');
        entries.set(ladderGroupId, {
          ...entry,
          invalidReadSeq: conflict ? read.readSeq : entry.invalidReadSeq,
          status: {
            rows, statusUnknown, interrupted, inFlight: false,
            termChange: statusUnknown && conflict ? termChange : undefined,
            reviewCheck: check === 'running' || (statusUnknown && !conflict) ? check : undefined,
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
      clearedThrough = nextReadSeq;
      readRows.clear();
      if (entries.size === 0) return;
      entries.clear();
      notify();
    },
  };
}

/** The store that the Desk shares across its tabs for the signed-in user. */
export const deskLadderStatus = createLadderStatusStore();
onDeskLiveOwnerChange(deskLadderStatus.clear);

if (typeof window !== 'undefined') {
  for (const event of [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout']) {
    window.addEventListener(event, deskLadderStatus.clear);
  }
}
