import type { DeskEvent, DeskTurnInput } from './deskTypes';
import { isReviewTurnId } from './reviewPlan';
import { instant } from './marketAsk';
import { type PortComparisonArtifact, type PortComparisonEvidence, type PortVoyage, samePortTerms, samePortVoyage } from './portComparison';
import type { PortSavingsSnapshot } from './portSavings';
import { utcInstant } from './utcInstant';
import { latestCheckedCard, validId } from './oneTimeAlerts';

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
  const card = latestCheckedCard(events, threadId);
  return card?.artifact_type === 'port_comparison' ? card : undefined;
}

/** A legacy voyage comparison without display terms cannot be paired with
 * an unbound alert, even if all public price inputs happen to be identical. */
export function matchesVoyage(card: PortComparisonArtifact, voyage?: PortVoyage) {
  return !!card.voyage_linked === !!voyage && samePortVoyage(card.voyage, voyage);
}

export function matchesPortAlert(card: PortComparisonArtifact, alert?: PortSavingsSnapshot | null) {
  return !!alert && alert.trigger_id === card.artifact_id && alert.comparison.result?.meets_target === true
    && matchesVoyage(card, alert.voyage) && samePortTerms(alert.comparison.terms, card.comparison.terms);
}

/** A later quantity review makes the old full-stem economics historical.
 * Public voyage details only control presentation. They never identify a
 * watch for an action or tell us how much of either leg remains open. */
export function portQuantityReviewed(events: readonly DeskEvent[], threadId: string,
  comparison: PortComparisonEvidence, voyage: PortVoyage, seq?: number) {
  const observed = instant(comparison.as_of);
  return events.some(row => {
    if (row.thread_id !== threadId || row.kind !== 'assistant_turn' || row.mode !== 'type'
      || (row.turn_state != null && row.turn_state !== 'completed') || row.content.stopped
      || row.content.guard?.replaced || row.artifacts.length !== 1) return false;
    const card = row.artifacts[0];
    if ((card.artifact_type !== 'voyage_coverage' && card.artifact_type !== 'voyage_balance')
      || card.port !== comparison.terms.planned_port || !samePortVoyage(card, voyage)) return false;
    // Notices arrive in a different stream, sometimes after the buyer's report.
    if (seq !== undefined) return row.seq > seq;
    const reviewed = instant(row.created_at);
    return reviewed != null && observed != null && reviewed > observed;
  });
}

export function directPortReply(events: readonly DeskEvent[], threadId?: string | null, last = events.at(-1)) {
  const card = latestPortComparison(events, threadId);
  const answer = events.at(-1);
  if (!card || !answer || !utcInstant(answer.created_at) || events.some(row => row.kind === 'user_forwarded'
    || row.content.attached_untrusted_text?.trim())) return;
  const created = Date.parse(answer.created_at);
  const deadline = Math.min(created + 15 * 60_000, card.voyage ? Date.parse(card.voyage.cutoff_at) : Infinity);
  if (created > Date.now() || Date.now() >= deadline) return;
  if (last === answer) return { card, deadline };
  // A matching alert lives in the feed, separate from the chat. It may
  // move the same short action down to the notice, never change its terms.
  if (!last || last.kind !== 'proactive_card' || last.mode !== 'proactive' || last.artifacts.length !== 1) return;
  const item = last.artifacts[0];
  if (item.artifact_type !== 'proactive_opportunity' || item.trigger_kind !== 'port_savings'
    || item.provenance !== 'LIVE') return;
  const alert = item.port_savings;
  if (alert && matchesPortAlert(card, alert)) return { card, deadline, alert };
}
