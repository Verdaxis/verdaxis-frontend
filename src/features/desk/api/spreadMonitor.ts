import { compareDecimals, multiplyDecimals } from '../format';
import { hedgeScenario, validQuote } from './hedgeCheck';
import { utcInstant } from './utcInstant';

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const text = (value: unknown) => typeof value === 'string' && value.length <= 240 && value.trim() !== ''
  && !/[\u0000-\u001f\u007f-\u009f]/.test(value);

// Only the watch ID crosses between the stream, conversation and voyage
// dialog. Each mounted view reads fresh prices under its own session.
export type MonitorCause = 'consent' | 'unavailable' | 'changed';
type MonitorChange = (watchId: string, cause: MonitorCause) => void;
const listeners = new Set<MonitorChange>();

export function subscribeMonitorChanges(listener: MonitorChange) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyMonitorChange(watchId: string, cause: MonitorCause, sender?: MonitorChange) {
  for (const listener of listeners) if (listener !== sender) listener(watchId, cause);
}

export function signalledWatch(body: Record<string, unknown>) {
  return Object.keys(body).length === 1 && id(body.watch_id) ? body.watch_id : null;
}

export interface MonitorReference {
  watch_id: string;
  revision: number;
  vessel: string;
  port: string;
  timezone: string;
  cutoff_at: string;
}

export interface BookReference {
  exit_bid_usd_per_mt: string;
  delivery_usd_per_mt: string;
  other_costs_usd_per_mt: string;
}

export function validBookReference(value: unknown): value is BookReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return Object.keys(ref).length === 3 && validQuote(ref.exit_bid_usd_per_mt)
    && validQuote(ref.delivery_usd_per_mt, true) && validQuote(ref.other_costs_usd_per_mt, true);
}

export function sameBookReference(left: BookReference, right: BookReference) {
  return compareDecimals(left.exit_bid_usd_per_mt, right.exit_bid_usd_per_mt) === 0
    && compareDecimals(left.delivery_usd_per_mt, right.delivery_usd_per_mt) === 0
    && compareDecimals(left.other_costs_usd_per_mt, right.other_costs_usd_per_mt) === 0;
}

// A hypothetical can carry the buyer’s own amount and basis. The watched
// prices and calculated answer always come from a current private snapshot.
export type SpreadQuestion = { kind: 'delivery' | 'bid' | 'offer' | 'margin' | 'movement' }
  | { kind: 'delivery_increase'; usd_per_mt: string }
  | { kind: 'delivery_total_increase'; usd_total: string }
  | { kind: 'supplier_offer'; usd_per_mt: string; basis: 'delivered' | 'before_delivery' };

export function validDeliveryTotal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,10})(?:\.\d{1,6})?$/.test(value)
    && compareDecimals(value, '0') === 1 && compareDecimals(value, '10000000000') !== 1;
}

export interface SpreadMonitorArtifact extends MonitorReference {
  artifact_type: 'spread_monitor';
  artifact_id: string;
  kind: 'review' | 'crossing' | 'book_crossing';
  expected_version?: number;
  expected_enabled?: boolean;
  review_until?: string;
  reference?: BookReference;
  question?: SpreadQuestion;
}

const reasons = ['missing_both', 'missing_swap', 'missing_supply', 'withdrawn', 'stale',
  'expired', 'skew', 'invalid', 'mismatch', 'inactive', 'no_offer'] as const;

export interface MonitorTerms extends MonitorReference {
  mode?: 'firm' | 'book';
  book_supported?: boolean;
  reference?: BookReference;
  reference_until?: string;
  version: number;
  server_time: string;
  product: string;
  delivery_window: string;
  hedge_period: string;
  quantity_mt: string;
  entry_usd_per_mt: string;
  target_usd_per_mt: string;
  comparator: 'lt' | 'lte';
}

export interface MonitorPair {
  enabled: true;
  state: 'inside' | 'outside';
  observed_at: string;
  valid_until: string;
  supply_at?: string;
  swap_at?: string;
  spread_usd_per_mt: string;
  effective_usd_per_mt: string;
  effective_total_usd: string;
  available_mt?: string;
  physical_ask_usd_per_mt: string;
  exit_bid_usd_per_mt: string;
  delivery_usd_per_mt: string;
  other_costs_usd_per_mt: string;
  broker_fees_usd_per_mt?: string;
}

export type MonitorSnapshot = MonitorTerms & (
  | { state: 'coverage_hold'; enabled: boolean; coverage_hold_id: string }
  | { state: 'off'; enabled: false }
  | { state: 'waiting'; enabled: true; reason: typeof reasons[number] }
  | MonitorPair
);

// A stale view retains only the consent and voyage information needed to
// stop the watch. A spread, price or quote timestamp must not survive.
export function waitingForPrice(terms: MonitorTerms, reason: 'expired' | 'stale'): MonitorSnapshot {
  const { watch_id, revision, vessel, port, timezone, cutoff_at, mode, book_supported,
    reference, reference_until, version, server_time, product, delivery_window, hedge_period,
    quantity_mt, entry_usd_per_mt, target_usd_per_mt, comparator } = terms;
  return { watch_id, revision, vessel, port, timezone, cutoff_at, mode, book_supported,
    reference, reference_until, version, server_time, product, delivery_window, hedge_period,
    quantity_mt, entry_usd_per_mt, target_usd_per_mt, comparator, state: 'waiting', enabled: true, reason };
}

const validReference = (v: Record<string, unknown>) => id(v.watch_id)
  && Number.isSafeInteger(v.revision) && Number(v.revision) > 0
  && [v.vessel, v.port, v.timezone].every(text) && utcInstant(v.cutoff_at);

function validQuestion(value: unknown): value is SpreadQuestion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const q = value as Record<string, unknown>;
  const count = Object.keys(q).length;
  if (q.kind === 'supplier_offer') return count === 3 && validQuote(q.usd_per_mt)
    && (q.basis === 'delivered' || q.basis === 'before_delivery');
  if (q.kind === 'delivery_increase') return count === 2 && validQuote(q.usd_per_mt);
  if (q.kind === 'delivery_total_increase') return count === 2 && validDeliveryTotal(q.usd_total);
  return count === 1 && (q.kind === 'delivery' || q.kind === 'bid' || q.kind === 'offer'
    || q.kind === 'margin' || q.kind === 'movement');
}

export function validMonitorArtifact(v: Record<string, unknown>) {
  return validReference(v) && id(v.artifact_id) && (v.kind === 'crossing' || v.kind === 'book_crossing' || v.kind === 'review')
    && (v.expected_enabled === undefined || typeof v.expected_enabled === 'boolean')
    && (v.expected_version === undefined || (Number.isSafeInteger(v.expected_version) && Number(v.expected_version) >= 0))
    && (v.reference == null || (v.kind === 'review' && validBookReference(v.reference)))
    && (v.review_until === undefined || (v.kind === 'review' && v.question === undefined
      && v.expected_version !== undefined && v.expected_enabled !== undefined
      && instant(v.review_until) <= instant(v.cutoff_at)))
    && (v.question === undefined || (v.kind === 'review' && v.reference === undefined && v.expected_enabled === true
      && Number(v.expected_version) > 0 && validQuestion(v.question)))
    && Object.keys(v).every(key => ['artifact_type', 'artifact_id', 'watch_id', 'revision',
      'vessel', 'port', 'timezone', 'cutoff_at', 'kind', 'expected_version', 'expected_enabled',
      'reference', 'review_until', 'question'].includes(key));
}

export function sameReference(left: MonitorReference, right: MonitorReference) {
  return left.watch_id === right.watch_id && left.revision === right.revision && left.vessel === right.vessel
    && left.port === right.port && left.timezone === right.timezone && Date.parse(left.cutoff_at) === Date.parse(right.cutoff_at);
}

// Preserve the sub-millisecond part when checking the age and skew of the pair.
const instant = (s: unknown) => {
  if (typeof s !== 'string' || !utcInstant(s)) return NaN;
  const fraction = /\.(\d+)/.exec(s)?.[1] ?? '';
  return Date.parse(s) * 1000 + Number(fraction.padEnd(6, '0').slice(3, 6));
};

export function shortensWatch(until: string | undefined, data: MonitorTerms) {
  return instant(until) < instant(data.reference_until);
}

const equalAmount = (value: unknown, expected: string | null) => typeof value === 'string'
  && /^-?\d{1,11}(?:\.\d{1,12})?$/.test(value) && expected !== null && compareDecimals(value, expected) === 0;

export function validMonitor(value: unknown): value is MonitorSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const now = instant(v.server_time);
  const cutoff = instant(v.cutoff_at);
  if (!validReference(v) || !(now < cutoff) || !Number.isSafeInteger(v.version) || Number(v.version) < 0
    || ![v.product, v.delivery_window, v.hedge_period].every(text)
    || !validQuote(v.quantity_mt) || !validQuote(v.entry_usd_per_mt)
    || typeof v.target_usd_per_mt !== 'string' || !validQuote(v.target_usd_per_mt.replace(/^-/, ''), true)
    || (v.comparator !== 'lt' && v.comparator !== 'lte')) return false;
  const book = v.mode === 'book';
  if (book) {
    if (typeof v.book_supported !== 'boolean') return false;
    // A calendar deadline is never permission to use a spot price.
    if (v.book_supported && !/^(?:SPOT|\d{4}-(?:0[1-9]|1[0-2]|Q[1-4]|CAL))$/i.test(v.delivery_window as string)) return false;
  } else if ((v.mode !== undefined && v.mode !== 'firm') || v.reference != null || v.reference_until != null) return false;
  if (v.state === 'coverage_hold') {
    return id(v.coverage_hold_id) && v.coverage_hold_id !== v.watch_id
      && v.coverage_hold_id !== '00000000-0000-0000-0000-000000000000' && typeof v.enabled === 'boolean'
      && Object.keys(v).every(key => ['watch_id', 'revision', 'vessel', 'port', 'timezone', 'cutoff_at', 'mode',
        'book_supported', 'version', 'server_time', 'product', 'delivery_window', 'hedge_period', 'quantity_mt',
        'entry_usd_per_mt', 'target_usd_per_mt', 'comparator', 'state', 'enabled', 'coverage_hold_id'].includes(key));
  }
  if ('coverage_hold_id' in v) return false;
  if (v.state === 'off') return v.enabled === false && v.reference == null && v.reference_until == null;
  if (v.enabled !== true) return false;
  const end = instant(v.reference_until);
  if (book && (!v.book_supported || !validBookReference(v.reference)
    || !(end > now && end <= now + 900_000_000))) return false;
  if (v.state === 'waiting') return book ? v.reason === 'no_offer'
    : v.reason !== 'no_offer' && reasons.some(reason => reason === v.reason);
  if (v.state !== 'inside' && v.state !== 'outside') return false;
  const observed = instant(v.observed_at);
  const until = instant(v.valid_until);
  if (!(observed <= now && until > now && until <= cutoff)) return false;
  if (book) {
    if (v.available_mt !== undefined && (typeof v.available_mt !== 'string'
      || !/^\d{1,18}(?:\.\d{1,6})?$/.test(v.available_mt)
      || compareDecimals(v.available_mt, v.quantity_mt) === -1)) return false;
    if (!(until <= Math.min(end, observed + 15_000_000)) || v.broker_fees_usd_per_mt != null
      || v.supply_at != null || v.swap_at != null || !validBookReference(v.reference)
      || !equalAmount(v.exit_bid_usd_per_mt, v.reference.exit_bid_usd_per_mt)
      || !equalAmount(v.delivery_usd_per_mt, v.reference.delivery_usd_per_mt)
      || !equalAmount(v.other_costs_usd_per_mt, v.reference.other_costs_usd_per_mt)) return false;
  } else {
    const supply = instant(v.supply_at);
    const swap = instant(v.swap_at);
    if (!(observed === Math.max(supply, swap) && Math.abs(supply - swap) <= 15_000_000
      && until <= Math.min(supply, swap) + 60_000_000)) return false;
    // Broker fees are a component of other costs. Never add them twice.
    if (!validQuote(v.broker_fees_usd_per_mt, true) || !validQuote(v.other_costs_usd_per_mt, true)
      || compareDecimals(v.broker_fees_usd_per_mt, v.other_costs_usd_per_mt) === 1) return false;
  }
  const pair = hedgeScenario(v);
  if (!pair) return false;
  const cmp = compareDecimals(pair.spread_usd_per_mt, v.target_usd_per_mt);
  return equalAmount(v.spread_usd_per_mt, pair.spread_usd_per_mt)
    && equalAmount(v.effective_usd_per_mt, pair.effective_usd_per_mt)
    && equalAmount(v.effective_total_usd, multiplyDecimals(v.quantity_mt, pair.effective_usd_per_mt))
    && (v.state === 'inside') === (cmp === -1 || (cmp === 0 && v.comparator === 'lte'));
}
