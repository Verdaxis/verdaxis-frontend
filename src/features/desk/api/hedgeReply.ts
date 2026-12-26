import type { DeskEvent } from './deskTypes';
import { latestCheckedCard } from './oneTimeAlerts';
import { utcInstant } from './utcInstant';

// The editor hint and editable quote template share a deadline. Neither
// sends a turn. The server rechecks the buyer's original terms on reply.
export function hedgeReplyUntil(events: readonly DeskEvent[], threadId?: string | null) {
  if (events.at(-1)?.artifacts[0]?.artifact_type !== 'hedge_check'
    || events.some(e => e.kind === 'user_forwarded' || e.content.attached_untrusted_text?.trim())) return;

  // A second correction does not extend the lifetime of the original ask.
  for (let end = events.length; end >= 2 && end > events.length - 24; end -= 2) {
    const card = latestCheckedCard(end === events.length ? events : events.slice(0, end), threadId);
    const request = events[end - 2];
    const answer = events[end - 1];
    const text = request.content.text?.trim();
    if (card?.artifact_type !== 'hedge_check' || card.physical_book || !text || request.mode !== 'type'
      || request.kind !== 'user_text' || request.content.clarification || request.content.review_plan_id
      || request.content.annual_brief_id || request.content.port_comparison_id
      || !utcInstant(request.created_at) || !utcInstant(answer.created_at)
      || Date.parse(request.created_at) > Date.parse(answer.created_at) || Date.parse(answer.created_at) > Date.now()) return;
    if (/\blong\b|多头/i.test(text)) {
      if (/\b(below|under|less than|lower than|strictly|watch|voyage|vessel|order|supplier|book|verdaxis)\b|[<＜]|低于|小于|少于|不到|以下|监控|提醒|航次|订单|供应商|盘口/i.test(text)) return;
      return Date.parse(request.created_at) + 15 * 60_000;
    }
    if (!/^(?:(?:my|the)\s+)?(?:swap\s+)?(?:exit\s+)?bid\b|^(?:我的)?(?:掉期(?:平仓)?|平仓)?买价/i.test(text)) return;
  }
}
