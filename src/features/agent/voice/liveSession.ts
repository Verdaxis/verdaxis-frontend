// One Gemini Live API WebSocket session, opened with a short-life token from the backend.
// Shapes: outputs/research/desk-assistant/live-token-probe.md (plan task D4a.0).
//
// Dictation uses the setup, the audio input and the input transcripts. Call mode (plan task D4b.2)
// adds handlers for tool calls, output audio and output transcripts to `LiveSessionConfig` and
// branches in `handleServerMessage`; the socket, the audio queue and the close reasons stay here.

const INPUT_AUDIO_MIME_TYPE = 'audio/pcm;rate=16000';
const NORMAL_CLOSURE = 1000;
const POLICY_VIOLATION = 1008;

/**
 * Why a session ended without the client closing it.
 * - `ended`: the server closed it normally.
 * - `expired`: the token ran out, before or during the session.
 * - `token_used`: the one-use token was already used.
 * - `refused`: the server refused the token or the request.
 * - `lost`: the connection broke for another reason.
 */
export type LiveCloseReason = 'ended' | 'expired' | 'token_used' | 'refused' | 'lost';

export interface LiveSessionConfig {
    /** The `wss:` URL of the constrained Live API method, from the backend. */
    endpoint: string;
    token: string;
    model: string;
    /** `final` is false for a draft of the current segment and true for its finished text. */
    onInputTranscript(text: string, final: boolean): void;
    /** Called once when the server or the network ends the session. Not called after `close()`. */
    onClose(reason: LiveCloseReason): void;
    /** The server finished its answer for the audio so far. */
    onGenerationComplete?(): void;
}

export interface LiveSession {
    /** Sends 100 ms of 16 kHz 16-bit PCM. Audio sent before the setup completes is queued. */
    sendAudio(chunk: Int16Array): void;
    /** Tells the server that no more audio comes, so it finishes the last transcript. */
    endAudio(): void;
    /** Closes the socket. No callback runs after this. */
    close(): void;
}

interface ServerContent {
    interimInputTranscription?: { text?: string };
    inputTranscription?: { text?: string };
    generationComplete?: boolean;
}

interface ServerMessage {
    setupComplete?: object;
    serverContent?: ServerContent;
}

export function liveSessionUrl(endpoint: string, token: string): string {
    const url = new URL(endpoint);
    if (url.protocol !== 'wss:') throw new Error('The Live API endpoint must use wss:');
    // A browser WebSocket cannot set headers, so the token goes in the query (probe result).
    url.searchParams.set('access_token', token);
    return url.toString();
}

function modelResource(model: string) {
    return model.startsWith('models/') ? model : `models/${model}`;
}

function setupMessage(config: LiveSessionConfig) {
    return { setup: { model: modelResource(config.model), inputAudioTranscription: {} } };
}

function closeReason(event: CloseEvent): LiveCloseReason {
    const reason = event.reason.toLowerCase();
    if (reason.includes('used too many times')) return 'token_used';
    if (reason.includes('expire')) return 'expired';
    if (event.code === NORMAL_CLOSURE) return 'ended';
    if (event.code === POLICY_VIOLATION) return 'refused';
    return 'lost';
}

export function pcmToBase64(chunk: Int16Array): string {
    const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function parseServerMessage(data: unknown): ServerMessage | null {
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer);
    try {
        const message: unknown = JSON.parse(text);
        return typeof message === 'object' && message !== null ? message as ServerMessage : null;
    } catch {
        return null;
    }
}

export function openLiveSession(config: LiveSessionConfig): LiveSession {
    const socket = new WebSocket(liveSessionUrl(config.endpoint, config.token));
    // The Live API sends JSON in binary frames.
    socket.binaryType = 'arraybuffer';
    const queuedAudio: Int16Array[] = [];
    let setupComplete = false;
    let audioEndRequested = false;
    let finished = false;

    function sendJson(message: object) {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }
    function sendAudioNow(chunk: Int16Array) {
        sendJson({ realtimeInput: { audio: { data: pcmToBase64(chunk), mimeType: INPUT_AUDIO_MIME_TYPE } } });
    }
    function sendAudioEnd() {
        sendJson({ realtimeInput: { audioStreamEnd: true } });
    }
    function completeSetup() {
        setupComplete = true;
        for (const chunk of queuedAudio.splice(0)) sendAudioNow(chunk);
        if (audioEndRequested) sendAudioEnd();
    }
    function handleServerContent(content: ServerContent) {
        const interim = content.interimInputTranscription?.text;
        if (interim !== undefined) config.onInputTranscript(interim, false);
        const final = content.inputTranscription?.text;
        if (final !== undefined) config.onInputTranscript(final, true);
        if (content.generationComplete) config.onGenerationComplete?.();
    }
    function handleServerMessage(message: ServerMessage) {
        if (message.setupComplete) completeSetup();
        if (message.serverContent) handleServerContent(message.serverContent);
    }

    socket.onopen = () => sendJson(setupMessage(config));
    socket.onmessage = event => {
        if (finished) return;
        const message = parseServerMessage(event.data);
        if (message) handleServerMessage(message);
    };
    socket.onclose = event => {
        if (finished) return;
        finished = true;
        config.onClose(closeReason(event));
    };

    return {
        sendAudio(chunk) {
            if (finished || audioEndRequested) return;
            if (setupComplete) sendAudioNow(chunk);
            else queuedAudio.push(chunk);
        },
        endAudio() {
            if (finished || audioEndRequested) return;
            audioEndRequested = true;
            if (setupComplete) sendAudioEnd();
        },
        close() {
            if (finished) return;
            finished = true;
            queuedAudio.length = 0;
            socket.close(NORMAL_CLOSURE);
        },
    };
}
