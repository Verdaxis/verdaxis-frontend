import type { DeskEvent, DeskEventContent, DeskTurnInput } from './deskTypes';
import { validId } from './oneTimeAlerts';
import { validMonitorArtifact } from './spreadMonitor';
import { utcInstant } from './utcInstant';

export interface SpreadAlertReference {
  id: string;
  linked: boolean;
  validUntil: number;
  vessel: string;
  port: string;
  kind: 'crossing' | 'book_crossing';
}

// A notification can point into the middle of the feed. Otherwise only the
// very last item in the merged conversation can give the next words context.
export function spreadAlertReference(event: DeskEvent | undefined, last: DeskEvent | undefined, linked: boolean,
  kind: 'crossing' | 'book_crossing'): SpreadAlertReference | undefined {
  if (!event || (!linked && event !== last) || event.kind !== 'proactive_card' || event.mode !== 'proactive'
    || !validId(event.id) || !utcInstant(event.created_at) || event.artifacts.length !== 1) return;
  const [card] = event.artifacts;
  if (card.artifact_type !== 'spread_monitor' || card.kind !== kind || !validMonitorArtifact({ ...card })) return;
  const posted = Date.parse(event.created_at);
  // A deliberate link can point to yesterday's notice. Only automatic
  // selection expires here. Live prices always need a private read.
  const validUntil = linked ? Number.POSITIVE_INFINITY : posted + 15 * 60_000;
  const now = Date.now();
  if (posted > now || now >= validUntil) return;
  return { id: event.id, linked, validUntil, vessel: card.vessel, port: card.port, kind };
}

const plain = (data: DeskEventContent | DeskTurnInput) => data.attached_untrusted_text == null
  && data.clarification == null && data.review_plan_id == null && data.port_comparison_id == null
  && data.annual_brief_id == null && data.annual_brief_language == null;

export function validSpreadReply(input: DeskTurnInput) {
  return validId(input.spread_alert_id) && input.mode === 'type' && plain(input);
}

// An uncertain send keeps exactly the first question, including its hint.
// A replay cannot gain or lose the reference when newer notices arrive.
export function matchesSpreadReply(user: DeskEvent, input: DeskTurnInput) {
  if (input.spread_alert_id == null) return user.content?.spread_alert_id == null;
  return validSpreadReply(input) && user.kind === 'user_text' && user.mode === 'type'
    && user.content?.spread_alert_id === input.spread_alert_id && user.content.text === input.text
    && plain(user.content);
}
