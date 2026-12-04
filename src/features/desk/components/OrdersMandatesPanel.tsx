import React, { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskProposal, OrderProposalArtifact } from '../api/deskTypes';
import { useDeskResource } from '../hooks/useDeskResource';
import { useLiveReload } from '../hooks/useDeskLive';
import { deskLadderStatus } from '../ladderStatus';
import { DeskActionsProvider, createExecutionActions, type DeskActions } from './DeskActionsContext';
import { MandatesPanel } from './MandatesPanel';
import { OrderProposalCard } from './artifacts/OrderProposalCard';
import { secondaryButtonClass } from './artifacts/cardParts';
import { createMandateActions } from './mandateActions';

/**
 * A stored proposal shown with the proposal card. The card's text fields come
 * from the thread, so the stored row leaves them empty; the server still
 * checks the market and the terms when the proposal is confirmed. The market
 * flags come from the server. `accepts_orders` stays absent when the server
 * omits it: the card then uses `executable_market`, as for an older server. When
 * both are absent, the market counts as not taking orders, so the card offers
 * no confirmation it cannot back.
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
    executable_market: proposal.executable_market ?? false,
    accepts_orders: proposal.accepts_orders,
    source_text: '',
  };
}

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
  // A proposal that changed on the server, for example one a mandate placed, moves to its current section.
  useLiveReload('proposals', reloadProposals);

  const actions = useMemo<DeskActions>(() => {
    const execution = createExecutionActions({
      api,
      hasPasskey: capabilities.has_passkey,
      ladderStatus: deskLadderStatus,
    });
    const mandates = createMandateActions({ api, hasPasskey: capabilities.has_passkey });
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
      activateMandateProposal: mandates.activateMandateProposal,
      discardMandateProposal: mandates.discardMandateProposal,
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
            <MandatesPanel api={api} capabilities={capabilities} />
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.mandatesUnavailable')}</p>
          )}
        </section>
      </div>
    </DeskActionsProvider>
  );
};
