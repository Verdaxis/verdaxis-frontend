// Retries of the voice call requests. The backend runs at most two voice requests (tool calls and
// turn posts together) of one user at a time, and refuses a third with 429
// AGENT_VOICE_TOO_MANY_REQUESTS and Retry-After. Only the call code imports this file.
import { ApiError } from '../../../services/api';
import { AgentError } from '../api/agentTypes';

const TOO_MANY_VOICE_REQUESTS_CODE = 'AGENT_VOICE_TOO_MANY_REQUESTS';
/** The backend's Retry-After for too many voice requests, used when the response has none. */
const DEFAULT_TOO_MANY_RETRY_AFTER_SECONDS = 1;
/** The backend's Retry-After for a busy refusal, used when the response has none. */
const DEFAULT_BUSY_RETRY_AFTER_SECONDS = 5;

function isTooManyVoiceRequests(error: unknown): boolean {
    return error instanceof AgentError && error.code === TOO_MANY_VOICE_REQUESTS_CODE;
}

function isBusy(error: unknown): boolean {
    return error instanceof AgentError && error.kind === 'busy';
}

/**
 * The backend answered with a refusal, so it stored nothing. Without an answer (a network error,
 * or a 5xx whose outcome is unknown) the request may have been stored.
 */
export function isBackendRefusal(error: unknown): boolean {
    return error instanceof AgentError || error instanceof ApiError;
}

/**
 * A refusal that stored nothing and asks the client to try again later. Only these are sent again:
 * the backend does not store a turn post idempotently, so a request with an unknown outcome is not.
 */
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

/**
 * Sends a request, and sends it one time more after a retryable refusal and its Retry-After wait.
 * `isStillWanted` is asked before and after the wait: the request is not sent again when the
 * caller no longer takes its answer.
 */
export async function sendWithOneRetry<T>(send: () => Promise<T>, isStillWanted: () => boolean) {
    try {
        return await send();
    } catch (error) {
        if (!isRetryableRefusal(error) || !isStillWanted()) throw error;
        await wait(retryDelayMilliseconds(error));
        if (!isStillWanted()) throw error;
        return send();
    }
}
