// The mandate and quote-rule actions shared by the Mandates panel and the
// mandate proposal card.
//
// A mandate lets the Desk place orders without asking each time, so every
// change that widens what the Desk may do (a create, a resume or the
// activation of a proposal) is signed with the user's passkey when the user
// has one. A revoke is signed too, as the server requires. A pause only
// narrows what the Desk may do, so it is never signed.
//
// Each signed change binds its passkey challenge to one exact action: the
// challenge of a create names the SHA-256 digest of the mandate terms, and
// the challenge of a resume or a revoke names the action and the mandate.
// A signature for one change therefore cannot authorize another. The
// `client_request_id` of a create is only for idempotency and is not signed.

import type { DeskApi } from '../api/deskApi';
import type { DeskMandate, DeskMandateInput, MandateProposalArtifact } from '../api/deskTypes';
import { signStepUp } from './DeskActionsContext';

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

/**
 * The SHA-256 digest, in lowercase hex, of the canonical terms of a new
 * mandate. The request ID is not a term, so a retry of the same terms gives
 * the same digest. An absent optional limit counts as null.
 */
export async function mandateTermsDigest(mandate: NewMandate): Promise<string> {
  const terms = {
    kind: mandate.kind,
    label: mandate.label,
    rules: (mandate.rules ?? {}) as JsonValue,
    max_order_qty_mt: mandate.max_order_qty_mt,
    max_daily_qty_mt: mandate.max_daily_qty_mt,
    max_price_usd: mandate.max_price_usd ?? null,
    spread_over_index_usd: mandate.spread_over_index_usd ?? null,
    last_look_threshold_mt: mandate.last_look_threshold_mt ?? null,
    expires_at: mandate.expires_at,
  };
  const bytes = new TextEncoder().encode(canonicalJson(terms));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type MandateChange =
  | { action: 'create'; mandate: NewMandate }
  | { action: 'resume' | 'revoke'; mandateId: string };

/** The step-up target that binds a passkey signature to exactly this change. */
export async function mandateStepUpTarget(change: MandateChange): Promise<string> {
  if (change.action === 'create') return `create-mandate:${await mandateTermsDigest(change.mandate)}`;
  return `${change.action}-mandate:${change.mandateId}`;
}

interface MandateActionOptions {
  api: DeskApi;
  hasPasskey: boolean;
}

/** The create request of a proposed mandate that the server does not store yet. */
export function mandateFromProposal(artifact: MandateProposalArtifact, clientRequestId: string): NewMandate {
  return {
    kind: artifact.kind,
    label: artifact.label,
    rules: artifact.rules ?? {},
    max_order_qty_mt: artifact.max_order_qty_mt,
    max_daily_qty_mt: artifact.max_daily_qty_mt,
    max_price_usd: artifact.max_price_usd ?? null,
    spread_over_index_usd: artifact.spread_over_index_usd ?? null,
    last_look_threshold_mt: artifact.last_look_threshold_mt ?? null,
    expires_at: artifact.expires_at,
    client_request_id: clientRequestId,
  };
}

export function createMandateActions({ api, hasPasskey }: MandateActionOptions) {
  /** The passkey assertion for `change`, or none when the user has no passkey. */
  const signIfRequired = async (change: MandateChange) => {
    if (!hasPasskey) return undefined;
    return signStepUp(api, MANDATE_STEP_UP_PURPOSE, await mandateStepUpTarget(change));
  };

  const createMandate = async (mandate: NewMandate): Promise<DeskMandate> => {
    const assertion = await signIfRequired({ action: 'create', mandate });
    return api.mandates.create({ ...mandate, webauthn_assertion: assertion });
  };

  const pauseMandate = (id: string): Promise<DeskMandate> => api.mandates.setStatus(id, { status: 'paused' });

  const resumeMandate = async (id: string): Promise<DeskMandate> => {
    const assertion = await signIfRequired({ action: 'resume', mandateId: id });
    return api.mandates.setStatus(id, { status: 'active', webauthn_assertion: assertion });
  };

  const revokeMandate = async (id: string): Promise<DeskMandate> => {
    const assertion = await signIfRequired({ action: 'revoke', mandateId: id });
    return api.mandates.revoke(id, assertion);
  };

  /**
   * Activates a proposed mandate. A stored proposal is switched to active; an
   * unstored one is created, active. `clientRequestId` must stay the same when
   * the user tries the same activation again, so the server can drop a repeat.
   */
  const activateMandateProposal = (artifact: MandateProposalArtifact, clientRequestId: string) => (
    artifact.mandate_id
      ? resumeMandate(artifact.mandate_id)
      : createMandate(mandateFromProposal(artifact, clientRequestId))
  );

  /**
   * Discards a proposed mandate. A stored proposal is revoked; an unstored one
   * exists only in the feed, so nothing is sent and the result is null.
   */
  const discardMandateProposal = async (artifact: MandateProposalArtifact): Promise<DeskMandate | null> => (
    artifact.mandate_id ? revokeMandate(artifact.mandate_id) : null
  );

  return {
    createMandate,
    pauseMandate,
    resumeMandate,
    revokeMandate,
    activateMandateProposal,
    discardMandateProposal,
  };
}

export type MandateActions = ReturnType<typeof createMandateActions>;
