// One press of the Dictate button: a token, a Live session and the microphone, until release.
// The dictated text goes to the listener; this code never sends a message to the assistant.
import { AgentError, type AgentTranscriptionToken } from '../api/agentTypes';
import { openLiveSession, type LiveSession } from './liveSession';
import { PcmCaptureError, startPcmCapture, type PcmCapture, type PcmCaptureErrorKind } from './pcmCapture';

// After release, the session normally ends the wait with `generationComplete`. If it sends none
// (for example, the user released during silence), stop waiting after this time.
export const FINISH_TIMEOUT_MS = 4_000;

export type DictationStatus = 'idle' | 'connecting' | 'listening' | 'finishing';

export type DictationProblemKind = PcmCaptureErrorKind | 'unavailable' | 'rate_limited' | 'closed';

export interface DictationProblem {
    kind: DictationProblemKind;
    retryAfterSeconds?: number;
}

export interface DictationListener {
    onStatus(status: DictationStatus): void;
    /** The full dictated text of this press so far. */
    onTranscript(text: string): void;
    /** A problem ended the press. `null` clears the last problem when a new press starts. */
    onProblem(problem: DictationProblem | null): void;
}

export type TokenRequest = () => Promise<AgentTranscriptionToken>;

function joinWords(first: string, second: string) {
    const left = first.trim();
    const right = second.trim();
    return left && right ? `${left} ${right}` : left || right;
}

/** Keeps the finished segments and the draft of the current segment. */
export class TranscriptBuffer {
    private finished = '';
    private current = '';

    update(text: string, final: boolean): string {
        if (final) {
            this.finished = joinWords(this.finished, text);
            this.current = '';
        } else {
            this.current = text;
        }
        return joinWords(this.finished, this.current);
    }

    /** True while a segment has a draft and no finished text yet. */
    get hasDraft() {
        return this.current.trim() !== '';
    }
}

function problemFrom(error: unknown): DictationProblem {
    if (error instanceof PcmCaptureError) return { kind: error.kind };
    if (error instanceof AgentError && error.kind === 'rate_limited') {
        return { kind: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds };
    }
    return { kind: 'unavailable' };
}

interface Attempt {
    status: DictationStatus;
    transcript: TranscriptBuffer;
    session: LiveSession | null;
    capture: PcmCapture | null;
    finishTimer: ReturnType<typeof setTimeout> | null;
}

export class Dictation {
    private attempt: Attempt | null = null;

    constructor(private readonly requestToken: TokenRequest, private readonly listener: DictationListener) {}

    /** Starts one press. A second press while one is active does nothing. */
    async press(): Promise<void> {
        if (this.attempt) return;
        const attempt = this.beginAttempt();
        try {
            const token = await this.requestToken();
            if (!this.isActive(attempt)) return;
            attempt.session = this.openSession(attempt, token);
            const capture = await startPcmCapture(chunk => attempt.session?.sendAudio(chunk));
            if (!this.isActive(attempt)) {
                capture.stop();
                return;
            }
            attempt.capture = capture;
            this.setStatus(attempt, 'listening');
        } catch (error) {
            if (this.isActive(attempt)) this.fail(attempt, problemFrom(error));
        }
    }

    /**
     * Ends the audio. Before the microphone is open, it cancels the press. While the last words
     * arrive, it does nothing: only `dispose()`, a session close or the finish timeout ends that wait.
     */
    release() {
        const attempt = this.attempt;
        if (!attempt) return;
        if (attempt.status === 'finishing') return;
        if (attempt.status !== 'listening') {
            this.end(attempt);
            return;
        }
        // Stop first: the capture sends its last partial chunk before the end of audio.
        attempt.capture?.stop();
        attempt.session?.endAudio();
        this.setStatus(attempt, 'finishing');
        attempt.finishTimer = setTimeout(() => this.end(attempt), FINISH_TIMEOUT_MS);
    }

    /** Stops the microphone and closes the session at once, without callbacks. */
    dispose() {
        const attempt = this.attempt;
        if (!attempt) return;
        this.releaseResources(attempt);
        this.attempt = null;
    }

    private beginAttempt(): Attempt {
        const attempt: Attempt = {
            status: 'connecting',
            transcript: new TranscriptBuffer(),
            session: null,
            capture: null,
            finishTimer: null,
        };
        this.attempt = attempt;
        this.listener.onProblem(null);
        this.listener.onStatus('connecting');
        return attempt;
    }

    private openSession(attempt: Attempt, token: AgentTranscriptionToken) {
        return openLiveSession({
            endpoint: token.endpoint,
            token: token.token,
            model: token.model,
            onInputTranscript: (text, final) => this.receiveTranscript(attempt, text, final),
            onGenerationComplete: () => this.receiveGenerationComplete(attempt),
            onClose: () => this.receiveClose(attempt),
        });
    }

    private receiveTranscript(attempt: Attempt, text: string, final: boolean) {
        if (!this.isActive(attempt)) return;
        this.listener.onTranscript(attempt.transcript.update(text, final));
    }

    private receiveGenerationComplete(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        if (attempt.status === 'finishing' && !attempt.transcript.hasDraft) this.end(attempt);
    }

    private receiveClose(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        if (attempt.status === 'finishing') this.end(attempt);
        else if (attempt.status === 'listening') this.fail(attempt, { kind: 'closed' });
        else this.fail(attempt, { kind: 'unavailable' });
    }

    private isActive(attempt: Attempt) {
        return this.attempt === attempt;
    }

    private setStatus(attempt: Attempt, status: DictationStatus) {
        attempt.status = status;
        this.listener.onStatus(status);
    }

    private releaseResources(attempt: Attempt) {
        if (attempt.finishTimer !== null) clearTimeout(attempt.finishTimer);
        attempt.capture?.stop();
        attempt.session?.close();
    }

    private end(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        this.releaseResources(attempt);
        this.attempt = null;
        this.listener.onStatus('idle');
    }

    private fail(attempt: Attempt, problem: DictationProblem) {
        this.end(attempt);
        this.listener.onProblem(problem);
    }
}
