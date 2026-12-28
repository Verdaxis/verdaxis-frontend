import { compareDecimals, sumDecimals } from '../format';

// Reject out-of-range inputs before creating scaled BigInts. Calculated
// amounts can exceed the per-input limit when several costs are combined.
const decimal = (value: unknown): value is string =>
  typeof value === 'string' && /^-?\d{1,6}(?:\.\d{1,6})?$/.test(value);

export function validQuote(value: unknown, allowZero = false): value is string {
  return decimal(value) && !value.startsWith('-') && compareDecimals(value, '100000') !== 1
    && (allowZero || compareDecimals(value, '0') === 1);
}

/** The local preview and server consistency check use the same exact arithmetic. */
export function hedgeScenario(terms: Record<string, unknown>) {
  const {
    entry_usd_per_mt: entry, exit_bid_usd_per_mt: bid,
    physical_ask_usd_per_mt: ask, delivery_usd_per_mt: delivery,
    other_costs_usd_per_mt: costs, target_usd_per_mt: target, target_comparator: comparator,
  } = terms;
  if (!validQuote(entry) || !validQuote(bid) || !validQuote(ask)
    || !validQuote(delivery, true) || !validQuote(costs, true)) return null;
  if (target !== null && (!decimal(target) || compareDecimals(target, '-100000') === -1
    || compareDecimals(target, '100000') === 1)) return null;
  if (comparator != null && (target === null || (comparator !== 'lt' && comparator !== 'lte'))) return null;
  const delivered = sumDecimals([ask, delivery])!;
  const spread = sumDecimals([delivered, costs, '-' + bid])!;
  const position = typeof target === 'string' ? compareDecimals(spread, target) : null;
  return {
    delivered_usd_per_mt: delivered,
    spread_usd_per_mt: spread,
    swap_gain_usd_per_mt: sumDecimals([bid, '-' + entry])!,
    effective_usd_per_mt: sumDecimals([entry, spread])!,
    target_met: position === null ? null : position < 0 || (position === 0 && comparator !== 'lt'),
  };
}

function validPhysicalBook(value: unknown, quantity: string): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const book = value as Record<string, unknown>;
  const { available_mt: available, observed_at: time } = book;
  if (![book.market_product, book.delivery_point, book.availability_window]
    .every(field => typeof field === 'string' && field.trim() !== '')) return false;
  // Aggregate depth may exceed the per-order limit. Validate before parsing.
  if (typeof available !== 'string' || !/^\d{1,29}(?:\.\d{1,6})?$/.test(available)
    || compareDecimals(available, quantity) === -1) return false;
  if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|\+00:00)$/.test(time)) return false;
  const date = new Date(time);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === time.slice(0, 19);
}

export function validHedgeCheck(card: Record<string, unknown>): boolean {
  if (card.provenance !== 'CALCULATED' || !validQuote(card.quantity_mt)
    || typeof card.artifact_id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(card.artifact_id)) return false;
  if (card.physical_book !== undefined && !validPhysicalBook(card.physical_book, card.quantity_mt)) return false;
  const check = hedgeScenario(card);
  return check !== null && Object.entries(check).every(([key, expected]) => {
    const value = card[key];
    return typeof expected === 'string'
      ? decimal(value) && compareDecimals(expected, value) === 0
      : value === expected;
  });
}
