import React, { useContext } from 'react';
import { ChevronDown, Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import type { DeskEvent } from '../../api/deskTypes';
import {
  type PortAsk, type PortBaseline, type PortComparisonArtifact, type PortComparisonEvidence, type PortComparisonTerms,
  type PortVoyage, samePortTerms, validPortBaseline,
} from '../../api/portComparison';
import { matchesPortAlert, matchesVoyage, portQuantityReviewed } from '../../api/portReply';
import { positiveGoal, type PortSavingsSnapshot } from '../../api/portSavings';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { useCostActions } from '../DeskActionsContext';
import { PriceDraftContext } from '../PriceDraftComparison';
import { alertLabel, bookingLabel, relatedBookingLabel } from '../voyages/bookingTime';
import { PortMapLink } from '../PortMapLink';
import { MarketQuestion } from './MarketQuestion';
import { PortSavingsAction } from './PortSavingsAction';
import { PortSavingsSummary } from './PortSavingsSummary';

/** A live call can show the structured result before its answer is saved.
 * Once the server's checked lead is present, DeskFeed supplies it verbatim. */
function ComparisonLead({ evidence }: { evidence: PortComparisonEvidence }) {
  const { t } = useTranslation('desk');
  const { terms, result } = evidence;
  const { planned_port: planned, alternate_port: alternate } = terms;
  if (!result) {
    const missing = [!evidence.planned && planned, !evidence.alternate && alternate].filter(Boolean).join(' / ');
    return <p>{t('portComparison.missing', { missing })}</p>;
  }
  const savings = compareDecimals(result.net_savings_usd, '0');
  const goal = positiveGoal(terms);
  const limit = result.max_alternate_ask_usd_per_mt;
  const decision = savings === 0 ? t('portComparison.tie', { planned, alternate }) : t('portComparison.cheaper', {
    port: savings === 1 ? alternate : planned,
    amount: formatUsdDecimal(result.net_savings_usd.replace(/^-/, '')),
  });
  const threshold = !limit ? t('portComparison.impossible', { alternate })
    : goal ? t('portComparison.target', { alternate, limit: formatUsdDecimal(limit), goal: formatUsdDecimal(goal) })
      : t('portComparison.gain', { alternate, limit: formatUsdDecimal(limit) });
  return <p>{decision} {threshold}</p>;
}

// Show the date once for a shared UTC day, including it again across midnight.
function stamp(value: string, observed?: string) {
  return value.slice(value.slice(0, 10) === observed?.slice(0, 10) ? 11 : 0, 19).replace('T', ' ');
}

function Quote({ port, planned, quote, delivery, delivered, total, observed, voyage }: {
  port: string;
  planned?: boolean;
  quote: PortAsk | null;
  delivery: string;
  delivered?: string;
  total?: string;
  observed: string;
  voyage?: PortVoyage;
}) {
  const { t, i18n } = useTranslation('desk');
  const time = (value: string, last = false) => voyage
    ? relatedBookingLabel(value, observed, voyage.timezone, i18n.language, true, Date.parse(observed))
    : stamp(value, observed) + (last ? ' UTC' : '');
  return (
    <li>
      <p className="font-semibold">
        {t(planned ? 'portComparison.planned' : 'portComparison.alternate', { port })}
        {total && <> · {t('portComparison.total', { amount: formatUsdDecimal(total) })}</>}
      </p>
      {quote ? (
        <>
          <p>{t('portComparison.offer', {
            price: formatUsdDecimal(quote.ask_usd_per_mt), size: formatDecimal(quote.available_mt),
          })}</p>
          <p className="text-[var(--desk-muted)]">{t('portComparison.times', {
            updated: time(quote.updated_at), expires: time(quote.expires_at, true),
          })}</p>
        </>
      ) : <p>{t('portComparison.noOffer')}</p>}
      <p>
        {t('portComparison.delivery', { fee: formatUsdDecimal(delivery) })}
        {delivered && <> · {t('portComparison.delivered', { rate: formatUsdDecimal(delivered) })}</>}
      </p>
    </li>
  );
}

/** This is an editable question, never a bid. Do not carry prices, totals,
 * or free-form commentary from an earlier check into a fresh market read. */
function Recheck({ terms, edit, standalone }: { terms: PortComparisonTerms; edit?: boolean; standalone?: boolean }) {
  const { t } = useTranslation('desk');
  const goal = positiveGoal(terms);
  const question = t('portComparison.ask', {
    product: terms.market_product === 'SYNTHETIC_ETHANOL' ? 'Synthetic Ethanol' : formatMarketProduct(terms.market_product),
    quantity: terms.quantity_mt, planned: terms.planned_port, alternate: terms.alternate_port,
    plannedDelivery: terms.planned_delivery_usd_per_mt, alternateDelivery: terms.alternate_delivery_usd_per_mt,
    fuel: terms.extra_fuel_usd, fees: terms.extra_port_fees_usd, hours: terms.extra_hours, hourly: terms.hourly_cost_usd,
    goal: goal ? t('portComparison.askTarget', { goal }) : t('portComparison.askGain'),
  });
  return <MarketQuestion label={t(standalone ? 'portComparison.standalone' : edit ? 'portComparison.edit' : 'portComparison.recheck')} question={question} />;
}

function ComparisonBasis({ comparison }: { comparison: PortComparisonEvidence }) {
  const { t } = useTranslation('desk');
  return <p className="text-sm text-[var(--desk-muted)]">
    {t(comparison.result ? 'portComparison.basis' : 'portComparison.incomplete', {
      quantity: formatDecimal(comparison.terms.quantity_mt), product: formatMarketProduct(comparison.terms.market_product),
    })}
  </p>;
}

function QuoteDetails({ comparison, latest, edit, linked, alert, baseline, historical, voyage, priorLead }: {
  comparison: PortComparisonEvidence; latest?: boolean; edit?: boolean; linked?: boolean;
  alert?: boolean; baseline?: PortBaseline; historical?: boolean; voyage?: PortVoyage;
  priorLead?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation('desk');
  const time = (value: string, reference?: string) => voyage
    ? alertLabel(value, voyage.timezone, i18n.language, true) : stamp(value, reference) + ' UTC';
  const { terms, result, as_of: observed, planned, alternate } = comparison;
  const goal = positiveGoal(terms);
  // The comparison can age out before either seller withdraws an offer.
  // Keep its effective cutoff separate from the watch and the recheck window.
  const voyageNotice = alert && voyage;
  const until = !historical && !voyageNotice && planned && alternate ? Math.min(
    Date.parse(planned.expires_at), Date.parse(alternate.expires_at),
  ) : undefined;
  const expired = useDeadlinePassed(until);
  const summary = priorLead ? t('portVoyage.earlier', { quantity: formatDecimal(terms.quantity_mt) })
    : alert && !voyageNotice ? t(expired || historical ? 'portSavings.earlier' : 'portSavings.atAlert')
    : t(latest ? 'portSavings.source' : historical ? 'portComparison.earlier' : 'portComparison.source');
  const ask = (price: string | null) => price == null ? t('portSavings.noFull')
    : t('portSavings.unit', { price: formatUsdDecimal(price) });
  return <>
    {until != null && planned && alternate && (
      <p data-testid="port-fuel-offers" className="basis-full py-1 text-sm tabular-nums">
        <span className="flex flex-wrap gap-x-4 font-semibold">
          <span><PortMapLink port={terms.planned_port} ports={[terms.alternate_port]} /> {ask(planned.ask_usd_per_mt)}</span>
          <span><PortMapLink port={terms.alternate_port} ports={[terms.planned_port]} /> {ask(alternate.ask_usd_per_mt)}</span>
        </span>
        <span className="text-[var(--desk-muted)]">{expired ? t('portComparison.outdated')
          : t('portComparison.validUntil', { time: time(new Date(until).toISOString(), observed) })}</span>
      </p>
    )}
    {!historical && !voyageNotice && (!planned || !alternate) && (
      <p><PortMapLink port={terms.planned_port} ports={[terms.alternate_port]} /> · <PortMapLink port={terms.alternate_port} ports={[terms.planned_port]} /></p>
    )}
    <details className="desk-reply-detail">
      <summary>{summary}{historical && !priorLead && <span className="sr-only">
        {t('voyages.volume', { amount: formatDecimal(terms.quantity_mt) })} · {formatMarketProduct(terms.market_product)}
      </span>}<ChevronDown size={16} aria-hidden /></summary>
      <div className="space-y-2 pb-1 tabular-nums">
        {priorLead}
        {(alert || historical) && <ComparisonBasis comparison={comparison} />}
        {voyageNotice && <p>{t('portVoyage.cutoff', {
          time: alertLabel(voyageNotice.cutoff_at, voyageNotice.timezone, i18n.language,
            Date.parse(voyageNotice.cutoff_at) % 60_000 >= 1000),
        })}</p>}
        {voyage && !alert && <p>{voyage.vessel} · {t('portVoyage.cutoff', {
          time: bookingLabel(voyage.cutoff_at, voyage.timezone, i18n.language, Date.parse(voyage.cutoff_at) % 60_000 >= 1000),
        })} {!priorLead && t('portVoyage.ends')}</p>}
        {historical && edit && <Recheck terms={terms} standalone={linked} />}
        {baseline && <p>
          {t('portSavings.whenSet', {
            time: time(baseline.as_of), planned: terms.planned_port, plannedAsk: ask(baseline.planned_ask_usd_per_mt),
            alternate: terms.alternate_port, alternateAsk: ask(baseline.alternate_ask_usd_per_mt),
          })}
          {baseline.net_savings_usd != null && <> {t('portSavings.priorSavings', {
            amount: formatUsdDecimal(baseline.net_savings_usd),
          })}</>}
        </p>}
        <p className="text-[var(--desk-muted)]">
          {t('portComparison.book', { time: time(observed), minutes: comparison.max_age_minutes })}
        </p>
        <ul className="space-y-2">
          <Quote port={terms.planned_port} planned quote={comparison.planned} voyage={voyage}
            observed={observed} delivery={terms.planned_delivery_usd_per_mt}
            delivered={result?.planned_delivered_usd_per_mt} total={result?.planned_total_usd} />
          <Quote port={terms.alternate_port} quote={comparison.alternate} voyage={voyage}
            observed={observed} delivery={terms.alternate_delivery_usd_per_mt}
            delivered={result?.alternate_delivered_usd_per_mt} total={result?.alternate_total_usd} />
        </ul>
        <p>
          {t('portComparison.deviation', {
            fuel: formatUsdDecimal(terms.extra_fuel_usd), fees: formatUsdDecimal(terms.extra_port_fees_usd),
            hours: formatDecimal(terms.extra_hours), hourly: formatUsdDecimal(terms.hourly_cost_usd),
          })}
          {result && <> {t('portComparison.deviationTotal', {
            time: formatUsdDecimal(result.time_cost_usd), total: formatUsdDecimal(result.deviation_cost_usd),
          })}</>}
        </p>
        {goal && <p>{t('portComparison.goal', { goal: formatUsdDecimal(goal) })}</p>}
        {!historical && edit && <Recheck terms={terms} edit standalone={linked} />}
      </div>
    </details>
  </>;
}

function CheckAgain({ send }: { send: () => void }) {
  const { t } = useTranslation('desk');
  return <button type="button" className="desk-market-question" data-port-send=""
    aria-description={t('portComparison.sendHint')} onClick={send}>
    <Send aria-hidden size={16} />{t('portComparison.recheck')}
  </button>;
}

function ComparisonBody({ comparison, editable, card, historical }: {
  comparison: PortComparisonEvidence; editable: boolean; card?: PortComparisonArtifact; historical: boolean;
}) {
  const { terms } = comparison;
  const prefill = useContext(PriceQuestionContext);
  const recheck = useCostActions()?.portRecheck;
  const current = card && recheck?.card === card && !recheck.alert ? recheck : undefined;
  const expired = useDeadlinePassed(current?.deadline);
  const direct = !historical && editable && prefill && !expired && current;
  return <>
    {!historical && <ComparisonBasis comparison={comparison} />}
    <div className="desk-cost-actions desk-port-actions text-sm">
      <QuoteDetails comparison={comparison} historical={historical} voyage={card?.voyage}
        edit={historical ? editable : !!direct} linked={card?.voyage_linked} />
      {direct ? <CheckAgain send={direct.send} />
        : !historical && editable && <Recheck terms={terms} standalone={card?.voyage_linked} />}
    </div>
  </>;
}

function checkedComparison(row: DeskEvent) {
  if (row.kind !== 'assistant_turn' || !['type', 'dictate', 'call'].includes(row.mode)
    || (row.turn_state != null && row.turn_state !== 'completed') || row.content.stopped
    || row.content.guard?.replaced || row.artifacts.length !== 1) return;
  const card = row.artifacts[0];
  if (card.artifact_type === 'port_comparison') return card;
}

/** A dated observation. Rechecking always uses today's book. */
export function PortSavingsNotice({ snapshot, event }: { snapshot: PortSavingsSnapshot; event?: DeskEvent }) {
  const source = useContext(PriceDraftContext);
  const actions = useCostActions();
  const prefill = useContext(PriceQuestionContext);
  const recheck = actions?.portRecheck;
  const expired = useDeadlinePassed(recheck?.alert === snapshot ? recheck.deadline : undefined);
  const editable = !!actions?.prepareReviewBid && !actions.sending;
  const direct = editable && prefill && !expired && recheck?.alert === snapshot && recheck;
  const { comparison, voyage } = snapshot;
  const { result, terms } = comparison;
  if (source?.role !== 'BUYER' || !result?.meets_target) return null;
  const baseline = validPortBaseline(snapshot.baseline, comparison) ? snapshot.baseline : undefined;
  // Once the same trip has been checked again, its latest reply owns the
  // prices and action. Keep the alert and its original evidence in history.
  // Feed and thread sequences are independent, so compare observation times.
  const index = event ? source.events.indexOf(event) : -1;
  const updated = index >= 0 && source.events.some((row, i) => {
    // A delayed alert can be inserted after a more recent named check.
    // Compare the observation times even when delivery order differs.
    if ((!voyage && i <= index) || row.thread_id !== source.threadId) return false;
    const newer = checkedComparison(row);
    return !!newer && matchesVoyage(newer, voyage) && Date.parse(newer.comparison.as_of) > Date.parse(comparison.as_of)
      && samePortTerms(newer.comparison.terms, terms);
  });
  const reviewed = !updated && index >= 0 && !!voyage && !!source.threadId
    && portQuantityReviewed(source.events, source.threadId, comparison, voyage);
  const historical = updated || reviewed;
  return (
    <section data-testid="port-savings-notice" className="w-full min-w-0 [overflow-wrap:anywhere]">
      <PortSavingsSummary evidence={comparison} baseline={baseline} voyage={voyage}
        history={updated ? 'updated' : reviewed ? 'reviewed' : undefined} />
      <div className="desk-cost-actions desk-port-actions text-sm">
        <QuoteDetails comparison={comparison} alert baseline={baseline} historical={historical}
          edit={!historical && !!direct} voyage={voyage} linked={!!voyage} />
        {!historical && (direct ? <CheckAgain send={direct.send} /> : editable && <Recheck terms={terms} standalone={!!voyage} />)}
      </div>
    </section>
  );
}

export function PortComparisonReply({ artifact, event, lead }: {
  artifact: PortComparisonArtifact; event?: DeskEvent; lead?: React.ReactNode;
}) {
  const source = useContext(PriceDraftContext);
  const actions = useCostActions();
  if (source && (source.role !== 'BUYER' || (event && source.threadId !== event.thread_id))) return lead ?? null;
  if (event && (event.kind !== 'assistant_turn' || !['type', 'dictate', 'call'].includes(event.mode))) return lead ?? null;
  const { comparison } = artifact;
  // The checked lead itself quotes the old ceiling. Keep it with the
  // original math, out of the current conversation and any editable recheck.
  if (event && artifact.voyage && source?.threadId && checkedComparison(event) === artifact
    && portQuantityReviewed(source.events, source.threadId, comparison, artifact.voyage, event.seq)) {
    return <section data-testid="artifact-port-comparison" className="w-full min-w-0 [overflow-wrap:anywhere]">
      <QuoteDetails comparison={comparison} voyage={artifact.voyage} historical
        priorLead={lead || <ComparisonLead evidence={comparison} />} />
    </section>;
  }
  const editable = !!actions?.prepareReviewBid && !actions.sending && !!source?.threadId && !!event
    && event.artifacts.length === 1 && event.artifacts[0] === artifact
    && !event.content.stopped && !event.content.guard?.replaced;
  const watch = actions?.portSavings;
  const alert = (row?: DeskEvent) => row?.kind === 'proactive_card' && row.mode === 'proactive'
    && row.artifacts.length === 1 && row.artifacts[0].artifact_type === 'proactive_opportunity'
    && matchesPortAlert(artifact, row.artifacts[0].port_savings);
  const index = event && source ? source.events.indexOf(event) : -1;
  const adjacent = index >= 0 && alert(source?.events[index + 1]);
  // Only a later saved comparison takes over the visible controls. A pending
  // turn, an unrelated message or a failed recheck leaves the last one in place.
  const historical = !!source && !!event && index >= 0 && source.events.some((row, i) => {
    if (i <= index || row.seq <= event.seq || row.thread_id !== event.thread_id) return false;
    const next = checkedComparison(row);
    return !!next && next.artifact_id !== artifact.artifact_id;
  });
  const crossed = adjacent || (watch?.source === artifact && source?.events.some(alert));
  return <>
    {lead}
    <section data-testid="artifact-port-comparison" className={`w-full min-w-0 [overflow-wrap:anywhere]${lead ? ' mt-3' : ''}`}>
      {!event?.content.text?.trim() && <ComparisonLead evidence={comparison} />}
      <ComparisonBody comparison={comparison} historical={historical || adjacent}
        editable={editable && !adjacent && actions?.portRecheck?.alert?.trigger_id !== artifact.artifact_id} card={artifact} />
      {watch?.source === artifact && event && !crossed && (
        <PortSavingsAction card={artifact} triggers={watch.triggers} ready={editable}
          latest={fresh => <QuoteDetails comparison={fresh} latest voyage={artifact.voyage} />} />
      )}
    </section>
  </>;
}
