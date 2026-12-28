import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { positiveAmount, utcInstant } from '../../api/alertPrice';
import type { AnnualAvailability, DeskEvent, MorningBrief, ProactiveOpportunityArtifact } from '../../api/deskTypes';
import { isBriefId, type BriefReference } from '../../api/annualReply';
import { formatDecimal, formatUsdDecimal } from '../../format';
import { isMandateProduct } from './mandateTerms';
import { marketTerms, MarketQuestion } from './MarketQuestion';

function validMarket(row: MorningBrief['markets'][number]) {
  return row && typeof row.market_product === 'string' && typeof row.delivery_point === 'string'
    && marketTerms(row.market_product, 'SPOT', [row.delivery_point]) != null
    && [row.ask_usd_per_mt, row.bid_usd_per_mt].every(side => side === null || positiveAmount(side));
}

// Preserve custom notices and the original summary from earlier servers.
export function standardBrief(card: ProactiveOpportunityArtifact): MorningBrief | undefined {
  const b = card.morning_brief;
  if (!b || card.trigger_kind !== 'morning_brief' || card.headline !== 'Morning brief'
    || card.price_alert != null || card.savings_usd_per_mt != null || card.recommended_proposal_id != null
    || card.provenance !== 'LIVE'
    || ![b.pending_proposals, b.active_mandates, b.mandate_orders_today].every(n => Number.isSafeInteger(n) && n >= 0)
    || !Array.isArray(b.markets) || b.markets.length > 4 || !b.markets.every(validMarket)) return;
  const side = (name: string, price: string | null) => price ? `best live ${name} ${price} USD/t` : `no live ${name}`;
  const summary = [
    `${b.pending_proposals} pending proposals, ${b.active_mandates} active mandates, ${b.mandate_orders_today} mandate orders today.`,
    ...b.markets.map(row => `${row.market_product} at ${row.delivery_point}: `
      + `${side('offer', row.ask_usd_per_mt)}, ${side('bid', row.bid_usd_per_mt)}.`),
  ];
  if (card.summary === summary.join(' ')) return b;
}

// An annual window is an observation of available volume, never a schedule
// of liftings. Only carry canonical terms into a new, editable market check.
function annualTerms(a: AnnualAvailability) {
  if (!a || typeof a.market_product !== 'string' || !isMandateProduct(a.market_product)
    || typeof a.delivery_point !== 'string' || typeof a.availability_window !== 'string'
    || !positiveAmount(a.remaining_mt) || !positiveAmount(a.recorded_mt)
    || !Number.isInteger(a.delivery_months) || a.delivery_months < 3 || a.delivery_months > 12
    || ![a.period_start, a.period_end, a.observed_at, a.expires_at].every(utcInstant)) return;
  const observed = new Date(a.observed_at);
  const year = observed.getUTCFullYear();
  const month = observed.getUTCMonth();
  if (a.availability_window !== `${year + 1}-CAL` || Date.parse(a.period_start) !== Date.UTC(year - 1, month, 1)
    || Date.parse(a.period_end) !== Date.UTC(year, month, 1) || Date.parse(a.expires_at) <= observed.getTime()) return;
  return marketTerms(a.market_product, a.availability_window, [a.delivery_point]);
}

// Only a question at the end of the visible chat can give a short reply
// meaning. The server binds it to the buyer and reads fresh offers on Send.
export function briefReference(event?: DeskEvent, now = Date.now()): BriefReference | undefined {
  if (event?.kind !== 'proactive_card' || event.mode !== 'proactive' || !isBriefId(event.id)
    || !utcInstant(event.created_at) || event.artifacts.length !== 1) return;
  const [card] = event.artifacts;
  if (card.artifact_type !== 'proactive_opportunity' || !standardBrief(card)
    || event.content.text !== card.summary || !card.annual_availability) return;
  const terms = annualTerms(card.annual_availability);
  if (!terms) return;
  const year = terms.window.slice(0, 4);
  const observed = Date.parse(card.annual_availability.observed_at);
  const posted = Date.parse(event.created_at);
  const validUntil = Math.min(Date.UTC(Number(year), 0, 1), Math.min(observed, posted) + 86_400_000);
  if (Math.max(observed, posted) > now || now >= validUntil) return;
  return { id: event.id, product: terms.product, point: terms.points, year, validUntil };
}

export const AnnualReplyTarget = React.createContext<string | undefined>(undefined);

const AnnualNote: React.FC<{ snapshot: AnnualAvailability; ask?: boolean }> = ({ snapshot, ask }) => {
  const { t, i18n } = useTranslation('desk');
  const terms = annualTerms(snapshot);
  if (!terms) return null;
  const year = terms.window.slice(0, 4);
  const date = new Intl.DateTimeFormat(i18n.language, { timeZone: 'UTC', year: 'numeric', month: 'short' });
  const yearAhead = Number(year) > new Date().getUTCFullYear();
  return (
    <div className="my-1" data-testid="annual-availability">
      <p className="font-semibold">{t('briefing.availability', {
        year, product: terms.product, port: terms.points, size: formatDecimal(snapshot.remaining_mt),
      })}</p>
      <p>{t('briefing.history', {
        total: formatDecimal(snapshot.recorded_mt), months: snapshot.delivery_months,
        start: date.format(Date.parse(snapshot.period_start)), end: date.format(Date.parse(snapshot.period_end) - 1),
      })}</p>
      {yearAhead && (
        <>
          {ask && <p className="mt-1">{t('briefing.question', { year })}</p>}
          <MarketQuestion label={t('briefing.recheck', { year })}
            question={t('briefing.ask', { product: terms.product, port: terms.points, window: terms.window })} />
        </>
      )}
    </div>
  );
};

export const MorningBriefReply: React.FC<{
  brief: MorningBrief;
  annual?: AnnualAvailability | null;
  sent?: React.ReactNode;
  ask?: boolean;
}> = ({ brief, annual, sent, ask }) => {
  const { t } = useTranslation('desk');
  const highlight = annual && annualTerms(annual) ? annual : null;
  const activity = [
    brief.active_mandates > 0 && t('briefing.mandates', { count: brief.active_mandates }),
    brief.mandate_orders_today > 0 && t('briefing.orders', { count: brief.mandate_orders_today }),
  ].filter(Boolean).join(' · ');
  const marketLines = brief.markets.length > 0 && (
    <div className="space-y-1.5 text-sm">
      {!highlight && <h4 className="font-semibold">{t('briefing.markets')}</h4>}
      <ul className="space-y-2 tabular-nums">
        {brief.markets.map((row, i) => (
          <li key={i} className="flex flex-wrap justify-between gap-x-3">
            <span>{formatMarketProduct(row.market_product)} · {row.delivery_point}</span>
            <span>
              {row.ask_usd_per_mt ? t('briefing.offer', { price: formatUsdDecimal(row.ask_usd_per_mt) }) : t('briefing.noOffer')}
              {' · '}
              {row.bid_usd_per_mt ? t('briefing.bid', { price: formatUsdDecimal(row.bid_usd_per_mt) }) : t('briefing.noBid')}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <section data-testid="artifact-proactive-opportunity" className="space-y-1">
      <div className="desk-update-title">
        <h3>{t('briefing.title')}</h3>
        {sent}
      </div>
      {highlight && <AnnualNote snapshot={highlight} ask={ask} />}
      {brief.pending_proposals > 0 ? (
        <p>{t('briefing.pending', { count: brief.pending_proposals })}</p>
      ) : !highlight && !activity && <p>{t('briefing.empty')}</p>}
      {activity && <p>{activity}</p>}
      {marketLines && (highlight ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">{t('briefing.markets')}</summary>
          {marketLines}
        </details>
      ) : marketLines)}
    </section>
  );
};
