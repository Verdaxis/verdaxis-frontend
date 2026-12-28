import type { DeskEvent, HedgeCheckArtifact } from './deskTypes';
import { latestCheckedCard, validId } from './oneTimeAlerts';
import { utcInstant } from './utcInstant';

function manualCard(events: readonly DeskEvent[], threadId?: string | null) {
  const request = events.at(-2);
  const answer = events.at(-1);
  if (!answer || !request || request.mode !== 'type' || request.kind !== 'user_text'
    || !request.content.text?.trim() || request.content.clarification || request.content.review_plan_id
    || request.content.annual_brief_id || request.content.port_comparison_id
    || !utcInstant(request.created_at) || !utcInstant(answer.created_at)
    || Date.parse(request.created_at) > Date.parse(answer.created_at)) return;
  const card = latestCheckedCard(events, threadId);
  if (card?.artifact_type === 'hedge_check' && !card.physical_book) return card;
}

// The server binds the oldest matched position to the entered prices. Never
// infer permission from a phrase in an old message or renew it after a bid.
export function hedgeReplyUntil(events: readonly DeskEvent[], threadId?: string | null) {
  const answer = events.at(-1);
  const request = events.at(-2);
  const expires = answer?.content.hedge_reply_until;
  if (!answer || !request || !expires || !utcInstant(expires) || !manualCard(events, threadId)
    || events.some(e => e.kind === 'user_forwarded' || e.content.attached_untrusted_text?.trim())) return;
  const until = Date.parse(expires);
  const answered = Date.parse(answer.created_at);
  if (answered <= Date.now() && until > answered && until <= Date.parse(request.created_at) + 15 * 60_000) return until;
}

function sameStem(a: HedgeCheckArtifact, b: HedgeCheckArtifact) {
  return a.artifact_id !== b.artifact_id && a.quantity_mt === b.quantity_mt
    && a.entry_usd_per_mt === b.entry_usd_per_mt && a.target_usd_per_mt === b.target_usd_per_mt
    && (a.target_comparator ?? 'lte') === (b.target_comparator ?? 'lte')
    && a.physical_ask_usd_per_mt === b.physical_ask_usd_per_mt
    && a.delivery_usd_per_mt === b.delivery_usd_per_mt && a.other_costs_usd_per_mt === b.other_costs_usd_per_mt;
}

// Only a successful repricing retires the earlier answer. An intervening
// proactive notice has its own sequence and never changes a chat pairing.
export function earlierHedges(events: readonly DeskEvent[]): ReadonlySet<string> {
  const earlier = new Set<string>();
  let previous: DeskEvent | undefined;
  let before: DeskEvent | undefined;
  let request: DeskEvent | undefined;
  for (const answer of events) {
    if (answer.mode === 'proactive') continue;
    if (previous && before && request && validId(answer.content.hedge_reprices)
      && answer.content.hedge_reprices === before.id && before.seq + 1 === request.seq
      && before.thread_id === answer.thread_id && utcInstant(answer.content.hedge_reply_until)) {
      const original = manualCard([previous, before], before.thread_id);
      const correction = manualCard([request, answer], answer.thread_id);
      if (original && correction && sameStem(original, correction)) earlier.add(before.id);
    }
    previous = before;
    before = request;
    request = answer;
  }
  return earlier;
}
