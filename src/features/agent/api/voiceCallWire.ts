// Every wire shape of the voice call routes (plan task D4b.1), in one file, so that a change of the
// backend shapes is a change here only. The backend does not publish these routes in OpenAPI.
// Only lazily loaded code may import values from this file; the entry chunk imports types only.
import { TOOL_LIMIT_ERROR_CODE } from '../voice/callTurn';

/** The Live API method that accepts a short-life token (token probe, plan task D4a.0). */
export const LIVE_API_ENDPOINT = [
    'wss://generativelanguage.googleapis.com/ws/',
    'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
].join('');

/** The mode of a stored message. Absent for a typed or dictated message. */
export type AgentMessageMode = 'call';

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
    /** The transcription token route sends it; the plan does not list it for this route. */
    endpoint?: string;
    expires_at: string;
    max_seconds: number;
}

export function mapVoiceCallSession(row: WireVoiceCallSession): VoiceCallSession {
    return {
        sessionId: row.session_id,
        token: row.token,
        model: row.model,
        endpoint: row.endpoint ?? LIVE_API_ENDPOINT,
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
 * The backend's `ToolResult`. It goes back to the model unchanged, so it keeps the wire keys.
 * `provenance` is LIVE, BENCHMARK, DEMO, CALCULATED or USER_DATA.
 */
export interface VoiceToolResult {
    ok: boolean;
    provenance: string;
    content: unknown;
    truncated: boolean;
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
        provenance: 'LIVE',
        content: {
            error_code: errorCode ?? 'TOOL_UNAVAILABLE',
            message: toolFailureMessage(errorCode),
        },
        truncated: false,
    };
}

// POST /agent/conversations/{id}/voice-turns
export interface VoiceTurnRequest {
    sessionId: string;
    /** The transcript of what the user said. */
    heard: string;
    /** The transcript of what the model said. */
    said: string;
    callIds: string[];
}
export interface VoiceTurnSaved {
    userSeq: number;
    assistantSeq: number;
}
export interface WireVoiceTurnSaved {
    user_seq: number;
    assistant_seq: number;
}

export function voiceTurnBody(turn: VoiceTurnRequest) {
    return { session_id: turn.sessionId, heard: turn.heard, said: turn.said, call_ids: turn.callIds };
}

export function mapVoiceTurnSaved(row: WireVoiceTurnSaved): VoiceTurnSaved {
    return { userSeq: row.user_seq, assistantSeq: row.assistant_seq };
}

// GET /agent/conversations/{id}: a call turn has `mode: "call"` in the content of both rows.
// agentApi imports only this type, so that this file stays out of the entry chunk.
export interface WireModeContent {
    mode?: AgentMessageMode | null;
}
