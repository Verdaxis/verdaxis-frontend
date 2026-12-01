// Runs in the AudioWorkletGlobalScope, not in the page. Vite bundles this file
// on its own (`?worker&url` in pcmCapture.ts), so it must not import app code.
// The node is created with one explicit input channel, so the browser has
// already mixed the microphone down to mono. The page does the resampling.

declare class AudioWorkletProcessor {
    readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

// Keep equal to PCM_CAPTURE_PROCESSOR_NAME in pcmCapture.ts.
const PROCESSOR_NAME = 'verdaxis-pcm-capture';

class PcmCaptureProcessor extends AudioWorkletProcessor {
    process(inputs: Float32Array[][]): boolean {
        const monoChannel = inputs[0]?.[0];
        if (monoChannel && monoChannel.length > 0) {
            // The render quantum's buffer is reused by the browser, so send a copy.
            const copy = monoChannel.slice();
            this.port.postMessage(copy, [copy.buffer]);
        }
        return true;
    }
}

registerProcessor(PROCESSOR_NAME, PcmCaptureProcessor);
