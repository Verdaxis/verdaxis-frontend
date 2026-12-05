// Shared styles and input checks of the Desk settings forms.

import { MARKET_PRODUCT_LABELS } from '../../../utils/marketProduct';
import { compareDecimals } from '../format';

/** The market product codes that a mandate or a trigger can name. */
export const PRODUCT_CODES = Object.keys(MARKET_PRODUCT_LABELS);

export const inputClass = 'mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm '
  + 'dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100';

export const sectionClass = 'flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700';

export const fieldLabelClass = 'text-xs text-slate-600 dark:text-slate-300';

export const hintClass = 'text-[11px] text-slate-500 dark:text-slate-400';

/** A decimal number of 0 or more, such as "500" or "748.25". */
export const UNSIGNED_DECIMAL = /^\d+(\.\d+)?$/;

/** A decimal number that can be negative, such as "-2.50". */
export const SIGNED_DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * True when `value` is a decimal greater than 0 and not greater than `max`.
 * Both are compared as exact decimal strings, never as floating-point
 * numbers, so a value just above `max` is refused. The exact string is what
 * is sent.
 */
export function isPositiveDecimalUpTo(value: string, max: string): boolean {
  if (!UNSIGNED_DECIMAL.test(value)) return false;
  return compareDecimals(value, '0') === 1 && compareDecimals(value, max) !== 1;
}

export const twoDigits = (value: number) => String(value).padStart(2, '0');
