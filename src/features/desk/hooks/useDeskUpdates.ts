import { useCallback, useEffect, useState } from 'react';
import { type DeskUpdate, fetchDeskUpdates } from '../api/updates';

/** The server looks for scheduled updates once a minute, so a faster check finds little more. */
export const UPDATE_CHECK_MS = 60_000;

const SEEN_STORAGE_PREFIX = 'verdaxis_velaSeen:';

function readSeen(owner: string): number | null {
  try {
    const value = localStorage.getItem(SEEN_STORAGE_PREFIX + owner);
    return value === null ? null : Number(value);
  } catch {
    return null;
  }
}

function writeSeen(owner: string, seq: number) {
  try {
    localStorage.setItem(SEEN_STORAGE_PREFIX + owner, String(seq));
  } catch {
    // Without storage no update counts as new, so nothing repeats forever.
  }
}

export interface DeskUpdates {
  /** The updates that this browser has not shown yet, newest first. */
  unseen: DeskUpdate[];
  /** Records that the user has seen the feed up to this position. */
  markSeen: (seq: number) => void;
}

/**
 * Finds new feed updates while Vela is closed. It keeps no stream open for a
 * closed drawer: it checks once a minute and when the tab becomes visible.
 * `owner` names the user and the organization of the feed, which is one
 * thread, so its `seq` tells which updates are newer than the last seen one.
 */
export function useDeskUpdates(owner: string | undefined, watching: boolean): DeskUpdates {
  const [unseen, setUnseen] = useState<DeskUpdate[]>([]);

  useEffect(() => {
    setUnseen([]);
  }, [owner]);

  useEffect(() => {
    if (!owner || !watching) return;
    const leaving = new AbortController();
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const updates = await fetchDeskUpdates(leaving.signal);
        if (leaving.signal.aborted) return;
        const seen = readSeen(owner);
        if (seen === null) {
          // The first visit starts here. Old updates are not news.
          writeSeen(owner, updates[0]?.seq ?? 0);
          return;
        }
        setUnseen(updates.filter(update => update.seq > seen));
      } catch {
        // The next check tries again. Vela shows her own errors when she opens.
      }
    };
    void check();
    const timer = setInterval(() => void check(), UPDATE_CHECK_MS);
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      leaving.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [owner, watching]);

  const markSeen = useCallback((seq: number) => {
    if (!owner || seq <= (readSeen(owner) ?? -1)) return;
    writeSeen(owner, seq);
    setUnseen(current => current.filter(update => update.seq > seq));
  }, [owner]);

  return { unseen, markSeen };
}
