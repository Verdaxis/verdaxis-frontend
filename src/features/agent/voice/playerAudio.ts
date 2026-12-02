// The audio output of a call. Small and free of other audio code, so that the click that starts a
// call can open it before the call code loads: a browser starts audio only in a user action.

export const PLAYER_SAMPLE_RATE = 24_000;

/** Opens the audio output for the model's answer. It throws when the browser has no Web Audio. */
export function openPlayerAudio(): AudioContext {
    const context = new AudioContext({ sampleRate: PLAYER_SAMPLE_RATE });
    void context.resume();
    return context;
}

/** As `openPlayerAudio`, but `null` when the browser has no Web Audio; the call then reports it. */
export function tryOpenPlayerAudio(): AudioContext | null {
    try {
        return openPlayerAudio();
    } catch {
        return null;
    }
}
