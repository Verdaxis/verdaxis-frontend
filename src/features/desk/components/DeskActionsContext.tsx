import React, { createContext, useContext } from 'react';
import type { DeskApi } from '../api/deskApi';
import { DeskApiError } from '../api/deskApi';
import type { ConfirmProposalResult, DiscardProposalResult, LadderConfirmResult } from '../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../api/webauthn';

/** What an artifact card may ask the Desk to do. */
export interface DeskActions {
  /** Sends a message into the current thread, for example a clarification answer. */
  sendText: (text: string) => Promise<boolean>;
  confirmProposal: (proposalId: string) => Promise<ConfirmProposalResult>;
  discardProposal: (proposalId: string) => Promise<DiscardProposalResult>;
  confirmLadder: (ladderGroupId: string) => Promise<LadderConfirmResult>;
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

interface ExecutionActionOptions {
  api: DeskApi;
  /** A user with a registered passkey signs every order placement with it. */
  hasPasskey: boolean;
}

/** The order actions: each asks for a passkey first when the user has one. */
export function createExecutionActions({ api, hasPasskey }: ExecutionActionOptions) {
  return {
    confirmProposal: async (proposalId: string) => {
      if (!hasPasskey) return api.proposals.confirm(proposalId);
      const challenge = await api.webauthn.stepUpStart('confirm_proposal', proposalId);
      const assertion = await getPasskeyAssertion(challenge.challenge_id, challenge.options);
      return api.proposals.confirm(proposalId, { webauthn_assertion: assertion });
    },
    discardProposal: (proposalId: string) => api.proposals.discard(proposalId),
    confirmLadder: async (ladderGroupId: string) => {
      if (!hasPasskey) return api.ladders.confirmAll(ladderGroupId);
      const challenge = await api.webauthn.stepUpStart('confirm_ladder', ladderGroupId);
      const assertion = await getPasskeyAssertion(challenge.challenge_id, challenge.options);
      return api.ladders.confirmAll(ladderGroupId, assertion);
    },
  };
}

/** The translation key of a failed Desk action, for messages shown to the user. */
export function actionErrorKey(error: unknown): string {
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
