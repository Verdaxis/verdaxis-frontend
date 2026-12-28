import { positiveAmount, utcInstant } from '../../api/alertPrice';
import type { CompliantCostArtifact, ProcurementPlan } from '../../api/deskTypes';
import { compareDecimals, sumDecimals } from '../../format';

export function isPartialOption(option: CompliantCostArtifact['options'][number], quantity: string): boolean {
  return option.covers_requested_quantity === false || (option.available_quantity_mt != null
    && positiveAmount(quantity) && compareDecimals(option.available_quantity_mt, quantity) === -1);
}

/** A quote may age out before the server's review window closes. */
export function reviewDeadline(plan: ProcurementPlan): number {
  if (!utcInstant(plan.observed_at) || !utcInstant(plan.review_by)) return 0;
  let end = Date.parse(plan.review_by);
  const age = plan.max_quote_age_minutes;
  if (age != null && (!Number.isSafeInteger(age) || age < 1 || age > 10_080)) return 0;
  for (const leg of plan.legs) {
    if (!utcInstant(leg.offer_updated_at)) return 0;
    const updated = Date.parse(leg.offer_updated_at);
    if (updated > Date.parse(plan.observed_at)) return 0;
    if (age != null) end = Math.min(end, updated + age * 60_000);
  }
  return end;
}

/**
 * Coverage belongs to the selected legs, not to the cheapest row in the
 * comparison. Check the quantities at their original decimal precision.
 */
export function coversRequest(plan: ProcurementPlan, quantity: string): boolean {
  if (!positiveAmount(quantity) || !positiveAmount(plan.max_covered_mt)
    || compareDecimals(plan.max_covered_mt, quantity) === -1) return false;
  if (plan.action === 'review_bid') {
    if (plan.reason !== 'full_coverage' || plan.legs.length !== 1) return false;
  } else if (plan.action !== 'review_split' || !plan.allow_split || plan.legs.length !== 2
    || (plan.reason !== 'lower_cost_split' && plan.reason !== 'split_for_coverage')
    || plan.split_delivery_usd == null || !validFee(plan.split_delivery_usd)) return false;
  const point = plan.legs[0].delivery_point;
  const ids = new Set<string>();
  for (const leg of plan.legs) {
    if (!point || !plan.searched_points.includes(point) || leg.delivery_point !== point
      || !leg.offer_id.trim() || ids.has(leg.offer_id) || !Number.isSafeInteger(leg.offer_version) || leg.offer_version < 1
      || !positiveAmount(leg.size_mt) || !positiveAmount(leg.ask_usd_per_mt)) return false;
    ids.add(leg.offer_id);
  }
  const total = sumDecimals(plan.legs.map(leg => leg.size_mt));
  return total !== null && compareDecimals(total, quantity) === 0;
}

export function validFee(value: string) {
  return /^\d{1,7}(?:\.\d{1,2})?$/.test(value) && compareDecimals(value, '1000000') !== 1;
}

export function hasBidTerms(plan: ProcurementPlan) {
  const limit = plan.limit_usd_per_mt;
  return plan.can_prepare_bid && plan.action === 'review_bid' && plan.legs.length === 1
    && plan.delivery_on == null && plan.specification == null && positiveAmount(limit)
    && compareDecimals(plan.legs[0].ask_usd_per_mt, limit) === 0;
}
