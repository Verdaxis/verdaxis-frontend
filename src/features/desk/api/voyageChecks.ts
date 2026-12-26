import { compareDecimals, multiplyDecimals, sumDecimals } from '../format';
import { utcInstant as timestamp } from './utcInstant';
import { hedgeScenario, validQuote } from './hedgeCheck';
import type { VoyageTerms, VoyageWatch, VoyageQuote, VoyageReview, VoyageRecap } from './voyages';

export const voyageId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const comparator = (op: unknown) => op === 'lt' || op === 'lte';
export const record = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown) => typeof v === 'string' && /^-?\d{1,11}(?:\.\d{1,12})?$/.test(v);

const text = (v: unknown) => typeof v === 'string' && !!v.trim() && v.trim() === v
  && !/[\u0000-\u001f\u007f-\u009f]/.test(v) && [...v].length <= 120;

export const validHeadsUp = (v: unknown) => v === undefined
  || (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 168);

function validPrior(v: unknown, op: unknown, target: string) {
  if (!record(v) || !timestamp(v.checked_at)
    || typeof v.spread_usd_per_mt !== 'string' || !/^-?\d{1,6}(?:\.\d{1,6})?$/.test(v.spread_usd_per_mt)
    || typeof v.required_bid_usd_per_mt !== 'string' || !/^-?\d{1,6}(?:\.\d{1,6})?$/.test(v.required_bid_usd_per_mt)) return false;
  const cmp = compareDecimals(v.spread_usd_per_mt, target);
  return cmp !== null && v.target_met === (cmp < 0 || (cmp === 0 && op === 'lte'));
}

export function isRecap(v: unknown): v is VoyageRecap {
  if (!record(v) || typeof v.watch_id !== 'string' || !voyageId.test(v.watch_id)
    || !Number.isSafeInteger(v.revision) || Number(v.revision) <= 0 || !comparator(v.comparator)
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
  if (!record(v) || v.matched_long !== true || !comparator(v.comparator)
    || !validQuote(v.quantity_mt) || !validQuote(v.entry_usd_per_mt)
    || typeof v.target_usd_per_mt !== 'string' || !validQuote(v.target_usd_per_mt.replace(/^-/, ''), true)
    || !timestamp(v.cutoff_at) || !validHeadsUp(v.heads_up_hours)
    || ![v.vessel, v.port, v.product, v.delivery_window, v.hedge_period, v.timezone].every(text)) return false;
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
  if (!isReview(result) || watch.watch_id !== result.watch_id || result.revision !== watch.revision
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
const draftKeys: (keyof VoyageTerms)[] = [
  'vessel', 'port', 'product', 'delivery_window', 'quantity_mt', 'entry_usd_per_mt',
  'hedge_period', 'matched_long', 'target_usd_per_mt', 'comparator', 'cutoff_at', 'timezone', 'heads_up_hours',
];

export function matchesVoyageTerms(terms: VoyageTerms, watch: VoyageWatch) {
  return draftKeys.every(key => {
    if (key === 'cutoff_at') return Date.parse(terms.cutoff_at) === Date.parse(watch.cutoff_at);
    if (key === 'entry_usd_per_mt' || key === 'target_usd_per_mt' || key === 'quantity_mt') {
      return compareDecimals(terms[key], watch[key]) === 0;
    }
    return terms[key] === watch[key];
  });
}

export function validVoyageDraft(a: Record<string, unknown>) {
  return typeof a.artifact_id === 'string' && voyageId.test(a.artifact_id) && validTerms(a.terms)
    && Object.keys(a.terms).every(key => draftKeys.includes(key as keyof VoyageTerms))
    && (a.saved_watch === undefined || (isWatch(a.saved_watch) && matchesVoyageTerms(a.terms, a.saved_watch)));
}

function validQuoteInput(q: unknown): q is VoyageQuote {
  return record(q) && Number.isSafeInteger(q.expected_revision) && Object.keys(q).length === 5
    && validQuote(q.physical_ask_usd_per_mt) && validQuote(q.exit_bid_usd_per_mt)
    && validQuote(q.delivery_usd_per_mt, true) && validQuote(q.other_costs_usd_per_mt, true);
}

export function validVoyageQuote(a: Record<string, unknown>) {
  return typeof a.artifact_id === 'string' && voyageId.test(a.artifact_id)
    && isWatch(a.watch) && a.watch.status === 'active' && validQuoteInput(a.quote)
    && (a.previous_check === undefined || validPrior(a.previous_check, a.watch.comparator, a.watch.target_usd_per_mt))
    && isReview(a.result) && matchesVoyageReview(a.watch, a.quote, a.result);
}
