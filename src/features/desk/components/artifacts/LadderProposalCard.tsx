import React, { useState } from 'react';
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
import { actionErrorKey, useDeskActions } from '../DeskActionsContext';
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
      return { ...row, error_message: outcome.error_message ?? null };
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
 * The rows with the status that the server stores now. Terms do not change
 * after a proposal is made, so only the status and the order move. Returns
 * null when the server's list does not include every row: the status of that
 * row is unknown.
 */
function applyStoredStatus(rows: LadderProposalRow[], proposals: DeskProposal[]): LadderProposalRow[] | null {
  const stored = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const refreshedRows: LadderProposalRow[] = [];
  for (const row of rows) {
    const proposal = stored.get(row.proposal_id);
    if (!proposal) return null;
    refreshedRows.push({
      ...row,
      status: proposal.status,
      order_id: proposal.order_id ?? row.order_id ?? null,
      error_message: proposal.status === 'pending' ? row.error_message : null,
    });
  }
  return refreshedRows;
}

/** The exact total of decimal strings, or a dash when a value is not a plain decimal. */
const formatTotal = (values: string[], format: (total: string) => string): string => {
  const total = sumDecimals(values);
  return total === null ? '—' : format(total);
};

/** A ladder of draft orders across windows, confirmed together with per-row results. */
export const LadderProposalCard: React.FC<{ artifact: LadderProposalArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { confirmLadder, refreshLadder } = useDeskActions();
  const [rows, setRows] = useState<LadderProposalRow[]>(() => artifact.rows.slice(0, MAX_LADDER_ROWS));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [summary, setSummary] = useState<ConfirmSummary | null>(null);
  // True when a confirm-all failed and the server's status of the rows could
  // not be read again. Another confirmation then waits for a refresh.
  const [statusUnknown, setStatusUnknown] = useState(false);

  const product = formatMarketProduct(artifact.market_product);
  const pendingRows = rows.filter((row) => row.status === 'pending');
  const pendingCount = pendingRows.length;
  const title = artifact.side === 'BID' ? t('ladder.titleBid') : t('ladder.titleAsk');

  /** Reads the stored status of every row. On failure, the status stays unknown. */
  const refreshStatus = async (currentRows: LadderProposalRow[]) => {
    let refreshedRows: LadderProposalRow[] | null = null;
    try {
      refreshedRows = applyStoredStatus(currentRows, await refreshLadder(artifact.ladder_group_id));
    } catch {
      // The status stays unknown; the card asks for a refresh below.
    }
    if (refreshedRows) setRows(refreshedRows);
    setStatusUnknown(refreshedRows === null);
  };

  const confirmAll = async () => {
    setBusy(true);
    setErrorKey(null);
    setSummary(null);
    try {
      const result = await confirmLadder(artifact.ladder_group_id);
      setRows((current) => applyConfirmResult(current, result));
      setSummary({ confirmed: result.confirmed_count, failed: result.failed_count });
    } catch (error) {
      setErrorKey(actionErrorKey(error));
      // A timeout or a dropped connection can come after the server placed
      // some orders. Read the stored status before another confirmation, so
      // a retry never shows the terms of rows that are already placed.
      await refreshStatus(rows);
    } finally {
      setBusy(false);
      setDialogOpen(false);
    }
  };

  const retryRefresh = async () => {
    setBusy(true);
    setErrorKey(null);
    await refreshStatus(rows);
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
                  {row.error_message && (
                    <span className="mt-0.5 block text-[10px] text-red-700 dark:text-red-300">{row.error_message}</span>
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
      {statusUnknown && (
        <p role="alert" className="mt-2 text-xs font-medium text-amber-800 dark:text-amber-200">
          {t('ladder.statusUnknown')}
        </p>
      )}
      {pendingCount > 0 && (
        <div className="mt-3 flex justify-end gap-2">
          {statusUnknown && (
            <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void retryRefresh()}>
              {t('ladder.refreshStatus')}
            </button>
          )}
          <button
            type="button"
            className={primaryButtonClass}
            disabled={busy || statusUnknown}
            onClick={() => {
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
