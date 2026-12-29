import { compareDecimals } from '../format';
import type { MandateTerms } from './deskTypes';

// Keep the exact strings shown to the buyer. Both the passkey and the
// engine use these terms, including any trailing fractional zeros.
export function accumulationError(kind: unknown, order: unknown, value: unknown): string | null {
  if (value === undefined) return null;
  if (kind !== 'buyer_mandate' || !value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['pacing', 'target_mt', 'participation_pct'].includes(key))) {
    return 'mandates.errors.pacing';
  }
  const { pacing, target_mt: target, participation_pct: share } = value as Record<string, unknown>;
  if (pacing !== 'even' && pacing !== 'accelerating') return 'mandates.errors.pacing';
  if (typeof target !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(target)
    || typeof order !== 'string' || !/^\d+(?:\.\d+)?$/.test(order)
    || compareDecimals(target, '0.01') === -1 || compareDecimals(target, '500000') === 1
    || compareDecimals(target, order) === -1) return 'mandates.errors.target';
  if (typeof share !== 'string' || !/^(?:[1-9]\d?|100)$/.test(share)) return 'mandates.errors.participation';
  return null;
}

export const strategyError = (terms: Pick<MandateTerms, 'rules' | 'kind' | 'max_order_qty_mt'>) =>
  accumulationError(terms.kind, terms.max_order_qty_mt, terms.rules?.accumulation);
