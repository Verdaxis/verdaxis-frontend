import React from 'react';
import { useTranslation } from 'react-i18next';
import { PortMapLink } from '../PortMapLink';
import { ChevronDown } from 'lucide-react';
import { positiveAmount, utcInstant } from '../../api/alertPrice';
import type { OfferTableArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { useAlertDraftApi, useCostActions } from '../DeskActionsContext';
import { marketTerms, MarketQuestion } from './MarketQuestion';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import {
  ArtifactFrame,
  ProvenanceBadge,
  cellClass,
  headerCellClass,
  numberCellClass,
  tableClass,
} from './cardParts';

// Reviewed fuels with standard offers. The planner skips FAME declarations
// and cannot retain a certified-only filter or more than eight named ports.
const costProducts = new Set(['BIO_METHANOL', 'E_METHANOL', 'BIO_ETHANOL', 'SYNTHETIC_ETHANOL']);

// Calendar liquidity is a dated observation. Preserve separate quantities
// and quote ages without implying a delivery schedule or an available fill.
function AnnualOffers({ artifact }: { artifact: OfferTableArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const { annual_screen: screen, availability_window: window, searched_points, market_product, rows } = artifact;
  const terms = marketTerms(market_product, window, searched_points);
  const year = Number(window.slice(0, 4));
  const expired = useDeadlinePassed(screen?.expires_at ? Date.parse(screen.expires_at) : undefined);
  const valid = screen && terms && window.endsWith('-CAL') && utcInstant(screen.as_of)
    && year > new Date(screen.as_of).getUTCFullYear()
    && Number.isInteger(screen.max_age_minutes) && screen.max_age_minutes >= 1 && screen.max_age_minutes <= 1440
    && (rows.length === 0 ? screen.expires_at === null
      : screen.expires_at != null && utcInstant(screen.expires_at) && Date.parse(screen.expires_at) > Date.parse(screen.as_of))
    && rows.every(row => row.provenance === 'LIVE' && row.executable && searched_points.includes(row.delivery_point)
      && positiveAmount(row.price_usd_per_mt) && positiveAmount(row.quantity_mt));
  if (!valid || !screen || !terms) return <p>{t('offers.calendarUnavailable')}</p>;
  const age = screen.max_age_minutes;
  const scope = age % 60 === 0 ? t('offers.ageHours', { count: age / 60 }) : t('offers.ageMinutes', { count: age });
  return (
    <section data-testid="artifact-offer-table" data-annual-screen="">
      <details className="desk-reply-detail">
        <summary>
          {t(rows.length ? 'offers.calendar' : 'offers.calendarEmpty', { year, product: terms.product })}
          {expired && <span className="text-xs font-normal">{t('offers.needsRefresh')}</span>}
          <ChevronDown size={16} aria-hidden />
        </summary>
        <div className="space-y-2 text-sm">
          <p>{terms.points} · {artifact.certified_only && <>{t('offers.certifiedOnly')} · </>}{scope}</p>
          {rows.length > 0 && <ul className="space-y-2 tabular-nums">
            {rows.map((row, i) => <li key={i}>
              {searched_points.length > 1 && <>{row.delivery_point} · </>}
              <strong>{t('offers.calendarQuote', {
                quantity: formatDecimal(row.quantity_mt), price: formatUsdDecimal(row.price_usd_per_mt),
              })}</strong>
              {row.certification_scheme && <span> · {row.certification_scheme}</span>}
            </li>)}
          </ul>}
          <p className="text-xs text-[var(--desk-muted)]">
            <time dateTime={screen.as_of}>{t('offers.asOf', { date: formatDateTime(screen.as_of, i18n.language) })}</time>
            {screen.expires_at && <> · <time dateTime={screen.expires_at}>
              {t(expired ? 'offers.validThrough' : 'offers.recheckBy', { date: formatDateTime(screen.expires_at, i18n.language) })}
            </time></>}
          </p>
          {year > new Date().getUTCFullYear() && artifact.certified_only === false
            && <MarketQuestion label={t('briefing.recheck', { year })}
              question={t('briefing.ask', { product: terms.product, port: terms.points, window })} />}
        </div>
      </details>
    </section>
  );
}

function CompareCosts({ artifact }: { artifact: OfferTableArtifact }) {
  const { t } = useTranslation('desk');
  const actions = useCostActions();
  const { market_product, availability_window, searched_points, rows } = artifact;
  if (!actions?.prepareReviewBid || !costProducts.has(market_product) || artifact.certified_only !== false
    || new Set(searched_points).size > 8
    || !rows.some(row => row.provenance === 'LIVE' && row.executable && searched_points.includes(row.delivery_point))) {
    return null;
  }
  // Available tonnes are a supplier's limit. Ask the buyer for their own
  // quantity and route, carrying only the validated search into the draft.
  const market = marketTerms(market_product, availability_window, searched_points);
  return market && <MarketQuestion label={t('marketChat.compareCost')} question={t('marketChat.costQuestion', {
    ...market, window: market.window === 'SPOT' ? t('marketChat.spot') : market.window,
  })} />;
}

// A price alert watches all spot offers at one port. A certified-only
// search would silently widen the scope. Never infer a bid from a user's role.
function WatchOffers({ artifact }: { artifact: OfferTableArtifact }) {
  const { t } = useTranslation('desk');
  const alerts = useAlertDraftApi();
  const [offer] = artifact.rows;
  if (!alerts || artifact.availability_window !== 'SPOT' || artifact.certified_only !== false
    || artifact.rows.length !== 1 || offer.provenance !== 'LIVE' || !offer.executable
    || !artifact.searched_points.includes(offer.delivery_point)) return null;
  const market = marketTerms(artifact.market_product, artifact.availability_window, [offer.delivery_point]);
  return market && <MarketQuestion label={t('marketChat.watch')} question={t('marketChat.watchOffers', market)} />;
}

const previewSize = 3;

/** Offers for one product and window across the searched delivery points. */
export const OfferTableCard: React.FC<{ artifact: OfferTableArtifact }> = ({ artifact }) => {
  if (artifact.annual_screen != null) return <AnnualOffers artifact={artifact} />;
  return <MarketOffers key={artifact.artifact_id} artifact={artifact} />;
};

function MarketOffers({ artifact }: { artifact: OfferTableArtifact }) {
  const { t } = useTranslation('desk');
  const [expanded, setExpanded] = React.useState(false);
  const tableId = React.useId();
  // The desk ranks offers. Keep the complete search for cost comparisons and alerts.
  const { rows } = artifact;
  const visible = expanded ? rows : rows.slice(0, previewSize);
  const sharedTerms = rows.every(row => row.delivery_point === rows[0].delivery_point
    && row.certification_scheme === rows[0].certification_scheme
    && row.executable === rows[0].executable && row.provenance === rows[0].provenance);
  const subtitle = t('offers.subtitle', {
    product: formatMarketProduct(artifact.market_product),
    window: artifact.availability_window,
  });

  const points = artifact.searched_points;
  // A single empty lookup has no rows, prices or controls to explain.
  // Preserve the searched market even when a voice caption has moved on.
  if (!rows.length && points.length === 1 && !artifact.region_alias_used && artifact.certified_only === false) {
    return <p data-testid="artifact-offer-table" className="text-sm text-[var(--desk-muted)]">
      <PortMapLink port={points[0]} /> · {subtitle} · {t('offers.none')}
    </p>;
  }
  const [prefix, suffix] = t('offers.searched', { points: '\uFFFC' }).split('\uFFFC');
  const broaden = artifact.certified_only && !artifact.rows.length
    && marketTerms(artifact.market_product, artifact.availability_window, artifact.searched_points);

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
        {prefix}
        {!rows.length && points.length <= 2 ? points.map((port, index) => (
          <React.Fragment key={index}>
            {index > 0 && ', '}<PortMapLink port={port} ports={points} />
          </React.Fragment>
        )) : points.join(', ')}
        {suffix}
        {artifact.region_alias_used && ` ${t('offers.regionAlias', { alias: artifact.region_alias_used })}`}
      </p>
      {artifact.rows.length === 0 ? (
        <>
          <p>{t('offers.empty')}</p>
          {broaden && <MarketQuestion label={t('marketChat.widen')} question={t('marketChat.allOffers', broaden)} />}
        </>
      ) : (
        <div className="desk-offers overflow-x-auto fade-edges-x">
          <table id={tableId} className={tableClass}>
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
              {visible.map((row, index) => (
                <tr
                  key={`${row.delivery_point}-${index}`}
                  data-shared-terms={sharedTerms && index > 0 && !row.is_cheapest ? true : undefined}
                  data-cheapest={row.is_cheapest ? 'true' : undefined}
                  className={row.is_cheapest ? 'bg-emerald-50 font-semibold dark:bg-emerald-950/40' : undefined}
                >
                  <td className={cellClass}>
                    {sharedTerms && index > 0 ? <span>{row.delivery_point}</span>
                      : <PortMapLink port={row.delivery_point} ports={artifact.searched_points} />}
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
                  <td data-unit={t('offers.columns.quantity')} className={numberCellClass}>{formatUsdDecimal(row.price_usd_per_mt)}</td>
                  <td data-volume={t('offers.columns.quantity')} className={numberCellClass}>{formatDecimal(row.quantity_mt)}</td>
                  <td data-cert={t('offers.columns.certification')} className={cellClass}>{row.certification_scheme ?? t('offers.noCertification')}</td>
                  <td className={cellClass}><ProvenanceBadge provenance={row.provenance} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > previewSize && (
        <button type="button" aria-expanded={expanded} aria-controls={tableId}
          className="desk-market-question w-full justify-center border-t border-[var(--desk-line)] text-sm"
          onClick={() => setExpanded(value => !value)}>
          {expanded ? t('offers.showLess') : t('offers.showAll', { count: rows.length })}
          <ChevronDown size={16} aria-hidden className={expanded ? 'rotate-180' : undefined} />
        </button>
      )}
      <div className="desk-cost-actions">
        <CompareCosts artifact={artifact} />
        <WatchOffers artifact={artifact} />
      </div>
    </ArtifactFrame>
  );
}
