import { APPROVED_TRADING_PORTS } from '../../../data';
import { CALENDAR_WINDOW_RE, MONTH_WINDOW_RE, QUARTER_WINDOW_RE } from '../../../utils/availabilityWindow';
import { isOrderbookMarketProduct, LANE_RESTRICTED_MARKET_PRODUCTS } from '../../../utils/marketProduct';
import { compareDecimals, multiplyDecimals, sumDecimals } from '../format';
import { ask, instant, MAX_RATE, units } from './marketAsk';
import { utcInstant as timestamp } from './utcInstant';
import { hedgeScenario, validQuote } from './hedgeCheck';
import type { VoyageBalanceArtifact, VoyageCoverageArtifact } from './deskTypes';
import type { HedgedVoyageWatch, OpenBalance, PhysicalOffer, VoyageTerms, VoyageWatch, VoyageQuote, VoyageReview, VoyageRecap } from './voyages';

export const voyageId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const comparator = (op: unknown) => op === 'lt' || op === 'lte';
export const record = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown) => typeof v === 'string' && /^-?\d{1,11}(?:\.\d{1,12})?$/.test(v);

const text = (v: unknown) => typeof v === 'string' && !!v.trim() && v.trim() === v
  && !/[\u0000-\u001f\u007f-\u009f]/.test(v) && [...v].length <= 120;
export { text as validVoyageText };

export const validHeadsUp = (v: unknown) => v === undefined
  || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 168);

function validPrior(v: unknown, op: unknown, target: string) {
  if (!record(v) || !timestamp(v.checked_at)
    || typeof v.spread_usd_per_mt !== 'string' || !/^-?\d{1,6}(?:\.\d{1,6})?$/.test(v.spread_usd_per_mt)
    || typeof v.required_bid_usd_per_mt !== 'string' || !/^-?\d{1,6}(?:\.\d{1,6})?$/.test(v.required_bid_usd_per_mt)) return false;
  const cmp = compareDecimals(v.spread_usd_per_mt, target);
  return cmp !== null && v.target_met === (cmp < 0 || (cmp === 0 && op === 'lte'));
}

const hedgeKeys = ['matched_long', 'entry_usd_per_mt', 'hedge_period', 'target_usd_per_mt', 'comparator'];

// A dated offer must have covered the full quantity in one canonical window.
// Expiry at the exact UTC end of that window is allowed, even at nanosecond precision.
export function validPhysicalOffer(value: unknown): value is PhysicalOffer {
  if (!record(value) || typeof value.market_product !== 'string' || !isOrderbookMarketProduct(value.market_product)
    || LANE_RESTRICTED_MARKET_PRODUCTS.has(value.market_product)
    || !APPROVED_TRADING_PORTS.some(port => port === value.delivery_point)) return false;
  const quantity = units(value.quantity_mt, MAX_RATE, 2);
  const observed = instant(value.as_of);
  const expires = instant(value.expires_at);
  const age = value.max_age_minutes;
  if (!quantity || observed == null || expires == null || typeof age !== 'number' || !Number.isInteger(age)
    || age < 1 || age > 15 || !ask(value, quantity, observed, BigInt(age) * 60_000_000_000n)) return false;
  const period = value.availability_window;
  if (period === 'SPOT') return true;
  const end = datedWindowEnd(period);
  return end !== undefined && expires <= BigInt(end) * 1_000_000n;
}

// The first instant outside a monthly, quarterly or calendar-year delivery window.
export function datedWindowEnd(period: unknown) {
  if (typeof period !== 'string') return undefined;
  const month = MONTH_WINDOW_RE.test(period) ? Number(period.slice(5))
    : QUARTER_WINDOW_RE.test(period) ? Number(period.slice(6)) * 3
    : CALENDAR_WINDOW_RE.test(period) ? 12 : 0;
  return month > 0 ? Date.UTC(Number(period.slice(0, 4)), month, 1) : undefined;
}

const validId = (v: unknown) => typeof v === 'string' && voyageId.test(v) && v !== '00000000-0000-0000-0000-000000000000';

export function validVoyageCoverage(v: Record<string, unknown>) {
  if (!validId(v.artifact_id) || !validId(v.watch_id) || !validId(v.coverage_hold_id)
    || v.coverage_hold_id === v.watch_id || !Number.isSafeInteger(v.revision) || Number(v.revision) <= 0
    || !text(v.vessel) || !text(v.port) || !validQuote(v.quantity_mt) || instant(v.cutoff_at) == null
    || !text(v.timezone) || Object.keys(v).length !== 10) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(v.timezone) });
    return true;
  } catch {
    return false;
  }
}

function validPair(v: unknown, quantity: unknown): v is OpenBalance {
  return record(v) && Object.keys(v).length === 2 && validQuote(quantity)
    && validQuote(v.fuel_needed_mt, true) && validQuote(v.swap_open_mt, true)
    && compareDecimals(v.fuel_needed_mt, quantity) !== 1 && compareDecimals(v.swap_open_mt, quantity) !== 1;
}

export function validVoyageBalance(v: Record<string, unknown>) {
  const { fuel_needed_mt, swap_open_mt, confirmed_revision, ...source } = v;
  const pair = { fuel_needed_mt, swap_open_mt };
  return source.artifact_type === 'voyage_balance' && validVoyageCoverage(source)
    && source.artifact_id !== source.watch_id && source.artifact_id !== source.coverage_hold_id
    && validPair(pair, source.quantity_mt)
    && (!('confirmed_revision' in v) || (Number.isSafeInteger(confirmed_revision)
      && confirmed_revision === Number(source.revision) + 1
      && (compareDecimals(pair.fuel_needed_mt, '0') === 1 || compareDecimals(pair.swap_open_mt, '0') === 1)));
}

/** An unchanged confirmation can clear a hold without a revision change.
 * A changed balance must always be reviewed against a live, exact hold. */
export function matchesCoverage(card: VoyageCoverageArtifact | VoyageBalanceArtifact, watch: VoyageWatch): watch is HedgedVoyageWatch {
  return watch.objective !== 'physical' && watch.status === 'active' && watch.watch_id === card.watch_id
    && !!watch.balance_review_required === (card.artifact_type === 'voyage_balance')
    && watch.revision === card.revision && watch.vessel === card.vessel && watch.port === card.port
    && compareDecimals(watch.quantity_mt, card.quantity_mt) === 0 && watch.timezone === card.timezone
    && instant(watch.cutoff_at) === instant(card.cutoff_at) && (watch.coverage_hold_id === card.coverage_hold_id
      || (!watch.coverage_hold_id && card.artifact_type === 'voyage_coverage'));
}

export function isRecap(v: unknown): v is VoyageRecap {
  if (!record(v) || typeof v.watch_id !== 'string' || !voyageId.test(v.watch_id)
    || !Number.isSafeInteger(v.revision) || Number(v.revision) <= 0) return false;
  if ('coverage_hold_id' in v) return validId(v.coverage_hold_id) && v.coverage_hold_id !== v.watch_id
    && v.last_check === null && Object.keys(v).length === 4;
  if (v.objective === 'physical') {
    if (v.last_check !== null || 'physical_book' in v || hedgeKeys.some(key => key in v)) return false;
    if ('physical_offer' in v) return !('physical_offer_status' in v) && validPhysicalOffer(v.physical_offer);
    return !('physical_offer_status' in v) || (typeof v.physical_offer_status === 'string'
      && ['needs_window', 'unsupported', 'no_match', 'unavailable'].includes(v.physical_offer_status));
  }
  if ('objective' in v || 'physical_offer' in v || 'physical_offer_status' in v || !comparator(v.comparator)
    || typeof v.target_usd_per_mt !== 'string' || !validQuote(v.target_usd_per_mt.replace(/^-/, ''), true)
    || (v.last_check !== null && !validPrior(v.last_check, v.comparator, v.target_usd_per_mt))) return false;
  const book = v.physical_book;
  if (book === undefined) return true;
  if (!record(book) || !timestamp(book.observed_at)
    || ![book.market_product, book.delivery_point, book.availability_window].every(text)
    || !validQuote(book.ask_usd_per_mt) || typeof book.available_mt !== 'string' || !amount(book.available_mt)
    || compareDecimals(book.available_mt, '0') !== 1 || typeof book.bid_before_charges_usd_per_mt !== 'string'
    || !amount(book.bid_before_charges_usd_per_mt)) return false;
  const target = v.target_usd_per_mt;
  const boundary = sumDecimals([book.ask_usd_per_mt, target.startsWith('-') ? target.slice(1) : '-' + target]);
  return boundary !== null && compareDecimals(book.bid_before_charges_usd_per_mt, boundary) === 0;
}

function validTerms(v: unknown): v is VoyageTerms {
  if (!record(v) || !validQuote(v.quantity_mt)
    || instant(v.cutoff_at) == null || !validHeadsUp(v.heads_up_hours)
    || ![v.vessel, v.port, v.product, v.delivery_window, v.timezone].every(text)) return false;
  if (v.objective === 'physical') {
    if (hedgeKeys.some(key => key in v)) return false;
  } else if ('objective' in v || v.matched_long !== true || !comparator(v.comparator)
    || !text(v.hedge_period) || !validQuote(v.entry_usd_per_mt)
    || typeof v.target_usd_per_mt !== 'string' || !validQuote(v.target_usd_per_mt.replace(/^-/, ''), true)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(v.timezone) });
    return true;
  } catch {
    return false;
  }
}

export function isWatch(v: unknown): v is VoyageWatch {
  return record(v) && validTerms(v) && typeof v.watch_id === 'string' && voyageId.test(v.watch_id)
    && Number.isSafeInteger(v.revision) && Number(v.revision) > 0
    && typeof v.status === 'string' && ['active', 'paused', 'stopped', 'expired'].includes(v.status)
    && (!('coverage_hold_id' in v) || (v.objective !== 'physical' && validId(v.coverage_hold_id)
      && v.coverage_hold_id !== v.watch_id && (v.status === 'active' || v.status === 'paused')))
    && (!('balance_review_required' in v) || ('coverage_hold_id' in v && v.balance_review_required === true))
    && (!('open_balance' in v) || ('coverage_hold_id' in v && validPair(v.open_balance, v.quantity_mt)
      && compareDecimals(v.open_balance.fuel_needed_mt, v.open_balance.swap_open_mt) !== 0))
    && timestamp(v.remind_at) && (v.reminded_at === null || timestamp(v.reminded_at))
    && (v.reminder_suppressed === undefined || typeof v.reminder_suppressed === 'boolean');
}

export function isReview(v: unknown): v is VoyageReview {
  return record(v) && typeof v.watch_id === 'string' && voyageId.test(v.watch_id)
    && Number.isSafeInteger(v.revision) && Number(v.revision) > 0
    && typeof v.target_met === 'boolean' && comparator(v.comparator)
    && [v.delivered_usd_per_mt, v.spread_usd_per_mt, v.effective_usd_per_mt,
      v.effective_total_usd, v.required_bid_usd_per_mt].every(amount);
}

/** Validate the returned calculation against this exact revision and these four inputs. */
export function matchesVoyageReview(watch: VoyageWatch, input: VoyageQuote, result: VoyageReview): boolean {
  if (watch.objective === 'physical' || watch.coverage_hold_id || !isReview(result) || watch.watch_id !== result.watch_id || result.revision !== watch.revision
    || input.expected_revision !== watch.revision || watch.comparator !== result.comparator) return false;
  const terms = { ...input, entry_usd_per_mt: watch.entry_usd_per_mt, target_usd_per_mt: watch.target_usd_per_mt };
  const prices = hedgeScenario(terms);
  if (!prices) return false;
  const target = watch.target_usd_per_mt;
  const cmp = compareDecimals(prices.spread_usd_per_mt, target);
  const boundary = sumDecimals([prices.delivered_usd_per_mt, input.other_costs_usd_per_mt,
    target.startsWith('-') ? target.slice(1) : '-' + target]);
  const total = multiplyDecimals(watch.quantity_mt, prices.effective_usd_per_mt);
  return cmp !== null && boundary !== null && total !== null
    && result.target_met === (cmp < 0 || (cmp === 0 && result.comparator === 'lte'))
    && compareDecimals(result.delivered_usd_per_mt, prices.delivered_usd_per_mt) === 0
    && compareDecimals(result.spread_usd_per_mt, prices.spread_usd_per_mt) === 0
    && compareDecimals(result.effective_usd_per_mt, prices.effective_usd_per_mt) === 0
    && compareDecimals(result.effective_total_usd, total) === 0
    && compareDecimals(result.required_bid_usd_per_mt, boundary) === 0;
}

// Only these exact terms can be submitted by a chat draft. Extra keys must
// not cross the authority boundary, even if a future service accepts them.
const draftKeys = new Set([
  'vessel', 'port', 'product', 'delivery_window', 'quantity_mt', 'cutoff_at', 'timezone', 'heads_up_hours',
  'objective', ...hedgeKeys,
]);

export function validDraftTerms(v: unknown): v is VoyageTerms {
  return validTerms(v) && Object.keys(v).every(key => draftKeys.has(key));
}

export function matchesVoyageTerms(terms: VoyageTerms, watch: VoyageWatch) {
  if (terms.vessel !== watch.vessel || terms.port !== watch.port || terms.product !== watch.product
    || terms.delivery_window !== watch.delivery_window || terms.timezone !== watch.timezone
    || terms.heads_up_hours !== watch.heads_up_hours || instant(terms.cutoff_at) !== instant(watch.cutoff_at)
    || compareDecimals(terms.quantity_mt, watch.quantity_mt) !== 0) return false;
  if (terms.objective === 'physical' || watch.objective === 'physical') return terms.objective === watch.objective;
  return terms.hedge_period === watch.hedge_period && terms.matched_long === watch.matched_long
    && terms.comparator === watch.comparator && compareDecimals(terms.entry_usd_per_mt, watch.entry_usd_per_mt) === 0
    && compareDecimals(terms.target_usd_per_mt, watch.target_usd_per_mt) === 0;
}

export function validVoyageDraft(a: Record<string, unknown>) {
  if (!validId(a.artifact_id) || !validDraftTerms(a.terms)) return false;
  if ('superseded_watch' in a) {
    const newer = a.superseded_watch;
    return !('saved_watch' in a) && a.terms.objective !== 'physical' && record(newer)
      && validId(newer.watch_id) && Number.isSafeInteger(newer.revision)
      && Number(newer.revision) > 1 && Object.keys(newer).length === 2;
  }
  return a.saved_watch === undefined || (isWatch(a.saved_watch) && matchesVoyageTerms(a.terms, a.saved_watch));
}

function validQuoteInput(q: unknown): q is VoyageQuote {
  return record(q) && Number.isSafeInteger(q.expected_revision) && Object.keys(q).length === 5
    && validQuote(q.physical_ask_usd_per_mt) && validQuote(q.exit_bid_usd_per_mt)
    && validQuote(q.delivery_usd_per_mt, true) && validQuote(q.other_costs_usd_per_mt, true);
}

export function validVoyageQuote(a: Record<string, unknown>) {
  return typeof a.artifact_id === 'string' && voyageId.test(a.artifact_id)
    && isWatch(a.watch) && !a.watch.coverage_hold_id && a.watch.objective !== 'physical' && a.watch.status === 'active' && validQuoteInput(a.quote)
    && (a.previous_check === undefined || validPrior(a.previous_check, a.watch.comparator, a.watch.target_usd_per_mt))
    && isReview(a.result) && matchesVoyageReview(a.watch, a.quote, a.result);
}
