import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskEvent, DeskProposal, LadderProposalArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal, sumDecimals, sumLadderValueUsd } from '../../format';
import { usePendingOrderAction } from '../../hooks/useDeskLive';
import { DeskReloadOwner, forgetLadder, rememberLadder } from '../../hooks/pendingTurn';
import { applyConfirmResult } from '../../ladderResult';
import { applyStoredStatus } from '../../ladderStatus';
import { ConfirmNotSentError, actionErrorKey, observeListedOrders, useDeskActions, watchApprovalPage } from '../DeskActionsContext';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  SideBadge,
  StatusBadge,
  TermList,
  cellClass,
  headerCellClass,
  numberCellClass,
  primaryButtonClass,
  tableClass,
} from './cardParts';
import './LadderProposalCard.css';

/** The server caps a ladder at 24 rows; the card never shows more. */
export const MAX_LADDER_ROWS = 24;

// An unanswered request may have placed an order. Only these failures rule it out.
const NOT_PLACED_CODES = new Set(['ORDER_REFUSED', 'PROPOSAL_EXPIRED', 'PROPOSAL_CHANGED']);

interface ConfirmSummary {
  confirmed: number;
  failed: string[];
}

/** A ladder of draft orders across windows, confirmed together with per-row results. */
export const LadderProposalCard: React.FC<{ artifact: LadderProposalArtifact; event?: DeskEvent }> = ({ artifact, event }) => {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const { confirmLadder, refreshLadder, ladderStatus, paused } = useDeskActions();
  const ladderGroupId = artifact.ladder_group_id;
  const artifactRows = useMemo(() => artifact.rows.slice(0, MAX_LADDER_ROWS), [artifact.rows]);
  // The rows, the "status unknown" guard and the running confirm-all live in
  // the shared store, so a card mounted again after a tab switch keeps them.
  const readStatus = useCallback(() => ladderStatus.get(ladderGroupId), [ladderStatus, ladderGroupId]);
  const storedStatus = useSyncExternalStore(ladderStatus.subscribe, readStatus);
  // Tracked, the ladder also takes the status changes that the live feed
  // reports before anyone confirms it here, such as a row confirmed elsewhere.
  useLayoutEffect(() => {
    ladderStatus.track(ladderGroupId, artifactRows, artifact);
  }, [ladderStatus, ladderGroupId, artifactRows, artifact]);
  const rows = storedStatus?.rows ?? artifactRows;
  const checking = storedStatus?.reviewCheck === 'running';
  const statusUnknown = (storedStatus?.statusUnknown && !storedStatus.reviewCheck) || rows.length !== artifact.draft_count
    || artifactRows.length !== artifact.rows.length || new Set(rows.map((row) => row.proposal_id)).size !== rows.length
    || rows.some((row) => row.status === 'unknown');
  // True also when an earlier mount of this card started the confirm-all.
  const rowAction = usePendingOrderAction(rows.filter(row => row.status === 'pending').map(row => row.proposal_id));
  const confirmRunning = Boolean(storedStatus?.inFlight || rowAction);
  const [reviewGroup, setReviewGroup] = useState<string | null>(null);
  const dialogOpen = reviewGroup === ladderGroupId;
  // A receipt can change the remaining orders while the dialog is open.
  // Return to the updated card before checking the smaller set.
  useLayoutEffect(() => {
    if (storedStatus?.reviewCheck === 'needed') setReviewGroup(null);
  }, [storedStatus?.reviewCheck]);
  const [busy, setBusy] = useState(false);
  const [placement, setPlacement] = useState<'started' | 'slow' | null>(null);
  const progress = useRef<HTMLParagraphElement>(null);
  // Signing and status checks can also be slow. Only an authorized placement
  // that is still running may offer to continue outside the dialog.
  useEffect(() => {
    if (placement !== 'started') return;
    const timer = setTimeout(() => setPlacement(state => state === 'started' ? 'slow' : state), 4_000);
    return () => clearTimeout(timer);
  }, [placement]);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<ConfirmSummary | null>(null);

  /** The rows as the store holds them now, also after an await. */
  const currentRows = () => readStatus()?.rows ?? artifactRows;

  const product = formatMarketProduct(artifact.market_product);
  const pendingRows = rows.filter((row) => row.status === 'pending');
  const pendingCount = pendingRows.length;
  useLayoutEffect(() => {
    if (storedStatus?.interrupted && !pendingCount && !statusUnknown && account?.active) {
      forgetLadder(account.id, ladderGroupId);
    }
  }, [storedStatus, pendingCount, statusUnknown, account, ladderGroupId]);
  const confirmed = rows.filter(row => row.status === 'confirmed' || row.status === 'auto_executed').length;
  // Show matching receipts without changing the approved terms in the dialog.
  const shownRows = storedStatus?.progressRows ?? rows;
  const remaining = shownRows === rows ? pendingCount : shownRows.filter(row => row.status === 'pending').length;
  const placedCount = shownRows === rows ? confirmed : shownRows.filter(row => row.status === 'confirmed' || row.status === 'auto_executed').length;
  const progressText = storedStatus?.inFlight && placedCount > 0
    ? t('ladder.progress', { confirmed: placedCount, total: rows.length }) : null;
  // An empty replay attempted nothing. Retire the attempt count if another
  // device subsequently placed a row that this attempt reported as failed.
  const showSummary = summary && !rows.some(row => summary.failed.includes(row.proposal_id)
    && (row.status === 'confirmed' || row.status === 'auto_executed'));
  const statusMessage = () => {
    const counts = { confirmed, total: rows.length };
    const change = storedStatus?.termChange;
    const row = change && pendingRows.find((item) => item.proposal_id === change.proposalId);
    if (change && row) {
      const reason = t(`ladder.${change.field}Changed`, { window: row.availability_window });
      return confirmed ? t('ladder.partialChanged', { ...counts, reason }) : reason;
    }
    return confirmed && confirmed < rows.length ? t('ladder.partialUnknown', counts) : t('ladder.statusUnknown');
  };
  const recovery = useRef<HTMLDivElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const seekingOutcome = useRef<string | null>(null);

  // Move focus before the dialog's fallback returns it to the chat log.
  // Only a review or status check started here may reveal its recovery controls.
  useLayoutEffect(() => {
    if (busy || checking || dialogOpen || confirmRunning || seekingOutcome.current !== ladderGroupId) return;
    seekingOutcome.current = null;
    if (!statusUnknown || !refresh.current) return;
    if (document.activeElement !== document.body && !recovery.current?.contains(document.activeElement)) return;
    refresh.current.focus({ preventScroll: true });
    recovery.current?.scrollIntoView?.({ block: 'nearest' });
  }, [busy, checking, dialogOpen, confirmRunning, ladderGroupId, statusUnknown]);

  const title = artifact.side === 'BID' ? t('ladder.titleBid') : t('ladder.titleAsk');

  /** Reads the stored proposals of the ladder, or null when the read fails. */
  const readStoredProposals = async (): Promise<DeskProposal[] | null> => {
    try {
      return await refreshLadder(ladderGroupId);
    } catch {
      return null;
    }
  };

  const confirmAll = async () => {
    if (paused || statusUnknown || readStatus()?.statusUnknown) return;
    // The claim is taken before the request starts, and the store refuses a
    // second one, so no other mount of this card can send the same rows again.
    const reviewed = currentRows();
    const claim = ladderStatus.beginConfirm(ladderGroupId, reviewed);
    if (!claim) {
      setReviewGroup(null);
      return;
    }
    seekingOutcome.current = ladderGroupId;
    setBusy(true);
    setErrorKey(null);
    setSummary(null);
    let page: ReturnType<typeof watchApprovalPage> | undefined;
    try {
      const result = await confirmLadder(ladderGroupId, () => {
        // After signing, immediately before the single group request.
        if (event?.kind === 'assistant_turn' && account?.active) {
          page = watchApprovalPage({ threadId: event.thread_id, eventId: event.id });
          rememberLadder(account.id, event.thread_id, event.id, ladderGroupId);
        }
        setPlacement('started');
        return page;
      }).finally(() => setPlacement(null));
      const confirmedRows = applyConfirmResult(artifact, reviewed, result);
      if (!confirmedRows) throw new Error('The ladder result does not match the reviewed orders.');
      if (claim.finish({ rows: confirmedRows, statusUnknown: false }) && page && !page.leaving && account?.active) {
        forgetLadder(account.id, ladderGroupId);
      }
      if (result.rows.length) setSummary({
        confirmed: result.confirmed_count,
        failed: result.rows.filter(row => row.status === 'failed').map(row => row.proposal_id),
      });
    } catch (error) {
      setErrorKey(actionErrorKey(error));
      if (error instanceof ConfirmNotSentError) {
        // A failure before the request was sent, such as a closed passkey
        // prompt, placed nothing.
        claim.release();
      } else if (page?.leaving) {
        // A departing document cannot verify this write. Leave the marker for reload.
        claim.finish({ rows: reviewed, statusUnknown: true });
      } else {
        // Any other failure, such as a timeout or a dropped connection, can
        // come after the server placed some orders: read the stored status
        // before another confirmation, so a retry never shows the terms of
        // rows that are already placed. On a failed read, the status stays
        // unknown.
        const proposals = await readStoredProposals();
        const rowsBefore = currentRows();
        const refreshed = proposals && applyStoredStatus(artifact, rowsBefore, proposals);
        const accepted = claim.finish(refreshed ?? { rows: rowsBefore, statusUnknown: true });
        // The Orders tab may already have refreshed from a stale list.
        if (accepted && proposals && refreshed && !refreshed.statusUnknown) observeListedOrders(proposals);
      }
    } finally {
      page?.stop();
      setBusy(false);
      setReviewGroup(null);
    }
  };

  /** Reads the stored status again after a confirm-all whose outcome is unknown. */
  const retryRefresh = async () => {
    // Disabling Refresh during the read can also leave focus on the body.
    seekingOutcome.current = ladderGroupId;
    setBusy(true);
    setErrorKey(null);
    // Start the read immediately before the request: the store ignores the
    // response if the ladder changed, or got a newer list, while it was on
    // its way.
    const read = ladderStatus.beginRead();
    const proposals = await readStoredProposals();
    if (proposals) {
      const interrupted = readStatus()?.interrupted;
      ladderStatus.applyProposals(proposals, read, ladderGroupId);
      if (interrupted && readStatus()?.statusUnknown === false) observeListedOrders(proposals);
    }
    setBusy(false);
  };

  const openReview = async () => {
    const current = readStatus();
    if (paused || current?.inFlight || current?.reviewCheck === 'running') return;
    if (current?.reviewCheck === 'needed') {
      const finish = ladderStatus.beginReviewCheck(ladderGroupId);
      if (!finish) return;
      await retryRefresh();
      if (!finish()) return;
    }
    if (readStatus()?.statusUnknown) return;
    setErrorKey(null);
    setReviewGroup(ladderGroupId);
  };

  const marketTerms = [
    { label: t('terms.product'), value: product },
    { label: t('terms.deliveryPoint'), value: artifact.delivery_point },
    { label: t('ladder.priceStep'), value: formatUsdDecimal(artifact.price_step_usd) },
  ];
  const terms = [
    ...marketTerms,
    { label: t('ladder.draftCount'), value: artifact.draft_count },
    {
      label: t('ladder.totalQuantity'),
      value: t('terms.quantityMt', { quantity: formatDecimal(artifact.total_quantity_mt) }),
    },
    { label: t('terms.totalValue'), value: formatUsdDecimal(artifact.total_value_usd) },
  ];
  // The dialog describes only the orders it places: after a partial success,
  // the pending rows, not the whole ladder.
  const pendingQuantity = sumDecimals(pendingRows.map((row) => row.quantity_mt));
  const pendingTerms = [
    ...marketTerms,
    { label: t('ladder.pendingOrders'), value: pendingCount },
    {
      label: t('ladder.pendingQuantity'),
      value: pendingQuantity === null ? '—' : t('terms.quantityMt', { quantity: formatDecimal(pendingQuantity) }),
    },
    {
      label: t('ladder.pendingValue'),
      value: formatUsdDecimal(sumLadderValueUsd(pendingRows)),
    },
  ];

  return (
    <ArtifactFrame
      testId="artifact-ladder-proposal"
      title={title}
      badge={<SideBadge side={artifact.side} />}
    >
      <TermList terms={terms} />
      {artifact.compliance_profile_label && (
        <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-900
          dark:bg-emerald-950/60 dark:text-emerald-100">
          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
          {t('proposal.complianceProfile', { label: artifact.compliance_profile_label })}
        </p>
      )}
      <div className="desk-ladder desk-ladder-orders mt-2 max-h-80 overflow-auto">
        <table className={tableClass}>
          <thead>
            <tr>
              <th scope="col" className={headerCellClass}>{t('terms.window')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('terms.quantity')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('terms.limitPrice')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('ladder.value')}</th>
              <th scope="col" className={headerCellClass}>{t('ladder.status')}</th>
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row) => (
              <tr key={row.proposal_id} data-testid="ladder-row" data-status={row.status}>
                <td className={cellClass}>{row.availability_window}</td>
                <td className={numberCellClass} data-label={t('terms.quantity')}>{formatDecimal(row.quantity_mt)}</td>
                <td className={numberCellClass} data-label={t('terms.limitPrice')}>{formatUsdDecimal(row.limit_price_usd)}</td>
                <td className={numberCellClass} data-label={t('ladder.value')}>{formatUsdDecimal(row.value_usd)}</td>
                <td className={cellClass}>
                  <StatusBadge status={row.status} />
                  {row.status === 'pending' && (row.error_code || row.error_message) && (
                    <span className="mt-0.5 block text-xs text-red-700 dark:text-red-300">
                      {t(NOT_PLACED_CODES.has(row.error_code ?? '') ? 'ladder.rowNotPlaced' : 'ladder.rowUnknown')}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {summary && showSummary && (
        <p role="status" className="mt-2 text-xs font-medium">
          {t('ladder.result', { confirmed: summary.confirmed, failed: summary.failed.length })}
        </p>
      )}
      {confirmRunning && (
        <p ref={progress} tabIndex={-1} role="status" className="mt-2 text-xs font-medium">
          {progressText ?? t(storedStatus?.inFlight ? 'ladder.confirming' : rowAction === 'discard' ? 'actions.discarding' : 'actions.placing')}
        </p>
      )}
      <div ref={recovery} data-testid="ladder-recovery" data-desk-ladder={ladderGroupId} className="scroll-mb-14">
        {storedStatus?.interrupted && !statusUnknown && remaining > 0 && !confirmRunning && (
          <p role="status" className="mt-2 text-xs font-medium">{t('ladder.mayStillPlace')}</p>
        )}
        {statusUnknown && (
          <p role="alert" className="mt-2 text-balance text-xs font-medium text-amber-800 dark:text-amber-200">
            {statusMessage()}
          </p>
        )}
        {remaining > 0 && (
          <div className="mt-3 flex justify-end gap-2">
            {statusUnknown && (
              <button
                ref={refresh}
                data-testid="ladder-refresh"
                type="button"
                className={`${primaryButtonClass} desk-ladder-refresh`}
                disabled={busy || confirmRunning}
                onClick={() => void retryRefresh()}
              >
                {t('ladder.refreshStatus')}
              </button>
            )}
            <button
              type="button"
              className={statusUnknown ? 'desk-action desk-ladder-locked' : primaryButtonClass}
              disabled={paused || busy || checking || confirmRunning || statusUnknown}
              onClick={() => void openReview()}
            >
              {statusUnknown && <Lock aria-hidden="true" className="shrink-0" size={14} />}
              {checking ? t('session.loading') : t('ladder.reviewOrders', { count: remaining })}
            </button>
          </div>
        )}
      </div>
      {!dialogOpen && !confirmRunning && !statusUnknown && confirmed < rows.length && (
        <ErrorText message={errorKey ? t(errorKey) : null} />
      )}
      {dialogOpen && pendingCount > 0 && (
        <ConfirmDialog
          title={t('ladder.confirmTitle', { count: pendingCount })}
          description={t('ladder.confirmDescription', { count: pendingCount })}
          confirmLabel={t('ladder.placeOrders', { count: pendingCount })}
          confirmDisabled={paused || statusUnknown || confirmRunning}
          busy={busy}
          background={placement === 'slow' ? {
            label: t('ladder.backToDesk'),
            message: progressText && remaining
              ? t('ladder.placingRest', { confirmed: placedCount, total: rows.length })
              : progressText ?? t('ladder.keepPlacing'),
            onHide: () => {
              seekingOutcome.current = null;
              setReviewGroup(null);
              progress.current?.focus({ preventScroll: true });
            },
          } : undefined}
          onCancel={() => setReviewGroup(null)}
          onConfirm={() => void confirmAll()}
        >
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <SideBadge side={artifact.side} />
            {title}
          </p>
          <TermList terms={pendingTerms} />
          <div className="desk-ladder mt-2 max-h-48 overflow-auto">
            <table className={tableClass} aria-label={t('ladder.pendingOrders')}>
              <thead>
                <tr>
                  <th scope="col" className={headerCellClass}>{t('terms.window')}</th>
                  <th scope="col" className={`${headerCellClass} text-right`}>{t('terms.quantity')}</th>
                  <th scope="col" className={`${headerCellClass} text-right`}>{t('terms.limitPrice')}</th>
                  <th scope="col" className={`${headerCellClass} text-right`}>{t('ladder.value')}</th>
                </tr>
              </thead>
              <tbody>
                {pendingRows.map((row) => (
                  <tr key={row.proposal_id} data-testid="ladder-pending-row">
                    <td className={cellClass}>{row.availability_window}</td>
                    <td className={numberCellClass}>{formatDecimal(row.quantity_mt)}</td>
                    <td className={numberCellClass}>{formatUsdDecimal(row.limit_price_usd)}</td>
                    <td className={numberCellClass}>{formatUsdDecimal(row.value_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ErrorText message={errorKey ? t(errorKey) : paused ? t('errors.paused') : statusUnknown ? statusMessage() : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};
