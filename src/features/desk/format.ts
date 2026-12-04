// Display helpers for the exact decimal strings in Desk artifacts.
//
// The backend calculates every value with exact decimals. These helpers only
// group the digits of the string they receive; they never convert it to a
// floating-point number, so the displayed digits are the calculated digits.

const DECIMAL_PATTERN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

const EMPTY_VALUE = '—';

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Groups the integer digits of a decimal string: "12500.50" becomes "12,500.50". */
export function formatDecimal(value: string | null | undefined): string {
  if (value === null || value === undefined || value.trim() === '') return EMPTY_VALUE;
  const match = DECIMAL_PATTERN.exec(value.trim());
  // A value that is not a plain decimal is shown as received, never reinterpreted.
  if (!match) return value;
  const [, sign, integerDigits, fractionDigits] = match;
  const grouped = groupThousands(integerDigits);
  const fraction = fractionDigits === undefined ? '' : `.${fractionDigits}`;
  return `${sign}${grouped}${fraction}`;
}

interface ParsedDecimal {
  negative: boolean;
  integerDigits: string;
  fractionDigits: string;
}

/** The sign and digits of a plain decimal string, or null when it is not one. */
function parseDecimal(value: string): ParsedDecimal | null {
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) return null;
  const [, sign, integerDigits, fractionDigits = ''] = match;
  return { negative: sign === '-', integerDigits, fractionDigits };
}

/**
 * The value as a signed integer count of units at `scale` fraction digits:
 * "12.5" at scale 2 is 1250. `scale` must be at least the fraction length of
 * the value, so no digit is lost.
 */
function toScaledUnits(value: ParsedDecimal, scale: number): bigint {
  const units = BigInt(value.integerDigits + value.fractionDigits.padEnd(scale, '0'));
  return value.negative ? -units : units;
}

/** The widest fraction length of the values. */
const widestScale = (values: readonly ParsedDecimal[]) => (
  Math.max(0, ...values.map((value) => value.fractionDigits.length))
);

/**
 * Adds exact decimal strings: "0.1" and "0.2" give "0.3". Each value becomes
 * an integer count of units at the widest fraction length, the counts are
 * added as BigInt values, and the total is written back with that fraction
 * length. No step uses a floating-point number. A value that is not a plain
 * decimal gives `null`, because its sum is unknown.
 */
export function sumDecimals(values: readonly string[]): string | null {
  const parsed: ParsedDecimal[] = [];
  for (const value of values) {
    const decimal = parseDecimal(value);
    if (!decimal) return null;
    parsed.push(decimal);
  }

  const scale = widestScale(parsed);
  let totalUnits = 0n;
  for (const value of parsed) totalUnits += toScaledUnits(value, scale);

  const negative = totalUnits < 0n;
  const absoluteUnits = negative ? -totalUnits : totalUnits;
  // At least one integer digit, so 3 units at scale 2 is written "0.03".
  const digits = absoluteUnits.toString().padStart(scale + 1, '0');
  const integerPart = digits.slice(0, digits.length - scale);
  const fractionPart = scale > 0 ? `.${digits.slice(digits.length - scale)}` : '';
  return `${negative ? '-' : ''}${integerPart}${fractionPart}`;
}

/**
 * Compares two exact decimal strings: -1 when `left` is smaller, 0 when they
 * are equal and 1 when `left` is larger. Both become integer counts of units
 * at their widest fraction length, so "100000.000000000001" is larger than
 * "100000", which a floating-point number cannot tell. A value that is not a
 * plain decimal gives `null`.
 */
export function compareDecimals(left: string, right: string): -1 | 0 | 1 | null {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  if (!leftValue || !rightValue) return null;
  const scale = widestScale([leftValue, rightValue]);
  const difference = toScaledUnits(leftValue, scale) - toScaledUnits(rightValue, scale);
  if (difference < 0n) return -1;
  return difference > 0n ? 1 : 0;
}

/** A US dollar amount: "748.00" becomes "$748.00" and "-12.5" becomes "-$12.5". */
export function formatUsdDecimal(value: string | null | undefined): string {
  const formatted = formatDecimal(value);
  if (formatted === EMPTY_VALUE) return formatted;
  if (formatted.startsWith('-')) return `-$${formatted.slice(1)}`;
  if (formatted.startsWith('+')) return `+$${formatted.slice(1)}`;
  return `$${formatted}`;
}

/** A signed difference keeps an explicit "+" for a positive value. */
export function formatUsdDifference(value: string | null | undefined): string {
  const formatted = formatUsdDecimal(value);
  if (formatted === EMPTY_VALUE || formatted.startsWith('-') || formatted.startsWith('+')) return formatted;
  return /^\$0(\.0+)?$/.test(formatted) ? formatted : `+${formatted}`;
}

export function formatDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return EMPTY_VALUE;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Market codes such as "UCOME_B100" read better with spaces. */
export function formatCode(value: string): string {
  return value.replace(/_/g, ' ');
}
