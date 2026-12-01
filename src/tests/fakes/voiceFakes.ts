// Fakes for the browser audio and socket APIs used by the dictation code.
// No test opens a real socket or a real microphone.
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

export class FakeAudioContext {
    static last: FakeAudioContext | null = null;
    sampleRate = FAKE_MICROPHONE_RATE;
    destination = { kind: 'destination' };
    audioWorklet = { addModule: vi.fn(async (_url: string) => undefined) };
    source = { connect: vi.fn(), disconnect: vi.fn() };
    close = vi.fn(async () => undefined);
    createMediaStreamSource = vi.fn(() => this.source);
    constructor() {
        FakeAudioContext.last = this;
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
