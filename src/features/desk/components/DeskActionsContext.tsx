import React, { createContext, useContext } from 'react';
import type { DeskApi } from '../api/deskApi';
import { DeskApiError } from '../api/deskApi';
import type {
  ConfirmProposalResult,
  DeskProposal,
  DiscardProposalResult,
  LadderConfirmResult,
  WebAuthnAssertion,
  WebAuthnPurpose,
} from '../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../api/webauthn';
import { deskLadderStatus, type LadderStatusStore } from '../ladderStatus';
import type { MandateActions } from './mandateActions';

/** What an artifact card may ask the Desk to do. */
export interface DeskActions extends Pick<MandateActions, 'activateMandateProposal' | 'discardMandateProposal'> {
  /** Sends a message into the current thread, for example a clarification answer. */
  sendText: (text: string) => Promise<boolean>;
  confirmProposal: (proposalId: string) => Promise<ConfirmProposalResult>;
  discardProposal: (proposalId: string) => Promise<DiscardProposalResult>;
  confirmLadder: (ladderGroupId: string) => Promise<LadderConfirmResult>;
  /**
   * Reads the stored proposals of a ladder, for their current status. Its
   * request starts synchronously, so a caller that gives the response to
   * `ladderStatus.applyProposals` calls `ladderStatus.beginRead()` immediately
   * before it.
   */
  refreshLadder: (ladderGroupId: string) => Promise<DeskProposal[]>;
  /** The last known status of each ladder; it outlives the cards that show it. */
  ladderStatus: LadderStatusStore;
  /** True while a message is being sent. */
  sending: boolean;
}

const DeskActionsContext = createContext<DeskActions | null>(null);

export const DeskActionsProvider: React.FC<{ value: DeskActions; children: React.ReactNode }> = ({
  value,
  children,
}) => <DeskActionsContext.Provider value={value}>{children}</DeskActionsContext.Provider>;

export function useDeskActions(): DeskActions {
  const actions = useContext(DeskActionsContext);
  if (!actions) {
    throw new Error('useDeskActions must be used inside DeskActionsProvider');
  }
  return actions;
}

/** The largest page of proposals that the server returns. */
const PROPOSAL_PAGE_LIMIT = 200;

/**
 * A confirmation that failed before its request was sent, for example
 * because the user closed the passkey prompt. Nothing can have been placed,
 * so its outcome is known. `cause` holds the original error.
 */
export class ConfirmNotSentError extends Error {
  constructor(cause: unknown) {
    super('The confirmation was not sent.', { cause });
    this.name = 'ConfirmNotSentError';
  }
}

interface ExecutionActionOptions {
  api: DeskApi;
  /** A user with a registered passkey signs every order placement with it. */
  hasPasskey: boolean;
  /** Defaults to the store that the Desk tabs share. */
  ladderStatus?: LadderStatusStore;
}

/**
 * Signs a server step-up challenge with the user's passkey. Any failure here
 * comes before the signed request is sent, so it becomes `ConfirmNotSentError`.
 */
export async function signStepUp(api: DeskApi, purpose: WebAuthnPurpose, targetId: string): Promise<WebAuthnAssertion> {
  try {
    const challenge = await api.webauthn.stepUpStart(purpose, targetId);
    return await getPasskeyAssertion(challenge.challenge_id, challenge.options);
  } catch (error) {
    throw new ConfirmNotSentError(error);
  }
}

/** The order actions: each asks for a passkey first when the user has one. */
export function createExecutionActions({ api, hasPasskey, ladderStatus = deskLadderStatus }: ExecutionActionOptions) {
  const signConfirmation = (action: 'confirm_proposal' | 'confirm_ladder', targetId: string) => (
    signStepUp(api, action, targetId)
  );

  return {
    confirmProposal: async (proposalId: string) => {
      if (!hasPasskey) return api.proposals.confirm(proposalId);
      const assertion = await signConfirmation('confirm_proposal', proposalId);
      return api.proposals.confirm(proposalId, { webauthn_assertion: assertion });
    },
    discardProposal: (proposalId: string) => api.proposals.discard(proposalId),
    confirmLadder: async (ladderGroupId: string) => {
      if (!hasPasskey) return api.ladders.confirmAll(ladderGroupId);
      const assertion = await signConfirmation('confirm_ladder', ladderGroupId);
      return api.ladders.confirmAll(ladderGroupId, assertion);
    },
    refreshLadder: async (ladderGroupId: string) => {
      // The ladder filter returns this ladder's rows even when it is older than
      // the newest page. A server without the filter answers with the newest
      // page, so keep only this ladder's rows; a caller treats a missing row as unknown.
      const proposals = await api.proposals.list({ ladder_group_id: ladderGroupId, limit: PROPOSAL_PAGE_LIMIT });
      return proposals.filter((proposal) => proposal.ladder_group_id === ladderGroupId);
    },
    ladderStatus,
  };
}

/** The translation key of a failed Desk action, for messages shown to the user. */
export function actionErrorKey(error: unknown): string {
  if (error instanceof ConfirmNotSentError) {
    return actionErrorKey(error.cause);
  }
  if (error instanceof PasskeyError) {
    return `errors.passkey.${error.reason}`;
  }
  if (error instanceof DeskApiError) {
    if (error.status === 423) return 'errors.paused';
    if (error.status === 409) return 'errors.conflict';
    if (error.status === 403) return 'errors.forbidden';
    if (error.status === 429) return 'errors.rateLimited';
  }
  return 'errors.generic';
}
