import { getAuthGeneration } from '../../../../services/authToken';
import type { VoyageWatch } from '../../api/voyages';

type Receipt = Pick<VoyageWatch, 'watch_id' | 'revision' | 'status' | 'remind_at' | 'reminded_at' | 'reminder_suppressed'
  | 'quantity_mt' | 'coverage_hold_id' | 'open_balance'>;
type Listener = (owner: number, update: Receipt) => void;
const listeners = new Set<Listener>();

/** Share confirmed status and amounts with mounted receipts. No stored snapshots
 * or price data, and opening the panel never starts a new market read. */
export function publishReceipt(owner: number, watch: VoyageWatch) {
  if (owner !== getAuthGeneration()) return;
  const { watch_id, revision, status, remind_at, reminded_at, reminder_suppressed } = watch;
  const { quantity_mt, coverage_hold_id, open_balance } = watch;
  const update = { watch_id, revision, status, remind_at, reminded_at, reminder_suppressed, quantity_mt, coverage_hold_id, open_balance };
  for (const listener of listeners) listener(owner, update);
}

export function onReceipt(listener: Listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
