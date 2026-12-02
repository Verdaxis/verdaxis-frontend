// Every wire shape of the voice call routes (plan task D4b.1), in one file, so that a change of the
// backend shapes is a change here only. The backend does not publish these routes in OpenAPI.
// Only lazily loaded code may import values from this file; the entry chunk imports types only.
import { TOOL_LIMIT_ERROR_CODE } from '../voice/callTurn';

/** The mode of a stored message: spoken in a call, or typed or dictated. */
export type AgentMessageMode = 'call' | 'text';

/** The backend refuses these when a call session is unknown or past its end; the call cannot go on. */
const SESSION_GONE_CODES = new Set(['VOICE_SESSION_ENDED', 'VOICE_SESSION_NOT_FOUND']);

export function isSessionGoneCode(code: string | null): boolean {
    return code !== null && SESSION_GONE_CODES.has(code);
}

// POST /agent/conversations/{id}/voice-sessions
export interface VoiceCallSession {
    sessionId: string;
    token: string;
    model: string;
    /** The `wss:` URL of the Live API method that accepts the token. */
    endpoint: string;
    expiresAt: string;
    maxSeconds: number;
}
export interface WireVoiceCallSession {
    session_id: string;
    token: string;
    model: string;
    endpoint: string;
    expires_at: string;
    max_seconds: number;
}

export function mapVoiceCallSession(row: WireVoiceCallSession): VoiceCallSession {
    return {
        sessionId: row.session_id,
        token: row.token,
        model: row.model,
        endpoint: row.endpoint,
        expiresAt: row.expires_at,
        maxSeconds: row.max_seconds,
    };
}

// POST /agent/conversations/{id}/voice-tool-calls
export interface VoiceToolCallRequest {
    sessionId: string;
    /** The ID that the Live API gave the function call. */
    callId: string;
    tool: string;
    arguments: unknown;
}

export function voiceToolCallBody(call: VoiceToolCallRequest) {
    return { session_id: call.sessionId, call_id: call.callId, tool: call.tool, arguments: call.arguments };
}

/**
 * The backend's tool result. It goes back to the model unchanged, so it keeps the wire keys.
 * `provenance` is LIVE, BENCHMARK, DEMO, CALCULATED or USER_DATA; `null` when the backend did not run
 * the call (HTTP 200 with `content.error_code` INVALID_ARGUMENTS).
 */
export interface VoiceToolResult {
    ok: boolean;
    provenance: string | null;
    content: unknown;
}

const CREATE_DRAFT_TOOL = 'create_draft';

/** The draft that a successful `create_draft` made: its result content is `{id, status, terms, ...}`. */
export function draftIdFromToolResult(tool: string, result: VoiceToolResult): string | null {
    if (tool !== CREATE_DRAFT_TOOL || !result.ok) return null;
    const content = result.content;
    if (typeof content !== 'object' || content === null) return null;
    const id = (content as { id?: unknown }).id;
    return typeof id === 'string' ? id : null;
}

/** The error code of a failed tool result: its content is `{error_code, message}`. */
export function errorCodeFromToolResult(result: VoiceToolResult): string | null {
    const content = result.content;
    if (result.ok || typeof content !== 'object' || content === null) return null;
    const code = (content as { error_code?: unknown }).error_code;
    return typeof code === 'string' ? code : null;
}

function toolFailureMessage(errorCode: string | null) {
    if (errorCode === TOOL_LIMIT_ERROR_CODE) {
        return 'This turn reached its limit of tool calls. Answer with the results you have.';
    }
    if (errorCode !== null) return 'The backend refused the tool call. Tell the user and do not guess the result.';
    return 'The tool did not answer. Tell the user and do not guess the result.';
}

/**
 * The answer to the model when the backend did not run a tool call. It has the form of a failed
 * `ToolResult`, so that the model reads it as it reads a refusal. `errorCode` is the backend's code
 * of an HTTP refusal; `null` when the backend did not answer.
 */
export function toolFailureResult(errorCode: string | null = null): VoiceToolResult {
    return {
        ok: false,
        provenance: null,
        content: {
            error_code: errorCode ?? 'TOOL_UNAVAILABLE',
            message: toolFailureMessage(errorCode),
        },
    };
}

// POST /agent/conversations/{id}/voice-turns
export interface VoiceTurnRequest {
    sessionId: string;
    /** The transcript of what the user said. "" only for a turn whose tool calls the backend ran. */
    heard: string;
    /** The transcript of what the model said. */
    said: string;
    callIds: string[];
    /**
     * One lowercase UUID for each turn (`crypto.randomUUID()`), the same on each repeat of the post.
     * The backend stores a turn once for each ID in a session and answers a repeat with that turn.
     */
    clientTurnId: string;
}
export interface VoiceTurnSaved {
    userSeq: number;
    assistantSeq: number;
}
export interface WireVoiceTurnSaved {
    user_seq: number;
    assistant_seq: number;
}

/** The backend accepts at most this many characters (code points) in each transcript. */
const MAX_TRANSCRIPT_CHARACTERS = 4_000;
/** The backend accepts at most this many call IDs in one turn: the tool call limit of a session. */
const MAX_CALL_IDS = 60;

/** Cuts by code points, as the backend counts, so that no surrogate pair is split. */
function cutTranscript(text: string) {
    const characters = Array.from(text);
    if (characters.length <= MAX_TRANSCRIPT_CHARACTERS) return text;
    return characters.slice(0, MAX_TRANSCRIPT_CHARACTERS).join('');
}

export function voiceTurnBody(turn: VoiceTurnRequest) {
    return {
        session_id: turn.sessionId,
        heard: cutTranscript(turn.heard),
        said: cutTranscript(turn.said),
        call_ids: turn.callIds.slice(0, MAX_CALL_IDS),
        client_turn_id: turn.clientTurnId,
    };
}

export function mapVoiceTurnSaved(row: WireVoiceTurnSaved): VoiceTurnSaved {
    return { userSeq: row.user_seq, assistantSeq: row.assistant_seq };
}

// GET /agent/conversations/{id}: each message has the top-level field `mode`, "call" or "text".
// The history route hides the placeholder row that a call turn's user row replaces.
// agentApi imports only this type, so that this file stays out of the entry chunk.
export interface WireMessageMode {
    mode: AgentMessageMode;
}
