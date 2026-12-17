// The shape check of a Desk artifact from the server.
//
// A card reads some parts of its artifact without a check: lists that it maps
// and the fields of their entries, objects that it opens and IDs that its
// actions send. An artifact without them would crash the card, so the client
// drops it before it reaches state.

import type { DeskArtifact, DeskArtifactType } from './deskTypes';

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isString = (value: unknown): value is string => typeof value === 'string';

const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);

/** True for a field that a card shows or formats only when it is set. */
const isOptionalString = (value: unknown): boolean => value === undefined || value === null || isString(value);

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * True when every one of `keys` that `record` sets (not null or absent) passes
 * `check`. A card reads a set flag or count as it is: a string such as
 * `"false"` would be a true flag, and an object would print as a count.
 */
const optionalFieldsPass = (
  record: Record<string, unknown>,
  keys: readonly string[],
  check: (value: unknown) => boolean,
): boolean => keys.every((key) => record[key] === undefined || record[key] === null || check(record[key]));

/** True when `artifact` has a string at every one of `keys`, and a string, null or nothing at each of `optionalKeys`. */
const hasStringFields = (
  artifact: Record<string, unknown>,
  keys: readonly string[],
  optionalKeys: readonly string[] = [],
): boolean => keys.every((key) => isString(artifact[key])) && optionalKeys.every((key) => isOptionalString(artifact[key]));

/** True when `value` is a list of objects that each have a string at every one of `keys`. */
const isRecordList = (value: unknown, keys: readonly string[]): boolean => (
  Array.isArray(value) && value.every((entry) => isRecord(entry) && keys.every((key) => isString(entry[key])))
);

// The string fields of each list entry that a card renders, formats as a decimal or uses as a key.
const OFFER_ROW_KEYS = ['delivery_point', 'price_usd_per_mt', 'quantity_mt'] as const;
const COST_OPTION_KEYS = [
  'delivery_point',
  'fuel_price_usd_per_mt',
  'ets_cost_usd_per_mt',
  'fueleu_delta_usd_per_mt',
  'total_compliant_usd_per_mt',
  'total_voyage_compliant_usd',
] as const;
const TRADE_KEYS = ['delivery_point', 'price_usd_per_mt', 'quantity_mt', 'value_usd'] as const;
const LADDER_ROW_KEYS = [
  'proposal_id',
  'availability_window',
  'quantity_mt',
  'limit_price_usd',
  'value_usd',
  'status',
] as const;
const LADDER_ROW_OPTIONAL_KEYS = ['order_id', 'error_message'] as const;

// The string fields of a proposal card: it formats the decimals and dates, and shows or sends the rest.
const ORDER_PROPOSAL_KEYS = [
  'proposal_id',
  'side',
  'market_product',
  'delivery_point',
  'availability_window',
  'quantity_mt',
  'status',
] as const;
const ORDER_PROPOSAL_OPTIONAL_KEYS = [
  'limit_price_usd',
  'total_value_usd',
  'expires_at',
  'compliance_profile_label',
  'order_id',
  'source_text',
] as const;
const LADDER_PROPOSAL_KEYS = [
  'ladder_group_id',
  'side',
  'market_product',
  'delivery_point',
  'price_step_usd',
  'total_quantity_mt',
  'total_value_usd',
] as const;
const LADDER_PROPOSAL_OPTIONAL_KEYS = ['compliance_profile_label'] as const;

// The fields of a receipt card: it formats the decimals, shows the side in a
// badge, looks up the channel label, and shows the rest as text.
const EXECUTION_RECEIPT_KEYS = [
  'order_id',
  'side',
  'market_product',
  'delivery_point',
  'availability_window',
  'quantity_mt',
  'price_usd_per_mt',
  'executed_via',
] as const;

// The assumptions of a cost ranking: the card shows each string, formats the decimals and shows the year.
const COST_ASSUMPTION_KEYS = [
  'from_port',
  'to_port',
  'ets_price_eur_per_tonne',
  'eur_to_usd',
  'fueleu_target_gco2_mj',
] as const;
const COST_ASSUMPTION_OPTIONAL_KEYS = ['vessel_name'] as const;

// The flags and the counts of each artifact and list entry. A card branches on a flag and formats a count.
const ORDER_PROPOSAL_FLAGS = ['accepts_orders', 'executable_market'] as const;
const OFFER_TABLE_FLAGS = ['certified_only'] as const;
const OFFER_ROW_FLAGS = ['executable', 'is_cheapest'] as const;
const COST_OPTION_FLAGS = ['executable'] as const;
const COST_OPTION_COUNTS = ['rank'] as const;
const TRADE_FLAGS = ['is_yours'] as const;
const TRADE_DIGEST_COUNTS = ['trade_count'] as const;
const LADDER_PROPOSAL_COUNTS = ['draft_count'] as const;

/** True when `value` is a list of objects whose set `flags` are booleans and whose set `counts` are finite numbers. */
const entriesHaveTypedFields = (
  value: unknown,
  flags: readonly string[],
  counts: readonly string[] = [],
): boolean => (
  Array.isArray(value)
  && value.every((entry) => (
    isRecord(entry) && optionalFieldsPass(entry, flags, isBoolean) && optionalFieldsPass(entry, counts, isFiniteNumber)
  ))
);

/** True when `value` is a list of ladder rows that the ladder card can render. */
const isLadderRowList = (value: unknown): boolean => (
  isRecordList(value, LADDER_ROW_KEYS)
  && (value as Record<string, unknown>[]).every((row) => hasStringFields(row, [], LADDER_ROW_OPTIONAL_KEYS))
);

/** True when `value` holds the assumptions that the cost ranking card shows and edits. */
const isCostAssumptions = (value: unknown): boolean => (
  isRecord(value)
  && hasStringFields(value, COST_ASSUMPTION_KEYS, COST_ASSUMPTION_OPTIONAL_KEYS)
  && isFiniteNumber(value.reporting_year)
);

/**
 * The parts of each artifact type that its card reads without a check: lists
 * that it maps and the fields of their entries, objects that it opens and IDs
 * that its actions send. A frame without them would crash the card, so the
 * client drops it. A type that this client does not know passes; the renderer
 * shows nothing for it.
 */
const PLAN_ACTIONS = ['review_bid', 'review_split', 'wait'];
const PLAN_REASONS = ['full_coverage', 'lower_cost_split', 'split_for_coverage', 'no_eligible_volume',
  'insufficient_volume', 'below_minimum_lot', 'missing_minimum_lot', 'split_charges_unknown', 'narrow_search'];
const isProcurementPlan = (plan: unknown): boolean => (
  isRecord(plan)
  && isString(plan.action) && PLAN_ACTIONS.includes(plan.action)
  && isString(plan.reason) && PLAN_REASONS.includes(plan.reason)
  && hasStringFields(plan, ['observed_at', 'review_by', 'max_covered_mt', 'min_net_savings_usd'],
    ['delivery_on', 'specification', 'estimated_total_compliant_usd', 'estimated_total_fuel_usd', 'limit_usd_per_mt',
      'split_delivery_usd', 'max_split_delivery_for_savings_usd', 'considered_split_net_savings_usd'])
  && isString(plan.observed_at) && Number.isFinite(Date.parse(plan.observed_at))
  && isString(plan.review_by) && Number.isFinite(Date.parse(plan.review_by))
  && isBoolean(plan.allow_split) && isBoolean(plan.can_prepare_bid)
  && isStringList(plan.searched_points)
  && optionalFieldsPass(plan, ['max_quote_age_minutes'], isFiniteNumber)
  && isRecordList(plan.legs, ['offer_id', 'delivery_point', 'size_mt', 'ask_usd_per_mt',
    'estimated_compliant_usd_per_mt', 'offer_updated_at'])
  && (plan.legs as Record<string, unknown>[]).every((leg) => isFiniteNumber(leg.offer_version))
);

const ARTIFACT_SHAPE_CHECKS: Record<DeskArtifactType, (artifact: Record<string, unknown>) => boolean> = {
  offer_table: (artifact) => (
    isRecordList(artifact.rows, OFFER_ROW_KEYS)
    && entriesHaveTypedFields(artifact.rows, OFFER_ROW_FLAGS)
    && isStringList(artifact.searched_points)
    && optionalFieldsPass(artifact, OFFER_TABLE_FLAGS, isBoolean)
  ),
  compliant_cost_ranking: (artifact) => (
    isRecordList(artifact.options, COST_OPTION_KEYS)
    && entriesHaveTypedFields(artifact.options, COST_OPTION_FLAGS, COST_OPTION_COUNTS)
    && isCostAssumptions(artifact.assumptions)
    && optionalFieldsPass(artifact, ['recommendation'], isProcurementPlan)
  ),
  spread_snapshot: (artifact) => isRecord(artifact.slice_a) && isRecord(artifact.slice_b),
  trade_digest: (artifact) => (
    isRecordList(artifact.trades, TRADE_KEYS)
    && entriesHaveTypedFields(artifact.trades, TRADE_FLAGS)
    && optionalFieldsPass(artifact, TRADE_DIGEST_COUNTS, isFiniteNumber)
  ),
  order_proposal: (artifact) => (
    hasStringFields(artifact, ORDER_PROPOSAL_KEYS, ORDER_PROPOSAL_OPTIONAL_KEYS)
    && optionalFieldsPass(artifact, ORDER_PROPOSAL_FLAGS, isBoolean)
  ),
  ladder_proposal: (artifact) => (
    hasStringFields(artifact, LADDER_PROPOSAL_KEYS, LADDER_PROPOSAL_OPTIONAL_KEYS)
    && optionalFieldsPass(artifact, LADDER_PROPOSAL_COUNTS, isFiniteNumber)
    && isLadderRowList(artifact.rows)
  ),
  clarification: (artifact) => isString(artifact.question) && isStringList(artifact.options),
  mandate_proposal: (artifact) => isString(artifact.kind) && isString(artifact.label),
  proactive_opportunity: (artifact) => isString(artifact.headline) && isString(artifact.summary),
  execution_receipt: (artifact) => hasStringFields(artifact, EXECUTION_RECEIPT_KEYS),
};

const isKnownArtifactType = (type: string): type is DeskArtifactType => (
  Object.prototype.hasOwnProperty.call(ARTIFACT_SHAPE_CHECKS, type)
);

/**
 * True when `value` is an artifact that a Desk card can render without a
 * crash. Every path that brings artifacts into the app (the voice socket, the
 * live feed, the thread history and the turn answer) checks each one with this.
 */
export const isValidDeskArtifact = (value: unknown): value is DeskArtifact => {
  if (!isRecord(value) || !isString(value.artifact_type) || !isString(value.artifact_id)) return false;
  if (!isKnownArtifactType(value.artifact_type)) return true;
  return ARTIFACT_SHAPE_CHECKS[value.artifact_type](value);
};

/** The artifacts of `artifacts` that pass `isValidDeskArtifact`. */
export const validDeskArtifacts = (artifacts: readonly unknown[]): DeskArtifact[] => (
  artifacts.filter(isValidDeskArtifact)
);

/**
 * The event with only the artifacts that pass `isValidDeskArtifact`. An event
 * whose artifact list is null, absent or not a list gets an empty list, because
 * the views read the list of each event. An event whose artifacts all pass is
 * returned as it is.
 */
export function withValidArtifacts<T>(event: T): T {
  if (!isRecord(event)) return event;
  if (!Array.isArray(event.artifacts)) return { ...event, artifacts: [] };
  const artifacts: unknown[] = event.artifacts;
  const valid = validDeskArtifacts(artifacts);
  return valid.length === artifacts.length ? event : { ...event, artifacts: valid };
}
