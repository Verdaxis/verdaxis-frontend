import type { DeskApi } from '../api/deskApi';
import type { ClosedAlertStatus } from '../api/oneTimeAlerts';

// A settings sheet can cover an open conversation. Retire the matching
// receipt on cancellation without polling or broadcasting private prices.
type Triggers = DeskApi['triggers'];
type Listener = (id: string, status: ClosedAlertStatus) => void;
const listeners = new WeakMap<Triggers, Set<Listener>>();

export function watchRemoved(triggers: Triggers, id: string, status: ClosedAlertStatus = 'inactive') {
  listeners.get(triggers)?.forEach(notify => notify(id, status));
}

export function onWatchRemoved(triggers: Triggers, callback: Listener) {
  const group = listeners.get(triggers) ?? new Set();
  listeners.set(triggers, group);
  group.add(callback);
  return () => { group.delete(callback); };
}
