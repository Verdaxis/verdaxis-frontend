import React, { useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Info, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DecodeText } from '../../../../components/motion/DecodeText';
import { RingCheck } from '../../../../components/motion/RingCheck';
import { positiveAmount } from '../../api/alertPrice';
import { DeskApiError, historyOrderCheck } from '../../api/deskApi';
import type { DeskEvent, DeskProposal, OrderProposalArtifact } from '../../api/deskTypes';
import { deskLiveStore, displayedOrder, needsOrderRecovery } from '../../liveUpdates';
import { sameTerms } from '../../api/proposalTerms';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatOrderExpiry } from '../../../../utils/fuel';
import { formatDecimal, formatUsdDecimal } from '../../format';
import { restoreApproval, useLiveProposal, usePendingOrderAction, useUnresolvedOrder, useWatchedProposal } from '../../hooks/useDeskLive';
import { DeskReloadOwner, interruptedApproval, ladderReturn, type LadderReturn } from '../../hooks/pendingTurn';
import { ConfirmNotSentError, actionErrorKey, confirmErrorKey, justConfirmedHere, ladderDiscardBlock, useDeskActions } from '../DeskActionsContext';
import { MarketQuestion, marketTerms } from './MarketQuestion';
import { ConfirmDialog } from './ConfirmDialog';
import { BidRecord } from './BidRecord';
import './OrderProposalCard.css';
import {
  ArtifactFrame,
  ErrorText,
  SideBadge,
  StatusBadge,
  TermList,
  dangerSecondaryButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './cardParts';

/**
 * True when the market takes a real order now. An empty book still takes one
 * (it rests); a demo-only market does not. An older server sends only
 * `executable_market`, which then decides.
 */
export const proposalAcceptsOrders = (artifact: OrderProposalArtifact | DeskProposal): boolean => (
  (artifact.accepts_orders ?? artifact.executable_market) === true
);

/** True when the order will rest on the book because nothing can trade against it now. */
export const proposalRestsOnBook = (artifact: OrderProposalArtifact | DeskProposal): boolean => (
  proposalAcceptsOrders(artifact) && !artifact.executable_market
);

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

/** A single draft order. Nothing is placed until the user confirms it in the dialog. */
export const OrderProposalCard: React.FC<{
  artifact: OrderProposalArtifact;
  event?: DeskEvent;
  /** Only chat records fold. Orders and any unresolved reviews stay visible. */
  foldWhenSettled?: boolean;
  /** A missing market flag in the Orders list needs an exact, read-only check. */
  checkMarket?: () => Promise<DeskProposal | null>;
  listed?: DeskProposal;
  openLadder?: (target: LadderReturn) => void;
  marketNotice?: string;
}> = ({ artifact, event, foldWhenSettled = false, listed, checkMarket, marketNotice, openLadder }) => {
  const { t, i18n } = useTranslation('desk');
  const { checkProposal, checkOrderOutcome, confirmProposal, discardProposal, paused, conflictingOrders, ladderStatus, readBid } = useDeskActions();
  // A status check belongs to this exact card. The voice gateway can
  // replace a draft with a withdrawal under the same ID.
  const [checked, setChecked] = useState<{ card: OrderProposalArtifact; proposal: DeskProposal }>();
  const current = checked?.card === artifact ? checked.proposal : artifact;
  const [localResult, setLocalResult] = useState<DeskProposal | null>(null);
  const liveProposal = useLiveProposal(artifact.proposal_id);
  const state = displayedOrder(localResult ?? current, liveProposal);
  const [dialog, setDialog] = useState<{ action: 'confirm' | 'discard'; terms: OrderProposalArtifact } | null>(null);
  const [opened, setOpened] = useState(!foldWhenSettled);
  const [placement, setPlacement] = useState<'placing' | 'confirmed' | null>(null);
  const justConfirmed = placement === 'confirmed';
  const notExecutableId = useId();
  const conflict = conflictingOrders?.has(artifact.proposal_id);
  const [localBusy, setBusy] = useState(false);
  const pendingAction = usePendingOrderAction([artifact.proposal_id]);
  // A live update can arrive before the POST. Its claim is released only
  // once the response is verified, including on a newly mounted voice card.
  useLayoutEffect(() => {
    if (pendingAction === 'confirm') setPlacement('placing');
    else if (!pendingAction && justConfirmedHere(liveProposal)) setPlacement('confirmed');
    // A failure or an unknown outcome takes the ring away. A confirmation stays.
    else setPlacement(shown => (shown === 'placing' ? null : shown));
  }, [liveProposal, pendingAction]);
  const account = useContext(DeskReloadOwner);
  const ladderBlock = useSyncExternalStore(ladderStatus.subscribe,
    () => ladderDiscardBlock(ladderStatus, listed?.ladder_group_id, artifact.proposal_id, account?.id));
  const uncertain = useUnresolvedOrder(artifact.proposal_id);
  // Last-look cards live in the private feed, outside conversation history.
  useLayoutEffect(() => {
    if (event?.kind !== 'proactive_card' || artifact.status !== 'pending') return;
    const ref = interruptedApproval(account?.id, artifact.proposal_id);
    if (ref?.threadId === event.thread_id && ref.eventId === event.id) restoreApproval(ref, artifact);
  }, [account, artifact, event]);
  const busy = localBusy || Boolean(pendingAction || uncertain?.checking || ladderBlock === 'checking');
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [declinedId, setDeclinedId] = useState<string | null>(null);

  const product = formatMarketProduct(artifact.market_product);
  const isPending = state.status === 'pending';
  // A hard reload loses in-memory claims. A server-side key match restores
  // only the warning. It cannot authorize a write or supply a receipt.
  const flagged = needsOrderRecovery(state) || (needsOrderRecovery(current) && !state.order_id);
  useLayoutEffect(() => {
    if (!flagged || uncertain?.checking || uncertain?.status === 'unlinked') return;
    setDialog(null);
    deskLiveStore.setUnresolvedOrder(artifact.proposal_id, {
      status: 'unlinked', action: 'confirm', checking: false, reviewed: uncertain?.reviewed ?? listed ?? artifact,
      origin: uncertain?.origin ?? (event && { thread: event.thread_id, event: event.id }),
    });
  }, [flagged, uncertain, artifact, listed, event]);
  const unresolved = isPending || flagged || state.status === 'unknown' ? uncertain : undefined;
  // Standalone legacy history contains the original draft even after a
  // discard. Check its exact source event independently of the live feed.
  // Background checks never take focus or unlock an interrupted approval.
  const badge = useRef<HTMLSpanElement>(null);
  const [attempted, setAttempted] = useState<OrderProposalArtifact>();
  const [visible, setVisible] = useState<OrderProposalArtifact>();
  const checkWhen = state.status === 'unknown' && attempted !== artifact && checkProposal
    && !busy && !conflict && !paused && !unresolved && historyOrderCheck(artifact);
  const checkingHistory = checkWhen === 'initial' || (checkWhen === 'visible' && visible === artifact);
  useEffect(() => {
    const section = badge.current?.closest('section');
    if (checkWhen !== 'visible' || checkingHistory || !section || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        setVisible(artifact);
      }
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, [artifact, checkWhen, checkingHistory]);
  const lookup = useEffectEvent(() => checkProposal?.(artifact));
  useEffect(() => {
    if (!checkingHistory) return;
    let active = true;
    // A synchronous remount (including Strict Mode) cancels the first read.
    void Promise.resolve().then(async () => {
      if (!active) return;
      const proposal = await lookup()?.catch(() => undefined);
      if (!active) return;
      if (proposal && (proposal.status !== 'pending' || sameTerms(artifact, proposal))) {
        setChecked({ card: artifact, proposal });
      }
      setAttempted(artifact);
    });
    return () => { active = false; };
  }, [artifact, checkingHistory]);
  const unlinked = unresolved?.status === 'unlinked';
  const destination = () => ladderBlock === 'interrupted' && listed && openLadder && account?.active
    && !busy && !unresolved && !conflict ? ladderReturn(account.id, listed) : undefined;
  const canOpen = isPending && destination();
  const termsConflict = unresolved?.orderMismatch || unresolved?.changed
    || (unresolved?.proposal && !sameTerms(artifact, unresolved.proposal));
  // A pending read can race an existing placement. A second explicit
  // review uses this exact proposal. Discard cannot recover a confirmation.
  const checkedPending = Boolean(unresolved?.proposal && !termsConflict);
  const canDiscard = !ladderBlock && !conflict && (!unresolved
    || (checkedPending && unresolved.action === 'discard' && unresolved.status === 'pending'));
  const allowReview = !ladderBlock && !conflict && (!unresolved || (checkedPending
    && (unlinked || unresolved.action === 'confirm' || unresolved.status === 'has_order')));
  const recoveryMessage = !unresolved ? null : unresolved.checking ? t('proposal.checking')
    : unresolved.orderMismatch ? t('proposal.orderMismatch')
    : unresolved.reconcileRefusal === 'missing' ? t('proposal.orderMissing')
    : unresolved.reconcileRefusal ? t('proposal.verifyRefused')
    : termsConflict ? t('errors.orderTermsChanged')
    : unlinked ? t('proposal.unlinked')
    : unresolved.status === 'has_order' ? t('proposal.existingOrder')
    : unresolved.status === 'unavailable' ? t('proposal.unverified')
    : unresolved.action === 'confirm' ? t('proposal.placementPending') : t('proposal.discardPending');
  // This is a refusal to admit a new order, not a change to the proposal's
  // stored status. A later receipt still takes precedence over this message.
  const declined = isPending && declinedId === artifact.proposal_id;
  const error = conflict && isPending ? t('errors.orderTermsChanged')
    : (isPending || state.status === 'unknown') && errorKey
    ? t(errorKey) : declined ? t('errors.inactiveMandate') : null;
  // A proposal that settled elsewhere while the dialog was open, for example a
  // confirm on another device, cannot be placed again, so the dialog closes.
  const showDialog = dialog && isPending && !conflict && sameTerms(dialog.terms, artifact)
    && (dialog.action === 'discard' ? canDiscard : unlinked ? allowReview : !checkMarket || checked?.card === artifact)
    ? dialog.action : null;
  useLayoutEffect(() => {
    if (dialog && !showDialog) setDialog(null);
  }, [dialog, showDialog]);
  // When Refresh, Discard or the review dialog disappears, the result can
  // be a screen above the old button. Leave a reader who moved on alone.
  // Folding a record replaces the badge node. Keep a price comparison's
  // return shortcut reachable if its destination held keyboard focus.
  const badgeFocused = useRef(false);
  const retry = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const reviewing = useRef<OrderProposalArtifact['status'] | null>(null);
  useLayoutEffect(() => {
    // ConfirmDialog restores focus to its opener. An unresolved review
    // has a more useful destination, unless the reader has moved on.
    const restored = !showDialog && unresolved && document.activeElement === reviewButton.current;
    if (badgeFocused.current && document.activeElement === document.body) {
      badge.current?.focus({ preventScroll: true });
    }
    if (reviewing.current && (document.activeElement === document.body || restored)) {
      if (reviewing.current !== state.status) {
        badge.current?.focus({ preventScroll: true });
        badge.current?.closest('header, summary')?.scrollIntoView?.({ block: 'nearest' });
      } else if (!busy && (state.status === 'unknown' || unresolved)) {
        retry.current?.focus();
        retry.current?.closest('[data-desk-check]')?.scrollIntoView?.({ block: 'nearest' });
      }
    }
    reviewing.current = busy || showDialog ? state.status : null;
  }, [busy, showDialog, state.status, unresolved]);

  // While the card shows the proposal as pending, a read after a gap finds it also when it is old.
  useWatchedProposal(artifact.proposal_id, isPending);
  const market = unlinked && unresolved.proposal ? unresolved.proposal : current;
  const acceptsOrders = proposalAcceptsOrders(market);
  const marketClosed = isPending && ladderBlock !== 'interrupted' && !acceptsOrders
    && (unlinked ? unresolved.proposal : !checkMarket || checked?.card === artifact);
  const [stale, setStale] = useState<OrderProposalArtifact | null>(null);
  const canConfirm = allowReview && !paused && !declined && acceptsOrders && stale !== artifact;
  const latest = useRef({ artifact, active: canConfirm && isPending });
  useLayoutEffect(() => {
    latest.current = { artifact, active: canConfirm && isPending };
  }, [artifact, canConfirm, isPending]);
  const canReview = canConfirm || (!unlinked && allowReview && Boolean(checkMarket) && !paused && !declined && stale !== artifact);
  const restsOnBook = !unlinked && proposalRestsOnBook(current);
  const limitPrice = artifact.limit_price_usd
    ? t('proposal.perMt', { price: formatUsdDecimal(artifact.limit_price_usd) })
    : t('proposal.marketPrice');

  // Keep contract and recovery reviews itemized. A straightforward spot
  // draft fits in three lines in the conversation, with the same values
  // itemized again at the point of confirmation.
  const compact = Boolean(foldWhenSettled && event?.kind === 'assistant_turn' && event.mode === 'type'
    && isPending && artifact.status === 'pending' && !listed && !unresolved && !conflict && !marketClosed
    && artifact.side === 'BID' && artifact.availability_window === 'SPOT'
    && positiveAmount(artifact.quantity_mt) && positiveAmount(artifact.limit_price_usd)
    && positiveAmount(artifact.total_value_usd));
  const terms = [
    { label: t('terms.product'), value: product },
    { label: t('terms.deliveryPoint'), value: artifact.delivery_point },
    { label: t('terms.window'), value: artifact.availability_window },
    { label: t('terms.quantity'), value: t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) }) },
    { label: t('terms.limitPrice'), value: limitPrice },
    { label: t(artifact.side === 'BID' && state.status === 'confirmed' ? 'fills.limitValue' : 'terms.totalValue'), value: formatUsdDecimal(artifact.total_value_usd) },
    { label: t('terms.expires'), value: formatOrderExpiry(artifact.expires_at ?? undefined, i18n.language, '—', true) },
  ];

  const refreshStatus = async () => {
    if (busy) return;
    if (unresolved && checkOrderOutcome) {
      setErrorKey(null);
      try {
        const proposal = await checkOrderOutcome(artifact.proposal_id);
        // An unknown legacy card may only use the result of this explicit,
        // origin-checked read. Keep the shared discard guard on pending.
        if (artifact.status === 'unknown') setChecked({ card: artifact, proposal });
      } catch {
        // The shared unresolved result remains visible, including on remount.
      }
      return;
    }
    if (!checkProposal || state.status !== 'unknown') return;
    setBusy(true);
    setErrorKey(null);
    setDialog(null);
    try {
      const proposal = await checkProposal(artifact);
      if (proposal.status === 'pending' && !sameTerms(artifact, proposal)) {
        setErrorKey('errors.orderTermsChanged');
        return;
      }
      setChecked({ card: artifact, proposal });
    } catch (failure) {
      const key = actionErrorKey(failure);
      setErrorKey(key === 'errors.generic' ? 'errors.orderStatus' : key);
    } finally {
      setBusy(false);
    }
  };

  const openReview = async () => {
    if (busy || !isPending || !canReview) return;
    setErrorKey(null);
    if (checkMarket && !unlinked) {
      setBusy(true);
      try {
        const proposal = await checkMarket();
        if (proposal && proposal.status !== 'pending') return;
        if (!proposal || !sameTerms(artifact, proposal)) {
          setErrorKey('errors.orderTermsChanged');
          return;
        }
        if (typeof (proposal.accepts_orders ?? proposal.executable_market) !== 'boolean') {
          setErrorKey('errors.orderStatus');
          return;
        }
        setChecked({ card: artifact, proposal });
        if (!proposalAcceptsOrders(proposal)) return;
      } catch (failure) {
        const key = actionErrorKey(failure);
        setErrorKey(key === 'errors.generic' ? 'errors.orderStatus' : key);
        return;
      } finally {
        setBusy(false);
      }
    }
    setDialog({ action: 'confirm', terms: artifact });
  };

  // A discard answers with the proposal only; a confirm adds its order and receipt.
  const runAction = async (action: 'confirm' | 'discard') => {
    if (busy || !isPending || (action === 'confirm' ? !canConfirm : !canDiscard)) return;
    setBusy(true);
    setErrorKey(null);
    try {
      const id = artifact.proposal_id;
      const terms = unlinked && unresolved.proposal
        ? unresolved.proposal : checked?.card === artifact ? checked.proposal : listed ?? artifact;
      const result = await (action === 'discard' ? discardProposal(id, terms) : confirmProposal(id, {
        terms, reconcileOnly: unlinked,
        chat: event?.kind === 'assistant_turn' ? { threadId: event.thread_id, eventId: event.id }
          : event?.kind === 'proactive_card' ? { threadId: event.thread_id, eventId: event.id, follow: false }
          : listed?.kind === 'single_order' && listed.event_id
          ? { threadId: listed.thread_id, eventId: listed.event_id, follow: false } : undefined,
        current: () => latest.current.active && latest.current.artifact.proposal_id === id
          && sameTerms(artifact, latest.current.artifact),
      }));
      if (!unlinked && result.proposal.status === 'confirmed' && 'order' in result && result.order) {
        setPlacement('confirmed');
      }
      setLocalResult(result.proposal);
      setDialog(null);
    } catch (failure) {
      if (deskLiveStore.getSnapshot().unresolvedOrders.has(artifact.proposal_id)) {
        setDialog(null);
        return;
      }
      if (failure instanceof ConfirmNotSentError && failure.cause instanceof DeskApiError
        && failure.cause.code === 'REVIEW_CHANGED') {
        setStale(artifact);
        setDialog(null);
      }
      if (action === 'confirm' && failure instanceof DeskApiError
        && failure.status === 409 && failure.code === 'MANDATE_NOT_ACTIVE') {
        setDeclinedId(artifact.proposal_id);
      } else {
        setErrorKey(action === 'confirm' ? confirmErrorKey(failure) : actionErrorKey(failure));
      }
    } finally {
      setBusy(false);
    }
  };

  // Ask about today's opposite book using just the reviewed SPOT terms.
  // Never turn the original free-form instruction into a new order request.
  const compare = isPending && canReview && !listed && !busy && !unresolved && !showDialog
    && artifact.availability_window === 'SPOT'
    && positiveAmount(artifact.limit_price_usd) && positiveAmount(artifact.quantity_mt)
    && marketTerms(artifact.market_product, artifact.availability_window, [artifact.delivery_point]);

  // A pending proposal can still have a placement in progress or an
  // unresolved outcome. Only label a clean, actionable draft for review.
  const awaitingReview = isPending && canReview && !marketClosed && !busy && !error
    && !flagged && !unresolved && state.order_id == null;
  const orderTitle = t(artifact.side === 'BID' ? 'proposal.titleBid' : 'proposal.titleAsk');
  const title = awaitingReview ? t(artifact.side === 'BID' ? 'proposal.draftBid' : 'proposal.draftOffer') : orderTitle;
  // After a lost response the stored draft can still say pending. It does
  // not tell the buyer whether the order was placed.
  const statusText = checkingHistory ? t('proposal.checking')
    : unresolved?.status === 'unavailable' ? t('status.unknown')
    : awaitingReview ? t('proposal.awaitingReview') : t(`status.${state.status}`);
  const statusBadge = (
    <span ref={badge} data-desk-order-badge="" tabIndex={-1} role="group" aria-label={`${title} ${statusText}`}
      onFocus={() => { badgeFocused.current = true; }} onBlur={() => { badgeFocused.current = false; }}
      className="inline-flex items-center gap-1">
      {placement && <RingCheck done={justConfirmed} className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
      {!awaitingReview && <SideBadge side={artifact.side} />}
      {checkingHistory ? <span role="status" className="text-xs">{statusText}</span>
        : <StatusBadge status={state.status} label={statusText} />}
    </span>
  );

  const marketCheck = compare && (
    <MarketQuestion label={t('orderChat.compare')}
      question={t(artifact.side === 'BID' ? 'orderChat.compareBid' : 'orderChat.compareAsk', {
        product: compare.product, point: compare.points, price: artifact.limit_price_usd, quantity: artifact.quantity_mt,
      })} />
  );
  const body = (
    <>
      {compact ? (
        <dl className="desk-terms desk-order-preview">
          {terms.map(({ label, value }, index) => (
            <div key={label} className={['product', 'point', 'window', 'size', 'limit', 'value', 'expiry'][index]}
              hidden={index === 6 && !artifact.expires_at}>
              <dt className={index < 4 ? 'sr-only' : ''}>{index === 5 ? t('fills.limitValue') : label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : <TermList terms={terms} />}
      {artifact.compliance_profile_label && (
        <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-900
          dark:bg-emerald-950/60 dark:text-emerald-100">
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          {t('proposal.complianceProfile', { label: artifact.compliance_profile_label })}
        </p>
      )}
      {(artifact.source_text || (compact && compare)) && (
        <div className={compact ? 'desk-order-context' : undefined}>
          {artifact.source_text && (
            <details className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              <summary className="cursor-pointer">{t('proposal.sourceText')}</summary>
              <p className="mt-1 whitespace-pre-wrap">{artifact.source_text}</p>
            </details>
          )}
          {compact && marketCheck}
        </div>
      )}
      {state.order_id && <OrderIdLine id={state.order_id} decode={justConfirmed && opened} />}
      {isPending && !unresolved && !declined && restsOnBook && <RestingOrderNote />}
      {marketClosed && (
        <p id={notExecutableId} className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          {marketNotice ?? t('proposal.notExecutable')}
        </p>
      )}
      {((state.status === 'unknown' && checkProposal && !checkingHistory) || (unresolved && !showDialog)) && (
        <div data-desk-check="" className="mt-3 scroll-mb-14">
          {recoveryMessage && (
            <p role="status" className="mb-2 text-sm text-amber-900 dark:text-amber-200">{recoveryMessage}</p>
          )}
          <div className="flex justify-end">
            <button ref={retry} type="button" className={unresolved ? primaryButtonClass : secondaryButtonClass}
              disabled={busy} onClick={() => void refreshStatus()}>
              {t('ladder.refreshStatus')}
            </button>
          </div>
        </div>
      )}
      {unlinked && (!isPending || termsConflict || unresolved.reconcileRefusal || stale === artifact
        || paused || (unresolved.proposal && !acceptsOrders)) && (
        <p className="mt-2 text-sm">
          {t('proposal.reviewDesktop')}{' '}
          <a className="underline" target="_blank" rel="noopener noreferrer" href="/app/marketplace?view=my_orders">
            {t('proposal.listings')}
          </a>
          {' · '}
          <a className="underline" target="_blank" rel="noopener noreferrer" href="/app/trades">
            {t('proposal.history')}
          </a>
        </p>
      )}
      {isPending && pendingAction && !unresolved?.checking && !showDialog && (
        <p role="status" className="mt-2 text-xs font-medium">
          {t(unlinked ? 'proposal.linking' : pendingAction === 'confirm' ? 'actions.placing' : 'actions.discarding')}
        </p>
      )}
      {canOpen && (
        <div className="mt-2">
          <p role="status" className="text-xs font-medium">{t('ladder.refreshFirst')}</p>
          <div className="mt-2 flex justify-end">
            <button type="button" data-desk-open-ladder="" className={secondaryButtonClass} onClick={() => {
              const target = destination();
              if (target) openLadder?.(target);
            }}>
              {t('ladder.open')}
            </button>
          </div>
        </div>
      )}
      {isPending && !canOpen && ladderBlock && !pendingAction && (ladderBlock !== 'unavailable' || !marketNotice) && (
        <p role="status" className="mt-2 text-xs font-medium">
          {t(ladderBlock === 'checking' ? 'proposal.checking' : ladderBlock === 'interrupted' ? 'ladder.checkInChat' : 'proposal.reviewLadder')}
        </p>
      )}
      {isPending && !canOpen && (
        <div data-desk-busy={busy || undefined} className="mt-3 flex flex-wrap justify-end gap-2">
          {!compact && marketCheck}
          <button
            type="button"
            className={dangerSecondaryButtonClass}
            disabled={busy || !canDiscard}
            onClick={() => {
              setErrorKey(null);
              setDialog({ action: 'discard', terms: artifact });
            }}
          >
            {t('actions.discard')}
          </button>
          <button
            type="button"
            ref={reviewButton}
            className={unresolved ? secondaryButtonClass : primaryButtonClass}
            disabled={busy || !canReview}
            aria-describedby={marketClosed ? notExecutableId : undefined}
            onClick={() => void openReview()}
          >
            {t(unlinked ? 'proposal.reviewExisting' : 'actions.reviewAndConfirm')}
          </button>
        </div>
      )}
      {!showDialog && <ErrorText message={error} />}
      {showDialog === 'discard' && (
        <ConfirmDialog
          title={t('proposal.discardTitle')}
          description={t('proposal.discardDescription')}
          confirmLabel={t('actions.discard')}
          tone="danger"
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void runAction('discard')}
        >
          <p className="mb-2 text-sm font-semibold">{orderTitle}</p>
          <TermList terms={terms} />
          <ErrorText message={error} />
        </ConfirmDialog>
      )}
      {showDialog === 'confirm' && (
        <ConfirmDialog
          title={t(unlinked ? 'proposal.recoverTitle' : 'proposal.confirmTitle')}
          description={t(unlinked ? 'proposal.recoverDescription' : 'proposal.confirmDescription')}
          confirmLabel={t(unlinked ? 'proposal.recoverConfirm' : 'actions.placeOrder')}
          confirmDisabled={!canConfirm}
          busy={busy}
          onCancel={() => setDialog(null)}
          onConfirm={() => void runAction('confirm')}
        >
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <SideBadge side={artifact.side} />
            {orderTitle}
          </p>
          <TermList terms={terms} />
          {!unlinked && recoveryMessage && <p role="status" className="mt-2 text-sm">{recoveryMessage}</p>}
          {!declined && restsOnBook && <RestingOrderNote />}
          <ErrorText message={error ?? (paused ? t('errors.paused') : null)} />
        </ConfirmDialog>
      )}
    </>
  );

  const pulse = justConfirmed ? 'motion-pulse' : '';
  if (foldWhenSettled && !isPending && state.status !== 'unknown' && !flagged && !unresolved) {
    const confirmedBid = state.status === 'confirmed' && artifact.side === 'BID';
    const text = [
      product, artifact.delivery_point, t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) }),
      confirmedBid ? t('fills.limit', { price: limitPrice }) : limitPrice,
    ].join(' · ');
    const summary = (
      <span className="inline-flex max-w-[90%] flex-wrap items-center gap-2 align-middle">
        {statusBadge}
        <span className="font-medium">{text}</span>
      </span>
    );
    if (readBid && account?.active && confirmedBid && !paused && !conflict && state.order_id && event?.id && event.thread_id) {
      const key = JSON.stringify([account.id, event.thread_id, event.id, artifact.proposal_id, state.order_id,
        artifact.market_product, artifact.delivery_point, artifact.availability_window, artifact.quantity_mt, artifact.limit_price_usd]);
      return (
        <BidRecord key={key} read={readBid} card={artifact} thread={event.thread_id} event={event.id}
          order={state.order_id} placedHere={justConfirmed} pulse={pulse} summary={summary} onOpen={() => setOpened(true)}>
          {body}
        </BidRecord>
      );
    }
    return (
      <details data-testid="artifact-order-proposal" className={`desk-artifact ${pulse}`}
        onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
        <summary className="cursor-pointer text-xs">{summary}</summary>
        <div className="mt-2">{body}</div>
      </details>
    );
  }
  return (
    <ArtifactFrame testId="artifact-order-proposal" title={title} badge={statusBadge} className={compact ? 'desk-order-draft' : pulse}>
      {body}
    </ArtifactFrame>
  );
};
