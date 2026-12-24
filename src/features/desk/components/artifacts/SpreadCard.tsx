import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SliceLevelSummary, SpreadSnapshotArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatUsdDecimal, formatUsdDifference } from '../../format';
import { ArtifactFrame, cellClass, headerCellClass, numberCellClass, tableClass } from './cardParts';

type LevelField = Exclude<keyof SliceLevelSummary, 'demo_status'>;

interface SpreadRow {
  field: LevelField;
  labelKey: string;
  difference?: string | null;
}

/** Slice A against slice B, level by level, with the exact differences from the server. */
export const SpreadCard: React.FC<{ artifact: SpreadSnapshotArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const rows: SpreadRow[] = [
    { field: 'best_bid_usd_per_mt', labelKey: 'spread.levels.bestBid', difference: artifact.best_bid_diff_usd },
    { field: 'best_ask_usd_per_mt', labelKey: 'spread.levels.bestAsk', difference: artifact.best_ask_diff_usd },
    { field: 'best_real_bid_usd_per_mt', labelKey: 'spread.levels.bestRealBid' },
    { field: 'best_real_ask_usd_per_mt', labelKey: 'spread.levels.bestRealAsk' },
    { field: 'benchmark_usd_per_mt', labelKey: 'spread.levels.benchmark', difference: artifact.benchmark_diff_usd },
    { field: 'bid_ask_spread_usd_per_mt', labelKey: 'spread.levels.bidAskSpread' },
  ];
  const sliceLabel = (point: string, window: string) => `${point} · ${window}`;

  return (
    <ArtifactFrame
      testId="artifact-spread"
      title={t('spread.title')}
      subtitle={formatMarketProduct(artifact.market_product)}
    >
      <div className="overflow-x-auto fade-edges-x">
        <table className={tableClass}>
          <thead>
            <tr>
              <th scope="col" className={headerCellClass}>{t('spread.level')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>
                {t('spread.sliceA', { slice: sliceLabel(artifact.point_a, artifact.window_a) })}
              </th>
              <th scope="col" className={`${headerCellClass} text-right`}>
                {t('spread.sliceB', { slice: sliceLabel(artifact.point_b, artifact.window_b) })}
              </th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('spread.difference')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.field} data-level={row.field}>
                <th scope="row" className={`${cellClass} font-normal`}>{t(row.labelKey)}</th>
                <td className={numberCellClass}>{formatUsdDecimal(artifact.slice_a[row.field])}</td>
                <td className={numberCellClass}>{formatUsdDecimal(artifact.slice_b[row.field])}</td>
                <td className={`${numberCellClass} font-semibold`}>
                  {row.difference === undefined ? '' : formatUsdDifference(row.difference)}
                </td>
              </tr>
            ))}
            <tr>
              <th scope="row" className={`${cellClass} font-normal`}>{t('spread.levels.dataStatus')}</th>
              <td className={`${cellClass} text-right`}>{t(`spread.demoStatus.${artifact.slice_a.demo_status}`)}</td>
              <td className={`${cellClass} text-right`}>{t(`spread.demoStatus.${artifact.slice_b.demo_status}`)}</td>
              <td className={cellClass} />
            </tr>
          </tbody>
        </table>
      </div>
      {artifact.missing_side && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          {t('spread.missingSide', { side: artifact.missing_side })}
        </p>
      )}
    </ArtifactFrame>
  );
};
