import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { DeskProposal, OrderProposalArtifact } from '../api/deskTypes';
import { deskLiveStore, matchesOrderOrigin, settledOrder, type DeskLiveSnapshot, type DeskLiveStore, type LiveResource } from '../liveUpdates';
import { forgetApproval, pendingApprovals, type PendingApproval } from './pendingTurn';

/** The current news of the live feed stream. */
export function useDeskLive(store: DeskLiveStore = deskLiveStore): DeskLiveSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** A pending list or chat snapshot can precede an outstanding confirmation.
 * Only a fresh, deliberate check can unlock another review. */
export function restoreApproval(ref: PendingApproval, reviewed: DeskProposal | OrderProposalArtifact) {
  const { proposals, unresolvedOrders, orderActions } = deskLiveStore.getSnapshot();
  const id = ref.proposalId;
  const known = proposals.get(id);
  const origin = { thread: ref.threadId, event: ref.eventId };
  if (unresolvedOrders.has(id) || orderActions.has(id) || (known && matchesOrderOrigin(known, origin) && settledOrder(known))) return;
  deskLiveStore.setUnresolvedOrder(id, { action: 'confirm', status: 'unavailable', checking: false, reviewed, origin });
}

/** A status check or stream receipt can arrive in either Desk or Orders. */
export function useSettledApprovals(owner: string | undefined, proposals: DeskLiveSnapshot['proposals']) {
  useLayoutEffect(() => {
    if (!owner || !proposals.size) return;
    for (const ref of pendingApprovals(owner, false).refs) {
      if (!('proposalId' in ref)) continue;
      const row = proposals.get(ref.proposalId);
      if (row && matchesOrderOrigin(row, { thread: ref.threadId, event: ref.eventId }) && settledOrder(row)) {
        forgetApproval(owner, ref.proposalId);
      }
    }
  }, [owner, proposals]);
}

/** An order request outlives the card that started it. Only its own rows are busy. */
export function usePendingOrderAction(ids: string[]) {
  const read = () => {
    const pending = deskLiveStore.getSnapshot().orderActions;
    for (const id of ids) {
      const claim = pending.get(id);
      if (claim) return claim.action;
    }
  };
  return useSyncExternalStore(deskLiveStore.subscribe, read, read);
}

/** Subscribe only to this proposal's verification, including checks from another tab. */
export function useUnresolvedOrder(id: string) {
  const read = () => deskLiveStore.getSnapshot().unresolvedOrders.get(id);
  return useSyncExternalStore(deskLiveStore.subscribe, read, read);
}

/** The latest stored state of one proposal that the stream reported, if any. */
export function useLiveProposal(proposalId: string, store: DeskLiveStore = deskLiveStore): DeskProposal | undefined {
  const read = useCallback(() => store.getSnapshot().proposals.get(proposalId), [store, proposalId]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/**
 * Records a proposal that a card shows as pending while `active`, so a read
 * after a gap asks for it by its ID when the newest page of proposals misses it.
 */
export function useWatchedProposal(proposalId: string, active: boolean, store: DeskLiveStore = deskLiveStore): void {
  useEffect(() => (active ? store.watchProposal(proposalId) : undefined), [store, proposalId, active]);
}

/**
 * Calls `reload` each time the stream marks the resource as changed after
 * this component mounted. The first load is the caller's own.
 */
export function useLiveReload(
  resource: LiveResource,
  reload: () => Promise<void>,
  store: DeskLiveStore = deskLiveStore,
): void {
  const revision = useDeskLive(store).revisions[resource];
  const seenRevision = useRef(revision);
  useEffect(() => {
    if (revision === seenRevision.current) return;
    seenRevision.current = revision;
    void reload();
  }, [revision, reload]);
}
