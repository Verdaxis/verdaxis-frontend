import type { VoyageAttentionArtifact, VoyageDeadline } from './deskTypes';
import { record, voyageId } from './voyageChecks';
import { utcInstant } from './utcInstant';

export const CLOSING_WINDOW_MS = 30 * 60_000;
export type LinkedDeadline = VoyageDeadline & { watch_id: string; revision: number };
export type BookingAttention = Omit<VoyageAttentionArtifact['summary'], 'items'> & { items: LinkedDeadline[] };

const isString = (value: unknown): value is string => typeof value === 'string';

export function validBookingAttention(value: unknown): value is BookingAttention {
  return validAttentionSummary(value, true);
}

export function validAttentionSummary(summary: unknown, owner = false) {
  if (!record(summary)
    || Object.keys(summary).length !== 3 || !isString(summary.as_of) || !utcInstant(summary.as_of)
    || typeof summary.total !== 'number' || !Number.isSafeInteger(summary.total) || summary.total < 0
    || !Array.isArray(summary.items) || summary.items.length !== Math.min(10, summary.total)) return false;
  const links = new Set<string>();
  const now = Date.parse(summary.as_of);
  return summary.items.every(item => {
    if (!record(item) || !isString(item.cutoff_at) || !utcInstant(item.cutoff_at)
      || ![item.vessel, item.port, item.timezone].every(label => isString(label) && !!label
        && label.trim() === label && [...label].length <= 120 && !/[\u0000-\u001f\u007f-\u009f]/.test(label))
      || !isString(item.priority) || !['urgent', 'today', 'paused', 'passed'].includes(item.priority)) return false;
    // Only the owner read can link to details. A saved answer must stay anonymous.
    if (owner) {
      const ahead = Date.parse(item.cutoff_at) - now;
      if (!isString(item.watch_id) || !voyageId.test(item.watch_id) || links.has(item.watch_id.toLowerCase())
        || typeof item.revision !== 'number' || !Number.isSafeInteger(item.revision) || item.revision < 1
        || (item.priority === 'urgent' && (ahead <= 0 || ahead > CLOSING_WINDOW_MS))) return false;
      links.add(item.watch_id.toLowerCase());
    }
    const early = 'check_in_at' in item || 'check_in_reminder' in item;
    if (early && (item.priority !== 'today' || !isString(item.check_in_at) || !utcInstant(item.check_in_at)
      || Date.parse(item.check_in_at) >= Date.parse(item.cutoff_at) || !isString(item.check_in_reminder)
      || !['pending', 'sent', 'suppressed'].includes(item.check_in_reminder))) return false;
    const hasReason = 'check_in_skip_reason' in item;
    if (hasReason && (item.check_in_reminder !== 'suppressed' || !isString(item.check_in_skip_reason)
      || !['daily_limit', 'reserved_for_closing', 'unknown'].includes(item.check_in_skip_reason))) return false;
    const held = item.coverage_required === true;
    if (held && ('objective' in item || item.priority === 'passed')) return false;
    const optional = Number(item.objective === 'physical') + Number(held) + (early ? 2 : 0) + Number(hasReason);
    if (Object.keys(item).length !== 6 + (owner ? 2 : 0) + optional) return false;
    const pending = item.priority === 'passed' ? 'closed' : item.priority === 'paused' ? 'paused' : 'pending';
    return item.reminder === pending || item.reminder === 'sent' || item.reminder === 'suppressed';
  });
}
