import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { DeskProposal } from '../api/deskTypes';
import { deskLiveStore, type DeskLiveSnapshot, type DeskLiveStore, type LiveResource } from '../liveUpdates';

/** The current news of the live feed stream. */
export function useDeskLive(store: DeskLiveStore = deskLiveStore): DeskLiveSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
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
