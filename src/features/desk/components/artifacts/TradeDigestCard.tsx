import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TradeDigestArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { ArtifactFrame, ProvenanceBadge, cellClass, headerCellClass, numberCellClass, tableClass } from './cardParts';
import './TradeDigestCard.css';

/** Trades in a period, with the user's own trades marked. */
export const TradeDigestCard: React.FC<{ artifact: TradeDigestArtifact }> = ({ artifact }) => {
  const { t, i18n } = useTranslation('desk');
  const locale = i18n.language;
  const period = t(`digest.periods.${artifact.period}`, { defaultValue: artifact.period });
  const end = formatDateTime(artifact.period_end, locale);
  const includesDemo = artifact.includes_demo_trades || artifact.trades.some((trade) => trade.provenance === 'DEMO');
  const shown = artifact.trades.length;
  const single = shown === 1 && artifact.trade_count === 1
    && artifact.total_quantity_mt === artifact.trades[0].quantity_mt
    && artifact.total_value_usd === artifact.trades[0].value_usd;
  const unit = t('digest.columns.quantity');

  return (
    <ArtifactFrame
      testId="artifact-trade-digest"
      title={t('digest.title', { period })}
      subtitle={artifact.period_start
        ? t('digest.range', { start: formatDateTime(artifact.period_start, locale), end })
        : t('digest.through', { end })}
    >
      <p className={single ? 'desk-digest-single mb-2 text-xs' : 'mb-2 text-xs'}>
        {artifact.total_value_usd
          ? t('digest.summaryWithValue', {
              trades: artifact.trade_count,
              quantity: formatDecimal(artifact.total_quantity_mt),
              value: formatUsdDecimal(artifact.total_value_usd),
            })
          : t('digest.summary', {
              trades: artifact.trade_count,
              quantity: formatDecimal(artifact.total_quantity_mt),
            })}
      </p>
      {includesDemo && (
        <p className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-200">{t('digest.includesDemo')}</p>
      )}
      {shown > 0 && shown < artifact.trade_count && (
        <p className="mb-1 text-xs text-slate-600 dark:text-slate-300">{t('digest.latestRows', { count: shown })}</p>
      )}
      {shown > 0 && (
        <div className="desk-digest overflow-x-auto fade-edges-x">
          <table className={tableClass}>
            <thead>
              <tr>
                <th scope="col" className={headerCellClass}>{t('digest.columns.time')}</th>
                <th scope="col" className={headerCellClass}>{t('digest.columns.market')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('digest.columns.price')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{unit}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('digest.columns.value')}</th>
              </tr>
            </thead>
            <tbody>
              {artifact.trades.map((trade, index) => (
                <tr key={`${trade.traded_at}-${index}`} data-yours={trade.is_yours ? 'true' : undefined}>
                  <td className={cellClass} data-trade-time>
                    <time dateTime={trade.traded_at}>{formatDateTime(trade.traded_at, locale)}</time>
                  </td>
                  <td className={cellClass} data-trade-market>
                    {formatMarketProduct(trade.market_product)} · {trade.delivery_point} · {trade.availability_window}
                    {trade.provenance === 'DEMO' && <> <ProvenanceBadge provenance="DEMO" /></>}
                    {trade.is_yours && (
                      <span className="ml-1.5 rounded bg-sky-100 px-1 py-0.5 text-[10px] font-semibold text-sky-900
                        dark:bg-sky-900/60 dark:text-sky-100">
                        {t('digest.yours')}
                      </span>
                    )}
                  </td>
                  <td className={numberCellClass} data-trade-price={unit}>{formatUsdDecimal(trade.price_usd_per_mt)}</td>
                  <td className={numberCellClass} data-trade-quantity={unit}>{formatDecimal(trade.quantity_mt)}</td>
                  <td className={numberCellClass} data-trade-value={t('digest.columns.value')}>{formatUsdDecimal(trade.value_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ArtifactFrame>
  );
};
