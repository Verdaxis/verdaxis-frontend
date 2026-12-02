// One voice call: a call session from the backend, a Live session, the microphone and the answer audio.
// Each tool call of the model goes to the backend, which runs it on the shared tool layer, and the
// result goes back into the session. After each turn the two transcripts go to the backend.
// No tool and no route here places, changes or confirms an order: Confirm is a click on the draft card.
import { AgentError } from '../api/agentTypes';
import {
    draftIdFromToolResult,
    errorCodeFromToolResult,
    toolFailureResult,
    type VoiceCallSession,
    type VoiceToolCallRequest,
    type VoiceToolResult,
    type VoiceTurnRequest,
    type VoiceTurnSaved,
} from '../api/voiceCallWire';
import { openLiveSession, type LiveCloseReason, type LiveSession, type LiveToolCall } from './liveSession';
import { PcmCaptureError, startPcmCapture, type PcmCapture, type PcmCaptureErrorKind } from './pcmCapture';
import { createPcmPlayer, type PcmPlayer } from './pcmPlayer';
import { EMPTY_CALL_TURN, type CallToolRow, type CallTurn } from './callTurn';

export type { CallToolRow, CallTurn } from './callTurn';

/** The design limit of one call: 15 minutes. */
export const CALL_LIMIT_SECONDS = 900;
const TICK_MILLISECONDS = 1_000;

export type CallState = 'idle' | 'connecting' | 'live' | 'ended' | 'error';
export type CallEndReason = 'hung_up' | 'time_limit' | 'lost';
export type CallProblemKind = PcmCaptureErrorKind | 'unavailable' | 'rate_limited' | 'turn_not_saved';

export interface CallProblem {
    kind: CallProblemKind;
    retryAfterSeconds?: number;
}

export interface VoiceCallApi {
    voiceSession(conversationId: string): Promise<VoiceCallSession>;
    voiceToolCall(conversationId: string, call: VoiceToolCallRequest): Promise<VoiceToolResult>;
    voiceTurn(conversationId: string, turn: VoiceTurnRequest): Promise<VoiceTurnSaved>;
}

export interface VoiceCallListener {
    onState(state: CallState, endReason: CallEndReason | null): void;
    /** The turn in progress changed. */
    onTurn(turn: CallTurn): void;
    /** A turn ended. It shows as two messages; the backend stores it at the same time. */
    onTurnEnded(turn: CallTurn): void;
    onSecondsLeft(seconds: number): void;
    /** `null` clears the last problem when a new call starts. */
    onProblem(problem: CallProblem | null): void;
}

/** Collects one turn: the heard and the said text, and the tool calls the backend answered. */
class TurnRecorder {
    private heardFinished = '';
    private heardDraft = '';
    private said = '';
    private readonly tools: CallToolRow[] = [];
    private readonly callIds: string[] = [];

    /** A call model sends the heard text in finished pieces that carry their own spaces. */
    addHeard(text: string, final: boolean) {
        if (final) {
            this.heardFinished += text;
            this.heardDraft = '';
        } else {
            this.heardDraft = text;
        }
    }

    addSaid(text: string) {
        this.said += text;
    }

    addTool(row: CallToolRow, answeredByBackend: boolean) {
        this.tools.push(row);
        if (answeredByBackend) this.callIds.push(row.callId);
    }

    get hasSpeech() {
        return this.said.trim() !== '';
    }

    get isEmpty() {
        return this.heard() === '' && !this.hasSpeech && this.tools.length === 0;
    }

    /** The backend stores a turn only with heard text or a tool call. */
    get isStorable() {
        return this.heard() !== '' || this.callIds.length > 0;
    }

    view(): CallTurn {
        return { heard: this.heard(), said: this.said.trim(), tools: [...this.tools] };
    }

    request(sessionId: string): VoiceTurnRequest {
        return { sessionId, heard: this.heard(), said: this.said.trim(), callIds: [...this.callIds] };
    }

    private heard() {
        return `${this.heardFinished}${this.heardDraft}`.trim();
    }
}

function problemFrom(error: unknown): CallProblem {
    if (error instanceof PcmCaptureError) return { kind: error.kind };
    if (error instanceof AgentError && error.kind === 'rate_limited') {
        return { kind: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds };
    }
    return { kind: 'unavailable' };
}

function endReasonFrom(reason: LiveCloseReason): CallEndReason {
    // The token of a call expires at the call limit; the server then closes the session.
    return reason === 'expired' ? 'time_limit' : 'lost';
}

function toolRow(call: LiveToolCall, result: VoiceToolResult): CallToolRow {
    return {
        callId: call.id,
        tool: call.name,
        status: result.ok ? 'ok' : 'refused',
        provenance: result.provenance,
        errorCode: errorCodeFromToolResult(result),
        draftId: draftIdFromToolResult(call.name, result),
    };
}

function unavailableToolRow(call: LiveToolCall): CallToolRow {
    return {
        callId: call.id,
        tool: call.name,
        status: 'unavailable',
        provenance: null,
        errorCode: null,
        draftId: null,
    };
}

interface Attempt {
    conversationId: string | null;
    session: VoiceCallSession | null;
    live: LiveSession | null;
    capture: PcmCapture | null;
    player: PcmPlayer | null;
    timer: ReturnType<typeof setInterval> | null;
    turn: TurnRecorder;
}

export class VoiceCall {
    private attempt: Attempt | null = null;
    private disposed = false;

    constructor(
        private readonly api: VoiceCallApi,
        private readonly ensureConversation: () => Promise<string>,
        private readonly listener: VoiceCallListener,
    ) {}

    /** Starts a call. A second start while a call is active does nothing. */
    async start(): Promise<void> {
        if (this.attempt || this.disposed) return;
        const attempt = this.beginAttempt();
        try {
            attempt.player = createPcmPlayer();
            attempt.conversationId = await this.ensureConversation();
            if (!this.isActive(attempt)) return;
            attempt.session = await this.api.voiceSession(attempt.conversationId);
            if (!this.isActive(attempt)) return;
            attempt.live = this.openSession(attempt, attempt.session);
            const capture = await startPcmCapture(chunk => attempt.live?.sendAudio(chunk));
            if (!this.isActive(attempt)) {
                capture.stop();
                return;
            }
            attempt.capture = capture;
            this.goLive(attempt, attempt.session);
        } catch (error) {
            if (this.isActive(attempt)) this.fail(attempt, problemFrom(error));
        }
    }

    /** The user hangs up. The unfinished turn is shown and stored. */
    hangUp() {
        const attempt = this.attempt;
        if (attempt) this.end(attempt, 'hung_up');
    }

    /** The panel closed: release everything at once. The unfinished turn is stored, without callbacks. */
    dispose() {
        const attempt = this.attempt;
        this.disposed = true;
        if (!attempt) return;
        this.attempt = null;
        this.releaseResources(attempt);
        this.saveTurn(attempt, attempt.turn);
    }

    private beginAttempt(): Attempt {
        const attempt: Attempt = {
            conversationId: null,
            session: null,
            live: null,
            capture: null,
            player: null,
            timer: null,
            turn: new TurnRecorder(),
        };
        this.attempt = attempt;
        this.listener.onProblem(null);
        this.listener.onTurn(EMPTY_CALL_TURN);
        this.listener.onState('connecting', null);
        return attempt;
    }

    private openSession(attempt: Attempt, session: VoiceCallSession) {
        return openLiveSession({
            endpoint: session.endpoint,
            token: session.token,
            model: session.model,
            onInputTranscript: (text, final) => this.receiveHeard(attempt, text, final),
            onClose: reason => this.receiveClose(attempt, reason),
            call: {
                onToolCall: call => this.runTool(attempt, call),
                onOutputAudio: pcm => attempt.player?.play(pcm),
                onOutputTranscript: text => this.receiveSaid(attempt, text),
                onInterrupted: () => this.receiveInterruption(attempt),
                onTurnComplete: () => this.receiveTurnComplete(attempt),
            },
        });
    }

    private goLive(attempt: Attempt, session: VoiceCallSession) {
        const limitSeconds = Math.min(session.maxSeconds, CALL_LIMIT_SECONDS);
        const deadline = Date.now() + limitSeconds * 1000;
        this.listener.onState('live', null);
        this.listener.onSecondsLeft(limitSeconds);
        attempt.timer = setInterval(() => this.tick(attempt, deadline), TICK_MILLISECONDS);
    }

    private tick(attempt: Attempt, deadline: number) {
        if (!this.isActive(attempt)) return;
        const secondsLeft = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        this.listener.onSecondsLeft(secondsLeft);
        if (secondsLeft === 0) this.end(attempt, 'time_limit');
    }

    private async runTool(attempt: Attempt, call: LiveToolCall): Promise<unknown> {
        const turn = attempt.turn;
        const request = {
            sessionId: attempt.session?.sessionId ?? '',
            callId: call.id,
            tool: call.name,
            arguments: call.args,
        };
        try {
            const result = await this.api.voiceToolCall(attempt.conversationId ?? '', request);
            this.addTool(attempt, turn, toolRow(call, result), true);
            return result;
        } catch {
            this.addTool(attempt, turn, unavailableToolRow(call), false);
            return toolFailureResult();
        }
    }

    private addTool(attempt: Attempt, turn: TurnRecorder, row: CallToolRow, answeredByBackend: boolean) {
        turn.addTool(row, answeredByBackend);
        if (this.isActive(attempt) && attempt.turn === turn) this.listener.onTurn(turn.view());
    }

    private receiveHeard(attempt: Attempt, text: string, final: boolean) {
        if (!this.isActive(attempt)) return;
        attempt.turn.addHeard(text, final);
        this.listener.onTurn(attempt.turn.view());
    }

    private receiveSaid(attempt: Attempt, text: string) {
        if (!this.isActive(attempt)) return;
        attempt.turn.addSaid(text);
        this.listener.onTurn(attempt.turn.view());
    }

    private receiveInterruption(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        attempt.player?.clear();
        // The model stopped speaking: what it said so far ends its turn.
        if (attempt.turn.hasSpeech) this.finishTurn(attempt);
    }

    private receiveTurnComplete(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        // A turn end that only closes a tool call comes before the spoken answer.
        if (attempt.turn.hasSpeech) this.finishTurn(attempt);
    }

    private receiveClose(attempt: Attempt, reason: LiveCloseReason) {
        if (!this.isActive(attempt)) return;
        if (attempt.capture) this.end(attempt, endReasonFrom(reason));
        else this.fail(attempt, { kind: 'unavailable' });
    }

    private finishTurn(attempt: Attempt) {
        const turn = attempt.turn;
        attempt.turn = new TurnRecorder();
        this.listener.onTurn(EMPTY_CALL_TURN);
        if (turn.isEmpty) return;
        this.listener.onTurnEnded(turn.view());
        this.saveTurn(attempt, turn);
    }

    private saveTurn(attempt: Attempt, turn: TurnRecorder) {
        const conversationId = attempt.conversationId;
        const session = attempt.session;
        if (!conversationId || !session || !turn.isStorable) return;
        this.api.voiceTurn(conversationId, turn.request(session.sessionId)).catch(() => {
            if (!this.disposed) this.listener.onProblem({ kind: 'turn_not_saved' });
        });
    }

    private isActive(attempt: Attempt) {
        return this.attempt === attempt;
    }

    private releaseResources(attempt: Attempt) {
        if (attempt.timer !== null) clearInterval(attempt.timer);
        attempt.capture?.stop();
        attempt.live?.close();
        attempt.player?.close();
    }

    private end(attempt: Attempt, reason: CallEndReason) {
        if (!this.isActive(attempt)) return;
        this.finishTurn(attempt);
        this.attempt = null;
        this.releaseResources(attempt);
        this.listener.onState('ended', reason);
    }

    private fail(attempt: Attempt, problem: CallProblem) {
        if (!this.isActive(attempt)) return;
        this.attempt = null;
        this.releaseResources(attempt);
        this.listener.onState('error', null);
        this.listener.onProblem(problem);
    }
}
