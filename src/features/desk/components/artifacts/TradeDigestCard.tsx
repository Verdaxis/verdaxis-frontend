import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TradeDigestArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { ArtifactFrame, cellClass, headerCellClass, numberCellClass, tableClass } from './cardParts';

/** Trades in a period, with the user's own trades marked. */
export const TradeDigestCard: React.FC<{ artifact: TradeDigestArtifact }> = ({ artifact }) => {
  const { t, i18n } = useTranslation('desk');
  const locale = i18n.language;

  return (
    <ArtifactFrame
      testId="artifact-trade-digest"
      title={t('digest.title', { period: artifact.period })}
      subtitle={t('digest.range', {
        start: formatDateTime(artifact.period_start, locale),
        end: formatDateTime(artifact.period_end, locale),
      })}
    >
      <p className="mb-2 text-xs">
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
      {artifact.trades.length > 0 && (
        <div className="overflow-x-auto fade-edges-x">
          <table className={tableClass}>
            <thead>
              <tr>
                <th scope="col" className={headerCellClass}>{t('digest.columns.time')}</th>
                <th scope="col" className={headerCellClass}>{t('digest.columns.market')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('digest.columns.price')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('digest.columns.quantity')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('digest.columns.value')}</th>
              </tr>
            </thead>
            <tbody>
              {artifact.trades.map((trade, index) => (
                <tr key={`${trade.traded_at}-${index}`} data-yours={trade.is_yours ? 'true' : undefined}>
                  <td className={cellClass}>{formatDateTime(trade.traded_at, locale)}</td>
                  <td className={cellClass}>
                    {formatMarketProduct(trade.market_product)} · {trade.delivery_point} · {trade.availability_window}
                    {trade.is_yours && (
                      <span className="ml-1.5 rounded bg-sky-100 px-1 py-0.5 text-[10px] font-semibold text-sky-900
                        dark:bg-sky-900/60 dark:text-sky-100">
                        {t('digest.yours')}
                      </span>
                    )}
                  </td>
                  <td className={numberCellClass}>{formatUsdDecimal(trade.price_usd_per_mt)}</td>
                  <td className={numberCellClass}>{formatDecimal(trade.quantity_mt)}</td>
                  <td className={numberCellClass}>{formatUsdDecimal(trade.value_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ArtifactFrame>
  );
};
