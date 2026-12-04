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

/**
 * Adds exact decimal strings: "0.1" and "0.2" give "0.3". Each value becomes
 * an integer count of units at the widest fraction length, the counts are
 * added as BigInt values, and the total is written back with that fraction
 * length. No step uses a floating-point number. A value that is not a plain
 * decimal gives `null`, because its sum is unknown.
 */
export function sumDecimals(values: readonly string[]): string | null {
  const parsed: Array<{ negative: boolean; integerDigits: string; fractionDigits: string }> = [];
  for (const value of values) {
    const match = DECIMAL_PATTERN.exec(value.trim());
    if (!match) return null;
    const [, sign, integerDigits, fractionDigits = ''] = match;
    parsed.push({ negative: sign === '-', integerDigits, fractionDigits });
  }

  const scale = Math.max(0, ...parsed.map((value) => value.fractionDigits.length));
  let totalUnits = 0n;
  for (const value of parsed) {
    const units = BigInt(value.integerDigits + value.fractionDigits.padEnd(scale, '0'));
    totalUnits += value.negative ? -units : units;
  }

  const negative = totalUnits < 0n;
  const absoluteUnits = negative ? -totalUnits : totalUnits;
  // At least one integer digit, so 3 units at scale 2 is written "0.03".
  const digits = absoluteUnits.toString().padStart(scale + 1, '0');
  const integerPart = digits.slice(0, digits.length - scale);
  const fractionPart = scale > 0 ? `.${digits.slice(digits.length - scale)}` : '';
  return `${negative ? '-' : ''}${integerPart}${fractionPart}`;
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
