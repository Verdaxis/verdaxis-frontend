import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { BidExecution, OrderProposalArtifact } from '../../api/deskTypes';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { useBidExecution } from '../../hooks/useBidExecution';
import type { DeskActions } from '../DeskActionsContext';

const Match: React.FC<{ row: BidExecution }> = ({ row }) => {
  const { t, i18n } = useTranslation('desk');
  const quantity = formatDecimal(row.matched_quantity_mt);
  const average = formatUsdDecimal(row.average_price_usd_per_mt);
  const value = formatUsdDecimal(row.matched_value_usd);
  const pending = formatDecimal(row.pending_quantity_mt);
  const remaining = formatDecimal(row.remaining_quantity_mt);
  const closed = row.order_status === 'EXPIRED' || row.order_status === 'CANCELLED';

  return (
    <span data-testid="bid-execution" className="mt-2 block text-sm leading-snug tabular-nums [overflow-wrap:anywhere]">
      {row.trade_count > 0 && <>
        <strong className="block">{t(row.trade_count === 1 ? 'fills.single' : 'fills.average', { quantity, average })}</strong>
        <span className="block">{t('fills.fuel', { value })}
          {row.below_limit_usd && <> · {t('fills.below', { amount: formatUsdDecimal(row.below_limit_usd) })}</>}
        </span>
      </>}
      {/[1-9]/.test(pending) && <span className="block">{t('fills.pending', { pending })}</span>}
      {closed
        ? <span className="block">{t(row.order_status === 'EXPIRED' ? 'fills.expired' : 'fills.cancelled')}</span>
        : /[1-9]/.test(remaining) && <span className="block">{t('fills.open', { remaining })}</span>}
      <time dateTime={row.as_of} className="mt-1 block text-xs font-normal text-slate-600 dark:text-slate-400">
        {t('fills.asOf', { time: formatDateTime(row.as_of, i18n.language) })}
      </time>
    </span>
  );
};

/** Placement is permanent history. A buyer can inspect any matching activity
 * alongside it, even when the order has not finished matching. */
export const BidRecord: React.FC<React.PropsWithChildren<{
  read: NonNullable<DeskActions['readBid']>;
  card: OrderProposalArtifact;
  thread: string;
  event: string;
  order: string;
  placedHere: boolean;
  pulse: string;
  summary: React.ReactNode;
  onOpen: () => void;
}>> = ({ read, card, thread, event, order, placedHere, pulse, summary, onOpen, children }) => {
  const { t } = useTranslation('desk');
  const ref = useRef<HTMLDetailsElement>(null);
  const { value, busy, failed, refresh } = useBidExecution(ref, read, card, thread, event, order, placedHere);
  return (
    <details data-testid="artifact-order-proposal" ref={ref} className={`desk-artifact ${pulse}`}
      onToggle={event => { if (event.currentTarget.open) onOpen(); }}>
      <summary className="cursor-pointer text-xs">
        {summary}
        {value && <Match row={value} />}
      </summary>
      {(value || failed) && (
        <div className="flex flex-wrap items-center gap-x-3 text-xs">
          {failed && <span role="status">{t('fills.failed')}</span>}
          <button type="button" disabled={busy} onClick={refresh}
            className="min-h-11 font-semibold text-[var(--desk-accent)] disabled:opacity-60">
            {t(busy ? 'fills.busy' : 'fills.refresh')}
          </button>
        </div>
      )}
      <div className="mt-2">{children}</div>
    </details>
  );
};
