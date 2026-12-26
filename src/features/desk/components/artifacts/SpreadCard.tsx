import React from 'react';
import { useTranslation } from 'react-i18next';
import type { SliceLevelSummary, SpreadSnapshotArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { compareDecimals, formatUsdDecimal, formatUsdDifference } from '../../format';
import { ArtifactFrame, cellClass, headerCellClass, numberCellClass, tableClass } from './cardParts';
import './SpreadCard.css';

const liveFields = {
  best_bid_usd_per_mt: 'best_real_bid_usd_per_mt',
  best_ask_usd_per_mt: 'best_real_ask_usd_per_mt',
  bid_ask_spread_usd_per_mt: 'real_bid_ask_spread_usd_per_mt',
} as const;

interface SpreadRow {
  field: keyof typeof liveFields | 'benchmark_usd_per_mt';
  label: 'bestBid' | 'bestAsk' | 'bidAskSpread' | 'benchmark';
  difference?: string | null;
}

type Level = string | null | undefined;
const equalLevels = (live: Level, headline: Level) =>
  live != null && headline != null && compareDecimals(live, headline) === 0;

function levels(slice: SliceLevelSummary, field: SpreadRow['field']) {
  const best = slice[field];
  if (field === 'benchmark_usd_per_mt') return { primary: best };
  // Older real-only snapshots omit the dedicated live spread. A mixed
  // book's headline spread can pair a demo bid with a live offer.
  if (slice.demo_status === 'REAL_ONLY') return { primary: slice[liveFields[field]] ?? best };
  if (slice.demo_status === 'EMPTY') return { primary: null };
  if (slice.demo_status === 'DEMO_ONLY') return { primary: null, withDemo: best };
  let primary = slice[liveFields[field]];
  if (field === 'bid_ask_spread_usd_per_mt') {
    const { best_real_bid_usd_per_mt: bid, best_real_ask_usd_per_mt: ask } = slice;
    if (bid == null || ask == null) primary = null;
    // A legacy mixed snapshot can have demo orders below both live levels.
    // Reuse its signed server spread only if neither top price changed.
    else if (primary === undefined && equalLevels(bid, slice.best_bid_usd_per_mt)
      && equalLevels(ask, slice.best_ask_usd_per_mt)) primary = best;
  }
  return { primary, withDemo: equalLevels(primary, best) ? null : best };
}

/** The server computes each signed difference as B minus A, in USD per MT. */
export const SpreadCard: React.FC<{ artifact: SpreadSnapshotArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const rows: SpreadRow[] = [
    { field: 'best_bid_usd_per_mt', label: 'bestBid', difference: artifact.best_bid_diff_usd },
    { field: 'best_ask_usd_per_mt', label: 'bestAsk', difference: artifact.best_ask_diff_usd },
    { field: 'bid_ask_spread_usd_per_mt', label: 'bidAskSpread' },
    { field: 'benchmark_usd_per_mt', label: 'benchmark', difference: artifact.benchmark_diff_usd },
  ];
  const price = (value: string | null | undefined) => (
    value == null
      ? <span className="font-normal text-slate-500 dark:text-slate-400">{t('spread.unavailable')}</span>
      : formatUsdDecimal(value)
  );
  const sliceLabel = (point: string, window: string) => `${point} · ${window}`;

  const labelA = t('spread.sliceA', { slice: sliceLabel(artifact.point_a, artifact.window_a) });
  const labelB = t('spread.sliceB', { slice: sliceLabel(artifact.point_b, artifact.window_b) });
  const units = t('spread.units');
  const differenceLabel = t('spread.difference');
  const title = t('spread.title');
  const subtitle = `${formatMarketProduct(artifact.market_product)} · ${units}`;

  return (
    <ArtifactFrame testId="artifact-spread" title={title} subtitle={subtitle}>
      <div className="desk-spread overflow-x-auto fade-edges-x">
        <table className={tableClass} aria-label={[title, subtitle, labelA, labelB].join(' · ')}>
          <thead>
            <tr>
              <th scope="col" className={headerCellClass}>{t('spread.level')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{labelA}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{labelB}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{differenceLabel}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ field, label, difference }) => {
              const a = levels(artifact.slice_a, field);
              const b = levels(artifact.slice_b, field);
              const separate = a.withDemo != null || b.withDemo != null;
              // Server B − A compares the headline levels, even on mixed books.
              const delta = difference === undefined ? '' : formatUsdDifference(difference);
              // The stacked comparison cannot rely on a cell spanning two rows.
              let comparison = differenceLabel;
              if (separate && difference) {
                const shared = !a.withDemo && a.primary ? t('spread.sliceA', { slice: formatUsdDecimal(a.primary) })
                  : !b.withDemo && b.primary ? t('spread.sliceB', { slice: formatUsdDecimal(b.primary) }) : null;
                if (shared) comparison = `${shared}\n${differenceLabel}`;
              }
              return (
                <React.Fragment key={field}>
                  <tr data-level={field}>
                    <th scope="row" data-units={units} className={`${cellClass} font-normal`}>{t(`spread.levels.${label}`)}</th>
                    <td data-source={labelA} className={numberCellClass} rowSpan={separate && !a.withDemo ? 2 : 1}>{price(a.primary)}</td>
                    <td data-source={labelB} className={numberCellClass} rowSpan={separate && !b.withDemo ? 2 : 1}>{price(b.primary)}</td>
                    <td data-source={differenceLabel} className={`${numberCellClass} font-semibold`}>{separate && delta ? '—' : delta}</td>
                  </tr>
                  {separate && (
                    <tr className="text-amber-800 dark:text-amber-200">
                      <th scope="row" data-units={units} className={`${cellClass} font-normal`}>{t(`spread.levels.${label}Demo`)}</th>
                      {a.withDemo && <td data-source={labelA} className={numberCellClass}>{price(a.withDemo)}</td>}
                      {b.withDemo && <td data-source={labelB} className={numberCellClass}>{price(b.withDemo)}</td>}
                      <td data-source={comparison} className={numberCellClass}>{delta}</td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
            <tr>
              <th scope="row" className={`${cellClass} font-normal`}>{t('spread.levels.dataStatus')}</th>
              <td data-source={labelA} className={`${cellClass} text-right`}>{t(`spread.demoStatus.${artifact.slice_a.demo_status}`)}</td>
              <td data-source={labelB} className={`${cellClass} text-right`}>{t(`spread.demoStatus.${artifact.slice_b.demo_status}`)}</td>
              <td className={cellClass} />
            </tr>
          </tbody>
        </table>
      </div>
    </ArtifactFrame>
  );
};
