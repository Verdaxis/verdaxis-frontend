import type { DeskEvent, DeskTrigger } from './deskTypes';
import type { PhysicalOfferTrigger } from './physicalAlerts';
import type { PortSavingsTrigger } from './portSavings';
import { utcInstant } from './utcInstant';
import { record, voyageId } from './voyageChecks';

export interface OneTimeAlert {
  id: string;
  expires_at: string;
  watch_status: 'active' | 'already_met' | 'expired' | 'fired' | 'inactive';
  enabled: boolean;
  cooldown_seconds: number;
  last_fired_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type StoredTrigger = DeskTrigger | PortSavingsTrigger | PhysicalOfferTrigger;

export type ClosedAlertStatus = Exclude<OneTimeAlert['watch_status'], 'active'>;

/** A stale Settings tab can delete an alert that has already fired. Keep
 * its outcome without passing any of the deleted terms back into chat. */
export function deletedAlertStatus(response: unknown, id: string): ClosedAlertStatus {
  const row = record(response) && response.deleted;
  if (!validId(id) || !record(row) || row.id !== id || row.enabled !== false
    || (row.kind !== 'physical_offer' && row.kind !== 'port_savings')) return 'inactive';
  const status = row.watch_status;
  return status === 'fired' || status === 'expired' || status === 'already_met' ? status : 'inactive';
}

export interface AlertStatus {
  triggers: StoredTrigger[];
  decision?: Pick<OneTimeAlert, 'id' | 'watch_status'>;
}

const states = ['active', 'already_met', 'expired', 'fired', 'inactive'];

export const validId = (id: unknown): id is string => typeof id === 'string' && voyageId.test(id)
  && id !== '00000000-0000-0000-0000-000000000000';

export function validDecision(value: unknown, id: string) {
  return value === undefined || (record(value) && value.id === id
    && typeof value.watch_status === 'string' && states.includes(value.watch_status));
}

export function validOneTimeAlert(v: Record<string, unknown>) {
  return validId(v.id) && v.cooldown_seconds === 60
    && utcInstant(v.expires_at) && utcInstant(v.created_at) && utcInstant(v.updated_at)
    && (v.last_fired_at == null || utcInstant(v.last_fired_at))
    && typeof v.watch_status === 'string' && states.includes(v.watch_status)
    && v.enabled === (v.watch_status === 'active');
}

/** A single checked answer to the buyer's own latest completed request.
 * No reusing another card after a new message, an incomplete page or a call. */
export function latestCheckedCard(events: readonly DeskEvent[], threadId?: string | null) {
  const answer = events.at(-1);
  const request = events.at(-2);
  if (!threadId || !answer || !request || answer.thread_id !== threadId || request.thread_id !== threadId
    || answer.kind !== 'assistant_turn' || (answer.mode !== 'type' && answer.mode !== 'dictate')
    || answer.content.guard?.replaced !== false || answer.content.stopped != null
    || !validId(answer.id) || !validId(request.id) || answer.content.reply_to !== request.id
    || request.seq + 1 !== answer.seq || (request.kind !== 'user_text' && request.kind !== 'user_voice')
    || request.mode !== answer.mode || request.content.attached_untrusted_text != null
    || (request.turn_state != null && request.turn_state !== 'completed') || answer.artifacts.length !== 1) return;
  const [card] = answer.artifacts;
  if (!validId(card.artifact_id)) return;
  if (events.slice(0, -1).some(event => event.artifacts.some(other => other.artifact_id === card.artifact_id))) return;
  return card;
}
