import { ApiError } from '../services/api';

/**
 * The server's own reason for refusing a write, or an empty string. A 422
 * carries joined validator messages, and an answer without JSON (`details` is
 * null) is raw proxy text. JSON without a known message arrives as it was sent.
 */
export const refusalReason = (error: unknown): string => {
    if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500 || error.status === 422) return '';
    return error.details === null || /^\s*[{[]/.test(error.message) ? '' : error.message;
};
