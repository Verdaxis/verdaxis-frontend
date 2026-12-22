// Microphone capture to 16 kHz PCM and playback of 24 kHz PCM for the Desk voice socket.
//
// Both sides use 16-bit signed little-endian mono samples. Every resource
// (microphone tracks, audio contexts, worklet URLs) is released by `stop` or
// `close`, which are safe to call more than once.

/** The sample rate that the server expects from the microphone. */
export const INPUT_SAMPLE_RATE = 16_000;

/** The sample rate of the model's speech from the server. */
export const OUTPUT_SAMPLE_RATE = 24_000;

/** 40 ms at 16 kHz: short enough for a natural call, long enough to keep about 25 frames a second. */
export const CAPTURE_FRAME_SAMPLES = 640;

/**
 * How long the audio context may take to start. A browser can leave
 * `resume()` pending without end, for example outside a click on a phone.
 */
export const AUDIO_RESUME_TIMEOUT_MS = 3000;

/**
 * How long a drain waits for the capture worklet to hand over the blocks it
 * already posted. The worklet answers within a few milliseconds while it runs.
 */
export const CAPTURE_DRAIN_TIMEOUT_MS = 250;

/** The buffer of the fallback capture node for browsers without AudioWorklet. */
const SCRIPT_PROCESSOR_BUFFER = 4096;

const INT16_MAX = 0x7fff;
const INT16_MIN_MAGNITUDE = 0x8000;

const WORKLET_NAME = 'verdaxis-desk-pcm-capture';

// The worklet copies each block of input samples to the main thread. It
// answers a drain request after the blocks it posted before: the port keeps order.
const WORKLET_SOURCE = `
class DeskPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = () => this.port.postMessage('drained');
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', DeskPcmCapture);
`;

function floatToInt16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * INT16_MIN_MAGNITUDE) : Math.round(clamped * INT16_MAX);
}

/**
 * Converts float samples at the device rate to 16-bit samples at `targetRate`.
 * Each output sample is the mean of the input samples it covers, which also
 * filters out most of the frequencies that the lower rate cannot carry.
 *
 * Output sample `k` starts at input position `k * sourceRate / targetRate`,
 * which is usually not a whole sample (2.75625 at 44.1 kHz). Positions are
 * kept in integer "ticks" of `1 / targetRate` input samples, so the fraction
 * carries from one block to the next without rounding error and the output
 * keeps exact time over a long session.
 */
export function createDownsampler(sourceRate: number, targetRate = INPUT_SAMPLE_RATE) {
  const ticksPerInputSample = Math.round(targetRate);
  const ticksPerOutputSample = Math.round(sourceRate);
  // The input samples after the last whole sample that the previous block used.
  let carry = new Float32Array(0);
  // Where the next output sample starts, in ticks from the start of `carry`. Always below one input sample.
  let phaseTicks = 0;

  return (block: Float32Array): Int16Array => {
    const samples = new Float32Array(carry.length + block.length);
    samples.set(carry);
    samples.set(block, carry.length);
    const availableTicks = samples.length * ticksPerInputSample;
    const output: number[] = [];
    let startTicks = phaseTicks;
    while (startTicks + ticksPerOutputSample <= availableTicks) {
      const endTicks = startTicks + ticksPerOutputSample;
      const first = Math.floor(startTicks / ticksPerInputSample);
      const end = Math.max(first + 1, Math.floor(endTicks / ticksPerInputSample));
      let sum = 0;
      for (let position = first; position < end; position += 1) {
        sum += samples[position];
      }
      output.push(floatToInt16(sum / (end - first)));
      startTicks = endTicks;
    }
    const usedSamples = Math.floor(startTicks / ticksPerInputSample);
    carry = samples.slice(usedSamples);
    phaseTicks = startTicks - usedSamples * ticksPerInputSample;
    return Int16Array.from(output);
  };
}

/** Decodes 16-bit little-endian PCM bytes to float samples. An odd last byte is ignored. */
export function int16BytesToFloat(bytes: ArrayBuffer): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes);
  const samples = new Float32Array(Math.floor(bytes.byteLength / 2));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = view.getInt16(index * 2, true) / INT16_MIN_MAGNITUDE;
  }
  return samples;
}

/** Encodes samples as 16-bit little-endian bytes, whatever the byte order of the device. */
function int16ToBytes(samples: Int16Array): ArrayBuffer {
  const bytes = new ArrayBuffer(samples.length * 2);
  const view = new DataView(bytes);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}

export interface MicCapture {
  /** While muted, the tracks are off and no frames are sent. */
  setMuted: (muted: boolean) => void;
  /**
   * Takes no new sound, then sends all sound taken so far: the blocks still on
   * their way from the worklet, and last the samples that wait for a whole
   * frame, as one shorter frame. The microphone stays open until `stop`.
   * Resolves `true` when all of that sound was sent, and `false` when some may
   * be lost: the worklet did not hand over its blocks in time, or `stop` came first.
   */
  drain: () => Promise<boolean>;
  stop: () => void;
}

/**
 * The browser did not start the audio context, so the microphone would give
 * no samples. Mobile browsers can keep a context suspended outside a click.
 */
export class AudioCaptureBlockedError extends Error {
  constructor() {
    super('The browser did not start audio capture.');
    this.name = 'AudioCaptureBlockedError';
  }
}

/** Collects 16 kHz samples and gives them out in frames of `CAPTURE_FRAME_SAMPLES`. */
function createFramer(onFrame: (frame: ArrayBuffer) => void) {
  let pending = new Int16Array(0);
  return {
    push: (samples: Int16Array) => {
      const joined = new Int16Array(pending.length + samples.length);
      joined.set(pending);
      joined.set(samples, pending.length);
      let offset = 0;
      while (joined.length - offset >= CAPTURE_FRAME_SAMPLES) {
        onFrame(int16ToBytes(joined.subarray(offset, offset + CAPTURE_FRAME_SAMPLES)));
        offset += CAPTURE_FRAME_SAMPLES;
      }
      pending = joined.slice(offset);
    },
    flush: () => {
      if (pending.length === 0) return;
      onFrame(int16ToBytes(pending));
      pending = new Int16Array(0);
    },
  };
}

const supportsAudioWorklet = (context: AudioContext) => (
  Boolean(context.audioWorklet) && typeof AudioWorkletNode !== 'undefined'
);

async function loadCaptureWorklet(context: AudioContext): Promise<void> {
  const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
  try {
    await context.audioWorklet.addModule(moduleUrl);
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}

interface CaptureNode {
  node: AudioNode;
  /** Resolves when every block that the node already took has reached `onBlock`. */
  handOver: () => Promise<void>;
}

/** Connects `source` to a node that gives its samples to `onBlock`. The worklet must be loaded first. */
function connectCaptureNode(
  context: AudioContext,
  source: MediaStreamAudioSourceNode,
  onBlock: (block: Float32Array) => void,
): CaptureNode {
  if (supportsAudioWorklet(context)) {
    // A node with no outputs still runs while its input is connected, and plays nothing.
    const node = new AudioWorkletNode(context, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 0 });
    let onDrained: () => void = () => undefined;
    node.port.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data instanceof Float32Array) onBlock(event.data);
      else onDrained();
    };
    source.connect(node);
    const handOver = () => new Promise<void>((resolve) => {
      onDrained = resolve;
      node.port.postMessage('drain');
    });
    return { node, handOver };
  }
  const node = context.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER, 1, 1);
  node.onaudioprocess = (event) => onBlock(event.inputBuffer.getChannelData(0).slice(0));
  source.connect(node);
  // A script processor runs only while connected to the output; its output buffer stays silent.
  node.connect(context.destination);
  // Its blocks come as events on the main thread; there is no queue to wait for.
  return { node, handOver: async () => undefined };
}

/**
 * Waits for `promise` for at most `timeoutMs`, and no longer than until
 * `signal` aborts. Resolves `true` when the promise resolved in time and
 * `false` otherwise. A rejection in time passes through.
 */
function resolvesWithin(promise: Promise<unknown>, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', giveUp);
      finish();
    };
    const giveUp = () => settle(() => resolve(false));
    const timer = setTimeout(giveUp, timeoutMs);
    signal.addEventListener('abort', giveUp);
    promise.then(
      () => settle(() => resolve(true)),
      (error: unknown) => settle(() => reject(error)),
    );
  });
}

/**
 * Starts a context that the browser may have made suspended, or reports that
 * it stays suspended. Returns early, without an error, when `released`
 * aborts; the caller then ends its setup.
 */
async function resumeContext(context: AudioContext, released: AbortSignal): Promise<void> {
  let resumed: boolean;
  try {
    resumed = await resolvesWithin(context.resume(), AUDIO_RESUME_TIMEOUT_MS, released);
  } catch {
    throw new AudioCaptureBlockedError();
  }
  if (released.aborted) return;
  if (!resumed || context.state !== 'running') throw new AudioCaptureBlockedError();
}

/**
 * Opens the microphone and sends 16 kHz PCM frames to `onFrame` until `stop`.
 *
 * An abort of `signal` stops the capture at any time. During setup it releases
 * the microphone at once, while a later step is still loading, and the
 * returned promise then rejects with an `AbortError`.
 */
export async function startMicCapture(
  onFrame: (frame: ArrayBuffer) => void,
  signal?: AbortSignal,
  onActiveChange?: (active: boolean) => void,
): Promise<MicCapture> {
  // Browsers give no microphone API outside a secure (HTTPS) page.
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('This browser cannot open the microphone.', 'NotSupportedError');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const tracks = stream.getAudioTracks();
  let muted = false;
  let acceptingInput = false;
  let listenersAttached = false;
  let reportedActive = false;
  // Aborted by `stop`. A setup step that waits ends early when it aborts.
  const released = new AbortController();
  const stopped = () => released.signal.aborted;
  let context: AudioContext | null = null;
  let capture: CaptureNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  const framer = createFramer(onFrame);
  const updateActive = () => {
    const active = acceptingInput && !muted && context?.state === 'running'
      && tracks.some((track) => track.enabled && !track.muted && track.readyState === 'live');
    if (active === reportedActive) return;
    reportedActive = active;
    onActiveChange?.(active);
  };
  const trackEvents = ['ended', 'mute', 'unmute'] as const;

  // Releases whatever was made so far: setup can fail or be aborted at any step after the microphone opens.
  const stop = () => {
    if (stopped()) return;
    released.abort();
    acceptingInput = false;
    updateActive();
    if (listenersAttached) {
      context?.removeEventListener('statechange', updateActive);
      tracks.forEach((track) => trackEvents.forEach((event) => track.removeEventListener(event, updateActive)));
    }
    signal?.removeEventListener('abort', stop);
    stream.getTracks().forEach((track) => track.stop());
    source?.disconnect();
    capture?.node.disconnect();
    void context?.close().catch(() => undefined);
  };

  /** Ends setup after an `await` if `stop` ran while it waited. */
  const throwIfStopped = () => {
    if (stopped()) throw new DOMException('The microphone was released while it opened.', 'AbortError');
  };

  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop);

  try {
    throwIfStopped();
    context = new AudioContext();
    // Some mobile browsers create a context outside a click as suspended.
    await resumeContext(context, released.signal);
    throwIfStopped();
    if (supportsAudioWorklet(context)) {
      await loadCaptureWorklet(context);
      throwIfStopped();
    }
    const downsample = createDownsampler(context.sampleRate);
    source = context.createMediaStreamSource(stream);
    capture = connectCaptureNode(context, source, (block) => {
      if (stopped() || muted) return;
      framer.push(downsample(block));
    });
  } catch (error) {
    stop();
    throw error;
  }

  acceptingInput = true;
  tracks.forEach((track) => trackEvents.forEach((event) => track.addEventListener(event, updateActive)));
  context.addEventListener('statechange', updateActive);
  listenersAttached = true;
  // The owner immediately calls setMuted after setup, applying any mute from the permission prompt
  // before saying the mic is on.
  return {
    setMuted: (value) => {
      muted = value;
      tracks.forEach((track) => {
        track.enabled = !value;
      });
      updateActive();
    },
    drain: async () => {
      if (stopped() || !capture) return false;
      acceptingInput = false;
      updateActive();
      source?.disconnect();
      const handedOver = await resolvesWithin(capture.handOver(), CAPTURE_DRAIN_TIMEOUT_MS, released.signal);
      if (stopped()) return false;
      if (!muted) framer.flush();
      return handedOver;
    },
    stop,
  };
}

export interface PcmPlayer {
  /** Queues 24 kHz PCM bytes to play after the audio already queued. */
  play: (bytes: ArrayBuffer) => void;
  /** Stops all queued audio at once, for example when the user talks over the model. */
  flush: () => void;
  /** A transient 0–1 level from currently playing output only. Never stores or sends samples. */
  readLevel: () => number;
  close: () => void;
}

/**
 * Plays the model's speech without gaps. Create it inside the user's click:
 * mobile browsers keep an audio context made later suspended.
 */
export function createPcmPlayer(onPlayingChange?: (playing: boolean) => void): PcmPlayer {
  const context = new AudioContext();
  // The analyser only observes the existing speaker graph. Voice still works without it.
  let analyser: AnalyserNode | undefined;
  let levelWindow: Float32Array<ArrayBuffer> | undefined;
  try {
    analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.connect(context.destination);
    levelWindow = new Float32Array(analyser.fftSize);
  } catch {
    analyser?.disconnect();
    analyser = undefined;
  }
  const queued = new Map<AudioBufferSourceNode, { start: number; end: number }>();
  let nextStart = 0;
  let closed = false;
  let playing = false;
  let playbackTimer: ReturnType<typeof setTimeout> | undefined;
  // `onended` can fire a moment before the clock reaches the next queued node. That is not a pause.
  const CONTIGUOUS_TOLERANCE_S = 0.05;
  const updatePlaying = () => {
    clearTimeout(playbackTimer);
    playbackTimer = undefined;
    let next = false;
    if (!closed && context.state === 'running') {
      const now = context.currentTime;
      let following = Infinity;
      for (const { start, end } of queued.values()) {
        if (start <= now + (playing ? CONTIGUOUS_TOLERANCE_S : 0) && now < end) {
          next = true;
          break;
        }
        if (start > now) following = Math.min(following, start);
      }
      // Under normal playback the schedule is contiguous. Only wait if the
      // audio clock reports a genuine gap; never start an edge from a future node.
      if (!next && Number.isFinite(following)) {
        playbackTimer = setTimeout(updatePlaying, Math.max(8, (following - now) * 1000));
      }
    }
    if (next === playing) return;
    playing = next;
    if (!playing) levelWindow?.fill(0);
    onPlayingChange?.(playing);
  };
  context.addEventListener('statechange', updatePlaying);
  void context.resume().then(updatePlaying, updatePlaying);

  const flush = () => {
    queued.forEach((_range, node) => {
      node.onended = null;
      node.stop();
      node.disconnect();
    });
    queued.clear();
    nextStart = context.currentTime;
    updatePlaying();
  };

  return {
    play: (bytes) => {
      if (closed) return;
      const samples = int16BytesToFloat(bytes);
      if (samples.length === 0) return;
      const buffer = context.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(analyser ?? context.destination);
      node.onended = () => {
        queued.delete(node);
        node.disconnect();
        updatePlaying();
      };
      const startAt = Math.max(context.currentTime, nextStart);
      node.start(startAt);
      nextStart = startAt + buffer.duration;
      queued.set(node, { start: startAt, end: nextStart });
      updatePlaying();
    },
    flush,
    readLevel: () => {
      if (!playing || context.state !== 'running' || !analyser || !levelWindow) return 0;
      analyser.getFloatTimeDomainData(levelWindow);
      let total = 0;
      for (const sample of levelWindow) total += sample * sample;
      levelWindow.fill(0);
      // Suppress noise and constrain how much a loud passage can brighten the indicator.
      return Math.min(1, Math.max(0, (Math.sqrt(total / levelWindow.length) - 0.015) / 0.235));
    },
    close: () => {
      if (closed) return;
      closed = true;
      flush();
      context.removeEventListener('statechange', updatePlaying);
      analyser?.disconnect();
      void context.close().catch(() => undefined);
    },
  };
}
