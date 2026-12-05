// Microphone to 16 kHz 16-bit mono PCM in chunks of 100 ms, the input format of the Gemini Live API.
//
// Vite bundles the processor as a separate file and gives its URL: `?worker&url` compiles the
// TypeScript, while `new URL('./file.ts', import.meta.url)` would copy the source unchanged.
import processorUrl from './pcmCaptureProcessor?worker&url';

export const pcmCaptureProcessorUrl: string = processorUrl;
// Keep equal to PROCESSOR_NAME in pcmCaptureProcessor.ts.
const PCM_CAPTURE_PROCESSOR_NAME = 'verdaxis-pcm-capture';

export const PCM_SAMPLE_RATE = 16_000;
const CHUNK_MILLISECONDS = 100;
export const PCM_CHUNK_SAMPLES = (PCM_SAMPLE_RATE * CHUNK_MILLISECONDS) / 1000;

const PCM16_POSITIVE_LIMIT = 0x7fff;
const PCM16_NEGATIVE_LIMIT = 0x8000;

export type PcmCaptureErrorKind = 'denied' | 'no_microphone' | 'unsupported' | 'failed';

export class PcmCaptureError extends Error {
    constructor(readonly kind: PcmCaptureErrorKind) {
        super(kind);
        this.name = 'PcmCaptureError';
    }
}

export interface PcmCapture {
    stop(): void;
}

/**
 * Streaming downsampler. Each output sample is the mean of the input samples in its time slot,
 * a box filter that removes most of the content above 8 kHz before decimation. Works for any
 * input rate of 16 kHz or more (48 kHz and 44.1 kHz are the usual microphone rates).
 */
export class PcmResampler {
    private readonly inputPerOutput: number;
    private inputCount = 0;
    private outputCount = 0;
    private slotSum = 0;
    private slotSize = 0;

    constructor(inputRate: number) {
        if (!(inputRate >= PCM_SAMPLE_RATE)) throw new PcmCaptureError('unsupported');
        this.inputPerOutput = inputRate / PCM_SAMPLE_RATE;
    }

    push(input: Float32Array): Float32Array {
        const output: number[] = [];
        for (const sample of input) {
            this.slotSum += sample;
            this.slotSize += 1;
            this.inputCount += 1;
            if (this.inputCount >= this.nextSlotEnd()) {
                output.push(this.slotSum / this.slotSize);
                this.outputCount += 1;
                this.slotSum = 0;
                this.slotSize = 0;
            }
        }
        return Float32Array.from(output);
    }

    private nextSlotEnd() {
        return Math.floor((this.outputCount + 1) * this.inputPerOutput);
    }
}

export function floatToPcm16(samples: Float32Array): Int16Array {
    const pcm = new Int16Array(samples.length);
    samples.forEach((sample, index) => {
        const clamped = Math.max(-1, Math.min(1, sample));
        const limit = clamped < 0 ? PCM16_NEGATIVE_LIMIT : PCM16_POSITIVE_LIMIT;
        pcm[index] = Math.round(clamped * limit);
    });
    return pcm;
}

/** Collects 16 kHz samples and emits them as 16-bit chunks of 100 ms. */
export class PcmChunker {
    private readonly pending = new Float32Array(PCM_CHUNK_SAMPLES);
    private pendingLength = 0;

    constructor(private readonly onChunk: (chunk: Int16Array) => void) {}

    push(samples: Float32Array) {
        let offset = 0;
        while (offset < samples.length) {
            const space = PCM_CHUNK_SAMPLES - this.pendingLength;
            const part = samples.subarray(offset, offset + space);
            this.pending.set(part, this.pendingLength);
            this.pendingLength += part.length;
            offset += part.length;
            if (this.pendingLength === PCM_CHUNK_SAMPLES) this.flush();
        }
    }

    /** Emits the samples that do not yet fill a chunk. */
    flush() {
        if (this.pendingLength === 0) return;
        const chunk = floatToPcm16(this.pending.subarray(0, this.pendingLength));
        this.pendingLength = 0;
        this.onChunk(chunk);
    }
}

function microphoneErrorKind(error: unknown): PcmCaptureErrorKind {
    const name = error instanceof Error ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_microphone';
    return 'failed';
}

async function openMicrophone(): Promise<MediaStream> {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!mediaDevices?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
        throw new PcmCaptureError('unsupported');
    }
    try {
        return await mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
    } catch (error) {
        throw new PcmCaptureError(microphoneErrorKind(error));
    }
}

function stopTracks(stream: MediaStream) {
    for (const track of stream.getTracks()) track.stop();
}

async function createCaptureNode(context: AudioContext) {
    await context.audioWorklet.addModule(pcmCaptureProcessorUrl);
    // One explicit channel: the browser mixes a stereo microphone down to mono before the processor.
    return new AudioWorkletNode(context, PCM_CAPTURE_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
    });
}

/**
 * Starts the microphone. `onChunk` receives 100 ms of 16 kHz 16-bit mono PCM at a time.
 * `stop()` sends the last partial chunk, releases the microphone and drops any later audio.
 */
export async function startPcmCapture(onChunk: (pcm16k: Int16Array) => void): Promise<PcmCapture> {
    const stream = await openMicrophone();
    let context: AudioContext | null = null;
    try {
        context = new AudioContext();
        const resampler = new PcmResampler(context.sampleRate);
        const chunker = new PcmChunker(onChunk);
        const node = await createCaptureNode(context);
        const source = context.createMediaStreamSource(stream);
        node.port.onmessage = (event: MessageEvent<Float32Array>) => chunker.push(resampler.push(event.data));
        source.connect(node);
        // The processor writes silence. The connection keeps the node in the rendered graph.
        node.connect(context.destination);
        return { stop: createStop({ stream, context, node, source, chunker }) };
    } catch (error) {
        stopTracks(stream);
        void context?.close();
        throw error instanceof PcmCaptureError ? error : new PcmCaptureError('failed');
    }
}

interface CaptureParts {
    stream: MediaStream;
    context: AudioContext;
    node: AudioWorkletNode;
    source: MediaStreamAudioSourceNode;
    chunker: PcmChunker;
}

function createStop({ stream, context, node, source, chunker }: CaptureParts) {
    let stopped = false;
    return () => {
        if (stopped) return;
        stopped = true;
        node.port.onmessage = null;
        chunker.flush();
        source.disconnect();
        node.disconnect();
        stopTracks(stream);
        void context.close();
    };
}
