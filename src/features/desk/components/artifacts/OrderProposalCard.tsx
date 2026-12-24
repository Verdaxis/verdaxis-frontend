import React, { useId, useLayoutEffect, useState } from 'react';
import { Info, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DecodeText } from '../../../../components/motion/DecodeText';
import { DrawnCheck } from '../../../../components/motion/DrawnCheck';
import type { DiscardProposalResult, OrderProposalArtifact, ProposalStatus } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { deskLiveStore } from '../../liveUpdates';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { useLiveProposal, useWatchedProposal } from '../../hooks/useDeskLive';
import { actionErrorKey, confirmErrorKey, useDeskActions } from '../DeskActionsContext';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  SideBadge,
  StatusBadge,
  TermList,
  dangerSecondaryButtonClass,
  primaryButtonClass,
} from './cardParts';

interface ProposalState {
  status: ProposalStatus;
  orderId: string | null;
}

/**
 * True when the market takes a real order now. An empty book still takes one
 * (it rests); a demo-only market does not. An older server sends only
 * `executable_market`, which then decides.
 */
export const proposalAcceptsOrders = (artifact: OrderProposalArtifact): boolean => (
  artifact.accepts_orders ?? artifact.executable_market
);

/** True when the order will rest on the book because nothing can trade against it now. */
export const proposalRestsOnBook = (artifact: OrderProposalArtifact): boolean => (
  proposalAcceptsOrders(artifact) && !artifact.executable_market
);

/** How long the success effect of a confirm runs. */
const CONFIRM_EFFECT_MS = 600;

/**
 * The newest order that this user confirmed here. A confirm can move the card
 * from the call panel to the conversation, or to another list, which mounts
 * it again, so the card itself cannot remember it.
 */
let confirmedHere: { proposalId: string; at: number } | null = null;

const OrderIdLine: React.FC<{ id: string; decode: boolean }> = ({ id, decode }) => {
  const { t } = useTranslation('desk');
  const [before, after] = t('proposal.orderId', { id: '\0' }).split('\0');
  return (
    <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
      {decode ? <>{before}<DecodeText text={id} />{after}</> : t('proposal.orderId', { id })}
    </p>
  );
};

const RestingOrderNote: React.FC = () => {
  const { t } = useTranslation('desk');
  return (
    <p
      data-testid="proposal-resting-note"
      className="mt-2 flex items-start gap-1.5 rounded-md bg-slate-100 px-2 py-1.5 text-xs text-slate-700
        dark:bg-slate-800 dark:text-slate-200"
    >
      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        <span className="font-semibold">{t('proposal.restingBadge')}</span>
        {' '}
        {t('proposal.restingNote')}
      </span>
    </p>
  );
};

/**
 * A single draft order. Nothing is placed until the user confirms it in the
 * dialog. With `foldWhenSettled`, a settled order becomes one line that opens
 * again, so the conversation keeps a short record of it.
 */
export const OrderProposalCard: React.FC<{ artifact: OrderProposalArtifact; foldWhenSettled?: boolean }> = ({
  artifact,
  foldWhenSettled = false,
}) => {
  const { t, i18n } = useTranslation('desk');
  const { confirmProposal, discardProposal } = useDeskActions();
  const [localState, setState] = useState<ProposalState>({
    status: artifact.status,
    orderId: artifact.order_id ?? null,
  });
  // A status change that the live feed reported, for example a confirm on
  // another device. A change made on this card is newer, so it wins.
  const liveProposal = useLiveProposal(artifact.proposal_id);
  const state: ProposalState = localState.status === 'pending' && liveProposal
    ? { status: liveProposal.status, orderId: liveProposal.order_id ?? null }
    : localState;
  const [dialog, setDialog] = useState<'confirm' | 'discard' | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const notExecutableId = useId();
  const [justConfirmed, setJustConfirmed] = useState(false);
  const [opened, setOpened] = useState(!foldWhenSettled);

  // The feed can report the confirm before its response arrives, so a new report checks again.
  useLayoutEffect(() => {
    if (state.status === 'confirmed' && confirmedHere?.proposalId === artifact.proposal_id
      && Date.now() - confirmedHere.at < CONFIRM_EFFECT_MS) setJustConfirmed(true);
  }, [artifact.proposal_id, state.status, liveProposal]);

  const product = formatMarketProduct(artifact.market_product);
  const isPending = state.status === 'pending';
  // A proposal that settled elsewhere while the dialog was open, for example a
  // confirm on another device, cannot be placed again, so the dialog closes.
  const openDialog = isPending ? dialog : null;
  // While the card shows the proposal as pending, a read after a gap finds it also when it is old.
  useWatchedProposal(artifact.proposal_id, isPending);
  const acceptsOrders = proposalAcceptsOrders(artifact);
  const restsOnBook = proposalRestsOnBook(artifact);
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
  const runAction = async (action: () => Promise<DiscardProposalResult>, errorKeyOf: (error: unknown) => string) => {
    setBusy(true);
    setErrorKey(null);
    try {
      const result = await action();
      setState({ status: result.proposal.status, orderId: result.proposal.order_id ?? null });
      // The card can move between the call panel and the conversation, which mounts it again.
      deskLiveStore.applyProposal(result.proposal);
      setDialog(null);
    } catch (error) {
      setErrorKey(errorKeyOf(error));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    const result = await confirmProposal(artifact.proposal_id);
    if (result.proposal.status === 'confirmed') confirmedHere = { proposalId: artifact.proposal_id, at: Date.now() };
    return result;
  };

  const open = (next: 'confirm' | 'discard') => {
    setErrorKey(null);
    setDialog(next);
  };

  const title = artifact.side === 'BID' ? t('proposal.titleBid') : t('proposal.titleAsk');

  const badge = (
    <div className="flex items-center gap-1">
      {justConfirmed && <DrawnCheck size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
      <SideBadge side={artifact.side} />
      <StatusBadge status={state.status} />
    </div>
  );

  const body = (
    <>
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
      {state.orderId && <OrderIdLine id={state.orderId} decode={justConfirmed && opened} />}
      {isPending && restsOnBook && <RestingOrderNote />}
      {isPending && !acceptsOrders && (
        <p id={notExecutableId} className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          {t('proposal.notExecutable')}
        </p>
      )}
      {isPending && (
        <div data-desk-busy={busy || undefined} className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" className={dangerSecondaryButtonClass} disabled={busy} onClick={() => open('discard')}>
            {t('actions.discard')}
          </button>
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy || !acceptsOrders}
            aria-describedby={acceptsOrders ? undefined : notExecutableId}
            onClick={() => open('confirm')}
          >
            {t('actions.reviewAndConfirm')}
          </button>
        </div>
      )}
      {!openDialog && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {openDialog === 'discard' && (
        <ConfirmDialog
          title={t('proposal.discardTitle')}
          description={t('proposal.discardDescription')}
          confirmLabel={t('actions.discard')}
          tone="danger"
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void runAction(() => discardProposal(artifact.proposal_id), actionErrorKey)}
        >
          <p className="text-sm font-semibold">{title}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
      {openDialog === 'confirm' && (
        <ConfirmDialog
          title={t('proposal.confirmTitle')}
          description={t('proposal.confirmDescription')}
          confirmLabel={t('actions.placeOrder')}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void runAction(confirm, confirmErrorKey)}
        >
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <SideBadge side={artifact.side} />
            {title}
          </p>
          <TermList terms={terms} />
          {restsOnBook && <RestingOrderNote />}
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </>
  );

  const pulse = justConfirmed ? 'motion-pulse' : '';

  if (foldWhenSettled && !isPending) {
    const summary = [
      product,
      artifact.delivery_point,
      t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) }),
      limitPrice,
    ].join(' · ');
    return (
      <details
        data-testid="artifact-order-proposal"
        // The order ID is in the closed part, so it decodes when the user first opens the record.
        onToggle={(event) => {
          if (event.currentTarget.open) setOpened(true);
        }}
        className={`w-full rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 shadow-sm
          dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${pulse}`}
      >
        <summary className="cursor-pointer text-xs">
          <span className="inline-flex max-w-[90%] flex-wrap items-center gap-1 align-middle">
            {badge}
            <span className="font-medium">{summary}</span>
          </span>
        </summary>
        <div className="mt-2">{body}</div>
      </details>
    );
  }

  return (
    <ArtifactFrame
      testId="artifact-order-proposal"
      title={title}
      subtitle={t('proposal.subtitle', { product, point: artifact.delivery_point })}
      badge={badge}
      className={pulse}
    >
      {body}
    </ArtifactFrame>
  );
};
