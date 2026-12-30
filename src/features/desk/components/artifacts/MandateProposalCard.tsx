import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { strategyError } from '../../api/accumulation';
import { useTranslation } from 'react-i18next';
import type { DeskMandate, MandateProposalArtifact } from '../../api/deskTypes';
import { DeskApiError, isIdentityChangeAbort } from '../../api/deskApi';
import { actionErrorKey, ConfirmNotSentError, useDeskActions } from '../DeskActionsContext';
import { useMandateReview } from '../useMandateReview';
import { ConfirmDialog } from './ConfirmDialog';
import { MandateLimits } from './MandateLimits';
import {
  ArtifactFrame,
  ErrorText,
  StatusBadge,
  dangerSecondaryButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './cardParts';
import { activationDescriptionKey, keepMandateStatus, newMandateOrderError } from './mandateTerms';

/** A new draft stays local until the user reviews and confirms its exact limits. */
export const MandateProposalCard: React.FC<{ artifact: MandateProposalArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { activationKind, accumulationStrategies, activateMandateProposal, discardMandateProposal, checkMandate } = useDeskActions();
  const [saved, setSaved] = useState<DeskMandate>();
  const [collapsed, setCollapsed] = useState(false);
  const [dialog, setDialog] = useState<'activate' | 'revoke' | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // Use the response immediately, then follow the current stored mandate on
  // history reads, including a pause or revocation from another device.
  const status = saved && (saved.id !== artifact.mandate_id || keepMandateStatus(saved, artifact))
    ? saved.status : artifact.status;
  const isProposed = status === 'proposed';
  const orderError = isProposed && !artifact.mandate_id ? newMandateOrderError(artifact) : null;
  const canActivate = activationKind === artifact.kind && !orderError && !strategyError(artifact)
    && (!artifact.rules?.accumulation || accumulationStrategies === true);
  const isCollapsed = isProposed && collapsed && !artifact.mandate_id;
  const revoking = dialog === 'revoke';
  const canConfirm = isProposed && dialog !== null && (revoking || canActivate);
  const trackReview = useMandateReview(artifact, canConfirm);
  const notice = useRef<HTMLDivElement>(null);
  const reviewing = useRef(false);
  const badge = useRef<HTMLSpanElement>(null);
  const unavailable = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    // Settlement can remove both the dialog and its opener. Reveal the
    // outcome only for that review, never on an unrelated history refresh.
    if (reviewing.current && !canConfirm && document.activeElement === document.body) {
      const outcome = isProposed ? unavailable.current : badge.current;
      outcome?.focus({ preventScroll: true });
      // Keep the mandate name and the badge's focus ring in view together.
      (outcome?.closest('header') ?? outcome)?.scrollIntoView?.({ block: 'nearest' });
    }
    if (reviewing.current && !canConfirm) notice.current?.scrollIntoView?.({ block: 'nearest' });
    reviewing.current = canConfirm;
    if (!canConfirm) setDialog(null);
  }, [canConfirm, isProposed]);

  // Both toggles unmount the control that had focus. Move to its replacement
  // only after a local toggle, never when loading or refreshing the history.
  const toggled = useRef(false);
  const toggleDraft = () => {
    toggled.current = true;
    setCollapsed(!isCollapsed);
  };
  const focusDraft = useCallback((target: HTMLElement | null) => {
    if (!target || !toggled.current) return;
    toggled.current = false;
    target.focus({ preventScroll: true });
    // Start a tall draft at its heading, with the first limits in view.
    target.closest('section')?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const confirm = async () => {
    if (busy || !canConfirm) return;
    setBusy(true);
    setErrorKey(null);
    try {
      // The artifact ID stays the same on remount, so a retry after a lost
      // create response cannot create a second mandate.
      const current = trackReview();
      const mandate = revoking
        ? await discardMandateProposal(artifact, current)
        : await activateMandateProposal(artifact, artifact.mandate_id ?? artifact.artifact_id, current);
      if (!current()) return;
      if (mandate) setSaved(mandate);
      setDialog(null);
    } catch (error) {
      const refused = error instanceof DeskApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
      if (checkMandate && artifact.mandate_id && !revoking && error instanceof DeskApiError
        && (error.code === 'MANDATE_CHANGED' || error.status === 422)) {
        await checkMandate(artifact.artifact_id);
        setErrorKey('errors.conflict');
      } else if (checkMandate && !refused && !(error instanceof ConfirmNotSentError) && !isIdentityChangeAbort(error)) {
        // The write may have committed. Only read its original event. If the
        // status changed this review closes and the card shows the outcome.
        await checkMandate(artifact.artifact_id);
        setErrorKey('mandate.checkOutcome');
      } else {
        setErrorKey(actionErrorKey(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    if (errorKey !== 'mandate.checkOutcome') setErrorKey(null);
    setDialog(null);
  };

  const titleKey = artifact.kind === 'buyer_mandate' ? 'mandate.activateTitleBuyer' : 'mandate.activateTitleSupplier';

  return (
    <ArtifactFrame
      testId="artifact-mandate-proposal"
      title={artifact.label}
      subtitle={isCollapsed ? t('mandate.title') : undefined}
      badge={(
        <span ref={badge} tabIndex={-1} className="inline-flex shrink-0" role="status"
          aria-label={`${artifact.label} ${t(`status.${status}`)}`}>
          <StatusBadge status={status} />
        </span>
      )}
    >
      {isCollapsed ? (
        <button ref={focusDraft} type="button" className={secondaryButtonClass} aria-expanded={false} onClick={toggleDraft}>
          {t('mandate.showDraft')}
        </button>
      ) : (
        <div ref={focusDraft} role="group" aria-label={artifact.label} tabIndex={-1}>
          <MandateLimits mandate={artifact} preview={isProposed && canActivate && !dialog} showNote={status !== 'expired' && status !== 'revoked'} />
        </div>
      )}
      {isProposed && !canConfirm && errorKey === 'mandate.checkOutcome' && (
        <div ref={notice}><ErrorText message={t('mandate.checkOutcome')} /></div>
      )}
      {isProposed && !isCollapsed && (
        <>
          {!canActivate && (
            <p ref={unavailable} tabIndex={-1} className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              {t(orderError ?? 'mandate.activationUnavailable')}
            </p>
          )}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={artifact.mandate_id ? dangerSecondaryButtonClass : secondaryButtonClass}
              aria-expanded={artifact.mandate_id ? undefined : true}
              disabled={busy}
              onClick={() => {
                if (artifact.mandate_id) setDialog('revoke');
                else toggleDraft();
              }}
            >
              {t(artifact.mandate_id ? 'mandates.revoke' : 'mandate.dismiss')}
            </button>
            {canActivate && (
              <button
                type="button"
                className={primaryButtonClass}
                disabled={busy}
                onClick={() => setDialog('activate')}
              >
                {t('mandate.activate')}
              </button>
            )}
          </div>
        </>
      )}
      {canConfirm && (
        <ConfirmDialog
          title={t(revoking ? 'mandates.revokeTitle' : titleKey)}
          description={t(revoking ? 'mandates.revokeDescription' : activationDescriptionKey(artifact))}
          confirmLabel={t(revoking ? 'mandates.revoke' : 'mandate.activate')}
          tone={revoking ? 'danger' : 'default'}
          busy={busy}
          onCancel={cancel}
          onConfirm={() => void confirm()}
        >
          <p className="mb-2 text-sm font-semibold">{artifact.label}</p>
          <MandateLimits mandate={artifact} showNote={!revoking} activationReview={!revoking} />
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};
