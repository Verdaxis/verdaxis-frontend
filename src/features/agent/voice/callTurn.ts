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

/**
 * The backend's user text of a turn with tool calls and no heard text. The history returns it, so the
 * panel shows such a turn with it too.
 */
export const TOOL_ONLY_TURN_TEXT = '(voice request)';

/**
 * The backend ran the call and stored it in the turn. A call that it did not run has no provenance:
 * its HTTP refusal (`unavailable`), or its answer to arguments that it does not accept.
 */
function ranOnBackend(row: CallToolRow): boolean {
    return row.provenance !== null;
}

/** A turn with no heard text and a tool call that the backend ran. The backend stores it with heard "". */
export function isToolOnlyTurn(turn: CallTurn): boolean {
    return turn.heard === '' && turn.tools.some(ranOnBackend);
}

/** The user message of an ended turn as the history returns it; `null` when the turn has none. */
export function userTextOf(turn: CallTurn): string | null {
    if (turn.heard !== '') return turn.heard;
    if (isToolOnlyTurn(turn)) return TOOL_ONLY_TURN_TEXT;
    return null;
}

export function draftIdsOf(tools: CallToolRow[]): string[] {
    return tools.flatMap(row => row.draftId === null ? [] : [row.draftId]);
}
