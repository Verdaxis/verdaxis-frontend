import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DiscardProposalResult, OrderProposalArtifact, ProposalStatus } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { actionErrorKey, useDeskActions } from '../DeskActionsContext';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  SideBadge,
  StatusBadge,
  TermList,
  primaryButtonClass,
  secondaryButtonClass,
} from './cardParts';

interface ProposalState {
  status: ProposalStatus;
  orderId: string | null;
}

/** A single draft order. Nothing is placed until the user confirms it in the dialog. */
export const OrderProposalCard: React.FC<{ artifact: OrderProposalArtifact }> = ({ artifact }) => {
  const { t, i18n } = useTranslation('desk');
  const { confirmProposal, discardProposal } = useDeskActions();
  const [state, setState] = useState<ProposalState>({
    status: artifact.status,
    orderId: artifact.order_id ?? null,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const product = formatMarketProduct(artifact.market_product);
  const isPending = state.status === 'pending';
  const limitPrice = artifact.limit_price_usd
    ? t('proposal.perMt', { price: formatUsdDecimal(artifact.limit_price_usd) })
    : t('proposal.marketPrice');

  const terms = [
    { label: t('terms.product'), value: product },
    { label: t('terms.deliveryPoint'), value: artifact.delivery_point },
    { label: t('terms.window'), value: artifact.availability_window },
    { label: t('terms.quantity'), value: t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) }) },
    { label: t('terms.limitPrice'), value: limitPrice },
    { label: t('terms.totalValue'), value: formatUsdDecimal(artifact.total_value_usd) },
    { label: t('terms.expires'), value: formatDateTime(artifact.expires_at, i18n.language) },
  ];

  // A discard answers with the proposal only; a confirm adds its order and receipt.
  const runAction = async (action: () => Promise<DiscardProposalResult>) => {
    setBusy(true);
    setErrorKey(null);
    try {
      const result = await action();
      setState({ status: result.proposal.status, orderId: result.proposal.order_id ?? null });
      setDialogOpen(false);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  const title = artifact.side === 'BID' ? t('proposal.titleBid') : t('proposal.titleAsk');

  return (
    <ArtifactFrame
      testId="artifact-order-proposal"
      title={title}
      subtitle={t('proposal.subtitle', { product, point: artifact.delivery_point })}
      badge={(
        <div className="flex items-center gap-1">
          <SideBadge side={artifact.side} />
          <StatusBadge status={state.status} />
        </div>
      )}
    >
      <TermList terms={terms} />
      {artifact.compliance_profile_label && (
        <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-900
          dark:bg-emerald-950/60 dark:text-emerald-100">
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          {t('proposal.complianceProfile', { label: artifact.compliance_profile_label })}
        </p>
      )}
      {artifact.source_text && (
        <details className="mt-2 text-xs text-slate-600 dark:text-slate-300">
          <summary className="cursor-pointer">{t('proposal.sourceText')}</summary>
          <p className="mt-1 whitespace-pre-wrap">{artifact.source_text}</p>
        </details>
      )}
      {state.orderId && (
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
          {t('proposal.orderId', { id: state.orderId })}
        </p>
      )}
      {isPending && !artifact.executable_market && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{t('proposal.notExecutable')}</p>
      )}
      {isPending && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={busy}
            onClick={() => void runAction(() => discardProposal(artifact.proposal_id))}
          >
            {t('actions.discard')}
          </button>
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy || !artifact.executable_market}
            onClick={() => {
              setErrorKey(null);
              setDialogOpen(true);
            }}
          >
            {t('actions.reviewAndConfirm')}
          </button>
        </div>
      )}
      {!dialogOpen && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {dialogOpen && (
        <ConfirmDialog
          title={t('proposal.confirmTitle')}
          description={t('proposal.confirmDescription')}
          confirmLabel={t('actions.placeOrder')}
          busy={busy}
          onCancel={() => setDialogOpen(false)}
          onConfirm={() => void runAction(() => confirmProposal(artifact.proposal_id))}
        >
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <SideBadge side={artifact.side} />
            {title}
          </p>
          <TermList terms={terms} />
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};
