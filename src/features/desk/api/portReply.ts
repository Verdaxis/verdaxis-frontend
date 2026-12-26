import type { DeskEvent, DeskTurnInput } from './deskTypes';
import { isReviewTurnId } from './reviewPlan';
import { utcInstant } from './utcInstant';
import { voyageId } from './voyageChecks';

const validId = (id: unknown): id is string => typeof id === 'string' && voyageId.test(id)
  && id !== '00000000-0000-0000-0000-000000000000';

// Like a saved plan review, a short recheck must never be retried as an
// unbound text turn if an older history response drops the source ID.
const tag = '-0001-8c05-';

export function newPortTurnId() {
  const random = crypto.randomUUID();
  return random.slice(0, 8) + tag + random.slice(19);
}

export function isPortTurnId(id: unknown) {
  return typeof id === 'string' && id.slice(8, 19) === tag;
}

export function validPortReply(input: DeskTurnInput) {
  return validId(input.port_comparison_id) && input.mode === 'type'
    && (input.text === 'Recheck both ports' || input.text === '重查两港报价')
    && input.attached_untrusted_text == null && input.clarification == null && input.expected_seq == null
    && input.review_plan_id == null && input.annual_brief_id == null && input.annual_brief_language == null;
}

export function matchesPortReply(user: DeskEvent, input: DeskTurnInput) {
  const id = input.port_comparison_id;
  if (id == null) return user.content?.port_comparison_id == null && !isPortTurnId(user.client_turn_id);
  return validPortReply(input) && validId(user.client_turn_id) && !isReviewTurnId(user.client_turn_id)
    && user.kind === 'user_text' && user.mode === 'type' && user.content?.port_comparison_id === id
    && user.content.text === input.text && user.content.attached_untrusted_text == null
    && user.content.clarification == null && user.content.review_plan_id == null
    && user.content.annual_brief_id == null && user.content.annual_brief_language == null;
}

/** The two actions share the same checked source. A new message, a live
 * call or an unpaired history page cannot replace the buyer's original terms. */
export function latestPortComparison(events: readonly DeskEvent[], threadId?: string | null) {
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
  if (card.artifact_type !== 'port_comparison' || !validId(card.artifact_id)) return;
  if (events.slice(0, -1).some(event => event.artifacts.some(other => other.artifact_id === card.artifact_id))) return;
  return card;
}

export function directPortReply(events: readonly DeskEvent[], threadId?: string | null) {
  const card = latestPortComparison(events, threadId);
  const answer = events.at(-1);
  if (!card || !answer || !utcInstant(answer.created_at) || events.some(row => row.kind === 'user_forwarded'
    || row.content.attached_untrusted_text?.trim())) return;
  const created = Date.parse(answer.created_at);
  const deadline = created + 15 * 60_000;
  if (created <= Date.now() && Date.now() < deadline) return { card, deadline };
}
