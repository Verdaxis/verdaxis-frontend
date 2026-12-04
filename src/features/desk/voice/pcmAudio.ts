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

/** The buffer of the fallback capture node for browsers without AudioWorklet. */
const SCRIPT_PROCESSOR_BUFFER = 4096;

const INT16_MAX = 0x7fff;
const INT16_MIN_MAGNITUDE = 0x8000;

const WORKLET_NAME = 'verdaxis-desk-pcm-capture';

// The worklet only copies each block of input samples to the main thread.
const WORKLET_SOURCE = `
class DeskPcmCapture extends AudioWorkletProcessor {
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
  stop: () => void;
}

/** Collects 16 kHz samples and gives them out in frames of `CAPTURE_FRAME_SAMPLES`. */
function createFramer(onFrame: (frame: ArrayBuffer) => void) {
  let pending = new Int16Array(0);
  return (samples: Int16Array) => {
    const joined = new Int16Array(pending.length + samples.length);
    joined.set(pending);
    joined.set(samples, pending.length);
    let offset = 0;
    while (joined.length - offset >= CAPTURE_FRAME_SAMPLES) {
      onFrame(int16ToBytes(joined.subarray(offset, offset + CAPTURE_FRAME_SAMPLES)));
      offset += CAPTURE_FRAME_SAMPLES;
    }
    pending = joined.slice(offset);
  };
}

async function connectCaptureNode(
  context: AudioContext,
  source: MediaStreamAudioSourceNode,
  onBlock: (block: Float32Array) => void,
): Promise<AudioNode> {
  if (context.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    // A node with no outputs still runs while its input is connected, and plays nothing.
    const node = new AudioWorkletNode(context, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (event: MessageEvent<Float32Array>) => onBlock(event.data);
    source.connect(node);
    return node;
  }
  const node = context.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER, 1, 1);
  node.onaudioprocess = (event) => onBlock(event.inputBuffer.getChannelData(0).slice(0));
  source.connect(node);
  // A script processor runs only while connected to the output; its output buffer stays silent.
  node.connect(context.destination);
  return node;
}

/** Opens the microphone and sends 16 kHz PCM frames to `onFrame` until `stop`. */
export async function startMicCapture(onFrame: (frame: ArrayBuffer) => void): Promise<MicCapture> {
  // Browsers give no microphone API outside a secure (HTTPS) page.
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('This browser cannot open the microphone.', 'NotSupportedError');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let muted = false;
  let stopped = false;
  let context: AudioContext | null = null;
  let node: AudioNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;

  // Releases whatever was made so far: setup can fail at any step after the microphone opens.
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stream.getTracks().forEach((track) => track.stop());
    source?.disconnect();
    node?.disconnect();
    void context?.close().catch(() => undefined);
  };

  try {
    context = new AudioContext();
    // Some mobile browsers create a context outside a click as suspended.
    void context.resume().catch(() => undefined);
    const downsample = createDownsampler(context.sampleRate);
    const toFrames = createFramer(onFrame);
    source = context.createMediaStreamSource(stream);
    node = await connectCaptureNode(context, source, (block) => {
      if (stopped || muted) return;
      toFrames(downsample(block));
    });
  } catch (error) {
    stop();
    throw error;
  }

  return {
    setMuted: (value) => {
      muted = value;
      stream.getAudioTracks().forEach((track) => {
        track.enabled = !value;
      });
    },
    stop,
  };
}

export interface PcmPlayer {
  /** Queues 24 kHz PCM bytes to play after the audio already queued. */
  play: (bytes: ArrayBuffer) => void;
  /** Stops all queued audio at once, for example when the user talks over the model. */
  flush: () => void;
  close: () => void;
}

/**
 * Plays the model's speech without gaps. Create it inside the user's click:
 * mobile browsers keep an audio context made later suspended.
 */
export function createPcmPlayer(): PcmPlayer {
  const context = new AudioContext();
  const queued = new Set<AudioBufferSourceNode>();
  let nextStart = 0;
  let closed = false;
  void context.resume().catch(() => undefined);

  const flush = () => {
    queued.forEach((node) => {
      node.onended = null;
      node.stop();
      node.disconnect();
    });
    queued.clear();
    nextStart = context.currentTime;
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
      node.connect(context.destination);
      node.onended = () => queued.delete(node);
      const startAt = Math.max(context.currentTime, nextStart);
      node.start(startAt);
      nextStart = startAt + buffer.duration;
      queued.add(node);
    },
    flush,
    close: () => {
      if (closed) return;
      closed = true;
      flush();
      void context.close().catch(() => undefined);
    },
  };
}
