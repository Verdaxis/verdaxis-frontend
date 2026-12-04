import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskMandate, DeskProposal, OrderProposalArtifact } from '../api/deskTypes';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { deskLadderStatus } from '../ladderStatus';
import { DeskActionsProvider, createExecutionActions, type DeskActions } from './DeskActionsContext';
import { OrderProposalCard } from './artifacts/OrderProposalCard';
import { ArtifactFrame, StatusBadge, TermList, secondaryButtonClass } from './artifacts/cardParts';

/**
 * A stored proposal shown with the proposal card. The card's text fields come
 * from the thread, so the stored row leaves them empty; the server still
 * checks the market and the terms when the proposal is confirmed.
 */
function proposalArtifact(proposal: DeskProposal): OrderProposalArtifact {
  return {
    artifact_type: 'order_proposal',
    artifact_id: proposal.id,
    proposal_id: proposal.id,
    side: proposal.side,
    market_product: proposal.market_product,
    delivery_point: proposal.delivery_point,
    availability_window: proposal.availability_window,
    quantity_mt: proposal.quantity_mt,
    limit_price_usd: proposal.limit_price_usd ?? null,
    total_value_usd: null,
    expires_at: proposal.expires_at ?? null,
    compliance_profile_label: null,
    status: proposal.status,
    order_id: proposal.order_id ?? null,
    executable_market: true,
    source_text: '',
  };
}

const MandateItem: React.FC<{ mandate: DeskMandate }> = ({ mandate }) => {
  const { t, i18n } = useTranslation('desk');
  const quantity = (value: string) => t('terms.quantityMt', { quantity: formatDecimal(value) });
  return (
    <ArtifactFrame
      testId="desk-mandate"
      title={mandate.label}
      subtitle={t(`mandate.kinds.${mandate.kind}`)}
      badge={<StatusBadge status={mandate.status} />}
    >
      <TermList
        terms={[
          { label: t('mandate.maxOrder'), value: quantity(mandate.max_order_qty_mt) },
          { label: t('mandate.maxDaily'), value: quantity(mandate.max_daily_qty_mt) },
          { label: t('mandate.maxPrice'), value: formatUsdDecimal(mandate.max_price_usd) },
          { label: t('mandate.spreadOverIndex'), value: formatUsdDecimal(mandate.spread_over_index_usd) },
          { label: t('terms.expires'), value: formatDateTime(mandate.expires_at, i18n.language) },
        ]}
      />
    </ArtifactFrame>
  );
};

/** A load-failure message with a Retry button. */
const LoadError: React.FC<{ onRetry: () => Promise<void> }> = ({ onRetry }) => {
  const { t } = useTranslation('desk');
  return (
    <div role="alert" className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
      {t('errors.generic')}
      <button type="button" className={secondaryButtonClass} onClick={() => void onRetry()}>{t('actions.retry')}</button>
    </div>
  );
};

/** The user's mandates. It is mounted only when the server offers proactive features. */
const MandateList: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const mandates = useDeskResource(api.mandates.list);
  return (
    <>
      {mandates.state === 'error' && <LoadError onRetry={mandates.reload} />}
      {mandates.state === 'ready' && mandates.data?.length === 0 && (
        <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.mandatesEmpty')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {(mandates.data ?? []).map((mandate) => <li key={mandate.id}><MandateItem mandate={mandate} /></li>)}
      </ul>
    </>
  );
};

interface OrdersMandatesPanelProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
}

/** Pending and recent Desk proposals, and the user's mandates. */
export const OrdersMandatesPanel: React.FC<OrdersMandatesPanelProps> = ({ api, capabilities }) => {
  const { t } = useTranslation('desk');
  const loadProposals = useCallback(async () => {
    // The stored proposals also settle the status of a ladder that the Desk
    // thread shows, for example one whose confirm-all outcome is unknown. The
    // read starts immediately before the request, so the store ignores this
    // list for a ladder that changed, or got a newer list, while this list
    // was on its way.
    const read = deskLadderStatus.beginRead();
    const proposals = await api.proposals.list();
    deskLadderStatus.applyProposals(proposals, read);
    return proposals;
  }, [api]);
  const proposals = useDeskResource(loadProposals);
  const reloadProposals = proposals.reload;

  const actions = useMemo<DeskActions>(() => {
    const execution = createExecutionActions({
      api,
      hasPasskey: capabilities.has_passkey,
      ladderStatus: deskLadderStatus,
    });
    // A confirm or discard changes the stored proposals, also when it fails
    // because another device changed them first; reload so each proposal
    // moves to its current section.
    const thenReload = <Args extends unknown[], Result>(action: (...args: Args) => Promise<Result>) => (
      async (...args: Args): Promise<Result> => {
        try {
          return await action(...args);
        } finally {
          void reloadProposals();
        }
      }
    );
    return {
      confirmProposal: thenReload(execution.confirmProposal),
      discardProposal: thenReload(execution.discardProposal),
      confirmLadder: thenReload(execution.confirmLadder),
      refreshLadder: execution.refreshLadder,
      ladderStatus: execution.ladderStatus,
      // This tab has no thread to send a message into.
      sendText: async () => false,
      sending: false,
    };
  }, [api, capabilities.has_passkey, reloadProposals]);

  const pending = (proposals.data ?? []).filter((proposal) => proposal.status === 'pending');
  const recent = (proposals.data ?? []).filter((proposal) => proposal.status !== 'pending');

  const proposalList = (items: DeskProposal[]) => (
    <ul className="flex flex-col gap-2">
      {items.map((proposal) => (
        <li key={proposal.id}><OrderProposalCard artifact={proposalArtifact(proposal)} /></li>
      ))}
    </ul>
  );

  return (
    <DeskActionsProvider value={actions}>
      <div className="flex flex-col gap-5">
        <section aria-labelledby="desk-pending" className="flex flex-col gap-2">
          <h2 id="desk-pending" className="text-base font-semibold">{t('orders.pendingTitle')}</h2>
          {proposals.state === 'loading' && proposals.data === null && (
            <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
          )}
          {proposals.state === 'error' && <LoadError onRetry={proposals.reload} />}
          {proposals.data !== null && pending.length === 0 && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.pendingEmpty')}</p>
          )}
          {proposalList(pending)}
        </section>
        {recent.length > 0 && (
          <section aria-labelledby="desk-recent" className="flex flex-col gap-2">
            <h2 id="desk-recent" className="text-base font-semibold">{t('orders.recentTitle')}</h2>
            {proposalList(recent)}
          </section>
        )}
        <section aria-labelledby="desk-mandates" className="flex flex-col gap-2">
          <h2 id="desk-mandates" className="text-base font-semibold">{t('orders.mandatesTitle')}</h2>
          {capabilities.proactive_enabled ? (
            <MandateList api={api} />
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.mandatesUnavailable')}</p>
          )}
        </section>
      </div>
    </DeskActionsProvider>
  );
};
