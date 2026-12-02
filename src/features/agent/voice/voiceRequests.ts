// Retries of the voice call requests. The backend runs at most two voice requests (tool calls and
// turn posts together) of one user at a time, and refuses a third with 429
// AGENT_VOICE_TOO_MANY_REQUESTS and Retry-After. Only the call code imports this file.
import { ApiError } from '../../../services/api';
import { AgentError } from '../api/agentTypes';

const TOO_MANY_VOICE_REQUESTS_CODE = 'AGENT_VOICE_TOO_MANY_REQUESTS';
/** The backend's Retry-After for too many voice requests, used when the response has none. */
const DEFAULT_RETRY_AFTER_SECONDS = 1;

export function isTooManyVoiceRequests(error: unknown): boolean {
    return error instanceof AgentError && error.code === TOO_MANY_VOICE_REQUESTS_CODE;
}

/**
 * The backend answered with a refusal, so it stored nothing. Without an answer (a network error,
 * or a 5xx whose outcome is unknown) the request may have been stored.
 */
export function isBackendRefusal(error: unknown): boolean {
    return error instanceof AgentError || error instanceof ApiError;
}

function retryDelayMilliseconds(error: unknown): number {
    if (!isTooManyVoiceRequests(error)) return 0;
    const seconds = (error as AgentError).retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
    return seconds * 1000;
}

function wait(milliseconds: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Sends a request, and sends it one time more when `canRetry` accepts the error of the first try.
 * A refusal for too many voice requests is sent again after its Retry-After wait.
 */
export async function sendWithOneRetry<T>(send: () => Promise<T>, canRetry: (error: unknown) => boolean) {
    try {
        return await send();
    } catch (error) {
        if (!canRetry(error)) throw error;
        await wait(retryDelayMilliseconds(error));
        return send();
    }
}
