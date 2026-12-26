import type { DeskApi } from '../api/deskApi';

// A settings sheet can cover an open conversation. Retire the matching
// receipt on cancellation without polling or broadcasting private prices.
type Triggers = DeskApi['triggers'];
const listeners = new WeakMap<Triggers, Set<(id: string) => void>>();

export function watchRemoved(triggers: Triggers, id: string) {
  listeners.get(triggers)?.forEach(notify => notify(id));
}

export function onWatchRemoved(triggers: Triggers, callback: (id: string) => void) {
  const group = listeners.get(triggers) ?? new Set();
  listeners.set(triggers, group);
  group.add(callback);
  return () => { group.delete(callback); };
}
