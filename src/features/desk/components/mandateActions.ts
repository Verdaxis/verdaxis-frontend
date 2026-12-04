// The mandate and quote-rule actions shared by the Mandates panel and the
// mandate proposal card.
//
// A mandate lets the Desk place orders without asking each time, so every
// change that widens what the Desk may do (a create, a resume or the
// activation of a proposal) is signed with the user's passkey when the user
// has one. A revoke is signed too, as the server requires. A pause only
// narrows what the Desk may do, so it is never signed.

import type { DeskApi } from '../api/deskApi';
import type { DeskMandate, DeskMandateInput, MandateProposalArtifact } from '../api/deskTypes';
import { signStepUp } from './DeskActionsContext';

/**
 * The step-up purpose of every mandate change. The challenge schema has one
 * mandate purpose; the server binds each challenge to the mandate it changes.
 */
export const MANDATE_STEP_UP_PURPOSE = 'activate_mandate';

/** A new mandate as the user entered it; the actions add the passkey assertion. */
export type NewMandate = Omit<DeskMandateInput, 'webauthn_assertion'>;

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
  /** The passkey assertion for a change of `targetId`, or none when the user has no passkey. */
  const signIfRequired = (targetId: string) => (
    hasPasskey ? signStepUp(api, MANDATE_STEP_UP_PURPOSE, targetId) : Promise.resolve(undefined)
  );

  const createMandate = async (mandate: NewMandate): Promise<DeskMandate> => {
    const assertion = await signIfRequired(mandate.client_request_id);
    return api.mandates.create({ ...mandate, webauthn_assertion: assertion });
  };

  const pauseMandate = (id: string): Promise<DeskMandate> => api.mandates.setStatus(id, { status: 'paused' });

  const resumeMandate = async (id: string): Promise<DeskMandate> => {
    const assertion = await signIfRequired(id);
    return api.mandates.setStatus(id, { status: 'active', webauthn_assertion: assertion });
  };

  const revokeMandate = async (id: string): Promise<DeskMandate> => {
    const assertion = await signIfRequired(id);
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
