import type { TFunction } from 'i18next';
import { ApiError, ApiOutcomeUnknownError } from '../../services/api';

/**
 * Operator-safe message for a failed admin call. A mapped error code wins,
 * then a write without a confirmed result says so. English may show the reason
 * the server gave for a refused write, never for a failed read. Everything else
 * is the translated fallback. The raw error stays in the console only.
 */
export const safeAdminError = (error: unknown, t: TFunction, language: string, fallbackKey: string, isRead = false): string => {
  console.error(`[admin] ${fallbackKey}`, error);
  const cause = error instanceof ApiOutcomeUnknownError ? error.cause : error;
  const mapped = cause instanceof ApiError && cause.code ? t(`errors.code.${cause.code}`, { defaultValue: '' }) : '';
  if (mapped) return mapped;
  if (error instanceof ApiOutcomeUnknownError) return t('offboard.errorCode.COMMIT_OUTCOME_UNKNOWN');
  if (error instanceof ApiError && !isRead && !language.startsWith('zh')) return error.message;
  return t(fallbackKey);
};

/**
 * Every refusal code the offboarding and reassignment routes can send, plus the
 * one this client raises itself while an assisted workspace is active. Each has
 * a message under `offboard.errorCode.<CODE>` in every language.
 */
export const OFFBOARDING_ERROR_CODES = [
  // Sign-in and authority.
  'INVALID_CREDENTIALS',
  'AUTH_CREDENTIALS_INVALID',
  'AUTH_SESSION_REVOKED',
  'AUTH_PASSWORD_CHANGED',
  'ACCOUNT_PENDING',
  'ACCOUNT_REJECTED',
  'PASSWORD_CHANGE_REQUIRED',
  'EXECUTION_NOT_AVAILABLE',
  'ADMIN_REQUIRED',
  'FORBIDDEN',
  'MARKET_SUPPORT_MUTATION_NOT_ALLOWED',
  'MARKET_SUPPORT_MUTATION_BLOCKED',
  // The request and its target.
  'VALIDATION_FAILED',
  'BODY_TOO_LARGE',
  'USER_NOT_FOUND',
  'TRADE_NOT_FOUND',
  'ACCOUNT_NOT_MANAGEABLE',
  'ACCOUNT_STATE_INVALID',
  // Offboarding.
  'OFFBOARD_ALREADY_COMPLETED',
  'OFFBOARD_MEMBERSHIP_CHANGED',
  'OFFBOARD_PREVIEW_LIMIT',
  'MARKET_INVALIDATION_LIMIT',
  'MARKET_INVALIDATION_TRADE_FROZEN',
  // Reassignment.
  'REASSIGNMENT_STALE',
  'TRADE_NOT_REASSIGNABLE',
  'TRADE_FROZEN',
  'REASSIGNMENT_MANUAL_RESOLUTION_REQUIRED',
  'REASSIGNMENT_CURRENT_STILL_MEMBER',
  'REASSIGNMENT_REPLACEMENT_INELIGIBLE',
  // Contention and outcome.
  'RATE_LIMITED',
  'MARKET_BUSY',
  'MARKET_TIMEOUT',
  'TRANSACTION_TIMEOUT',
  'TRANSACTION_RETRY_EXHAUSTED',
  'COMMIT_OUTCOME_UNKNOWN',
  'DATABASE_ERROR',
] as const;

export type OffboardingErrorCode = typeof OFFBOARDING_ERROR_CODES[number];

/**
 * Message for a failed offboarding or handover call. It never shows server
 * text: a mapped error code wins, then a clear message for refusals that mean
 * "not allowed" or "not routed" (for example while the backend switch is off),
 * then the caller's localized fallback. The raw error stays in the console.
 */
export const offboardingError = (error: unknown, t: TFunction, fallbackKey: string): string => {
  console.error(`[admin] ${fallbackKey}`, error);
  // The shared administrator quota answers before any handler runs, with its wait.
  if (error instanceof ApiError && error.code === 'RATE_LIMITED' && error.retryAfterSeconds !== null) {
    return t('offboard.error.rateLimitedFor', { seconds: error.retryAfterSeconds });
  }
  if (error instanceof ApiError && error.code) {
    const mapped = t(`offboard.errorCode.${error.code}`, { defaultValue: '' });
    if (mapped) return mapped;
  }
  if (error instanceof ApiError && error.status === 403) return t('offboard.error.forbidden');
  if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return t('offboard.error.unavailable');
  return t(fallbackKey);
};
