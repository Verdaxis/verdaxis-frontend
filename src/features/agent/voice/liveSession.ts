// One Gemini Live API WebSocket session, opened with a short-life token from the backend.
// Shapes: outputs/research/desk-assistant/live-token-probe.md (plan task D4a.0).
//
// Dictation uses the setup, the audio input and the input transcripts. A call (plan task D4b.2) gives
// `call` handlers as well: the session then asks for spoken answers, and gives the tool calls, the
// answer audio, the spoken text, interruptions and turn ends to these handlers.

const INPUT_AUDIO_MIME_TYPE = 'audio/pcm;rate=16000';
// The model answers with 24 kHz 16-bit PCM in `audio/pcm;rate=24000` parts.
const OUTPUT_AUDIO_MIME_PREFIX = 'audio/pcm';
// The model must get an answer to each tool call, also when the handler fails.
const FAILED_TOOL_RESPONSE = { ok: false, content: { error_code: 'TOOL_CALL_FAILED' } };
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

export interface LiveToolCall {
    id: string;
    name: string;
    args: unknown;
}

/** The handlers of a call. A session without them is a dictation. */
export interface LiveCallHandlers {
    /** Runs one tool call of the model. The result goes back into the session with the call's ID. */
    onToolCall(call: LiveToolCall): Promise<unknown>;
    /** 24 kHz 16-bit mono PCM of the model's answer. */
    onOutputAudio(pcm24k: Int16Array): void;
    /** The next piece of the text that the model says. Pieces join without a separator. */
    onOutputTranscript(text: string): void;
    /** The user spoke while the model answered: the model stopped, and its queued audio must stop. */
    onInterrupted(): void;
    /** The model finished one generation. After a tool call, the spoken answer is a later generation. */
    onTurnComplete(): void;
}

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
    call?: LiveCallHandlers;
}

export interface LiveSession {
    /** Sends 100 ms of 16 kHz 16-bit PCM. Audio sent before the setup completes is queued. */
    sendAudio(chunk: Int16Array): void;
    /** Tells the server that no more audio comes, so it finishes the last transcript. */
    endAudio(): void;
    /** Closes the socket. No callback runs after this. */
    close(): void;
}

interface ServerPart {
    inlineData?: { mimeType?: string; data?: string };
}

interface ServerContent {
    interimInputTranscription?: { text?: string };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    modelTurn?: { parts?: ServerPart[] };
    generationComplete?: boolean;
    interrupted?: boolean;
    turnComplete?: boolean;
}

interface ServerFunctionCall {
    id?: string;
    name?: string;
    args?: unknown;
}

interface ServerMessage {
    setupComplete?: object;
    serverContent?: ServerContent;
    toolCall?: { functionCalls?: ServerFunctionCall[] };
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

// The token locks the real setup; the server ignores a different one (token probe). This setup
// states what the client expects.
function setupMessage(config: LiveSessionConfig) {
    const model = modelResource(config.model);
    if (!config.call) return { setup: { model, inputAudioTranscription: {} } };
    return {
        setup: {
            model,
            generationConfig: { responseModalities: ['AUDIO'] },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
        },
    };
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

/** Decodes base64 little-endian 16-bit PCM. */
export function base64ToPcm(data: string): Int16Array {
    const binary = atob(data);
    const view = new DataView(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) view.setUint8(index, binary.charCodeAt(index));
    const samples = new Int16Array(Math.floor(binary.length / 2));
    for (let index = 0; index < samples.length; index += 1) samples[index] = view.getInt16(index * 2, true);
    return samples;
}

function toolCallsOf(message: ServerMessage): LiveToolCall[] {
    const calls = message.toolCall?.functionCalls ?? [];
    return calls
        .filter(call => typeof call.id === 'string' && typeof call.name === 'string')
        .map(call => ({ id: call.id as string, name: call.name as string, args: call.args ?? {} }));
}

function outputAudioOf(content: ServerContent): Int16Array[] {
    const parts = content.modelTurn?.parts ?? [];
    return parts
        .map(part => part.inlineData)
        .filter(data => data?.data && data.mimeType?.startsWith(OUTPUT_AUDIO_MIME_PREFIX))
        .map(data => base64ToPcm(data?.data as string));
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
    function handleCallContent(call: LiveCallHandlers, content: ServerContent) {
        for (const pcm of outputAudioOf(content)) call.onOutputAudio(pcm);
        const spoken = content.outputTranscription?.text;
        if (spoken !== undefined) call.onOutputTranscript(spoken);
        if (content.interrupted) call.onInterrupted();
        if (content.turnComplete) call.onTurnComplete();
    }
    function handleServerContent(content: ServerContent) {
        const interim = content.interimInputTranscription?.text;
        if (interim !== undefined) config.onInputTranscript(interim, false);
        const final = content.inputTranscription?.text;
        if (final !== undefined) config.onInputTranscript(final, true);
        if (content.generationComplete) config.onGenerationComplete?.();
        if (config.call) handleCallContent(config.call, content);
    }
    // The handler gets all calls of one message at once and runs them in the model's order. The
    // results go back in the same order.
    async function runToolCalls(call: LiveCallHandlers, toolCalls: LiveToolCall[]) {
        const responses = toolCalls.map(toolCall => call.onToolCall(toolCall).catch(() => FAILED_TOOL_RESPONSE));
        for (const [index, toolCall] of toolCalls.entries()) {
            const response = await responses[index];
            if (finished) return;
            const functionResponse = { id: toolCall.id, name: toolCall.name, response };
            sendJson({ toolResponse: { functionResponses: [functionResponse] } });
        }
    }
    function handleServerMessage(message: ServerMessage) {
        if (message.setupComplete) completeSetup();
        if (message.serverContent) handleServerContent(message.serverContent);
        const toolCalls = toolCallsOf(message);
        if (config.call && toolCalls.length > 0) void runToolCalls(config.call, toolCalls);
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
