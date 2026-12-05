import { describe, expect, it, vi } from 'vitest';
import { createAgentApi } from '../features/agent/api/agentApi';
import { createVoiceCallApi } from '../features/agent/api/voiceCallApi';
import { draftIdFromToolResult, toolFailureResult } from '../features/agent/api/voiceCallWire';

function apiAnswering(response: unknown) {
    const request = vi.fn(async (_path: string, _options?: RequestInit) => response);
    const agentApi = createAgentApi(request as never, { orderPlaced: vi.fn() });
    const callApi = createVoiceCallApi(request as never);
    return { agentApi, callApi, request };
}

/** A turn ID in the form the backend accepts: a lowercase hyphenated UUID. */
const clientTurnId = '6f1c2a9e-4b7d-4e2a-9c3f-0a1b2c3d4e5f';

function sentBody(request: ReturnType<typeof apiAnswering>['request']) {
    return JSON.parse(String(request.mock.calls[0][1]?.body));
}

describe('voice call routes', () => {
    it('asks for a call session of the conversation and maps the answer', async () => {
        const { callApi, request } = apiAnswering({
            session_id: 's1', token: 'auth_tokens/t', model: 'gemini-3.8-live',
            expires_at: '2026-12-01T05:00:00Z', max_seconds: 900, endpoint: 'wss://live.example.test/ws',
        });
        const session = await callApi.voiceSession('c 1');
        expect(request.mock.calls[0][0]).toBe('/agent/conversations/c%201/voice-sessions');
        expect(request.mock.calls[0][1]?.method).toBe('POST');
        expect(session).toEqual({
            sessionId: 's1', token: 'auth_tokens/t', model: 'gemini-3.8-live',
            expiresAt: '2026-12-01T05:00:00Z', maxSeconds: 900, endpoint: 'wss://live.example.test/ws',
        });
    });

    it('sends a tool call with the session and call IDs and keeps the result unchanged', async () => {
        // The backend's answer to arguments that it does not accept: HTTP 200, not run.
        const result = {
            ok: false, provenance: null, content: { error_code: 'INVALID_ARGUMENTS', message: 'Use a tool.' },
        };
        const { callApi, request } = apiAnswering(result);
        const answer = await callApi.voiceToolCall('c', {
            sessionId: 's1', callId: 'call-1', tool: 'find_offers', arguments: { market_product: 'B30' },
        });
        expect(request.mock.calls[0][0]).toBe('/agent/conversations/c/voice-tool-calls');
        expect(sentBody(request)).toEqual({
            session_id: 's1', call_id: 'call-1', tool: 'find_offers', arguments: { market_product: 'B30' },
        });
        expect(answer).toEqual(result);
    });

    it('posts a voice turn with both transcripts, the call IDs and the client turn ID', async () => {
        const { callApi, request } = apiAnswering({ user_seq: 5, assistant_seq: 6 });
        const saved = await callApi.voiceTurn('c', {
            sessionId: 's1', heard: 'what matched', said: 'Nothing matched.', callIds: ['call-1'], clientTurnId,
        });
        expect(request.mock.calls[0][0]).toBe('/agent/conversations/c/voice-turns');
        expect(sentBody(request)).toEqual({
            session_id: 's1',
            heard: 'what matched',
            said: 'Nothing matched.',
            call_ids: ['call-1'],
            client_turn_id: clientTurnId,
        });
        expect(saved).toEqual({ userSeq: 5, assistantSeq: 6 });
    });

    it('cuts each transcript to 4000 characters and sends at most 60 call IDs', async () => {
        const { callApi, request } = apiAnswering({ user_seq: 5, assistant_seq: 6 });
        // The backend counts characters (code points), not UTF-16 units: an emoji is one character.
        const heard = '\u{1F50A}'.repeat(4_001);
        const said = 'a'.repeat(5_000);
        const callIds = Array.from({ length: 61 }, (_, index) => `call-${index}`);
        await callApi.voiceTurn('c', { sessionId: 's1', heard, said, callIds, clientTurnId });
        const body = sentBody(request);
        expect(Array.from(body.heard)).toHaveLength(4_000);
        expect(body.said).toBe('a'.repeat(4_000));
        expect(body.call_ids).toEqual(callIds.slice(0, 60));
    });

    it('reads the mode of each history row from its top-level field', async () => {
        const { agentApi } = apiAnswering({
            id: 'c', status: 'open', created_at: '', updated_at: '', drafts: [],
            messages: [
                { role: 'user', seq: 1, created_at: '', mode: 'text', content: { text: 'typed' } },
                { role: 'user', seq: 2, created_at: '', mode: 'call', content: { text: 'spoken' } },
                {
                    role: 'assistant', seq: 3, created_at: '', mode: 'call',
                    content: {
                        reply: 'said', citations: [], drafts: [], question: null, assistant_seq: 3, stopped: null,
                    },
                },
            ],
        });
        const history = await agentApi.history('c');
        expect(history.messages.map(message => message.mode)).toEqual([undefined, 'call', 'call']);
    });
});

describe('draftIdFromToolResult', () => {
    it('finds the draft of a successful create_draft only', () => {
        const created = { ok: true, provenance: 'USER_DATA', content: { id: 'd1' } };
        expect(draftIdFromToolResult('create_draft', created)).toBe('d1');
        expect(draftIdFromToolResult('find_offers', created)).toBeNull();
        expect(draftIdFromToolResult('create_draft', { ...created, ok: false })).toBeNull();
        expect(draftIdFromToolResult('create_draft', { ...created, content: { id: 7 } })).toBeNull();
    });
});

describe('toolFailureResult', () => {
    it('has the shape of a backend tool result that ran on no data', () => {
        expect(toolFailureResult('AGENT_BUSY')).toEqual({
            ok: false,
            provenance: null,
            content: { error_code: 'AGENT_BUSY', message: expect.any(String) },
        });
    });
});
