import { useCallback, useSyncExternalStore } from 'react';

/** Update a time-limited action on expiry or when a suspended tab resumes. */
export function useDeadlinePassed(until?: number) {
  const passed = useCallback(() => until !== undefined && Date.now() >= until, [until]);
  const subscribe = useCallback((notify: () => void) => {
    if (until === undefined || !Number.isFinite(until) || passed()) return () => {};
    let timer: number;
    const schedule = () => {
      window.clearTimeout(timer);
      const remaining = until - Date.now();
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(remaining, 2_000_000_000));
      else notify();
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('pageshow', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('pageshow', schedule);
    };
  }, [passed, until]);
  return useSyncExternalStore(subscribe, passed);
}
