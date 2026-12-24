import React from 'react';
import { useTranslation } from 'react-i18next';
import type { OfferTableArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal } from '../../format';
import {
  ArtifactFrame,
  ProvenanceBadge,
  cellClass,
  headerCellClass,
  numberCellClass,
  tableClass,
} from './cardParts';

/** Offers for one product and window across the searched delivery points. */
export const OfferTableCard: React.FC<{ artifact: OfferTableArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const subtitle = t('offers.subtitle', {
    product: formatMarketProduct(artifact.market_product),
    window: artifact.availability_window,
  });

  return (
    <ArtifactFrame
      testId="artifact-offer-table"
      title={t('offers.title')}
      subtitle={subtitle}
      badge={artifact.certified_only ? (
        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-900
          dark:bg-emerald-900/60 dark:text-emerald-100">
          {t('offers.certifiedOnly')}
        </span>
      ) : undefined}
    >
      <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
        {t('offers.searched', { points: artifact.searched_points.join(', ') })}
        {artifact.region_alias_used && ` ${t('offers.regionAlias', { alias: artifact.region_alias_used })}`}
      </p>
      {artifact.rows.length === 0 ? (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('offers.empty')}</p>
      ) : (
        <div className="overflow-x-auto fade-edges-x">
          <table className={tableClass}>
            <thead>
              <tr>
                <th scope="col" className={headerCellClass}>{t('offers.columns.point')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('offers.columns.price')}</th>
                <th scope="col" className={`${headerCellClass} text-right`}>{t('offers.columns.quantity')}</th>
                <th scope="col" className={headerCellClass}>{t('offers.columns.certification')}</th>
                <th scope="col" className={headerCellClass}>{t('offers.columns.source')}</th>
              </tr>
            </thead>
            <tbody>
              {artifact.rows.map((row, index) => (
                <tr
                  key={`${row.delivery_point}-${index}`}
                  data-cheapest={row.is_cheapest ? 'true' : undefined}
                  className={row.is_cheapest ? 'bg-emerald-50 font-semibold dark:bg-emerald-950/40' : undefined}
                >
                  <td className={cellClass}>
                    <span>{row.delivery_point}</span>
                    {row.is_cheapest && (
                      <span className="ml-1.5 rounded bg-emerald-600 px-1 py-0.5 text-[10px] font-bold text-white">
                        {t('offers.cheapest')}
                      </span>
                    )}
                    {!row.executable && (
                      <span className="block text-[10px] font-normal text-slate-500 dark:text-slate-400">
                        {t('offers.notExecutable')}
                      </span>
                    )}
                  </td>
                  <td className={numberCellClass}>{formatUsdDecimal(row.price_usd_per_mt)}</td>
                  <td className={numberCellClass}>{formatDecimal(row.quantity_mt)}</td>
                  <td className={cellClass}>{row.certification_scheme ?? t('offers.noCertification')}</td>
                  <td className={cellClass}><ProvenanceBadge provenance={row.provenance} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ArtifactFrame>
  );
};
