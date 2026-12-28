import type { DeskEvent } from './deskTypes';

const planUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reviewTag = '-0001-8b1d-';

// One review per stored ranking, across tabs, languages and lost responses.
// A UUIDv8 tag distinguishes a review even if an older read drops the field.
export function reviewTurnId(planId: unknown): string | undefined {
  if (typeof planId !== 'string' || !planUuid.test(planId)) return;
  return planId.slice(0, 8) + reviewTag + planId.slice(19);
}

export function isReviewTurnId(id: unknown) {
  return typeof id === 'string' && id.slice(8, 19) === reviewTag;
}

/** Older callers can have a random turn UUID. Always reuse the recorded ID
 * on an interrupted review, and never identify a plan by its message text. */
export function matchesReview(event: DeskEvent, planId: string) {
  const expected = reviewTurnId(planId);
  const id = event.client_turn_id;
  return !!expected && typeof id === 'string' && (planUuid.test(id) || id === expected)
    && event.kind === 'user_text' && event.mode === 'type' && event.content?.review_plan_id === planId
    && event.content.attached_untrusted_text == null && event.content.clarification == null;
}
