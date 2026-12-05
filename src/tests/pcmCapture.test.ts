import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    PCM_CHUNK_SAMPLES,
    PcmCaptureError,
    PcmChunker,
    PcmResampler,
    floatToPcm16,
    pcmCaptureProcessorUrl,
    startPcmCapture,
} from '../features/agent/voice/pcmCapture';
import {
    FAKE_MICROPHONE_RATE as MICROPHONE_RATE,
    FakeAudioContext,
    FakeWorkletNode,
    RENDER_QUANTUM,
    installVoiceFakes,
    type VoiceFakes,
} from './fakes/voiceFakes';

function resampleInBlocks(resampler: PcmResampler, totalSamples: number, blockSize: number) {
    let produced = 0;
    for (let start = 0; start < totalSamples; start += blockSize) {
        const length = Math.min(blockSize, totalSamples - start);
        produced += resampler.push(new Float32Array(length)).length;
    }
    return produced;
}

describe('PcmResampler', () => {
    it('turns one second at 48 kHz into one second at 16 kHz, also across render quanta', () => {
        expect(new PcmResampler(MICROPHONE_RATE).push(new Float32Array(MICROPHONE_RATE)).length).toBe(16_000);
        expect(resampleInBlocks(new PcmResampler(MICROPHONE_RATE), MICROPHONE_RATE, RENDER_QUANTUM)).toBe(16_000);
    });

    it('turns 44.1 kHz into 16 kHz within one sample', () => {
        const produced = resampleInBlocks(new PcmResampler(44_100), 44_100, RENDER_QUANTUM);
        expect(Math.abs(produced - 16_000)).toBeLessThanOrEqual(1);
    });

    it('averages each group of input samples, which keeps a steady level', () => {
        const output = new PcmResampler(MICROPHONE_RATE).push(new Float32Array([0.3, 0.3, 0.3, -0.6, 0, 0]));
        expect(Array.from(output).map(value => Number(value.toFixed(3)))).toEqual([0.3, -0.2]);
    });

    it('refuses a microphone rate below 16 kHz', () => {
        expect(() => new PcmResampler(8_000)).toThrow(PcmCaptureError);
    });
});

describe('PcmChunker', () => {
    it('emits 100 ms chunks of 16-bit samples and flushes the rest on demand', () => {
        const chunks: Int16Array[] = [];
        const chunker = new PcmChunker(chunk => chunks.push(chunk));
        chunker.push(new Float32Array(PCM_CHUNK_SAMPLES * 2 + 10).fill(0.5));
        expect(chunks.map(chunk => chunk.length)).toEqual([PCM_CHUNK_SAMPLES, PCM_CHUNK_SAMPLES]);
        chunker.flush();
        chunker.flush();
        expect(chunks.map(chunk => chunk.length)).toEqual([PCM_CHUNK_SAMPLES, PCM_CHUNK_SAMPLES, 10]);
    });

    it('converts and clamps samples to the 16-bit range', () => {
        expect(Array.from(floatToPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5])))).toEqual(
            [0, 32767, -32768, 32767, -32768, 16384],
        );
    });
});

let fakes: VoiceFakes;
beforeEach(() => {
    fakes = installVoiceFakes();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

function namedError(name: string) {
    return Object.assign(new Error(name), { name });
}

describe('startPcmCapture', () => {
    it('loads the worklet from the Vite worker URL of the processor file', async () => {
        expect(pcmCaptureProcessorUrl).toMatch(/pcmCaptureProcessor\.ts\?worker_file/);
        await startPcmCapture(() => undefined);
        expect(FakeAudioContext.last?.audioWorklet.addModule).toHaveBeenCalledWith(pcmCaptureProcessorUrl);
    });

    it('asks for one microphone channel and makes the browser mix down to mono', async () => {
        await startPcmCapture(() => undefined);
        expect(fakes.getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ channelCount: 1 }) });
        expect(FakeWorkletNode.last?.options).toMatchObject({ channelCount: 1, channelCountMode: 'explicit' });
        expect(FakeAudioContext.last?.source.connect).toHaveBeenCalledWith(FakeWorkletNode.last);
    });

    it('sends 100 ms of 16 kHz audio for 100 ms of microphone audio', async () => {
        const chunks: Int16Array[] = [];
        await startPcmCapture(chunk => chunks.push(chunk));
        const node = FakeWorkletNode.last!;
        for (let quantum = 0; quantum < 38; quantum += 1) node.deliver(new Float32Array(RENDER_QUANTUM));
        expect(chunks).toHaveLength(1);
        expect(chunks[0].length).toBe(PCM_CHUNK_SAMPLES);
    });

    it('stops the microphone, sends the last partial chunk, and drops audio after stop', async () => {
        const chunks: Int16Array[] = [];
        const capture = await startPcmCapture(chunk => chunks.push(chunk));
        const node = FakeWorkletNode.last!;
        node.deliver(new Float32Array(300));
        capture.stop();
        capture.stop();
        node.deliver(new Float32Array(MICROPHONE_RATE));
        expect(chunks.map(chunk => chunk.length)).toEqual([100]);
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(FakeAudioContext.last?.close).toHaveBeenCalledOnce();
        expect(node.port.onmessage).toBeNull();
    });

    it.each([
        ['NotAllowedError', 'denied'],
        ['SecurityError', 'denied'],
        ['NotFoundError', 'no_microphone'],
        ['OverconstrainedError', 'no_microphone'],
        ['AbortError', 'failed'],
    ] as const)('reports %s as %s', async (name, kind) => {
        fakes.getUserMedia.mockRejectedValue(namedError(name));
        await expect(startPcmCapture(() => undefined)).rejects.toMatchObject({ kind });
    });

    it('reports a browser without microphone access as unsupported', async () => {
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
        await expect(startPcmCapture(() => undefined)).rejects.toMatchObject({ kind: 'unsupported' });
    });

    it('releases the microphone when the worklet does not load', async () => {
        vi.stubGlobal('AudioContext', class extends FakeAudioContext {
            audioWorklet = { addModule: vi.fn(async () => { throw new Error('load failed'); }) };
        });
        await expect(startPcmCapture(() => undefined)).rejects.toMatchObject({ kind: 'failed' });
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(FakeAudioContext.last?.close).toHaveBeenCalledOnce();
    });
});
