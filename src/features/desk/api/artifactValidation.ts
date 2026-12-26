// The shape check of a Desk artifact from the server.
//
// A card reads some parts of its artifact without a check: lists that it maps
// and the fields of their entries, objects that it opens and IDs that its
// actions send. An artifact without them would crash the card, so the client
// drops it before it reaches state.

import { validMonitorArtifact } from './spreadMonitor';
import { compareDecimals, sumDecimals } from '../format';
import { utcInstant } from './utcInstant';
import type { AlertSnapshot, DeskArtifact, DeskArtifactType } from './deskTypes';
import { voyageId, validHeadsUp, validVoyageBalance, validVoyageCoverage, validVoyageDraft, validVoyageQuote } from './voyageChecks';
import { validHedgeCheck } from './hedgeCheck';
import { validSavingsAlert } from './portSavings';
import { validPhysicalAlert, validPhysicalDraft } from './physicalAlerts';
import { validPortComparison as validPortComparisonArtifact } from './portComparison';

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isString = (value: unknown): value is string => typeof value === 'string';

const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);

/** True for a field that a card shows or formats only when it is set. */
const isOptionalString = (value: unknown): boolean => value === undefined || value === null || isString(value);

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const isDecimalText = (value: unknown): boolean => isString(value) && /^[+-]?\d+(?:\.\d+)?$/.test(value);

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
const isRecordList = (
  value: unknown,
  keys: readonly string[],
  check?: (entry: Record<string, unknown>) => boolean,
): boolean => (
  Array.isArray(value) && value.every((entry) => isRecord(entry) && hasStringFields(entry, keys) && (!check || check(entry)))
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
const SPREAD_LEVELS = [
  'best_bid_usd_per_mt', 'best_ask_usd_per_mt', 'best_real_bid_usd_per_mt', 'best_real_ask_usd_per_mt',
  'benchmark_usd_per_mt', 'bid_ask_spread_usd_per_mt', 'real_bid_ask_spread_usd_per_mt',
  'best_real_bid_quantity_mt', 'best_real_ask_quantity_mt', 'total_real_bid_quantity_mt', 'total_real_ask_quantity_mt',
] as const;
const isSpreadSlice = (slice: unknown) => isRecord(slice)
  && (slice.demo_status === 'REAL_ONLY' || slice.demo_status === 'MIXED'
    || slice.demo_status === 'DEMO_ONLY' || slice.demo_status === 'EMPTY')
  && optionalFieldsPass(slice, SPREAD_LEVELS, isDecimalText);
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
const MANDATE_AMOUNTS = [
  'max_order_qty_mt', 'max_daily_qty_mt', 'max_price_usd', 'spread_over_index_usd', 'last_look_threshold_mt',
] as const;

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
const ORDER_PROPOSAL_FLAGS = ['accepts_orders', 'executable_market', 'order_recovery_required'] as const;
const OFFER_TABLE_FLAGS = ['certified_only'] as const;
const OFFER_ROW_FLAGS = ['executable', 'is_cheapest'] as const;
const COST_OPTION_FLAGS = ['executable', 'covers_requested_quantity'] as const;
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
  isRecordList(value, LADDER_ROW_KEYS, (row) => hasStringFields(row, [], LADDER_ROW_OPTIONAL_KEYS))
);

/** True when `value` holds the assumptions that the cost ranking card shows and edits. */
const isCostAssumptions = (value: unknown): boolean => (
  isRecord(value)
  && hasStringFields(value, COST_ASSUMPTION_KEYS, COST_ASSUMPTION_OPTIONAL_KEYS)
  && isFiniteNumber(value.reporting_year)
);

// A saved snapshot carries only booking labels, never raw watch terms or quotes.
function validVoyageAttention({ artifact_id, summary }: Record<string, unknown>) {
  if (!isString(artifact_id) || !voyageId.test(artifact_id) || !isRecord(summary)
    || Object.keys(summary).length !== 3 || !utcInstant(summary.as_of)
    || !isFiniteNumber(summary.total) || !Number.isSafeInteger(summary.total) || summary.total < 0
    || !Array.isArray(summary.items) || summary.items.length !== Math.min(10, summary.total)) return false;
  return summary.items.every(item => {
    if (!isRecord(item) || !isString(item.cutoff_at) || !utcInstant(item.cutoff_at)
      || ![item.vessel, item.port, item.timezone].every(label => isString(label) && !!label
        && label.trim() === label && [...label].length <= 120 && !/[\u0000-\u001f\u007f-\u009f]/.test(label))
      || !isString(item.priority) || !['urgent', 'today', 'paused', 'passed'].includes(item.priority)) return false;
    const early = 'check_in_at' in item || 'check_in_reminder' in item;
    if (early && (item.priority !== 'today' || !isString(item.check_in_at) || !utcInstant(item.check_in_at)
      || Date.parse(item.check_in_at) >= Date.parse(item.cutoff_at) || !isString(item.check_in_reminder)
      || !['pending', 'sent', 'suppressed'].includes(item.check_in_reminder))) return false;
    const held = item.coverage_required === true;
    if (held && ('objective' in item || item.priority === 'passed')) return false;
    if (Object.keys(item).length !== 6 + Number(item.objective === 'physical') + Number(held) + (early ? 2 : 0)) return false;
    const pending = item.priority === 'passed' ? 'closed' : item.priority === 'paused' ? 'paused' : 'pending';
    return item.reminder === pending || item.reminder === 'sent' || item.reminder === 'suppressed';
  });
}

// Only allow the terms that will appear in the confirmation. Thresholds
// are exact rust_decimal values, bounded by the trigger API.
const alertThreshold = (value: unknown) => isString(value) && /^\d{1,6}(?:\.\d{1,28})?$/.test(value)
  && BigInt(value.replace('.', '')) < (1n << 96n)
  && compareDecimals(value, '0') === 1 && compareDecimals(value, '100000') !== 1;
const alertText = (value: unknown) => isString(value) && value.length > 0 && value.trim() === value;

const alertId = (id: unknown) => isString(id) && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id);

function validAlertTerms({ kind, config, brief_schedule: schedule }: Record<string, unknown>, editing = false) {
  if (!isRecord(config)) return false;
  const size = Object.keys(config).length;
  if (kind === 'morning_brief') {
    return size === 0 && isRecord(schedule) && (editing ? isBoolean(schedule.enabled) : schedule.enabled === true)
      && isFiniteNumber(schedule.hour_utc) && Number.isInteger(schedule.hour_utc)
      && schedule.hour_utc >= 0 && schedule.hour_utc < 24
      && isFiniteNumber(schedule.minute_utc) && Number.isInteger(schedule.minute_utc)
      && schedule.minute_utc >= 0 && schedule.minute_utc < 60;
  }
  if (schedule != null) return false;
  if (kind === 'match_approval') return size === 0;
  if (!alertText(config.market_product)) return false;
  if (kind === 'compliant_savings') return size === 2 && alertThreshold(config.min_savings_usd_per_mt);
  if (size !== 3 || !alertText(config.delivery_point)) return false;
  if (kind === 'bid_demand') return alertThreshold(config.min_quantity_mt);
  return (kind === 'price_above' || kind === 'price_below') && alertThreshold(config.threshold_usd_per_mt);
}

function validAlertSnapshot(value: unknown): value is AlertSnapshot {
  return isRecord(value) && alertId(value.id) && validAlertTerms(value, true) && isBoolean(value.enabled)
    && isFiniteNumber(value.cooldown_seconds) && Number.isInteger(value.cooldown_seconds)
    && value.cooldown_seconds >= 60 && value.cooldown_seconds <= 604800
    && utcInstant(value.created_at) && utcInstant(value.updated_at)
    && (value.last_fired_at == null || utcInstant(value.last_fired_at));
}

// A review can only change the threshold, delivery time and on/off switch.
function validAlertChange({ artifact_id, before, after }: Record<string, unknown>) {
  if (!alertId(artifact_id) || !validAlertSnapshot(before) || !validAlertSnapshot(after)
    || before.id !== after.id || before.kind !== after.kind || before.created_at !== after.created_at
    || before.updated_at !== after.updated_at || before.cooldown_seconds !== after.cooldown_seconds
    || before.config.market_product !== after.config.market_product
    || before.config.delivery_point !== after.config.delivery_point
    || before.brief_schedule?.enabled !== after.brief_schedule?.enabled) return false;
  return before.enabled !== after.enabled
    || before.brief_schedule?.hour_utc !== after.brief_schedule?.hour_utc
    || before.brief_schedule?.minute_utc !== after.brief_schedule?.minute_utc
    || Object.keys(before.config).some(key => key !== 'market_product' && key !== 'delivery_point'
      && compareDecimals(before.config[key], after.config[key]) !== 0);
}

// Missing resume_at must never turn a scheduled pause into an indefinite one.
function validMandatePause({ artifact_id, mandate: rule, resume_at: resume }: Record<string, unknown>) {
  if (!alertId(artifact_id) || !isRecord(rule) || !alertId(rule.id) || rule.status !== 'active' || rule.resume_at != null
    || !isString(rule.label) || !rule.label.trim() || !isRecord(rule.rules)
    || !hasStringFields(rule.rules, ['delivery_point', 'market_product'])
    || !isDecimalText(rule.max_order_qty_mt) || !isDecimalText(rule.max_daily_qty_mt)
    || !optionalFieldsPass(rule, MANDATE_AMOUNTS, isDecimalText)
    || !utcInstant(rule.created_at) || !utcInstant(rule.updated_at)
    || !isString(rule.expires_at) || !utcInstant(rule.expires_at)) return false;
  if (rule.kind === 'buyer_mandate' ? !isDecimalText(rule.max_price_usd)
    : rule.kind !== 'supplier_quote_rule' || !isDecimalText(rule.spread_over_index_usd)) return false;
  return resume === null || (isString(resume) && utcInstant(resume) && !resume.includes('.')
    && Date.parse(resume) < Date.parse(rule.expires_at));
}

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
function validPortComparison(value: unknown): boolean {
  if (!isRecord(value) || !isString(value.origin) || !value.origin.trim()
    || !isString(value.max_extra_usd) || !/^\d{1,22}\.\d{2}$/.test(value.max_extra_usd)
    || !isString(value.origin_total_usd) || !/^-?\d{1,22}\.\d{2}$/.test(value.origin_total_usd)) return false;
  if (value.break_even_usd == null) return true;
  // An exact tie is not a saving. The affordable amount is one cent less.
  const nextCent = sumDecimals([value.max_extra_usd, '0.01']);
  return isString(value.break_even_usd) && /^\d{1,22}\.\d{2}$/.test(value.break_even_usd)
    && nextCent != null && compareDecimals(nextCent, value.break_even_usd) === 0;
}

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
  && optionalFieldsPass(plan, ['port_comparison'], validPortComparison)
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
    isRecordList(artifact.options, COST_OPTION_KEYS, (option) => (
      optionalFieldsPass(option, ['available_quantity_mt'], isDecimalText)
    ))
    && optionalFieldsPass(artifact, ['quantity_mt'], isDecimalText)
    && entriesHaveTypedFields(artifact.options, COST_OPTION_FLAGS, COST_OPTION_COUNTS)
    && isCostAssumptions(artifact.assumptions)
    && optionalFieldsPass(artifact, ['recommendation'], isProcurementPlan)
  ),
  hedge_check: validHedgeCheck,
  port_comparison: validPortComparisonArtifact,
  alert_draft: draft => alertId(draft.artifact_id) && validAlertTerms(draft),
  alert_change: validAlertChange,
  voyage_attention: validVoyageAttention,
  voyage_coverage: validVoyageCoverage,
  voyage_balance: validVoyageBalance,
  voyage_draft: validVoyageDraft,
  physical_offer_draft: validPhysicalDraft,
  voyage_quote: validVoyageQuote,
  spread_snapshot: (artifact) => (
    isSpreadSlice(artifact.slice_a) && isSpreadSlice(artifact.slice_b)
    && optionalFieldsPass(artifact, ['best_bid_diff_usd', 'best_ask_diff_usd', 'benchmark_diff_usd'], isDecimalText)
  ),
  trade_digest: (artifact) => (
    isRecordList(artifact.trades, TRADE_KEYS, (trade) => (
      trade.provenance === undefined || trade.provenance === 'LIVE' || trade.provenance === 'DEMO'
    ))
    && optionalFieldsPass(artifact, ['total_quantity_mt', 'total_value_usd'], isDecimalText)
    && (artifact.includes_demo_trades === undefined || isBoolean(artifact.includes_demo_trades))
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
  mandate_pause: validMandatePause,
  mandate_proposal: (artifact) => (
    hasStringFields(artifact, ['kind', 'label'], ['mandate_id', 'status', 'expires_at', 'updated_at'])
    && optionalFieldsPass(artifact, MANDATE_AMOUNTS, isDecimalText)
    && (artifact.rules == null || (
      isRecord(artifact.rules) && hasStringFields(artifact.rules, [], ['market_product', 'delivery_point'])
    ))
  ),
  spread_monitor: validMonitorArtifact,
  booking_reminder: (a) => validHeadsUp(a.heads_up_hours) && isString(a.watch_id) && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(a.watch_id)
    && Number.isSafeInteger(a.revision) && Number(a.revision) > 0
    && isString(a.cutoff_at) && /(?:Z|\+00:00)$/.test(a.cutoff_at) && Number.isFinite(Date.parse(a.cutoff_at))
    && [a.vessel, a.port, a.timezone].every(v => isString(v) && v.trim() !== '' && v.length <= 240),
  proactive_opportunity: (artifact) => isString(artifact.headline) && isString(artifact.summary)
    && (artifact.trigger_kind === 'physical_offer' ? validPhysicalAlert(artifact) : artifact.physical_offer_alert == null)
    && (artifact.trigger_kind === 'port_savings' ? validSavingsAlert(artifact) : artifact.port_savings == null),
  execution_receipt: (artifact) => hasStringFields(artifact, EXECUTION_RECEIPT_KEYS)
    && optionalFieldsPass(artifact, ['reconciled'], isBoolean),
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
