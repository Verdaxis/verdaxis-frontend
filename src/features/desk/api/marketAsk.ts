import { utcInstant } from './utcInstant';

// Inputs use at most six decimal places. Products are checked in trillionths
// of a dollar, so a small gain cannot be rounded into a tie or vice versa.
export const UNIT = 1_000_000n;
export const MAX_RATE = 100_000n;

export function units(raw: unknown, maximum: bigint, places = 6) {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d{0,10})(?:\.\d{1,6})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  if (fraction.length > places) return null;
  const amount = BigInt(whole + fraction.padEnd(6, '0'));
  return amount <= maximum * UNIT ? amount : null;
}

// Date.parse truncates sub-millisecond precision. Preserve the rest when
// checking an offer that expired on the exact boundary of a book read.
export function instant(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 35 || !utcInstant(raw)) return;
  const fraction = /\.(\d+)/.exec(raw)?.[1] ?? '';
  if (fraction.length > 9) return;
  return BigInt(Date.parse(raw)) * 1_000_000n + BigInt(fraction.padEnd(9, '0').slice(3));
}

export function ask(value: unknown, quantity: bigint, observed: bigint, age: bigint) {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  const price = units(row.ask_usd_per_mt, MAX_RATE, 2);
  const size = units(row.available_mt, MAX_RATE, 2);
  const updated = instant(row.updated_at);
  const expires = instant(row.expires_at);
  if (!price || !size || size < quantity || updated == null || expires == null || updated > observed
    || expires <= observed || expires > updated + age) return;
  return price;
}
