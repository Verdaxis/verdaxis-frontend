// Plays the model's answer audio: 24 kHz 16-bit mono PCM, chunk after chunk without gaps.
// `clear()` stops all queued audio at once, for an interruption by the user.
import { openPlayerAudio, PLAYER_SAMPLE_RATE } from './playerAudio';

export { PLAYER_SAMPLE_RATE } from './playerAudio';

const PCM16_SCALE = 0x8000;

export interface PcmPlayer {
    /** Queues one chunk to play after the chunks before it. */
    play(pcm24k: Int16Array): void;
    /** Stops the audio that plays and drops the queued audio. */
    clear(): void;
    /** Stops all audio and releases the audio output. Nothing plays after this. */
    close(): void;
    /** The number of chunks that play or wait. */
    readonly pendingCount: number;
}

function pcm16ToFloat(pcm: Int16Array): Float32Array<ArrayBuffer> {
    const samples = new Float32Array(pcm.length);
    pcm.forEach((sample, index) => {
        samples[index] = sample / PCM16_SCALE;
    });
    return samples;
}

/**
 * Plays into `context`, which the player then owns and closes. Open the context in the click that
 * starts the call (`openPlayerAudio`): a browser lets audio start only after a user action.
 */
export function createPcmPlayer(context: AudioContext = openPlayerAudio()): PcmPlayer {
    const pending = new Set<AudioBufferSourceNode>();
    // The context time at which the queued audio ends.
    let queueEnd = 0;
    let closed = false;

    function play(pcm24k: Int16Array) {
        if (closed || pcm24k.length === 0) return;
        const buffer = context.createBuffer(1, pcm24k.length, PLAYER_SAMPLE_RATE);
        buffer.copyToChannel(pcm16ToFloat(pcm24k), 0);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.onended = () => pending.delete(source);
        const startTime = Math.max(context.currentTime, queueEnd);
        source.start(startTime);
        queueEnd = startTime + buffer.duration;
        pending.add(source);
    }

    function clear() {
        for (const source of pending) {
            source.onended = null;
            source.stop();
            source.disconnect();
        }
        pending.clear();
        queueEnd = 0;
    }

    function close() {
        if (closed) return;
        clear();
        closed = true;
        void context.close();
    }

    return {
        play,
        clear,
        close,
        get pendingCount() {
            return pending.size;
        },
    };
}
