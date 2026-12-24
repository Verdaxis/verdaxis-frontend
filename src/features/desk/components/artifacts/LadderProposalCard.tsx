import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  DeskProposal,
  LadderConfirmResult,
  LadderProposalArtifact,
  LadderProposalRow,
} from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal, sumDecimals } from '../../format';
import { applyStoredStatus } from '../../ladderStatus';
import { ConfirmNotSentError, actionErrorKey, useDeskActions } from '../DeskActionsContext';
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
  secondaryButtonClass,
  tableClass,
} from './cardParts';

/** The server caps a ladder at 24 rows; the card never shows more. */
export const MAX_LADDER_ROWS = 24;

interface ConfirmSummary {
  confirmed: number;
  failed: number;
}

/**
 * The rows after a confirm-all. The refreshed ladder in the response is the
 * base, so a row that was confirmed or changed elsewhere, and so has no outcome
 * in this response, shows its current state. Each outcome of this confirm-all
 * is then applied on top: a failed row keeps its state and shows its error, so
 * a pending row can be retried.
 */
function applyConfirmResult(rows: LadderProposalRow[], result: LadderConfirmResult): LadderProposalRow[] {
  const refreshedRows = result.artifact?.rows;
  const baseRows = Array.isArray(refreshedRows) ? refreshedRows.slice(0, MAX_LADDER_ROWS) : rows;
  const outcomes = new Map(result.rows.map((outcome) => [outcome.proposal_id, outcome]));
  return baseRows.map((row) => {
    const outcome = outcomes.get(row.proposal_id);
    if (!outcome) return row;
    if (outcome.status === 'failed') {
      return { ...row, error_message: outcome.error_message ?? null, error_code: outcome.error_code ?? null };
    }
    return {
      ...row,
      status: 'confirmed',
      order_id: outcome.order_id ?? row.order_id ?? null,
      error_message: null,
    };
  });
}

/**
 * The codes that prove that no order exists for a row. Any other failure, such
 * as an order service that did not answer, leaves the outcome open.
 */
const NOT_PLACED_CODES = ['ORDER_REFUSED', 'PROPOSAL_EXPIRED', 'PROPOSAL_CHANGED'];

const rowErrorKey = (row: LadderProposalRow) => (
  NOT_PLACED_CODES.includes(row.error_code ?? '') ? 'ladder.rowNotPlaced' : 'ladder.rowUnknown'
);

/** The exact total of decimal strings, or a dash when a value is not a plain decimal. */
const formatTotal = (values: string[], format: (total: string) => string): string => {
  const total = sumDecimals(values);
  return total === null ? '—' : format(total);
};

/** A ladder of draft orders across windows, confirmed together with per-row results. */
export const LadderProposalCard: React.FC<{ artifact: LadderProposalArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { confirmLadder, refreshLadder, ladderStatus } = useDeskActions();
  const ladderGroupId = artifact.ladder_group_id;
  const [artifactRows] = useState<LadderProposalRow[]>(() => artifact.rows.slice(0, MAX_LADDER_ROWS));
  // The rows, the "status unknown" guard and the running confirm-all live in
  // the shared store, so a card mounted again after a tab switch keeps them.
  const readStatus = useCallback(() => ladderStatus.get(ladderGroupId), [ladderStatus, ladderGroupId]);
  const storedStatus = useSyncExternalStore(ladderStatus.subscribe, readStatus);
  // Tracked, the ladder also takes the status changes that the live feed
  // reports before anyone confirms it here, such as a row confirmed elsewhere.
  useEffect(() => {
    ladderStatus.track(ladderGroupId, artifactRows);
  }, [ladderStatus, ladderGroupId, artifactRows]);
  const rows = storedStatus?.rows ?? artifactRows;
  const statusUnknown = storedStatus?.statusUnknown ?? false;
  // True also when an earlier mount of this card started the confirm-all.
  const confirmRunning = storedStatus?.inFlight ?? false;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<ConfirmSummary | null>(null);

  /** The rows as the store holds them now, also after an await. */
  const currentRows = () => readStatus()?.rows ?? artifactRows;

  const product = formatMarketProduct(artifact.market_product);
  const pendingRows = rows.filter((row) => row.status === 'pending');
  const pendingCount = pendingRows.length;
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
    // The claim is taken before the request starts, and the store refuses a
    // second one, so no other mount of this card can send the same rows again.
    const claim = ladderStatus.beginConfirm(ladderGroupId, currentRows());
    if (!claim) {
      setDialogOpen(false);
      return;
    }
    setBusy(true);
    setErrorKey(null);
    setSummary(null);
    try {
      const result = await confirmLadder(ladderGroupId);
      claim.finish({ rows: applyConfirmResult(currentRows(), result), statusUnknown: false });
      setSummary({ confirmed: result.confirmed_count, failed: result.failed_count });
    } catch (error) {
      setErrorKey(actionErrorKey(error));
      if (error instanceof ConfirmNotSentError) {
        // A failure before the request was sent, such as a closed passkey
        // prompt, placed nothing.
        claim.release();
      } else {
        // Any other failure, such as a timeout or a dropped connection, can
        // come after the server placed some orders: read the stored status
        // before another confirmation, so a retry never shows the terms of
        // rows that are already placed. On a failed read, the status stays
        // unknown.
        const proposals = await readStoredProposals();
        const rowsBefore = currentRows();
        const refreshedRows = proposals ? applyStoredStatus(rowsBefore, proposals) : null;
        claim.finish({ rows: refreshedRows ?? rowsBefore, statusUnknown: refreshedRows === null });
      }
    } finally {
      setBusy(false);
      setDialogOpen(false);
    }
  };

  /** Reads the stored status again after a confirm-all whose outcome is unknown. */
  const retryRefresh = async () => {
    setBusy(true);
    setErrorKey(null);
    // Start the read immediately before the request: the store ignores the
    // response if the ladder changed, or got a newer list, while it was on
    // its way.
    const read = ladderStatus.beginRead();
    const proposals = await readStoredProposals();
    if (proposals) ladderStatus.applyProposals(proposals, read);
    setBusy(false);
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
  const pendingTerms = [
    ...marketTerms,
    { label: t('ladder.pendingOrders'), value: pendingCount },
    {
      label: t('ladder.pendingQuantity'),
      value: formatTotal(
        pendingRows.map((row) => row.quantity_mt),
        (total) => t('terms.quantityMt', { quantity: formatDecimal(total) }),
      ),
    },
    {
      label: t('ladder.pendingValue'),
      value: formatTotal(pendingRows.map((row) => row.value_usd), formatUsdDecimal),
    },
  ];

  return (
    <ArtifactFrame
      testId="artifact-ladder-proposal"
      title={title}
      subtitle={t('proposal.subtitle', { product, point: artifact.delivery_point })}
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
      <div className="mt-2 max-h-80 overflow-auto">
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
            {rows.map((row) => (
              <tr key={row.proposal_id} data-testid="ladder-row" data-status={row.status}>
                <td className={cellClass}>{row.availability_window}</td>
                <td className={numberCellClass}>{formatDecimal(row.quantity_mt)}</td>
                <td className={numberCellClass}>{formatUsdDecimal(row.limit_price_usd)}</td>
                <td className={numberCellClass}>{formatUsdDecimal(row.value_usd)}</td>
                <td className={cellClass}>
                  <StatusBadge status={row.status} />
                  {(row.error_message || (row.status === 'pending' && row.error_code)) && (
                    <span className="mt-0.5 block text-[10px] text-red-700 dark:text-red-300">{t(rowErrorKey(row))}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {summary && (
        <p role="status" className="mt-2 text-xs font-medium">
          {t('ladder.result', { confirmed: summary.confirmed, failed: summary.failed })}
        </p>
      )}
      {confirmRunning && (
        <p role="status" className="mt-2 text-xs font-medium">
          {t('ladder.confirming')}
        </p>
      )}
      {statusUnknown && (
        <p role="alert" className="mt-2 text-xs font-medium text-amber-800 dark:text-amber-200">
          {t('ladder.statusUnknown')}
        </p>
      )}
      {pendingCount > 0 && (
        <div className="mt-3 flex justify-end gap-2">
          {statusUnknown && (
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={busy || confirmRunning}
              onClick={() => void retryRefresh()}
            >
              {t('ladder.refreshStatus')}
            </button>
          )}
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy || confirmRunning || statusUnknown}
            onClick={() => {
              if (ladderStatus.get(ladderGroupId)?.inFlight) return;
              setErrorKey(null);
              setDialogOpen(true);
            }}
          >
            {t('ladder.confirmAll', { pending: pendingCount })}
          </button>
        </div>
      )}
      {!dialogOpen && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {dialogOpen && (
        <ConfirmDialog
          title={t('ladder.confirmTitle', { pending: pendingCount })}
          description={t('ladder.confirmDescription')}
          confirmLabel={t('ladder.placeOrders', { pending: pendingCount })}
          busy={busy}
          onCancel={() => setDialogOpen(false)}
          onConfirm={() => void confirmAll()}
        >
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <SideBadge side={artifact.side} />
            {title}
          </p>
          <TermList terms={pendingTerms} />
          <div className="mt-2 max-h-48 overflow-auto">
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
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};
