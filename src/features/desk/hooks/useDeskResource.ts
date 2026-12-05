import { useCallback, useEffect, useRef, useState } from 'react';

export type ResourceState = 'loading' | 'ready' | 'error';

/**
 * Loads one Desk resource when mounted and on `reload`. Only the latest load
 * may write, so a slow earlier response cannot overwrite a newer one.
 */
export function useDeskResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [state, setState] = useState<ResourceState>('loading');
  const latestLoad = useRef(0);

  const reload = useCallback(async () => {
    latestLoad.current += 1;
    const loadNumber = latestLoad.current;
    setState('loading');
    try {
      const result = await load();
      if (loadNumber !== latestLoad.current) return;
      setData(result);
      setState('ready');
    } catch {
      if (loadNumber !== latestLoad.current) return;
      setState('error');
    }
  }, [load]);

  useEffect(() => {
    void reload();
    return () => {
      // A load that finishes after unmount must not write.
      latestLoad.current += 1;
    };
  }, [reload]);

  return { data, state, reload, setData };
}
