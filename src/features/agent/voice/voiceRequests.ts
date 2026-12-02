// Retries of the voice call requests. The backend runs at most two voice requests (tool calls and
// turn posts together) of one user at a time, and refuses a third with 429
// AGENT_VOICE_TOO_MANY_REQUESTS and Retry-After. Only the call code imports this file.
import { ApiError, isAbortError } from '../../../services/api';
import { AgentError } from '../api/agentTypes';

const TOO_MANY_VOICE_REQUESTS_CODE = 'AGENT_VOICE_TOO_MANY_REQUESTS';
/** The backend's Retry-After for too many voice requests, used when the response has none. */
const DEFAULT_TOO_MANY_RETRY_AFTER_SECONDS = 1;
/** The backend's Retry-After for a busy refusal, used when the response has none. */
const DEFAULT_BUSY_RETRY_AFTER_SECONDS = 5;
/** The wait before a repeat of a request with an unknown outcome: a short network fault can pass in it. */
const UNKNOWN_OUTCOME_RETRY_MILLISECONDS = 1_000;

function isTooManyVoiceRequests(error: unknown): boolean {
    return error instanceof AgentError && error.code === TOO_MANY_VOICE_REQUESTS_CODE;
}

function isBusy(error: unknown): boolean {
    return error instanceof AgentError && error.kind === 'busy';
}

/**
 * A 5xx answer that is not a known refusal. The agent client maps a 503 without AGENT_BUSY to the
 * kind `unavailable`; other 5xx answers arrive as an outcome-unknown error, or as an ApiError.
 */
function isUnknownServerAnswer(error: AgentError | ApiError): boolean {
    if (error instanceof AgentError) return error.kind === 'unavailable';
    return error.status >= 500;
}

/**
 * The backend answered with a refusal, so it stored nothing. Without an answer (a network error,
 * a client timeout, or a 5xx whose outcome is unknown) the request may have been stored.
 */
export function isBackendRefusal(error: unknown): boolean {
    const answered = error instanceof AgentError || error instanceof ApiError;
    return answered && !isUnknownServerAnswer(error);
}

/** The request may have been stored. A cancelled request (an abort) is not sent again. */
function hasUnknownOutcome(error: unknown): boolean {
    return !isBackendRefusal(error) && !isAbortError(error);
}

/** A refusal that stored nothing and asks the client to try again later. */
function isRetryableRefusal(error: unknown): error is AgentError {
    return isTooManyVoiceRequests(error) || isBusy(error);
}

function retryDelayMilliseconds(error: AgentError): number {
    const defaultSeconds = isBusy(error) ? DEFAULT_BUSY_RETRY_AFTER_SECONDS : DEFAULT_TOO_MANY_RETRY_AFTER_SECONDS;
    const seconds = error.retryAfterSeconds ?? defaultSeconds;
    return seconds * 1000;
}

function wait(milliseconds: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** The wait before the one repeat of a request after this failure; `null` when it is not sent again. */
type RetryDelay = (error: unknown) => number | null;

/** A request that the backend may run twice: only a refusal that stored nothing is sent again. */
function refusalRetryDelay(error: unknown): number | null {
    return isRetryableRefusal(error) ? retryDelayMilliseconds(error) : null;
}

/** A request that the backend stores once for each ID: a request with an unknown outcome is sent again too. */
function repeatableRetryDelay(error: unknown): number | null {
    if (hasUnknownOutcome(error)) return UNKNOWN_OUTCOME_RETRY_MILLISECONDS;
    return refusalRetryDelay(error);
}

/**
 * Sends a request, and sends it one time more when `retryDelay` gives a wait for the failure.
 * `isStillWanted` is asked before and after the wait: the request is not sent again when the
 * caller no longer takes its answer. The repeat waits for the first try, so it adds no request
 * in flight.
 */
async function sendWithRetryDelay<T>(send: () => Promise<T>, isStillWanted: () => boolean, retryDelay: RetryDelay) {
    try {
        return await send();
    } catch (error) {
        const delay = retryDelay(error);
        if (delay === null || !isStillWanted()) throw error;
        await wait(delay);
        if (!isStillWanted()) throw error;
        return send();
    }
}

/** Sends a tool call, and sends it one time more after a retryable refusal and its Retry-After wait. */
export function sendWithOneRetry<T>(send: () => Promise<T>, isStillWanted: () => boolean) {
    return sendWithRetryDelay(send, isStillWanted, refusalRetryDelay);
}

/**
 * Sends a turn post that carries its client turn ID, and sends it one time more with the same ID
 * after a retryable refusal, or after a failure with an unknown outcome: the backend answers a
 * repeat of a stored turn with that turn and stores nothing.
 */
export function sendRepeatableWithOneRetry<T>(send: () => Promise<T>, isStillWanted: () => boolean) {
    return sendWithRetryDelay(send, isStillWanted, repeatableRetryDelay);
}
