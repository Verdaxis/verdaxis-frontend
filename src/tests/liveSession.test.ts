import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    base64ToPcm,
    liveSessionUrl,
    openLiveSession,
    pcmToBase64,
    type LiveCallHandlers,
    type LiveSessionConfig,
} from '../features/agent/voice/liveSession';
import { FakeWebSocket, installVoiceFakes } from './fakes/voiceFakes';

const ENDPOINT = 'wss://live.example.test/ws/BidiGenerateContentConstrained';

function open() {
    const config = {
        endpoint: ENDPOINT,
        token: 'auth_tokens/fake one',
        model: 'gemini-3.5-transcribe-live',
        onInputTranscript: vi.fn<LiveSessionConfig['onInputTranscript']>(),
        onClose: vi.fn<LiveSessionConfig['onClose']>(),
        onGenerationComplete: vi.fn<() => void>(),
    };
    const session = openLiveSession(config);
    return { config, session, socket: FakeWebSocket.last };
}

beforeEach(() => {
    installVoiceFakes();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe('liveSessionUrl', () => {
    it('passes the token as the access_token query parameter', () => {
        const url = new URL(liveSessionUrl(ENDPOINT, 'auth_tokens/a b'));
        expect(url.origin + url.pathname).toBe(ENDPOINT);
        expect(url.searchParams.get('access_token')).toBe('auth_tokens/a b');
    });

    it('refuses an endpoint that is not wss', () => {
        expect(() => liveSessionUrl('http://live.example.test/ws', 't')).toThrow();
    });
});

describe('openLiveSession', () => {
    it('sends the setup for the model when the socket opens', () => {
        const { socket } = open();
        expect(socket.binaryType).toBe('arraybuffer');
        socket.accept();
        expect(socket.sent[0]).toEqual({
            setup: { model: 'models/gemini-3.5-transcribe-live', inputAudioTranscription: {} },
        });
    });

    it('queues audio until the setup completes, then sends it in order and ends the audio', () => {
        const { session, socket } = open();
        session.sendAudio(new Int16Array([1]));
        session.sendAudio(new Int16Array([2]));
        session.endAudio();
        session.sendAudio(new Int16Array([3]));
        expect(socket.sent).toEqual([]);
        socket.accept();
        expect(socket.sent.slice(1)).toEqual([
            { realtimeInput: { audio: { data: pcmToBase64(new Int16Array([1])), mimeType: 'audio/pcm;rate=16000' } } },
            { realtimeInput: { audio: { data: pcmToBase64(new Int16Array([2])), mimeType: 'audio/pcm;rate=16000' } } },
            { realtimeInput: { audioStreamEnd: true } },
        ]);
    });

    it('encodes 16-bit samples as little-endian base64', () => {
        expect(pcmToBase64(new Int16Array([1, -1]))).toBe(btoa(String.fromCharCode(1, 0, 255, 255)));
    });

    it('reports draft and final input transcripts, also from binary frames', () => {
        const { config, socket } = open();
        socket.accept();
        socket.receive({ serverContent: { interimInputTranscription: { text: 'What has' } } });
        socket.receiveBinary({ serverContent: { inputTranscription: { text: 'What has matched?' } } });
        socket.receive({ serverContent: { generationComplete: true } });
        expect(config.onInputTranscript.mock.calls).toEqual([['What has', false], ['What has matched?', true]]);
        expect(config.onGenerationComplete).toHaveBeenCalledOnce();
    });

    it('ignores a frame that is not JSON', () => {
        const { config, socket } = open();
        socket.onmessage?.({ data: 'not json' });
        expect(config.onInputTranscript).not.toHaveBeenCalled();
    });

    it.each([
        [1011, 'Token has been used too many times', 'token_used'],
        [1011, 'auth token has expired', 'expired'],
        [1011, 'new_session_expire_time deadline exceeded', 'expired'],
        [1008, 'Permission denied on the service.', 'refused'],
        [1000, '', 'ended'],
        [1006, '', 'lost'],
    ] as const)('maps close %i "%s" to %s, once', (code, reason, expected) => {
        const { config, socket } = open();
        socket.serverClose(code, reason);
        socket.onclose?.({ code, reason });
        expect(config.onClose.mock.calls).toEqual([[expected]]);
    });

    it('closes without a callback and sends nothing after close', () => {
        const { config, session, socket } = open();
        socket.accept();
        session.close();
        session.sendAudio(new Int16Array([1]));
        session.endAudio();
        socket.receive({ serverContent: { inputTranscription: { text: 'late' } } });
        expect(socket.closeCalls).toEqual([1000]);
        expect(socket.sent).toHaveLength(1);
        expect(config.onClose).not.toHaveBeenCalled();
        expect(config.onInputTranscript).not.toHaveBeenCalled();
    });
});

function openCall(onToolCall: LiveCallHandlers['onToolCall'] = async () => ({ ok: true })) {
    const call = {
        onToolCall: vi.fn(onToolCall),
        onOutputAudio: vi.fn<LiveCallHandlers['onOutputAudio']>(),
        onOutputTranscript: vi.fn<LiveCallHandlers['onOutputTranscript']>(),
        onInterrupted: vi.fn<LiveCallHandlers['onInterrupted']>(),
        onTurnComplete: vi.fn<LiveCallHandlers['onTurnComplete']>(),
    };
    const config = {
        endpoint: ENDPOINT,
        token: 'auth_tokens/fake call',
        model: 'gemini-3.8-live',
        onInputTranscript: vi.fn<LiveSessionConfig['onInputTranscript']>(),
        onClose: vi.fn<LiveSessionConfig['onClose']>(),
        call,
    };
    const session = openLiveSession(config);
    const socket = FakeWebSocket.last;
    socket.accept();
    return { call, config, session, socket };
}

/** Lets the awaited tool handler and the response that follows it run. */
async function settle() {
    for (let round = 0; round < 5; round += 1) await Promise.resolve();
}

describe('openLiveSession in a call', () => {
    it('asks for audio answers and both transcripts in the setup', () => {
        const { socket } = openCall();
        expect(socket.sent[0]).toEqual({
            setup: {
                model: 'models/gemini-3.8-live',
                generationConfig: { responseModalities: ['AUDIO'] },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
            },
        });
    });

    it('gives each tool call to the handler and sends its result back with the call ID', async () => {
        const result = { ok: true, provenance: 'LIVE', content: { items: [] } };
        const { call, socket } = openCall(async () => result);
        const functionCalls = [
            { id: 'call-1', name: 'list_markets', args: {} },
            { id: 'call-2', name: 'find_offers', args: { market_product: 'B30' } },
        ];
        socket.receive({ toolCall: { functionCalls } });
        await settle();
        expect(call.onToolCall.mock.calls).toEqual([
            [{ id: 'call-1', name: 'list_markets', args: {} }],
            [{ id: 'call-2', name: 'find_offers', args: { market_product: 'B30' } }],
        ]);
        expect(socket.sent.slice(1)).toEqual([
            { toolResponse: { functionResponses: [{ id: 'call-1', name: 'list_markets', response: result }] } },
            { toolResponse: { functionResponses: [{ id: 'call-2', name: 'find_offers', response: result }] } },
        ]);
    });

    it('gives all tool calls of one message to the handler at once and sends the results in their order', async () => {
        const answers: ((value: unknown) => void)[] = [];
        const { call, socket } = openCall(() => new Promise(resolve => { answers.push(resolve); }));
        const functionCalls = [
            { id: 'call-1', name: 'list_markets', args: {} },
            { id: 'call-2', name: 'find_offers', args: {} },
        ];
        socket.receive({ toolCall: { functionCalls } });
        expect(call.onToolCall).toHaveBeenCalledTimes(2);
        answers[1]({ ok: true, content: 'second' });
        await settle();
        expect(socket.sent).toHaveLength(1);
        answers[0]({ ok: true, content: 'first' });
        await settle();
        expect(socket.sent.slice(1)).toEqual([
            { toolResponse: { functionResponses: [
                { id: 'call-1', name: 'list_markets', response: { ok: true, content: 'first' } },
            ] } },
            { toolResponse: { functionResponses: [
                { id: 'call-2', name: 'find_offers', response: { ok: true, content: 'second' } },
            ] } },
        ]);
    });

    it('sends no tool result after the session is closed', async () => {
        let finish!: (value: unknown) => void;
        const { session, socket } = openCall(() => new Promise(resolve => { finish = resolve; }));
        socket.receive({ toolCall: { functionCalls: [{ id: 'call-1', name: 'list_markets', args: {} }] } });
        session.close();
        finish({ ok: true });
        await settle();
        expect(socket.sent).toHaveLength(1);
    });

    it('decodes the 24 kHz answer audio and reports the spoken text, interruptions and turn ends', () => {
        const { call, socket } = openCall();
        const audio = new Int16Array([1, -1, 300]);
        const inlineData = { mimeType: 'audio/pcm;rate=24000', data: pcmToBase64(audio) };
        socket.receive({ serverContent: { modelTurn: { parts: [{ inlineData }] } } });
        socket.receive({ serverContent: { outputTranscription: { text: 'The cheapest' } } });
        socket.receive({ serverContent: { interrupted: true } });
        socket.receive({ serverContent: { turnComplete: true } });
        expect(call.onOutputAudio).toHaveBeenCalledOnce();
        expect(Array.from(call.onOutputAudio.mock.calls[0][0])).toEqual([1, -1, 300]);
        expect(call.onOutputTranscript.mock.calls).toEqual([['The cheapest']]);
        expect(call.onInterrupted).toHaveBeenCalledOnce();
        expect(call.onTurnComplete).toHaveBeenCalledOnce();
    });

    it('reports the heard text of a call as finished pieces', () => {
        const { config, socket } = openCall();
        socket.receive({ serverContent: { inputTranscription: { text: 'Cheapest B30' } } });
        expect(config.onInputTranscript.mock.calls).toEqual([['Cheapest B30', true]]);
    });

    it('decodes base64 as little-endian 16-bit samples', () => {
        const pcm = base64ToPcm(btoa(String.fromCharCode(1, 0, 255, 255)));
        expect(Array.from(pcm)).toEqual([1, -1]);
    });
});
