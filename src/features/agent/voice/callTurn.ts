// The turn of a call as the panel shows it. Small and free of audio code, so that the message list
// can use it without loading the voice code.

/**
 * One tool call as the panel shows it. `refused`: the backend refused the arguments or the tool
 * failed. `unavailable`: the backend did not answer.
 */
export interface CallToolRow {
    callId: string;
    tool: string;
    status: 'ok' | 'refused' | 'unavailable';
    provenance: string | null;
    errorCode: string | null;
    draftId: string | null;
}

export interface CallTurn {
    heard: string;
    said: string;
    tools: CallToolRow[];
}

export const EMPTY_CALL_TURN: CallTurn = { heard: '', said: '', tools: [] };

export function draftIdsOf(tools: CallToolRow[]): string[] {
    return tools.flatMap(row => row.draftId === null ? [] : [row.draftId]);
}
