import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    liveSessionUrl,
    openLiveSession,
    pcmToBase64,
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
