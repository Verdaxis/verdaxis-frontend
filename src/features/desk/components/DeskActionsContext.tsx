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
import { deskLadderStatus, readLadderProposals, type LadderStatusStore } from '../ladderStatus';
import type { MandateActions } from './mandateActions';

/** What an artifact card may ask the Desk to do. */
export interface DeskActions extends Pick<MandateActions, 'activateMandateProposal' | 'discardMandateProposal'> {
  /** Sends a message into the current thread, for example a clarification answer. */
  sendText: (text: string) => Promise<boolean>;
  /** Prepares a pending bid from a stored recommendation; never confirms it. */
  prepareReviewBid?: (artifactId: string) => Promise<boolean>;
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
    refreshLadder: (ladderGroupId: string) => readLadderProposals(api, ladderGroupId),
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
    if (error.code === 'DESK_PLAN_CHANGED' || error.code === 'DESK_PLAN_NOT_FOUND') return 'procurement.marketChanged';
    if (error.code === 'DESK_REVIEW_UNAVAILABLE') return 'procurement.reviewUnavailable';
    if (error.status === 423) return 'errors.paused';
    if (error.status === 409) return 'errors.conflict';
    if (error.status === 403) return 'errors.forbidden';
    if (error.status === 429) return 'errors.rateLimited';
  }
  return 'errors.generic';
}

/**
 * The same for a confirm of one order. Only a refusal by the order command
 * proves that nothing was placed. After any other unexplained failure, such as
 * a timeout or a dropped connection, the order can be on the book.
 */
export function confirmErrorKey(error: unknown): string {
  if (error instanceof DeskApiError && error.code === 'ORDER_REFUSED') return 'proposal.refused';
  const key = actionErrorKey(error);
  return key === 'errors.generic' && !(error instanceof ConfirmNotSentError) ? 'proposal.outcomeUnknown' : key;
}
