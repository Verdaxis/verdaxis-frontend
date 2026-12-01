import type { AgentDraft } from './api/agentTypes';

/**
 * The draft expiry as a date and time in the user's time zone, with the zone
 * shown ("Jan 1, 2020, 08:00 AM GMT+8"). `timeZone` is for tests; screens use
 * the browser's zone. An unreadable value is shown as it is.
 */
export function formatDraftExpiry(value: string, locale: string, timeZone?: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
        timeZone,
    });
}

/** The order value in USD: quantity times limit price. Null when the draft has no limit price. */
export function draftTotalUsd(draft: AgentDraft): number | null {
    if (draft.limitPriceUsd === null) return null;
    return draft.quantityMt * draft.limitPriceUsd;
}
