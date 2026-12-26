// The launcher can change accounts while the drawer is closed. Keep this
// signal independent of the lazy feed and proposal stores.
let owner: string | undefined;
const listeners = new Set<() => void>();

export function setDeskLiveOwner(next: string) {
  if (owner === next) return;
  owner = next;
  for (const reset of listeners) reset();
}

export function onDeskLiveOwnerChange(reset: () => void) {
  listeners.add(reset);
  return () => { listeners.delete(reset); };
}
