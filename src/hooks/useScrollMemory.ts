import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const STORAGE_KEY = 'verdaxis_scroll';
const STORED_ENTRIES = 50;
/** Pages load lazily, so the place a user left can appear some time after the page. */
const RESTORE_MS = 5000;
const USER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/** Set in the navigation state by a change of address that is not a change of page, such as a tab. */
export interface KeepScrollState { keepScroll?: boolean }

/** After a reload or a return from another site, the history entries are the same as before. */
const readStored = (): Map<string, number> => {
  try {
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (!navigation || navigation.type === 'navigate') return new Map();
    return new Map(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]') as [string, number][]);
  } catch {
    return new Map();
  }
};

const positions = readStored();

window.addEventListener('pagehide', () => {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions].slice(-STORED_ENTRIES)));
  } catch {
    // Without storage, a reload starts at the top.
  }
});

const remember = (id: string, top: number): void => {
  // Set again at the end, so the stored entries are the newest.
  positions.delete(id);
  positions.set(id, top);
};

/** Goes to `top` now and again while the content grows, until the user moves. Returns a stop function. */
const restore = (scroller: Element, top: number, onDone: () => void): (() => void) => {
  const apply = () => { if (Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTop = top; };
  const observer = new MutationObserver(apply);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    USER_INPUT.forEach((type) => window.removeEventListener(type, stop, true));
    onDone();
  };
  const timer = setTimeout(stop, RESTORE_MS);
  observer.observe(scroller, { childList: true, subtree: true });
  USER_INPUT.forEach((type) => window.addEventListener(type, stop, { capture: true, passive: true }));
  apply();
  return stop;
};

/**
 * Remembers how far a page was scrolled for each history entry. Back and
 * Forward return to that place, a new page starts at the top, and a change
 * within the same page, such as a filter in the address, leaves it alone.
 * `ref` is the scrolling element, or null for the window.
 */
export function useScrollMemory(ref: RefObject<HTMLElement | null> | null, slot: string, enabled = true): void {
  const { key, pathname, state } = useLocation();
  const navigation = useNavigationType();
  const previousPath = useRef<string | null>(null);
  const id = `${slot}:${key}:${pathname}`;

  useLayoutEffect(() => {
    const scroller = ref ? ref.current : document.scrollingElement;
    if (!enabled || !scroller) return undefined;
    const samePage = previousPath.current === pathname;
    previousPath.current = pathname;

    let restoring = false;
    let stop: (() => void) | undefined;
    const saved = positions.get(id);
    if (navigation === 'POP' && saved !== undefined) {
      restoring = true;
      stop = restore(scroller, saved, () => { restoring = false; });
    } else {
      if (!samePage && !(state as KeepScrollState | null)?.keepScroll) scroller.scrollTop = 0;
      remember(id, scroller.scrollTop);
    }

    const target = ref ? scroller : window;
    const onScroll = () => { if (!restoring) remember(id, scroller.scrollTop); };
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      stop?.();
      target.removeEventListener('scroll', onScroll);
    };
    // One run for each history entry; the other values belong to that entry.
  }, [id, enabled]);
}

const entryValues = new Map<string, unknown>();

/** State, such as the page of a list, that Back and Forward bring back. */
export function useEntryState<T>(slot: string, initial: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const { key, pathname } = useLocation();
  const navigation = useNavigationType();
  const id = `${slot}:${key}:${pathname}`;
  const [value, setValue] = useState<T>(() => (
    navigation === 'POP' && entryValues.has(id) ? entryValues.get(id) as T : initial
  ));
  useEffect(() => { entryValues.set(id, value); }, [id, value]);
  return [value, setValue];
}
