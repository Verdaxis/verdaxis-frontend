import React, { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, MessageCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../services/authToken';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskProposal, OrderProposalArtifact } from '../api/deskTypes';
import { useOutstandingDeskSend } from '../hooks/useDeskThread';
import { useDeskResource } from '../hooks/useDeskResource';
import { restoreApproval, useDeskLive, useLiveReload, useSettledApprovals } from '../hooks/useDeskLive';
import { DeskReloadOwner, pendingApprovals, type LadderReturn } from '../hooks/pendingTurn';
import { deskLadderStatus } from '../ladderStatus';
import { deskLiveStore, needsOrderRecovery, publishProposalUpdate } from '../liveUpdates';
import {
  DeskActionsProvider, assertConfirmationSession, createExecutionActions, mandateActivationKind,
  observeListedOrders, type DeskActions,
} from './DeskActionsContext';
import { useStartInChat } from './StartInChat';
import { LoadError } from './LoadError';
import { MandatesPanel } from './MandatesPanel';
import { OrderProposalCard } from './artifacts/OrderProposalCard';
import { secondaryButtonClass } from './artifacts/cardParts';
import { createMandateActions } from './mandateActions';

/**
 * Keep the original terms when a trader moves from chat to Orders.
 * Older servers omit accepts_orders, so preserve the card's liquidity fallback.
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
    total_value_usd: proposal.total_value_usd ?? null,
    expires_at: proposal.expires_at ?? null,
    compliance_profile_label: proposal.compliance_profile_label ?? null,
    status: proposal.status,
    order_id: proposal.order_id ?? null,
    order_recovery_required: proposal.order_recovery_required,
    executable_market: proposal.executable_market ?? false,
    accepts_orders: proposal.accepts_orders,
    source_text: proposal.source_text ?? '',
  };
}

/** The list carries the terms but only a single proposal read checks its market.
 * Do this when the trader opens review, never once per row at list load. */
const ListedOrder: React.FC<{
  proposal: DeskProposal; api: DeskApi; openLadder?: (target: LadderReturn) => void;
}> = ({ proposal, api, openLadder }) => {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const generation = getAuthGeneration();
  const artifact = useMemo(() => proposalArtifact(proposal), [proposal]);
  const eventId = proposal.event_id;
  const lacksMarket = proposal.accepts_orders == null && proposal.executable_market == null;
  const checkMarket = lacksMarket && proposal.status === 'pending' && proposal.kind === 'single_order'
    && !proposal.ladder_group_id && proposal.ladder_row_index == null && eventId ? async () => {
      assertConfirmationSession(generation, account);
      const fresh = await api.proposals.getForEvent(proposal.id, proposal.thread_id, eventId);
      assertConfirmationSession(generation, account);
      if (fresh.status !== 'pending') {
        publishProposalUpdate(fresh, deskLiveStore, deskLadderStatus);
      } else if (!proposal.terms_digest || proposal.terms_digest !== fresh.terms_digest
        || (proposal.compliance_profile_id ?? null) !== (fresh.compliance_profile_id ?? null)) {
        return null;
      }
      return fresh;
    } : undefined;
  // A reservation or ladder row is not an independently verifiable single order.
  const notice = lacksMarket && !checkMarket
    ? t(proposal.ladder_group_id ? 'proposal.reviewLadder' : 'proposal.marketUnknown') : undefined;
  return <OrderProposalCard artifact={artifact} listed={proposal} openLadder={openLadder} checkMarket={checkMarket} marketNotice={notice} />;
};

interface OrdersMandatesPanelProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  openLadder?: (target: LadderReturn) => void;
}

/** Pending and recent Desk proposals, and the user's mandates. */
export const OrdersMandatesPanel: React.FC<OrdersMandatesPanelProps> = ({ api, capabilities, openLadder }) => {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const loadProposals = useCallback(async () => {
    // The stored proposals also settle the status of a ladder that the Desk
    // thread shows, for example one whose confirm-all outcome is unknown. The
    // read starts immediately before the request, so the store ignores this
    // list for a ladder that changed, or got a newer list, while this list
    // was on its way.
    const generation = getAuthGeneration();
    const read = deskLadderStatus.beginRead();
    const proposals = await api.proposals.list();
    assertConfirmationSession(generation, account);
    deskLadderStatus.applyProposals(proposals, read);
    for (const ref of pendingApprovals(account?.id).refs) {
      if (!('proposalId' in ref)) continue;
      const row = proposals.find(item => item.id === ref.proposalId);
      if (row) restoreApproval(ref, row);
    }
    observeListedOrders(proposals);
    return proposals;
  }, [account, api]);
  const proposals = useDeskResource(loadProposals);
  const [manageExisting, setManageExisting] = useState(false);
  // A mandate form, unlike a chat draft, lives only while Orders is open.
  const [editingRule, setEditingRule] = useState(false);
  const sending = useOutstandingDeskSend(api);
  const mandatesTitle = useRef<HTMLHeadingElement>(null);
  // Verification can move a row to a different list, unmounting its button.
  // Follow only the order the user checked, never a background refresh.
  const [checkedId, setCheckedId] = useState<string>();
  const checkedRow = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (!checkedId) return;
    const badge = checkedRow.current?.querySelector<HTMLElement>('[data-desk-order-badge]');
    if (badge && document.activeElement === document.body) {
      badge.focus({ preventScroll: true });
      badge.closest('header')?.scrollIntoView?.({ block: 'nearest' });
    }
    setCheckedId(undefined);
  }, [checkedId]);
  const canManage = capabilities.enabled && !capabilities.paused;
  const suggest = useStartInChat();
  const startInChat = canManage && !editingRule && !sending ? suggest : undefined;
  const buyer = capabilities.role === 'BUYER';
  const reloadProposals = proposals.reload;
  // A proposal that changed on the server, for example one a mandate placed, moves to its current section.
  useLiveReload('proposals', reloadProposals);

  const actions = useMemo<DeskActions>(() => {
    const approval = { api, account, hasPasskey: capabilities.has_passkey };
    const execution = createExecutionActions({ ...approval, ladderStatus: deskLadderStatus });
    const mandates = createMandateActions({ ...approval, accumulationStrategies: capabilities.accumulation_strategies });
    return {
      ...execution,
      checkOrderOutcome: async (id) => {
        const proposal = await execution.checkOrderOutcome(id);
        if (proposal.status !== 'pending') setCheckedId(id);
        return proposal;
      },
      paused: capabilities.paused,
      activationKind: mandateActivationKind(capabilities),
      accumulationStrategies: capabilities.accumulation_strategies === true,
      activateMandateProposal: mandates.activateMandateProposal,
      discardMandateProposal: mandates.discardMandateProposal,
      // This tab has no thread to send a message into.
      sendText: async () => false,
      sending: false,
    };
  }, [account, api, capabilities]);

  // Keep the original review terms if a stale list overlaps a settlement.
  const outcomes = useDeskLive().proposals;
  useSettledApprovals(account?.active ? account.id : undefined, outcomes);
  const rows = (proposals.data ?? []).map((proposal) => {
    const outcome = outcomes.get(proposal.id);
    if ((proposal.status !== 'pending' && !needsOrderRecovery(proposal)) || !outcome || outcome.status === 'pending') return proposal;
    return { ...proposal, status: outcome.status, order_id: outcome.order_id };
  });
  const pending = rows.filter((proposal) => proposal.status === 'pending');
  const empty = proposals.state === 'ready' && rows.length === 0 && Boolean(suggest);
  const recent = rows.filter((proposal) => proposal.status !== 'pending');

  const proposalList = (items: DeskProposal[]) => (
    <ul className="flex flex-col gap-2">
      {items.map((proposal) => (
        <li key={proposal.id} ref={proposal.id === checkedId && proposal.status !== 'pending' ? checkedRow : undefined}>
          <ListedOrder proposal={proposal} api={api} openLadder={editingRule || sending ? undefined : openLadder} />
        </li>
      ))}
    </ul>
  );

  return (
    <DeskActionsProvider value={actions}>
      <div className="flex flex-col gap-5">
        <section aria-labelledby="desk-pending" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h2 id="desk-pending" className="text-base font-semibold">
              {t(empty ? 'orderChat.oneOff' : 'orders.pendingTitle')}
            </h2>
            {canManage && rows.length > 0 && (
              <button
                type="button"
                className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-semibold text-[var(--desk-accent)] hover:underline"
                onClick={() => {
                  mandatesTitle.current?.focus({ preventScroll: true });
                  mandatesTitle.current?.scrollIntoView?.({ block: 'start' });
                }}
              >
                {t('orders.mandatesTitle')}
                <ArrowDown aria-hidden="true" className="h-4 w-4" />
              </button>
            )}
          </div>
          {proposals.state === 'loading' && proposals.data === null && (
            <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
          )}
          {proposals.state === 'error' && <LoadError message={t('orders.loadError')} onRetry={proposals.reload} />}
          {proposals.data !== null && pending.length === 0 && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.pendingEmpty')}</p>
          )}
          {proposalList(pending)}
          {startInChat && (
            <button
              type="button"
              data-testid="start-order-chat"
              className="inline-flex min-h-11 items-center gap-2 self-start text-sm font-semibold text-[var(--desk-accent)] hover:underline"
              onClick={() => startInChat(t(buyer ? 'orderChat.bidPrompt' : 'orderChat.offerPrompt'))}
            >
              <MessageCircle aria-hidden="true" size={16} />
              {t(buyer ? 'orderChat.bid' : 'orderChat.offer')}
            </button>
          )}
        </section>
        {recent.length > 0 && (
          <section aria-labelledby="desk-recent" className="flex flex-col gap-2">
            <h2 id="desk-recent" className="text-base font-semibold">{t('orders.recentTitle')}</h2>
            {proposalList(recent)}
          </section>
        )}
        <section aria-labelledby="desk-mandates" className="flex flex-col gap-2">
          <h2 ref={mandatesTitle} tabIndex={-1} id="desk-mandates" className="scroll-mt-3 text-base font-semibold">
            {t(empty && actions.activationKind ? buyer ? 'orderChat.automaticBuy' : 'orderChat.automaticSell' : 'orders.mandatesTitle')}
          </h2>
          {!actions.activationKind && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.mandatesUnavailable')}</p>
          )}
          {canManage && (actions.activationKind || manageExisting ? (
            <MandatesPanel api={api} capabilities={capabilities} onEditing={setEditingRule} startInChat={startInChat} />
          ) : (
            <div>
              <button type="button" className={secondaryButtonClass} onClick={() => setManageExisting(true)}>
                {t('orders.manageExisting')}
              </button>
            </div>
          ))}
        </section>
      </div>
    </DeskActionsProvider>
  );
};
