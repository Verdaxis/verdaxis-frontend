// Fakes of the browser socket, microphone and audio APIs used by the Desk voice code.
// No test opens a real socket, a real microphone or a real audio output.
import { vi } from 'vitest';

/** The device sample rate of the fake audio contexts. */
export const DEVICE_RATE = 48_000;

export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  binaryType = 'blob';
  /** Bytes queued by `send` that the socket has not yet put on the network. */
  bufferedAmount = 0;
  sent: Array<string | ArrayBuffer> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; wasClean: boolean }) => void) | null = null;
  send = vi.fn((data: string | ArrayBuffer) => {
    this.sent.push(data);
  });
  close = vi.fn(() => {
    this.readyState = FakeWebSocket.CLOSED;
  });

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  static last(): FakeWebSocket {
    const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!socket) throw new Error('No socket was opened.');
    return socket;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  /** The closing handshake has started, but the close event has not arrived yet. */
  startClosing() {
    this.readyState = FakeWebSocket.CLOSING;
  }

  serverJson(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  serverAudio(bytes: ArrayBuffer) {
    this.onmessage?.({ data: bytes });
  }

  /**
   * Closes the socket from the server side. 1006 is an abnormal close, with no
   * close frame. A close is unclean also when the connection broke after the
   * close frame, so `wasClean` can be false with any code.
   */
  serverClose(code = 1006, wasClean = code !== 1006) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, wasClean });
  }

  jsonFrames(): unknown[] {
    return this.sent.filter((item): item is string => typeof item === 'string').map((item) => JSON.parse(item));
  }

  audioFrames(): ArrayBuffer[] {
    return this.sent.filter((item): item is ArrayBuffer => item instanceof ArrayBuffer);
  }
}

export class FakeTrack extends EventTarget {
  enabled = true;
  muted = false;
  getSettings = vi.fn(() => ({ echoCancellation: true }));
  readyState: MediaStreamTrackState = 'live';
  stop = vi.fn(() => { this.readyState = 'ended'; });
  changeSourceMute(value: boolean) {
    this.muted = value;
    this.dispatchEvent(new Event(value ? 'mute' : 'unmute'));
  }
  endFromSource() { this.loseDevice(); }

  loseDevice() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

class FakeUtterance {
  constructor(public text: string) {}
  lang = '';
  voice?: SpeechSynthesisVoice;
  onstart?: () => void;
  onpause?: () => void;
  onresume?: () => void;
  onboundary?: () => void;
  onend?: () => void;
  onerror?: () => void;
}

export function installSpeechFakes() {
  const engine = {
    speaking: false, pending: false, paused: false,
    getVoices: vi.fn(() => [
      { lang: 'en-US', localService: false, default: true },
      { lang: 'en-GB', localService: true },
      { lang: 'zh-HK', localService: true },
      { lang: 'zh-CN', localService: true },
    ]),
    speak: vi.fn<(_: FakeUtterance) => void>(),
    cancel: vi.fn(),
  };
  vi.stubGlobal('speechSynthesis', engine);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  return engine;
}

export class FakeMediaStream {
  readonly track = new FakeTrack();
  getTracks = () => [this.track];
  getAudioTracks = () => [this.track];
}

export class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  /** Blocks that the worklet posted and the main thread has not received yet. */
  private inFlight: Float32Array[] = [];
  /** When false, the worklet does not answer a drain request, like a worklet that has stopped running. */
  answersDrain = true;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    // A drain request: the port keeps order, so the blocks in flight arrive before the answer.
    postMessage: vi.fn((_message: unknown) => {
      if (!this.answersDrain) return;
      queueMicrotask(() => {
        this.inFlight.splice(0).forEach((samples) => this.deliver(samples));
        this.port.onmessage?.({ data: 'drained' });
      });
    }),
  };
  connect = vi.fn();
  disconnect = vi.fn();

  constructor(readonly context: unknown, readonly name: string, readonly options: AudioWorkletNodeOptions) {
    FakeWorkletNode.instances.push(this);
  }

  static last(): FakeWorkletNode {
    return FakeWorkletNode.instances[FakeWorkletNode.instances.length - 1];
  }

  /** Delivers one block of device-rate samples, as the worklet would. */
  deliver(samples: Float32Array) {
    this.port.onmessage?.({ data: samples });
  }

  /** Posts one block that is still on its way to the main thread. */
  post(samples: Float32Array) {
    this.inFlight.push(samples);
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

export class FakeBufferSource {
  buffer: FakeAudioBuffer | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn((_when?: number) => undefined);
  stop = vi.fn(() => undefined);
}

export class FakeScriptProcessor {
  onaudioprocess: ((event: { inputBuffer: { getChannelData: (channel: number) => Float32Array } }) => void) | null
    = null;
  connect = vi.fn();
  disconnect = vi.fn();

  deliver(samples: Float32Array) {
    this.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  }
}

export class FakeAnalyser {
  fftSize = 512;
  output = 0;
  connect = vi.fn();
  disconnect = vi.fn();
  getFloatTimeDomainData = vi.fn((target: Float32Array) => { target.fill(this.output); });
}

export class FakeAudioContext extends EventTarget {
  static instances: FakeAudioContext[] = [];
  /** When set, the worklet module of the next context fails to load with this error. */
  static workletFailure: Error | null = null;
  /** When set, the worklet module of the next context loads only when this promise settles. */
  static workletLoad: Promise<undefined> | null = null;
  state: AudioContextState = 'running';
  sampleRate = DEVICE_RATE;
  currentTime = 0;
  destination = { kind: 'destination' };
  audioWorklet: { addModule: ReturnType<typeof vi.fn> } | undefined = {
    addModule: vi.fn(async (_url: string) => undefined),
  };
  mediaSource = { connect: vi.fn(), disconnect: vi.fn() };
  bufferSources: FakeBufferSource[] = [];
  scriptProcessors: FakeScriptProcessor[] = [];
  close = vi.fn(async () => undefined);
  resume = vi.fn(async () => undefined);
  createMediaStreamSource = vi.fn(() => this.mediaSource);
  createBuffer = vi.fn((channels: number, length: number, rate: number) => new FakeAudioBuffer(channels, length, rate));
  analyser = new FakeAnalyser();
  createAnalyser = vi.fn(() => this.analyser);
  createBufferSource = vi.fn(() => {
    const source = new FakeBufferSource();
    this.bufferSources.push(source);
    return source;
  });
  createScriptProcessor = vi.fn(() => {
    const node = new FakeScriptProcessor();
    this.scriptProcessors.push(node);
    return node;
  });

  setState(value: AudioContextState) {
    this.state = value;
    this.dispatchEvent(new Event('statechange'));
  }

  constructor() {
    super();
    FakeAudioContext.instances.push(this);
    if (FakeAudioContext.workletFailure) {
      this.audioWorklet?.addModule.mockRejectedValueOnce(FakeAudioContext.workletFailure);
      FakeAudioContext.workletFailure = null;
    }
    if (FakeAudioContext.workletLoad) {
      this.audioWorklet?.addModule.mockReturnValueOnce(FakeAudioContext.workletLoad);
      FakeAudioContext.workletLoad = null;
    }
  }
}

export interface VoiceFakes {
  getUserMedia: ReturnType<typeof vi.fn>;
  streams: FakeMediaStream[];
}

/** Installs the fakes as browser globals. `vi.unstubAllGlobals` and `restoreVoiceFakes` remove them. */
export function installVoiceFakes(): VoiceFakes {
  FakeWebSocket.instances = [];
  FakeWorkletNode.instances = [];
  FakeAudioContext.instances = [];
  FakeAudioContext.workletFailure = null;
  FakeAudioContext.workletLoad = null;
  const streams: FakeMediaStream[] = [];
  const getUserMedia = vi.fn(async () => {
    const stream = new FakeMediaStream();
    streams.push(stream);
    return stream;
  });
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
  URL.createObjectURL = vi.fn(() => 'blob:desk-pcm-capture');
  URL.revokeObjectURL = vi.fn();
  return { getUserMedia, streams };
}

export function restoreVoiceFakes() {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
}

/** 16-bit little-endian PCM bytes of the given samples. */
export function pcmBytes(samples: number[]): ArrayBuffer {
  const bytes = new ArrayBuffer(samples.length * 2);
  const view = new DataView(bytes);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}
