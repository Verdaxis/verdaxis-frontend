// One voice call: a call session from the backend, a Live session, the microphone and the answer audio.
// Each tool call of the model goes to the backend, which runs it on the shared tool layer, and the
// result goes back into the session. After each turn the two transcripts go to the backend.
// The backend gives a tool call to the turn that is open when the call arrives, so ended turns are
// shown and stored in the order they started, and a tool call waits until the earlier turns are stored.
// The backend runs at most two voice requests of a user at a time: tool calls go one after the other in
// the model's order, and turn posts go one after the other, so at most one of each is in flight.
// Each turn post carries the turn's own client turn ID, so a repeat of a post with an unknown outcome
// cannot store the turn twice.
// The input transcription can arrive after the turn end. So a turn that ends with tool results and
// no heard text waits: heard text that arrives before the next turn does work belongs to it. It is
// shown and posted when the next turn does work (a tool call or speech of the model), or when the call
// ends, and then with heard "" if nothing was heard.
// No tool and no route here places, changes or confirms an order: Confirm is a click on the draft card.
import { ApiError } from '../../../services/api';
import { AgentError } from '../api/agentTypes';
import {
    draftIdFromToolResult,
    errorCodeFromToolResult,
    isSessionGoneCode,
    toolFailureResult,
    type VoiceCallSession,
    type VoiceToolResult,
    type VoiceTurnRequest,
} from '../api/voiceCallWire';
import type { VoiceCallApi } from '../api/voiceCallApi';
import { openLiveSession, type LiveCloseReason, type LiveSession, type LiveToolCall } from './liveSession';
import { PcmCaptureError, startPcmCapture, type PcmCapture, type PcmCaptureErrorKind } from './pcmCapture';
import { createPcmPlayer, type PcmPlayer } from './pcmPlayer';
import { openPlayerAudio } from './playerAudio';
import { EMPTY_CALL_TURN, isToolOnlyTurn, type CallToolRow, type CallTurn } from './callTurn';
import { isBackendRefusal, sendRepeatableWithOneRetry, sendWithOneRetry } from './voiceRequests';

export type { CallToolRow, CallTurn } from './callTurn';

/** The design limit of one call: 15 minutes. */
export const CALL_LIMIT_SECONDS = 900;
const TICK_MILLISECONDS = 1_000;

export type CallState = 'idle' | 'connecting' | 'live' | 'ended' | 'error';
/** `session_ended`: the backend no longer accepts the call session (HTTP 410 or 404). */
export type CallEndReason = 'hung_up' | 'time_limit' | 'lost' | 'session_ended';
export type CallProblemKind = PcmCaptureErrorKind | 'unavailable' | 'rate_limited' | 'turn_not_saved';

export interface CallProblem {
    kind: CallProblemKind;
    retryAfterSeconds?: number;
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

/** Heard text: finished pieces that carry their own spaces, and the piece still in progress. */
class HeardText {
    private finished = '';
    private draft = '';

    add(text: string, final: boolean) {
        if (final) {
            this.finished += text;
            this.draft = '';
        } else {
            this.draft = text;
        }
    }

    /** A piece in progress is finished by the next final piece. */
    get hasDraft() {
        return this.draft !== '';
    }

    text() {
        return `${this.finished}${this.draft}`;
    }
}

/**
 * Collects one turn: the heard and the said text, and the tool calls the backend answered.
 * A turn can end while its tool calls still run; it is shown and stored when they are answered.
 */
class TurnRecorder {
    /** The ID of this turn's post, the same on each repeat of it. */
    private readonly clientTurnId = crypto.randomUUID();
    private readonly heardBeforeAnswer: HeardText;
    // Heard while the model spoke: the start of the next turn if the user interrupted the model.
    private heardDuringAnswer = new HeardText();
    private said = '';
    private readonly tools: CallToolRow[] = [];
    private readonly callIds: string[] = [];
    private runningToolCount = 0;
    private spokeAfterLastTool = false;
    private toolsAnsweredListeners: (() => void)[] = [];

    constructor(heard: HeardText = new HeardText()) {
        this.heardBeforeAnswer = heard;
    }

    addHeard(text: string, final: boolean) {
        const continuesQuestion = !this.hasSpeech || this.heardBeforeAnswer.hasDraft;
        const target = continuesQuestion ? this.heardBeforeAnswer : this.heardDuringAnswer;
        target.add(text, final);
    }

    addSaid(text: string) {
        this.said += text;
        if (text.trim() !== '') this.spokeAfterLastTool = true;
    }

    startTool() {
        this.runningToolCount += 1;
        this.spokeAfterLastTool = false;
    }

    addTool(row: CallToolRow, answeredByBackend: boolean) {
        this.tools.push(row);
        if (answeredByBackend) this.callIds.push(row.callId);
        this.finishTool();
    }

    /** A tool call that was not sent: the call ended while it waited for the calls before it. */
    dropTool() {
        this.finishTool();
    }

    /** Takes the speech that interrupted the model, for the next turn. */
    takeInterruptingSpeech(): HeardText {
        const interrupting = this.heardDuringAnswer;
        this.heardDuringAnswer = new HeardText();
        return interrupting;
    }

    /** Resolves when no tool call of this turn runs: at once, or when the last one is answered. */
    toolsAnswered(): Promise<void> {
        if (this.runningToolCount === 0) return Promise.resolve();
        return new Promise(resolve => this.toolsAnsweredListeners.push(resolve));
    }

    get hasSpeech() {
        return this.said.trim() !== '';
    }

    /** The model answered: it spoke, and it spoke after the result of its last tool call. */
    get isAnswered() {
        return this.runningToolCount === 0 && this.spokeAfterLastTool;
    }

    get isEmpty() {
        return this.heard() === '' && !this.hasSpeech && this.tools.length === 0;
    }

    /** An answered turn with tool results and no heard text: its transcription can still arrive. */
    get waitsForHeardText() {
        return isToolOnlyTurn(this.view());
    }

    /** The backend stores a turn with heard text, or a turn whose tool calls it ran (with heard ""). */
    get isStorable() {
        return this.heard() !== '' || isToolOnlyTurn(this.view());
    }

    view(): CallTurn {
        return { heard: this.heard(), said: this.said.trim(), tools: [...this.tools] };
    }

    /** `earlierCallIds`: the calls of earlier turns whose post the backend refused. */
    request(sessionId: string, earlierCallIds: string[]): VoiceTurnRequest {
        const callIds = [...earlierCallIds, ...this.callIds];
        return { sessionId, heard: this.heard(), said: this.said.trim(), callIds, clientTurnId: this.clientTurnId };
    }

    private heard() {
        return `${this.heardBeforeAnswer.text()}${this.heardDuringAnswer.text()}`.trim();
    }

    private finishTool() {
        this.runningToolCount -= 1;
        if (this.runningToolCount === 0) this.notifyToolsAnswered();
    }

    private notifyToolsAnswered() {
        const listeners = this.toolsAnsweredListeners;
        this.toolsAnsweredListeners = [];
        for (const listener of listeners) listener();
    }
}

function problemFrom(error: unknown): CallProblem {
    if (error instanceof PcmCaptureError) return { kind: error.kind };
    if (error instanceof AgentError && error.kind === 'rate_limited') {
        return { kind: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds };
    }
    return { kind: 'unavailable' };
}

/** The backend's code of a refused tool call; `null` when the backend did not answer. */
function backendErrorCode(error: unknown): string | null {
    if (error instanceof AgentError || error instanceof ApiError) return error.code;
    return null;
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

function unavailableToolRow(call: LiveToolCall, errorCode: string | null): CallToolRow {
    return {
        callId: call.id,
        tool: call.name,
        status: 'unavailable',
        provenance: null,
        errorCode,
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
    /** An ended turn with tool results that waits for a late transcription; it is not shown or posted yet. */
    waitingTurn: TurnRecorder | null;
    /**
     * Tool calls of ended turns whose post the backend refused. The backend keeps such a turn open, so
     * the calls belong to the next stored turn. Calls left here when the call ends stay in a turn that
     * the backend keeps open. A turn without heard text is posted itself, so its calls are not here.
     */
    unstoredCallIds: string[];
    /** The backend refused the session with 410 or 404: it stores nothing more of this call. */
    sessionGone: boolean;
    /** Ended turns in start order: each is shown when the turns before it are shown and its tools answered. */
    closing: Promise<void>;
}

export class VoiceCall {
    private attempt: Attempt | null = null;
    private disposed = false;
    /** Tool calls of all calls, one after the other in the order the model made them. Never rejects. */
    private toolRequests: Promise<void> = Promise.resolve();
    /** Turn posts of all calls, one after the other in the order the turns were shown. Never rejects. */
    private turnPosts: Promise<void> = Promise.resolve();

    constructor(
        private readonly api: VoiceCallApi,
        private readonly ensureConversation: () => Promise<string>,
        private readonly listener: VoiceCallListener,
    ) {}

    /**
     * Starts a call. `audio` is the answer audio, opened in the click (`openPlayerAudio`); the call
     * owns it from here. A second start while a call is active does nothing.
     */
    async start(audio: AudioContext | null = null): Promise<void> {
        if (this.attempt || this.disposed) {
            audio?.close().catch(() => undefined);
            return;
        }
        const attempt = this.beginAttempt();
        try {
            attempt.player = createPcmPlayer(audio ?? openPlayerAudio());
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
        this.closeWaitingTurn(attempt);
        this.queueTurnClose(attempt, attempt.turn);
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
            waitingTurn: null,
            unstoredCallIds: [],
            sessionGone: false,
            closing: Promise.resolve(),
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

    /** Queues a tool call of the model after the tool calls before it. */
    private runTool(attempt: Attempt, call: LiveToolCall): Promise<unknown> {
        this.closeWaitingTurn(attempt);
        const turn = attempt.turn;
        turn.startTool();
        // The turns that ended before this call: the backend must store them before it gets the call.
        const earlierTurnsStored = this.earlierTurnsStored(attempt);
        const answer = this.toolRequests
            .then(() => earlierTurnsStored)
            .then(() => this.sendTool(attempt, turn, call));
        this.toolRequests = answer.then(() => undefined);
        return answer;
    }

    /** Sends one tool call to the backend and gives the answer for the model. Never rejects. */
    private async sendTool(attempt: Attempt, turn: TurnRecorder, call: LiveToolCall): Promise<unknown> {
        // The call ended while this tool call waited: the session no longer takes its answer.
        if (!this.isActive(attempt)) {
            turn.dropTool();
            return toolFailureResult(null);
        }
        const conversationId = attempt.conversationId ?? '';
        const request = {
            sessionId: attempt.session?.sessionId ?? '',
            callId: call.id,
            tool: call.name,
            arguments: call.args,
        };
        const send = () => this.api.voiceToolCall(conversationId, request);
        const isStillWanted = () => this.isActive(attempt);
        try {
            const result = await sendWithOneRetry(send, isStillWanted);
            this.addTool(attempt, turn, toolRow(call, result), true);
            return result;
        } catch (error) {
            const errorCode = backendErrorCode(error);
            this.addTool(attempt, turn, unavailableToolRow(call, errorCode), false);
            if (isSessionGoneCode(errorCode)) this.endGoneSession(attempt);
            return toolFailureResult(errorCode);
        }
    }

    private addTool(attempt: Attempt, turn: TurnRecorder, row: CallToolRow, answeredByBackend: boolean) {
        const isCurrentTurn = this.isActive(attempt) && attempt.turn === turn;
        turn.addTool(row, answeredByBackend);
        if (isCurrentTurn) this.listener.onTurn(turn.view());
    }

    private receiveHeard(attempt: Attempt, text: string, final: boolean) {
        if (!this.isActive(attempt)) return;
        // Heard text before the next turn does work is the late transcription of the waiting turn.
        const turn = attempt.waitingTurn ?? attempt.turn;
        turn.addHeard(text, final);
        this.listener.onTurn(turn.view());
    }

    private receiveSaid(attempt: Attempt, text: string) {
        if (!this.isActive(attempt)) return;
        this.closeWaitingTurn(attempt);
        attempt.turn.addSaid(text);
        this.listener.onTurn(attempt.turn.view());
    }

    private receiveInterruption(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        attempt.player?.clear();
        // The user spoke over the model: what it said so far ends its turn, and what the user said
        // while the model spoke starts the next turn.
        if (attempt.turn.hasSpeech) this.finishTurn(attempt, attempt.turn.takeInterruptingSpeech());
    }

    private receiveTurnComplete(attempt: Attempt) {
        if (!this.isActive(attempt)) return;
        // A turn end that only closes a tool call comes before the spoken answer to its result.
        if (!attempt.turn.isAnswered) return;
        if (attempt.turn.waitsForHeardText) this.holdTurn(attempt);
        else this.finishTurn(attempt);
    }

    private receiveClose(attempt: Attempt, reason: LiveCloseReason) {
        if (!this.isActive(attempt)) return;
        if (attempt.capture) this.end(attempt, endReasonFrom(reason));
        else this.fail(attempt, { kind: 'unavailable' });
    }

    private finishTurn(attempt: Attempt, nextHeard?: HeardText) {
        const turn = attempt.turn;
        attempt.turn = new TurnRecorder(nextHeard);
        this.listener.onTurn(attempt.turn.view());
        this.queueTurnClose(attempt, turn);
    }

    /** The ended turn waits for a late transcription. The panel shows it as the turn in progress. */
    private holdTurn(attempt: Attempt) {
        attempt.waitingTurn = attempt.turn;
        attempt.turn = new TurnRecorder();
        this.listener.onTurn(attempt.waitingTurn.view());
    }

    /**
     * The next turn does work, or the call ends: the waiting turn is shown and posted with the heard
     * text it has, before the next turn. So the backend stores its tool calls in its own turn only.
     */
    private closeWaitingTurn(attempt: Attempt) {
        const waitingTurn = attempt.waitingTurn;
        if (waitingTurn === null) return;
        attempt.waitingTurn = null;
        if (this.isActive(attempt)) this.listener.onTurn(attempt.turn.view());
        this.queueTurnClose(attempt, waitingTurn);
    }

    /**
     * Shows and stores an ended turn after the turns that started before it, and once its own tool
     * calls are answered, so that it holds their results.
     */
    private queueTurnClose(attempt: Attempt, turn: TurnRecorder) {
        const earlierTurnsClosed = attempt.closing;
        attempt.closing = earlierTurnsClosed
            .then(() => turn.toolsAnswered())
            .then(() => this.closeTurn(attempt, turn));
    }

    /**
     * Resolves when every turn that ended before now is shown and its post is answered. A tool call
     * of the current turn waits for this, so the backend gives it to the current turn.
     */
    private async earlierTurnsStored(attempt: Attempt) {
        await attempt.closing;
        await this.turnPosts;
    }

    private closeTurn(attempt: Attempt, turn: TurnRecorder) {
        if (turn.isEmpty) return;
        if (!this.disposed) this.listener.onTurnEnded(turn.view());
        this.queueTurnPost(() => this.saveTurn(attempt, turn));
    }

    private queueTurnPost(post: () => Promise<void> | void) {
        this.turnPosts = this.turnPosts.then(post);
    }

    private async saveTurn(attempt: Attempt, turn: TurnRecorder) {
        const conversationId = attempt.conversationId;
        const session = attempt.session;
        if (!conversationId || !session || attempt.sessionGone) return;
        // Nothing heard and no call that the backend ran: the backend has no turn to store.
        if (!turn.isStorable) return;
        // One request for both tries: a repeat carries the same client turn ID.
        const request = turn.request(session.sessionId, attempt.unstoredCallIds.splice(0));
        const send = () => this.api.voiceTurn(conversationId, request);
        // An ended call still stores its turns; only a session that the backend no longer accepts does not.
        const isStillWanted = () => !attempt.sessionGone;
        try {
            await sendRepeatableWithOneRetry(send, isStillWanted);
        } catch (error) {
            this.receiveTurnNotSaved(attempt, request.callIds, error);
        }
    }

    private receiveTurnNotSaved(attempt: Attempt, callIds: string[], error: unknown) {
        if (isSessionGoneCode(backendErrorCode(error))) {
            this.endGoneSession(attempt);
            return;
        }
        // A refused post stored nothing, so the backend keeps the turn open and the next stored turn
        // takes its tool calls. After two tries without an answer the turn may be stored; its calls
        // are not sent again.
        if (isBackendRefusal(error)) attempt.unstoredCallIds.push(...callIds);
        this.reportTurnNotSaved(attempt);
    }

    /**
     * After the last turn of an ended call: tool calls of a refused post that no later stored turn
     * holds stay in a turn that the backend keeps open.
     */
    private queueUnstoredCallsCheck(attempt: Attempt) {
        attempt.closing = attempt.closing.then(() => {
            this.queueTurnPost(() => this.reportUnstoredCalls(attempt));
        });
    }

    private reportUnstoredCalls(attempt: Attempt) {
        if (attempt.unstoredCallIds.length === 0 || attempt.sessionGone) return;
        this.reportTurnNotSaved(attempt);
    }

    /** Shows the problem while no later call has started. */
    private reportTurnNotSaved(attempt: Attempt) {
        const laterCallStarted = this.attempt !== null && this.attempt !== attempt;
        if (this.disposed || laterCallStarted) return;
        this.listener.onProblem({ kind: 'turn_not_saved' });
    }

    /** The backend no longer accepts the session: end the call and store nothing more of it. */
    private endGoneSession(attempt: Attempt) {
        attempt.sessionGone = true;
        this.end(attempt, 'session_ended');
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
        this.closeWaitingTurn(attempt);
        this.finishTurn(attempt);
        this.queueUnstoredCallsCheck(attempt);
        this.attempt = null;
        this.releaseResources(attempt);
        this.listener.onState('ended', reason);
    }

    private fail(attempt: Attempt, problem: CallProblem) {
        if (!this.isActive(attempt)) return;
        this.attempt = null;
        this.releaseResources(attempt);
        this.closeWaitingTurn(attempt);
        this.listener.onState('error', null);
        this.listener.onProblem(problem);
    }
}
