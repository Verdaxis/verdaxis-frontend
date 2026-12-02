// The turn of a call as the panel shows it. Small and free of audio code, so that the message list
// can use it without loading the voice code.

/** The backend's code when a turn of a call made more tool calls than it allows. */
export const TOOL_LIMIT_ERROR_CODE = 'AGENT_VOICE_TOOL_LIMIT';

/**
 * One tool call as the panel shows it. `refused`: the backend refused the arguments or the tool
 * failed. `unavailable`: the backend did not run the call; `errorCode` holds its code if it sent one.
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
