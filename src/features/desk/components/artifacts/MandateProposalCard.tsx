import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeskMandate, MandateProposalArtifact, MandateStatus } from '../../api/deskTypes';
import { actionErrorKey, useDeskActions } from '../DeskActionsContext';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  StatusBadge,
  TermList,
  dangerSecondaryButtonClass,
  primaryButtonClass,
} from './cardParts';
import { useMandateTerms } from './mandateTerms';

type CardStatus = 'proposed' | MandateStatus;

/**
 * Limits for autonomous execution that the Desk proposed. Nothing is active
 * until the user activates it in the dialog, signed with a passkey when the
 * user has one.
 */
export const MandateProposalCard: React.FC<{ artifact: MandateProposalArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { activateMandateProposal, discardMandateProposal } = useDeskActions();
  const terms = useMandateTerms(artifact);
  const [status, setStatus] = useState<CardStatus>(artifact.status);
  // True when the user discarded a proposal that the server never stored.
  const [dismissed, setDismissed] = useState(false);
  const [dialog, setDialog] = useState<'activate' | 'discard' | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // One ID for every attempt of this activation, also from a card mounted
  // again after a tab switch, so the server can drop a repeated create whose
  // response was lost. The artifact ID names this one proposal.
  const clientRequestId = artifact.mandate_id ?? artifact.artifact_id;

  const isProposed = status === 'proposed' && !dismissed;

  const run = async (action: () => Promise<DeskMandate | null>) => {
    setBusy(true);
    setErrorKey(null);
    try {
      const mandate = await action();
      if (mandate) setStatus(mandate.status);
      else setDismissed(true);
      setDialog(null);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  const activate = () => run(() => activateMandateProposal(artifact, clientRequestId));
  const discard = () => run(() => discardMandateProposal(artifact));
  const open = (next: 'activate' | 'discard') => {
    setErrorKey(null);
    setDialog(next);
  };
  const titleKey = artifact.kind === 'buyer_mandate' ? 'mandate.activateTitleBuyer' : 'mandate.activateTitleSupplier';
  const title = t(titleKey);

  return (
    <ArtifactFrame
      testId="artifact-mandate-proposal"
      title={artifact.label}
      subtitle={t('mandate.title')}
      badge={<StatusBadge status={dismissed ? 'rejected' : status} />}
    >
      <TermList terms={terms} />
      {isProposed && (
        <>
          <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{t('mandate.activationNote')}</p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className={dangerSecondaryButtonClass} disabled={busy} onClick={() => open('discard')}>
              {t('actions.discard')}
            </button>
            <button type="button" className={primaryButtonClass} disabled={busy} onClick={() => open('activate')}>
              {t('mandate.activate')}
            </button>
          </div>
        </>
      )}
      {!dialog && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {dialog === 'discard' && (
        <ConfirmDialog
          title={t('mandate.discardTitle')}
          description={t('mandate.discardDescription')}
          confirmLabel={t('actions.discard')}
          tone="danger"
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void discard()}
        >
          <p className="text-sm font-semibold">{artifact.label}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
      {dialog === 'activate' && (
        <ConfirmDialog
          title={title}
          description={t('mandate.activateDescription')}
          confirmLabel={t('mandate.activate')}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void activate()}
        >
          <TermList terms={terms} />
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};
