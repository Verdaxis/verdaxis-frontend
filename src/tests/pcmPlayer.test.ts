import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPcmPlayer, PLAYER_SAMPLE_RATE } from '../features/agent/voice/pcmPlayer';
import { FakeAudioContext, installVoiceFakes } from './fakes/voiceFakes';

// 100 ms of audio at the output rate.
const CHUNK_SAMPLES = PLAYER_SAMPLE_RATE / 10;

function chunk(value = 0) {
    return new Int16Array(CHUNK_SAMPLES).fill(value);
}

function outputContext() {
    const context = FakeAudioContext.output(PLAYER_SAMPLE_RATE);
    if (!context) throw new Error('The player made no output context');
    return context;
}

beforeEach(() => {
    installVoiceFakes();
});
afterEach(() => {
    vi.unstubAllGlobals();
});

describe('createPcmPlayer', () => {
    it('plays 24 kHz chunks one after the other, as floats', () => {
        const player = createPcmPlayer();
        const context = outputContext();
        context.currentTime = 2;
        player.play(chunk(0x4000));
        player.play(chunk());
        const [first, second] = context.bufferSources;
        expect(first.start).toHaveBeenCalledWith(2);
        expect(second.start.mock.calls[0][0]).toBeCloseTo(2.1);
        expect(first.buffer?.sampleRate).toBe(PLAYER_SAMPLE_RATE);
        expect(first.buffer?.samples[0]).toBeCloseTo(0.5);
        expect(first.connect).toHaveBeenCalledWith(context.destination);
        expect(player.pendingCount).toBe(2);
        first.finish();
        expect(player.pendingCount).toBe(1);
    });

    it('starts late audio at the current time, not in the past', () => {
        const player = createPcmPlayer();
        const context = outputContext();
        player.play(chunk());
        context.currentTime = 5;
        player.play(chunk());
        expect(context.bufferSources[1].start).toHaveBeenCalledWith(5);
    });

    it('empties the queue at once on clear, and plays new audio from now', () => {
        const player = createPcmPlayer();
        const context = outputContext();
        player.play(chunk());
        player.play(chunk());
        player.play(chunk());
        player.clear();
        for (const source of context.bufferSources) expect(source.stop).toHaveBeenCalledOnce();
        expect(player.pendingCount).toBe(0);
        context.currentTime = 0.05;
        player.play(chunk());
        expect(context.bufferSources[3].start).toHaveBeenCalledWith(0.05);
    });

    it('closes the output and plays nothing after close', () => {
        const player = createPcmPlayer();
        const context = outputContext();
        player.play(chunk());
        player.close();
        player.play(chunk());
        expect(context.bufferSources[0].stop).toHaveBeenCalledOnce();
        expect(context.bufferSources).toHaveLength(1);
        expect(context.close).toHaveBeenCalledOnce();
    });
});
