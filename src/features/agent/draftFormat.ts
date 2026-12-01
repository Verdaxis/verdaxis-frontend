import { multiplyToCents } from '../../utils/decimalMath';
import type { AgentDraft } from './api/agentTypes';

/**
 * The order value in USD: quantity times limit price, rounded to cents from
 * the exact product. Null when the draft has no limit price.
 */
export function draftTotalUsd(draft: AgentDraft): number | null {
    if (draft.limitPriceUsd === null) return null;
    return multiplyToCents(draft.quantityMt, draft.limitPriceUsd);
}
