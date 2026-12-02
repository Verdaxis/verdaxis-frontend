import { describe, expect, it, vi } from 'vitest';
import { createAgentApi } from '../features/agent/api/agentApi';
import { createVoiceCallApi } from '../features/agent/api/voiceCallApi';
import { draftIdFromToolResult, LIVE_API_ENDPOINT } from '../features/agent/api/voiceCallWire';

function apiAnswering(response: unknown) {
    const request = vi.fn(async (_path: string, _options?: RequestInit) => response);
    const agentApi = createAgentApi(request as never, { orderPlaced: vi.fn() });
    const callApi = createVoiceCallApi(request as never);
    return { agentApi, callApi, request };
}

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

    it('uses the Live API endpoint when the call session names none', async () => {
        const { callApi } = apiAnswering({
            session_id: 's1', token: 't', model: 'm', expires_at: 'e', max_seconds: 900,
        });
        expect((await callApi.voiceSession('c')).endpoint).toBe(LIVE_API_ENDPOINT);
    });

    it('sends a tool call with the session and call IDs and keeps the result unchanged', async () => {
        const result = { ok: false, provenance: 'LIVE', content: { error_code: 'X' }, truncated: false };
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

    it('posts a voice turn with both transcripts and the call IDs', async () => {
        const { callApi, request } = apiAnswering({ user_seq: 5, assistant_seq: 6 });
        const saved = await callApi.voiceTurn('c', {
            sessionId: 's1', heard: 'what matched', said: 'Nothing matched.', callIds: ['call-1'],
        });
        expect(request.mock.calls[0][0]).toBe('/agent/conversations/c/voice-turns');
        expect(sentBody(request)).toEqual({
            session_id: 's1', heard: 'what matched', said: 'Nothing matched.', call_ids: ['call-1'],
        });
        expect(saved).toEqual({ userSeq: 5, assistantSeq: 6 });
    });

    it('reads the mode of each history row', async () => {
        const { agentApi } = apiAnswering({
            id: 'c', status: 'open', created_at: '', updated_at: '', drafts: [],
            messages: [
                { role: 'user', seq: 1, created_at: '', content: { text: 'typed' } },
                { role: 'user', seq: 2, created_at: '', content: { text: 'spoken', mode: 'call' } },
                {
                    role: 'assistant', seq: 3, created_at: '',
                    content: {
                        reply: 'said', drafts: [], question: null, assistant_seq: 3, stopped: null, mode: 'call',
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
        const created = { ok: true, provenance: 'USER_DATA', content: { id: 'd1' }, truncated: false };
        expect(draftIdFromToolResult('create_draft', created)).toBe('d1');
        expect(draftIdFromToolResult('find_offers', created)).toBeNull();
        expect(draftIdFromToolResult('create_draft', { ...created, ok: false })).toBeNull();
        expect(draftIdFromToolResult('create_draft', { ...created, content: { id: 7 } })).toBeNull();
    });
});
