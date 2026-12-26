import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_RESUME_TIMEOUT_MS,
  AudioCaptureBlockedError,
  CAPTURE_DRAIN_TIMEOUT_MS,
  CAPTURE_FRAME_SAMPLES,
  CAPTURE_STALL_MS,
  OUTPUT_SAMPLE_RATE,
  createDownsampler,
  createPcmPlayer,
  int16BytesToFloat,
  startMicCapture,
} from '../pcmAudio';
import {
  DEVICE_RATE,
  FakeAudioContext,
  FakeWorkletNode,
  installVoiceFakes,
  pcmBytes,
  restoreVoiceFakes,
  type VoiceFakes,
} from './voiceFakes';

let fakes: VoiceFakes;

beforeEach(() => {
  fakes = installVoiceFakes();
});

afterEach(() => {
  restoreVoiceFakes();
  vi.useRealTimers();
});

const readInt16 = (bytes: ArrayBuffer) => {
  const view = new DataView(bytes);
  return Array.from({ length: bytes.byteLength / 2 }, (_, index) => view.getInt16(index * 2, true));
};

describe('createDownsampler', () => {
  it('averages three 48 kHz samples into one 16 kHz sample', () => {
    const downsample = createDownsampler(48_000);
    const output = downsample(new Float32Array([0.3, 0.3, 0.3, -1, -1, -1]));
    expect(Array.from(output)).toEqual([Math.round(0.3 * 0x7fff), -0x8000]);
  });

  it('keeps the samples of a partial output sample for the next block', () => {
    const downsample = createDownsampler(44_100);
    let total = 0;
    for (let block = 0; block < 100; block += 1) {
      total += downsample(new Float32Array(441)).length;
    }
    // 44 100 input samples are one second, which is 16 000 output samples.
    expect(total).toBeGreaterThanOrEqual(15_999);
    expect(total).toBeLessThanOrEqual(16_000);
  });

  it('keeps exact time over many 44.1 kHz render blocks', () => {
    // 128 samples is the AudioWorklet render quantum; 3 445 blocks are about 10 seconds.
    const blockSize = 128;
    const blockCount = 3_445;
    const downsample = createDownsampler(44_100);
    let total = 0;
    for (let block = 0; block < blockCount; block += 1) {
      total += downsample(new Float32Array(blockSize)).length;
    }
    const inputSamples = blockSize * blockCount;
    expect(total).toBe(Math.floor((inputSamples * 16_000) / 44_100));
  });

  it('keeps exact time over many 48 kHz blocks that do not divide by three', () => {
    const downsample = createDownsampler(48_000);
    let total = 0;
    for (let block = 0; block < 1_000; block += 1) {
      total += downsample(new Float32Array(100)).length;
    }
    expect(total).toBe(Math.floor((100 * 1_000) / 3));
  });

  it('clamps samples outside the float range', () => {
    const downsample = createDownsampler(16_000);
    expect(Array.from(downsample(new Float32Array([2, -2])))).toEqual([0x7fff, -0x8000]);
  });
});

describe('int16BytesToFloat', () => {
  it('reads little-endian samples and ignores an odd last byte', () => {
    const bytes = new Uint8Array([0x00, 0x40, 0x00, 0xc0, 0x7f]).buffer;
    expect(Array.from(int16BytesToFloat(bytes))).toEqual([0.5, -0.5]);
  });
});

describe('startMicCapture', () => {
  it.each([16_000, 44_100, 48_000, 96_000])('preserves PCM across uneven worklet blocks at %i Hz', async (rate) => {
    vi.stubGlobal('AudioContext', class extends FakeAudioContext {
      sampleRate = rate;
    });
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    const input = Float32Array.from({ length: rate / 4 }, (_, index) => Math.sin(index / 17));
    const expected = createDownsampler(rate)(input);
    const sizes = [1, 128, 127, 4096, 2, 31, 512];
    let offset = 0;
    for (let index = 0; offset < input.length; index += 1) {
      const end = offset + sizes[index % sizes.length];
      FakeWorkletNode.last().deliver(input.subarray(offset, end));
      offset = end;
    }
    await capture.drain();
    capture.stop();

    // 250 ms of audio gives six independent full frames and a 10 ms tail.
    expect(frames.map((frame) => frame.byteLength)).toEqual([1280, 1280, 1280, 1280, 1280, 1280, 320]);
    expect(frames.flatMap(readInt16)).toEqual(Array.from(expected));
  });

  it('sends 16 kHz little-endian frames of 40 ms from the worklet', async () => {
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));

    expect(fakes.getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ echoCancellation: true }) });
    const node = FakeWorkletNode.last();
    expect(node.name).toBe('verdaxis-desk-pcm-capture');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:desk-pcm-capture');

    // 1 920 device samples at 48 kHz are 640 samples at 16 kHz: exactly one frame.
    node.deliver(new Float32Array(1_000).fill(0.5));
    expect(frames).toHaveLength(0);
    node.deliver(new Float32Array(920).fill(0.5));
    expect(frames).toHaveLength(1);
    expect(frames[0].byteLength).toBe(CAPTURE_FRAME_SAMPLES * 2);
    expect(readInt16(frames[0]).every((sample) => sample === Math.round(0.5 * 0x7fff))).toBe(true);

    capture.stop();
  });

  it('sends nothing while muted and turns the track off', async () => {
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    capture.setMuted(true);
    FakeWorkletNode.last().deliver(new Float32Array(DEVICE_RATE / 10));
    expect(frames).toHaveLength(0);
    expect(fakes.streams[0].track.enabled).toBe(false);

    capture.setMuted(false);
    FakeWorkletNode.last().deliver(new Float32Array(DEVICE_RATE / 10));
    expect(frames.length).toBeGreaterThan(0);
    capture.stop();
  });

  it('releases the microphone and the audio context once on stop', async () => {
    const capture = await startMicCapture(() => undefined);
    capture.stop();
    capture.stop();
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1);
  });

  it('releases the microphone when the worklet does not load', async () => {
    const failure = new Error('worklet failed');
    FakeAudioContext.workletFailure = failure;

    await expect(startMicCapture(() => undefined)).rejects.toBe(failure);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
  });

  it('releases the microphone and module URL when the worklet never finishes loading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    FakeAudioContext.workletLoad = new Promise(() => undefined);
    const capture = startMicCapture(() => undefined);
    const outcome = capture.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(CAPTURE_STALL_MS);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(await outcome).toBeInstanceOf(AudioCaptureBlockedError);
  });

  it('releases the microphone when the audio context cannot be made', async () => {
    const failure = new DOMException('no audio device', 'NotSupportedError');
    vi.stubGlobal('AudioContext', class {
      constructor() {
        throw failure;
      }
    });

    await expect(startMicCapture(() => undefined)).rejects.toBe(failure);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('releases the microphone and the context when the capture graph cannot be made', async () => {
    const failure = new Error('no media source');
    class BrokenContext extends FakeAudioContext {
      createMediaStreamSource = vi.fn(() => {
        throw failure;
      });
    }
    vi.stubGlobal('AudioContext', BrokenContext);

    await expect(startMicCapture(() => undefined)).rejects.toBe(failure);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
  });

  it('falls back to a script processor without AudioWorklet', async () => {
    vi.stubGlobal('AudioWorkletNode', undefined);
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    const processor = FakeAudioContext.instances[0].scriptProcessors[0];
    expect(processor.connect).toHaveBeenCalledWith(FakeAudioContext.instances[0].destination);

    processor.deliver(new Float32Array(1_920));
    expect(frames).toHaveLength(1);
    capture.stop();
  });

  it('on drain, sends the blocks still on their way, then the last part frame', async () => {
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    const node = FakeWorkletNode.last();
    const context = FakeAudioContext.instances[0];
    // 3 000 device samples are 1 000 output samples: one whole frame and 360 samples left over.
    node.deliver(new Float32Array(3_000).fill(0.5));
    // 1 500 more are 500 output samples, which the main thread has not received yet.
    node.post(new Float32Array(1_500).fill(0.5));
    expect(frames).toHaveLength(1);

    const complete = await capture.drain();

    expect(complete).toBe(true);
    // 860 samples: one more whole frame and a last part frame of 220 samples.
    expect(frames.map((frame) => frame.byteLength)).toEqual([1_280, 1_280, 440]);
    // No new sound is taken after Stop, but the microphone stays open until `stop`.
    expect(context.mediaSource.disconnect).toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).not.toHaveBeenCalled();
    capture.stop();
  });

  it('on drain, does not wait long for a worklet that does not answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    const node = FakeWorkletNode.last();
    node.answersDrain = false;
    node.deliver(new Float32Array(3_000).fill(0.5));

    let drained = false;
    const drain = capture.drain().then((complete) => {
      drained = true;
      return complete;
    });
    await vi.advanceTimersByTimeAsync(CAPTURE_DRAIN_TIMEOUT_MS - 1);
    expect(drained).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    // Blocks still on their way may be lost: the drain reports it.
    expect(await drain).toBe(false);
    expect(frames.map((frame) => frame.byteLength)).toEqual([1_280, 720]);
    capture.stop();
  });

  it('on drain, sends the last part frame of a script processor at once', async () => {
    vi.stubGlobal('AudioWorkletNode', undefined);
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    FakeAudioContext.instances[0].scriptProcessors[0].deliver(new Float32Array(3_000).fill(0.5));

    expect(await capture.drain()).toBe(true);
    expect(await capture.drain()).toBe(true);

    expect(frames.map((frame) => frame.byteLength)).toEqual([1_280, 720]);
    capture.stop();
  });

  it('sends nothing on drain after stop', async () => {
    const frames: ArrayBuffer[] = [];
    const capture = await startMicCapture((frame) => frames.push(frame));
    FakeWorkletNode.last().deliver(new Float32Array(3_000).fill(0.5));
    capture.stop();

    expect(await capture.drain()).toBe(false);

    expect(frames).toHaveLength(1);
  });

  it('stops the microphone at once on abort while the worklet still loads', async () => {
    let finishLoad: () => void = () => undefined;
    FakeAudioContext.workletLoad = new Promise((resolve) => {
      finishLoad = () => resolve(undefined);
    });
    const controller = new AbortController();
    const capture = startMicCapture(() => undefined, controller.signal);
    await vi.waitFor(() => expect(FakeAudioContext.instances[0]?.audioWorklet?.addModule).toHaveBeenCalled());

    controller.abort();

    // Released before the worklet load settles.
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1);

    finishLoad();
    await expect(capture).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeWorkletNode.instances).toHaveLength(0);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
  });

  it('releases a microphone that opens after an abort', async () => {
    let grant: (stream: unknown) => void = () => undefined;
    fakes.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => {
      grant = resolve;
    }));
    const controller = new AbortController();
    const capture = startMicCapture(() => undefined, controller.signal);

    controller.abort();
    const track = { stop: vi.fn(), enabled: true };
    grant({ getTracks: () => [track], getAudioTracks: () => [track] });

    await expect(capture).rejects.toMatchObject({ name: 'AbortError' });
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  it('stops a running capture on abort', async () => {
    const controller = new AbortController();
    await startMicCapture(() => undefined, controller.signal);

    controller.abort();

    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1);
  });

  it('reports and releases everything when the audio context does not resume', async () => {
    const failure = new DOMException('not allowed to start', 'NotAllowedError');
    class RefusedContext extends FakeAudioContext {
      resume = vi.fn(async () => {
        throw failure;
      });
    }
    vi.stubGlobal('AudioContext', RefusedContext);

    await expect(startMicCapture(() => undefined)).rejects.toBeInstanceOf(AudioCaptureBlockedError);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
    expect(FakeWorkletNode.instances).toHaveLength(0);
  });

  it('reports and releases everything when the audio context never finishes resuming', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    class StuckContext extends FakeAudioContext {
      resume = vi.fn(() => new Promise<undefined>(() => undefined));
    }
    vi.stubGlobal('AudioContext', StuckContext);

    const capture = startMicCapture(() => undefined);
    const outcome = expect(capture).rejects.toBeInstanceOf(AudioCaptureBlockedError);
    await vi.waitFor(() => expect(FakeAudioContext.instances[0]?.resume).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(AUDIO_RESUME_TIMEOUT_MS);

    await outcome;
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalledTimes(1);
    expect(FakeWorkletNode.instances).toHaveLength(0);
  });

  it('stops at once on abort while the audio context is still resuming', async () => {
    class StuckContext extends FakeAudioContext {
      resume = vi.fn(() => new Promise<undefined>(() => undefined));
    }
    vi.stubGlobal('AudioContext', StuckContext);
    const controller = new AbortController();
    const capture = startMicCapture(() => undefined, controller.signal);
    await vi.waitFor(() => expect(FakeAudioContext.instances[0]?.resume).toHaveBeenCalled());

    controller.abort();

    await expect(capture).rejects.toMatchObject({ name: 'AbortError' });
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(FakeWorkletNode.instances).toHaveLength(0);
  });

  it('reports and releases everything when the audio context stays suspended', async () => {
    class SuspendedContext extends FakeAudioContext {
      state: AudioContextState = 'suspended';
    }
    vi.stubGlobal('AudioContext', SuspendedContext);

    await expect(startMicCapture(() => undefined)).rejects.toBeInstanceOf(AudioCaptureBlockedError);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(FakeAudioContext.instances[0].close).toHaveBeenCalled();
  });

  it('reports a browser without a microphone API', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    await expect(startMicCapture(() => undefined)).rejects.toMatchObject({ name: 'NotSupportedError' });
  });
});

describe('createPcmPlayer', () => {
  it('reports playback transitions across suspension, queued chunks, interruption and close', () => {
    const playback = vi.fn();
    const player = createPcmPlayer(playback);
    const context = FakeAudioContext.instances[0];
    context.state = 'suspended';
    const chunk = pcmBytes([1, 2, 3]);
    player.play(chunk);
    expect(playback).not.toHaveBeenCalled();
    context.setState('running');
    expect(playback.mock.calls).toEqual([[true]]);
    player.play(chunk);
    context.bufferSources[0].onended?.();
    expect(playback.mock.calls).toEqual([[true]]);
    context.currentTime = context.bufferSources[0].buffer!.duration;
    context.setState('suspended');
    expect(playback).toHaveBeenLastCalledWith(false);
    context.setState('running');
    context.currentTime += context.bufferSources[1].buffer!.duration;
    context.bufferSources[1].onended?.();
    expect(playback.mock.calls).toEqual([[true], [false], [true], [false]]);
    playback.mockClear();
    player.play(chunk);
    player.flush();
    player.play(chunk);
    player.close();
    context.setState('suspended');
    context.setState('running');
    expect(playback.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it('queues 24 kHz chunks one after the other', () => {
    const player = createPcmPlayer();
    const context = FakeAudioContext.instances[0];
    player.play(pcmBytes(new Array(2_400).fill(1000)));
    player.play(pcmBytes(new Array(1_200).fill(1000)));

    const [first, second] = context.bufferSources;
    expect(first.buffer?.sampleRate).toBe(OUTPUT_SAMPLE_RATE);
    expect(first.start).toHaveBeenCalledWith(0);
    expect(second.start).toHaveBeenCalledWith(0.1);
    player.close();
  });

  it('stops all queued speech at once on flush and starts the next chunk now', () => {
    const player = createPcmPlayer();
    const context = FakeAudioContext.instances[0];
    player.play(pcmBytes(new Array(24_000).fill(1000)));
    player.play(pcmBytes(new Array(24_000).fill(1000)));
    context.currentTime = 0.25;

    player.flush();
    context.bufferSources.forEach((source) => expect(source.stop).toHaveBeenCalledTimes(1));

    player.play(pcmBytes([1, 2]));
    expect(context.bufferSources[2].start).toHaveBeenCalledWith(0.25);
    player.close();
  });

  it('stays playing between contiguous chunks and stops only at a real end', () => {
    const changes: boolean[] = [];
    const player = createPcmPlayer((playing) => changes.push(playing));
    const context = FakeAudioContext.instances[0];
    player.play(pcmBytes(new Array(2_400).fill(1000)));
    player.play(pcmBytes(new Array(2_400).fill(1000)));
    expect(changes).toEqual([true]);

    // The first node ends while the clock still reads just before the second one starts.
    context.currentTime = 0.097;
    context.bufferSources[0].onended?.();
    expect(changes).toEqual([true]);

    context.currentTime = 0.2;
    context.bufferSources[1].onended?.();
    expect(changes).toEqual([true, false]);
    player.close();
  });

  it('closes its audio context once and ignores later audio', () => {
    const player = createPcmPlayer();
    const context = FakeAudioContext.instances[0];
    player.close();
    player.close();
    player.play(pcmBytes([1, 2]));
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(context.bufferSources).toHaveLength(0);
  });
});
