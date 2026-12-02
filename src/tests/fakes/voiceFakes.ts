// Fakes for the browser audio and socket APIs used by the dictation and call code.
// No test opens a real socket, a real microphone or a real audio output.
import { vi } from 'vitest';

export const FAKE_MICROPHONE_RATE = 48_000;
export const RENDER_QUANTUM = 128;

export class FakeTrack {
    stop = vi.fn();
}

export class FakeWorkletNode {
    static last: FakeWorkletNode | null = null;
    port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null };
    connect = vi.fn();
    disconnect = vi.fn();
    constructor(readonly context: unknown, readonly name: string, readonly options: AudioWorkletNodeOptions) {
        FakeWorkletNode.last = this;
    }
    deliver(samples: Float32Array) {
        this.port.onmessage?.({ data: samples });
    }
}

export class FakeAudioBuffer {
    readonly samples: Float32Array;
    constructor(readonly numberOfChannels: number, readonly length: number, readonly sampleRate: number) {
        this.samples = new Float32Array(length);
    }
    get duration() {
        return this.length / this.sampleRate;
    }
    copyToChannel(source: Float32Array, channel: number) {
        if (channel === 0) this.samples.set(source);
    }
}

/** One scheduled piece of output audio. `finish()` plays it to its end. */
export class FakeBufferSource {
    buffer: FakeAudioBuffer | null = null;
    onended: (() => void) | null = null;
    connect = vi.fn();
    disconnect = vi.fn();
    start = vi.fn((_when?: number) => undefined);
    stop = vi.fn(() => undefined);
    finish() {
        this.onended?.();
    }
}

export class FakeAudioContext {
    static last: FakeAudioContext | null = null;
    static instances: FakeAudioContext[] = [];
    sampleRate: number;
    currentTime = 0;
    destination = { kind: 'destination' };
    audioWorklet = { addModule: vi.fn(async (_url: string) => undefined) };
    source = { connect: vi.fn(), disconnect: vi.fn() };
    bufferSources: FakeBufferSource[] = [];
    close = vi.fn(async () => undefined);
    resume = vi.fn(async () => undefined);
    createMediaStreamSource = vi.fn(() => this.source);
    createBuffer = vi.fn(
        (channels: number, length: number, rate: number) => new FakeAudioBuffer(channels, length, rate),
    );
    createBufferSource = vi.fn(() => {
        const source = new FakeBufferSource();
        this.bufferSources.push(source);
        return source;
    });
    constructor(options?: AudioContextOptions) {
        this.sampleRate = options?.sampleRate ?? FAKE_MICROPHONE_RATE;
        FakeAudioContext.last = this;
        FakeAudioContext.instances.push(this);
    }
    /** The context that plays the model's audio: the one made at the output rate. */
    static output(rate = 24_000) {
        return FakeAudioContext.instances.find(context => context.sampleRate === rate);
    }
}

type Listener<Event> = ((event: Event) => void) | null;

export class FakeWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static instances: FakeWebSocket[] = [];
    readyState = FakeWebSocket.CONNECTING;
    binaryType = 'blob';
    sent: unknown[] = [];
    closeCalls: (number | undefined)[] = [];
    onopen: Listener<Event> = null;
    onmessage: Listener<{ data: unknown }> = null;
    onclose: Listener<{ code: number; reason: string }> = null;
    onerror: Listener<Event> = null;
    constructor(readonly url: string) {
        FakeWebSocket.instances.push(this);
    }
    static get last() {
        return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    }
    send(data: string) {
        this.sent.push(JSON.parse(data));
    }
    close(code?: number) {
        this.closeCalls.push(code);
        this.serverClose(code ?? 1005, '');
    }
    /** The socket opens and the server answers the setup. */
    accept() {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.(new Event('open'));
        this.receive({ setupComplete: {} });
    }
    receive(message: object) {
        this.onmessage?.({ data: JSON.stringify(message) });
    }
    receiveBinary(message: object) {
        this.onmessage?.({ data: new TextEncoder().encode(JSON.stringify(message)).buffer });
    }
    serverClose(code: number, reason: string) {
        if (this.readyState === FakeWebSocket.CLOSED) return;
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code, reason });
    }
    audioMessages() {
        return this.sent.filter(message => (message as { realtimeInput?: { audio?: unknown } }).realtimeInput?.audio);
    }
}

export interface VoiceFakes {
    track: FakeTrack;
    getUserMedia: ReturnType<typeof vi.fn>;
}

/** Installs the fakes as globals. Call `vi.unstubAllGlobals()` after each test. */
export function installVoiceFakes(): VoiceFakes {
    const track = new FakeTrack();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
    FakeAudioContext.last = null;
    FakeAudioContext.instances = [];
    FakeWorkletNode.last = null;
    FakeWebSocket.instances = [];
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
    vi.stubGlobal('WebSocket', FakeWebSocket);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    return { track, getUserMedia };
}

/** Sends `milliseconds` of microphone audio through the fake worklet. */
export function speak(milliseconds: number) {
    const samples = (FAKE_MICROPHONE_RATE * milliseconds) / 1000;
    for (let sent = 0; sent < samples; sent += RENDER_QUANTUM) {
        FakeWorkletNode.last?.deliver(new Float32Array(Math.min(RENDER_QUANTUM, samples - sent)));
    }
}
