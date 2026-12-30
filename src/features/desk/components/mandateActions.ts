// The mandate and quote-rule actions shared by the Mandates panel and the
// mandate proposal card.
//
// A mandate lets the Desk place orders without asking each time, so every
// change that widens what the Desk may do (a create, a resume or the
// activation of a proposal) is signed with the user's passkey when the user
// has one. A revoke is signed too, as the server requires. An indefinite pause narrows what the
// Desk may do. A scheduled restart in chat signs the exact saved draft.
//
// Each challenge binds one exact action. A create names the SHA-256 digest
// of the terms. A revoke names the mandate. A resume names the mandate
// and its reviewed revision.
// A signature for one change therefore cannot authorize another. The
// `client_request_id` of a create is only for idempotency and is not signed.

import { strategyError } from '../api/accumulation';
import { getAuthGeneration } from '../../../services/authToken';
import { DeskApiError, type DeskApi } from '../api/deskApi';
import type { DeskMandate, DeskMandateInput, MandateProposalArtifact, MandateTerms } from '../api/deskTypes';
import type { DeskAccount } from '../hooks/pendingTurn';
import { assertConfirmationSession, ConfirmNotSentError, signStepUp } from './DeskActionsContext';

/**
 * The step-up purpose of every mandate change. The challenge schema
 * (`desk_webauthn_challenges.purpose`) has one mandate purpose; the target of
 * each challenge names the exact change.
 */
export const MANDATE_STEP_UP_PURPOSE = 'activate_mandate';

/** A new mandate as the user entered it; the actions add the passkey assertion. */
export type NewMandate = Omit<DeskMandateInput, 'webauthn_assertion'>;

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

/**
 * Deterministic JSON: object keys sorted at every level, no spaces, array
 * order kept, and a key whose value is `undefined` left out. The same value
 * always gives the same text, so its digest is stable.
 */
export function canonicalJson(value: JsonValue | undefined): string {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** List every signed term explicitly. A proposal's IDs and status stay out of the request. */
function creationTerms(mandate: MandateTerms) {
  return {
    kind: mandate.kind,
    label: mandate.label,
    rules: mandate.rules ?? {},
    max_order_qty_mt: mandate.max_order_qty_mt,
    max_daily_qty_mt: mandate.max_daily_qty_mt,
    max_price_usd: mandate.max_price_usd ?? null,
    spread_over_index_usd: mandate.spread_over_index_usd ?? null,
    last_look_threshold_mt: mandate.last_look_threshold_mt ?? null,
    expires_at: mandate.expires_at,
  } satisfies Required<MandateTerms>;
}

/**
 * The SHA-256 digest, in lowercase hex, of the canonical terms of a new
 * mandate. The request ID is not a term, so a retry of the same terms gives
 * the same digest. An absent optional limit counts as null.
 */
export async function mandateTermsDigest(mandate: NewMandate): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(creationTerms(mandate)));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type MandateChange =
  | { action: 'create'; mandate: NewMandate }
  | { action: 'resume'; mandateId: string; updatedAt: string }
  | { action: 'revoke'; mandateId: string };

/** The step-up target that binds a passkey signature to exactly this change. */
export async function mandateStepUpTarget(change: MandateChange): Promise<string> {
  if (change.action === 'create') return `create-mandate:${await mandateTermsDigest(change.mandate)}`;
  if (change.action === 'resume') return `resume-mandate:${change.mandateId}:${change.updatedAt}`;
  return `revoke-mandate:${change.mandateId}`;
}

interface MandateActionOptions {
  api: DeskApi;
  account?: DeskAccount;
  hasPasskey: boolean;
  accumulationStrategies?: boolean;
}

/** The create request of a proposed mandate that the server does not store yet. */
export function mandateFromProposal(artifact: MandateProposalArtifact, clientRequestId: string): NewMandate {
  return { ...creationTerms(artifact), client_request_id: clientRequestId };
}

// Check the calendar using the standard millisecond format understood by
// older browsers. Keep all six digits for the signature and request.
function isReviewedRevision(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value)) return false;
  const milliseconds = value.slice(0, 23) + 'Z';
  return new Date(milliseconds).toJSON() === milliseconds;
}

export function createMandateActions({ api, account, hasPasskey, accumulationStrategies }: MandateActionOptions) {
  const generation = getAuthGeneration();

  const assertStrategy = (terms: MandateTerms) => {
    if (terms.rules?.accumulation !== undefined && (!accumulationStrategies || strategyError(terms))) {
      throw new ConfirmNotSentError(new DeskApiError('Unsupported buying schedule', 409, 'MANDATE_CHANGED'));
    }
  };

  const assertReview = (current?: () => boolean) => {
    assertConfirmationSession(generation, account);
    if (current && !current()) {
      throw new ConfirmNotSentError(new DeskApiError('Mandate changed', 409, 'MANDATE_CHANGED'));
    }
  };

  /** The passkey assertion for `change`, or none when the user has no passkey. */
  const signIfRequired = async (change: MandateChange) => {
    if (!hasPasskey) return undefined;
    return signStepUp(api, MANDATE_STEP_UP_PURPOSE, await mandateStepUpTarget(change), generation, account);
  };

  const createMandate = async (mandate: NewMandate, current?: () => boolean): Promise<DeskMandate> => {
    assertStrategy(mandate);
    const assertion = await signIfRequired({ action: 'create', mandate });
    assertReview(current);
    return api.mandates.create({ ...mandate, webauthn_assertion: assertion });
  };

  const pauseMandate = (id: string): Promise<DeskMandate> => api.mandates.setStatus(id, { status: 'paused' });

  const keepPaused = async (id: string, revision?: string): Promise<DeskMandate> => {
    assertReview();
    if (!isReviewedRevision(revision)) throw new DeskApiError('Missing mandate revision', 409, 'MANDATE_CHANGED');
    const row = await api.mandates.setStatus(id, { status: 'paused', expected_updated_at: revision });
    assertReview();
    if (row.id !== id || row.status !== 'paused' || row.resume_at != null) {
      throw new DeskApiError('Pause changed', 409, 'MANDATE_CHANGED');
    }
    return row;
  };

  const resumeMandate = async (
    id: string, updatedAt: string | undefined, current?: () => boolean,
  ): Promise<DeskMandate> => {
    if (!isReviewedRevision(updatedAt)) {
      throw new DeskApiError('Missing mandate revision', 409, 'MANDATE_CHANGED');
    }
    const assertion = await signIfRequired({ action: 'resume', mandateId: id, updatedAt });
    assertReview(current);
    return api.mandates.setStatus(id, { status: 'active', expected_updated_at: updatedAt, webauthn_assertion: assertion });
  };

  const revokeMandate = async (id: string, current?: () => boolean): Promise<DeskMandate> => {
    const assertion = await signIfRequired({ action: 'revoke', mandateId: id });
    assertReview(current);
    return api.mandates.revoke(id, assertion);
  };

  /**
   * Activates a proposed mandate. A stored proposal is switched to active; an
   * unstored one is created, active. `clientRequestId` must stay the same when
   * the user tries the same activation again, so the server can drop a repeat.
   */
  const activateMandateProposal = async (
    artifact: MandateProposalArtifact, clientRequestId: string, current?: () => boolean,
  ) => {
    if (!artifact.mandate_id) return createMandate(mandateFromProposal(artifact, clientRequestId), current);
    assertStrategy(artifact);
    return resumeMandate(artifact.mandate_id, artifact.updated_at, current);
  };

  /**
   * Discards a proposed mandate. A stored proposal is revoked; an unstored one
   * exists only in the feed, so nothing is sent and the result is null.
   */
  const discardMandateProposal = async (
    artifact: MandateProposalArtifact, current?: () => boolean,
  ): Promise<DeskMandate | null> => (
    artifact.mandate_id ? revokeMandate(artifact.mandate_id, current) : null
  );

  return {
    createMandate,
    pauseMandate,
    keepPaused,
    resumeMandate,
    revokeMandate,
    activateMandateProposal,
    discardMandateProposal,
  };
}

export type MandateActions = ReturnType<typeof createMandateActions>;
