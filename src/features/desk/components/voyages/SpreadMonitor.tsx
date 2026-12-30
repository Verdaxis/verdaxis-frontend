import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatAvailabilityWindow, MONTH_WINDOW_RE } from '../../../../utils/availabilityWindow';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { sameBookReference, shortensWatch, type BookReference, type MonitorPair, type MonitorSnapshot, type MonitorTerms, type SpreadMonitorArtifact, type SpreadQuestion } from '../../api/spreadMonitor';
import { utcInstant } from '../../api/utcInstant';
import type { HedgedVoyageWatch } from '../../api/voyages';
import { compactMoney, compareDecimals, formatDecimal, formatUsdDecimal, formatUsdDifference, multiplyDecimals, sumDecimals } from '../../format';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { useBookMonitoring, useSpreadMonitoring } from '../DeskActionsContext';
import { bookingLabel } from './bookingTime';
import { useSpreadMonitor } from './useSpreadMonitor';
import { DeliveryLimit } from './DeliveryLimit';
import { OfferLimit, SpreadAnswer, SupplierOffer } from './SpreadAnswer';
import { MovementText } from './SpreadMovement';
import type { PriceChange } from './watchReading';
import './VoyageReply.css';

// Only the latest message about a watch carries current prices and controls.
// Older crossings are always dated historical statements.
export const LatestMonitor = createContext<ReadonlyMap<string, string>>(new Map());

function marketWindow(window: string, language: string) {
  return MONTH_WINDOW_RE.test(window) || window.toUpperCase() === 'SPOT'
    ? formatAvailabilityWindow(window, language) : window;
}

// This is the broker bid needed for the book offer, not a live swap quote.
// Other costs already include all fees. A negative target raises the bid.
function BidToCheck({ data }: { data: MonitorTerms & MonitorPair }) {
  const { t } = useTranslation('desk');
  const target = data.target_usd_per_mt;
  const bid = sumDecimals([data.physical_ask_usd_per_mt, data.delivery_usd_per_mt, data.other_costs_usd_per_mt,
    target.startsWith('-') ? target.slice(1) : '-' + target]);
  if (!bid) return null;
  return <p data-testid="monitor-bid">{compareDecimals(bid, '0') === 1
    ? t(data.comparator === 'lt' ? 'bookMonitor.bidAbove' : 'bookMonitor.bidMinimum', {
      bid: t('voyages.perTonne', { amount: formatUsdDecimal(bid) }),
    })
    : t('bookMonitor.anyBid')}</p>;
}

export function BookAssumptions({ reference }: { reference: BookReference }) {
  const { t } = useTranslation('desk');
  const rate = (value: string) => t('voyages.perTonne', { amount: formatUsdDecimal(value) });
  return <p>{t('bookMonitor.assumptions', {
    bid: rate(reference.exit_bid_usd_per_mt), delivery: rate(reference.delivery_usd_per_mt),
    other: rate(reference.other_costs_usd_per_mt),
  })}</p>;
}

function Pair({ data, context, question, movement, crossing, expanded, onExpand }: {
  data: MonitorTerms & MonitorPair; context: string; crossing: boolean; question?: SpreadQuestion; movement?: PriceChange;
  expanded: boolean; onExpand: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation('desk');
  const rate = (value: string) => t('voyages.perTonne', { amount: formatUsdDecimal(value) });
  const at = (time: string) => bookingLabel(time, data.timezone, i18n.language, true);
  const book = data.mode === 'book';
  const equality = data.comparator === 'lt' && compareDecimals(data.spread_usd_per_mt, data.target_usd_per_mt) === 0;
  const spread = t('voyages.perTonne', { amount: formatUsdDifference(data.spread_usd_per_mt) });
  const cost = t(book ? 'bookMonitor.effective' : 'monitor.effective', { cost: rate(data.effective_usd_per_mt) });
  const label = question?.kind === 'supplier_offer'
    ? t(book ? 'spreadAnswer.currentBook' : 'spreadAnswer.currentFirm')
    : t(book ? 'bookMonitor.estimate' : 'monitor.now');
  // The current quote owns the verdict, even on a dated alert.
  const headline = crossing && data.state === 'inside'
    ? t(book ? 'bookMonitor.reading' : 'monitor.reading', { spread })
    : label + ' · ' + t((book ? 'bookMonitor.' : 'monitor.') + (equality ? 'equality' : data.state), { spread });
  // Use the private, expiring comparison. Never copy quotes into the feed.
  // An explicit question takes priority over an unsolicited update.
  const showMove = !question && !!movement;
  const showMargin = !question && crossing && !showMove
    && compareDecimals(data.spread_usd_per_mt, data.target_usd_per_mt) !== 0;
  return <div data-testid="monitor-live" data-state={data.state}>
    {question?.kind === 'movement' && <p><strong>{headline}</strong></p>}
    {question && <SpreadAnswer data={data} question={question} movement={movement} />}
    {question ? <small>{question.kind !== 'movement' && <>{label} {spread} · </>}{context}</small> : <>
      <p><strong>{headline}</strong> {!showMove && !showMargin && cost}</p>
      {showMove && <SpreadAnswer data={data} question={{ kind: 'movement' }} movement={movement} />}
      {showMargin && <SpreadAnswer data={data} question={{ kind: 'margin' }} />}
      {book && <BidToCheck data={data} />}
      <small>{context} {book ? t('bookMonitor.asOf', {
        time: bookingLabel(data.observed_at, data.timezone, i18n.language, true, true),
      }) : t('monitor.asOf', { time: at(data.observed_at) })}</small>
    </>}
    <details open={expanded} onToggle={event => onExpand(event.currentTarget.open)}>
      <summary data-testid="monitor-breakdown">{t('monitor.breakdown')}</summary>
      {(question || showMove || showMargin) && <small>{label} · {cost}</small>}
      {movement && question && question.kind !== 'movement' && <MovementText change={movement.change} book={book}
        since={movement.since && bookingLabel(movement.since, data.timezone, i18n.language, true, true)} />}
      {book && question && question.kind !== 'bid' && <BidToCheck data={data} />}
      <DeliveryLimit watch={data} quote={data} />
      {book && <small>{t('monitor.terms', {
        quantity: formatDecimal(data.quantity_mt), product: formatMarketProduct(data.product),
        window: marketWindow(data.delivery_window, i18n.language), period: data.hedge_period,
        entry: rate(data.entry_usd_per_mt), nest: false,
      })} {t('bookMonitor.fullTime', { time: at(data.observed_at), until: at(data.reference_until!) })}</small>}
      <dl>
        <div><dt>{t('monitor.physical')}</dt><dd>{rate(data.physical_ask_usd_per_mt)}</dd></div>
        <div><dt>{t(book ? 'bookMonitor.assumed' : 'monitor.swap')}</dt><dd>{rate(data.exit_bid_usd_per_mt)}</dd></div>
        <div><dt>{t('monitor.delivery')}</dt><dd>{rate(data.delivery_usd_per_mt)}</dd></div>
        <div><dt>{t('monitor.other')}</dt><dd>{rate(data.other_costs_usd_per_mt)}</dd></div>
        {!book && <div><dt>{t('monitor.included')}</dt><dd>{rate(data.broker_fees_usd_per_mt!)}</dd></div>}
        <div><dt>{t('monitor.total')}</dt><dd>{formatUsdDecimal(data.effective_total_usd)}</dd></div>
      </dl>
      {!book && <small>{t('monitor.times', { supply: at(data.supply_at!), swap: at(data.swap_at!) })}</small>}
    </details>
  </div>;
}

type Source = HedgedVoyageWatch | SpreadMonitorArtifact;
const referenceFields = [
  ['exit_bid_usd_per_mt', 'bookMonitor.assumed'],
  ['delivery_usd_per_mt', 'monitor.delivery'],
  ['other_costs_usd_per_mt', 'monitor.other'],
] as const;

// Only attribute the whole-stem change to delivery when the bid and
// all other fees are unchanged. No fuel offer is needed for this delta.
function deliveryDifference(before: BookReference, after: BookReference, quantity: string) {
  if (compareDecimals(before.other_costs_usd_per_mt, after.other_costs_usd_per_mt) !== 0) return null;
  const delta = sumDecimals([after.delivery_usd_per_mt, '-' + before.delivery_usd_per_mt]);
  return delta && multiplyDecimals(delta, quantity);
}

function matchesTerms(source: Source, data: MonitorSnapshot) {
  return !('status' in source) || (source.comparator === data.comparator && source.product === data.product
    && source.delivery_window === data.delivery_window && source.hedge_period === data.hedge_period
    && compareDecimals(source.quantity_mt, data.quantity_mt) === 0
    && compareDecimals(source.entry_usd_per_mt, data.entry_usd_per_mt) === 0
    && compareDecimals(source.target_usd_per_mt, data.target_usd_per_mt) === 0);
}

interface Props {
  source: Source;
  directReply?: boolean;
  hasHeading?: boolean;
  invitation?: React.ReactNode;
  history?: React.ReactNode;
  artifactId?: string;
  assumptions?: BookReference;
  onCompose?: (text: string) => void;
}

function Controls({ source, book, assumptions, onCompose, history, invitation, directReply }: Props & { book: boolean }) {
  const { t, i18n } = useTranslation('desk');
  const suggest = useContext(PriceQuestionContext);
  const root = useRef<HTMLDivElement>(null);
  const proposal = 'kind' in source && source.kind === 'review' ? source : undefined;
  const { result, saving, run, movement, reviewExpired } = useSpreadMonitor(source, root, book, proposal);
  // A repricing discards the old numbers while the new private read runs.
  // Preserve the reader's choice to inspect the charges across that gap.
  const [expanded, setExpanded] = useState(false);
  const [review, setReview] = useState<number | 'initial' | null>(
    'kind' in source && source.kind === 'review' ? 'initial' : null);
  const [stoppedAt, setStoppedAt] = useState<number>();
  // Dismissing a review removes the focused button. Return the reader to
  // the result even when the restored quote is taller than the proposal.
  // Background price changes must leave both focus and scroll alone.
  const dismissed = useRef(false);
  const cancel = () => {
    dismissed.current = true;
    setReview(null);
  };
  useLayoutEffect(() => {
    if (!dismissed.current) return;
    dismissed.current = false;
    root.current?.focus({ preventScroll: true });
    root.current?.scrollIntoView?.({ block: 'nearest' });
  }, [review]);
  if (result === 'inactive' || (typeof result !== 'string' && !matchesTerms(source, result))) return history ?? null;
  const change = (enabled: boolean, { version, enabled: expectedEnabled }: MonitorSnapshot) => {
    setReview(null);
    setStoppedAt(enabled ? undefined : version);
    run.current({ enabled, version, expectedEnabled, reference: enabled && book ? assumptions : undefined });
  };

  const render = (data: MonitorSnapshot) => {
    if (data.state === 'coverage_hold') return <>
      <p data-testid="monitor-coverage">{t('coverage.monitor')}</p>
      {data.enabled && <button type="button" data-testid="monitor-stop" onClick={() => change(false, data)}>
        {t('monitor.stop')}
      </button>}
    </>;
    const rate = (value: string) => t('voyages.perTonne', { amount: formatUsdDecimal(value) });
    const target = t(data.comparator === 'lt' ? 'monitor.below' : 'monitor.atMost', {
      amount: t('voyages.perTonne', { amount: formatUsdDifference(data.target_usd_per_mt) }),
    });
    const market = {
      quantity: formatDecimal(data.quantity_mt), product: formatMarketProduct(data.product),
      window: marketWindow(data.delivery_window, i18n.language),
      port: data.port, vessel: data.vessel, target, nest: false,
    };
    // A reference expiring changes the active flag without rotating its
    // version. Bind the consent to both so a replay can never restart it.
    const currentReview = proposal && proposal.expected_version === data.version
      && proposal.expected_enabled === data.enabled;
    const question = currentReview ? proposal.question : undefined;
    const timed = currentReview && proposal.review_until;
    const expired = timed && reviewExpired;
    const shortens = shortensWatch(proposal?.review_until, data);
    const changedPrices = data.reference && assumptions && !sameBookReference(data.reference, assumptions);
    const previous = currentReview && !expired && review === 'initial' && assumptions
      && (shortens || changedPrices) ? data.reference : undefined;
    const sameBid = previous && assumptions
      && compareDecimals(previous.exit_bid_usd_per_mt, assumptions.exit_bid_usd_per_mt) === 0;
    const deliveryChange = sameBid && changedPrices
      && deliveryDifference(previous, assumptions, data.quantity_mt);
    const until = timed && !expired && bookingLabel(timed, data.timezone, i18n.language, true, true);
    const timedPrompt = expired
      ? <p role="status">{t(data.enabled ? 'bookMonitor.changeExpired'
        : assumptions ? 'bookMonitor.reviewExpired' : 'bookMonitor.windowExpired', market)}</p>
      : until && !assumptions && <p data-testid="monitor-question">
        {t('bookMonitor.timeLeft', { until })} {t('bookMonitor.need', market)}
      </p>;
    // Keep follow-ups conversational. Identify the vessel with its target,
    // keep the assumption deadline in view, and put quote times in details.
    const assumptionsLabel = data.enabled && book ? {
      bid: rate(data.reference!.exit_bid_usd_per_mt),
      until: bookingLabel(data.reference_until!, data.timezone, i18n.language, true, true),
    } : null;
    let watching = assumptionsLabel
      ? t('bookMonitor.watching', { ...market, ...assumptionsLabel })
      : t('monitor.watching', { target });
    // An empty book has no price breakdown. Show the actual charges
    // after either decision or a status recheck, never the proposal's.
    if (!question && data.state === 'waiting' && data.reference && assumptionsLabel) {
      watching = t('bookMonitor.current', {
        ...market, ...assumptionsLabel,
        delivery: rate(data.reference.delivery_usd_per_mt), other: rate(data.reference.other_costs_usd_per_mt),
      });
    }
    if (question) {
      watching = t('spreadAnswer.vessel', { vessel: data.vessel, nest: false })
        + ' · ' + t('spreadAnswer.target', { target });
      if (assumptionsLabel) {
        watching += ' ' + t(question.kind === 'supplier_offer' ? 'spreadAnswer.bookUntil'
          : 'spreadAnswer.bookAssumption', assumptionsLabel);
      }
    }
    if (data.enabled) return <>
      {previous ? invitation : !question && ((review === 'initial' && timedPrompt) || history)}
      {previous && assumptions ? <div data-testid="monitor-replacement">
        <p>{sameBid ? t('bookMonitor.keptBid', { ...market, ...assumptionsLabel,
          until: shortens ? until : assumptionsLabel!.until,
        }) : until ? t('bookMonitor.replaceUntil', { ...market, until }) : t('bookMonitor.replace', market)}</p>
        {deliveryChange && <small>{t(deliveryChange.startsWith('-')
          ? 'bookMonitor.deliveryLess' : 'bookMonitor.deliveryMore', {
          amount: formatUsdDecimal(compactMoney(deliveryChange.replace(/^-/, ''))),
          quantity: market.quantity, other: rate(previous.other_costs_usd_per_mt),
        })}</small>}
        {compareDecimals(previous.delivery_usd_per_mt, assumptions.delivery_usd_per_mt) === 0
          && compareDecimals(previous.other_costs_usd_per_mt, assumptions.other_costs_usd_per_mt) === 0
          && <small>{t('bookMonitor.kept', {
            delivery: rate(previous.delivery_usd_per_mt), other: rate(previous.other_costs_usd_per_mt),
          })}</small>}
        {changedPrices && <dl>
          {referenceFields.map(([key, label]) =>
            compareDecimals(previous[key], assumptions[key]) !== 0 && <div key={key}>
              <dt>{t(label)}</dt><dd>{rate(previous[key])} → {rate(assumptions[key])}</dd>
            </div>)}
        </dl>}
        <div className="flex flex-wrap items-center gap-x-4">
          <button type="button" data-testid="monitor-confirm" className="voyage-reply-save"
            onClick={() => change(true, data)}>{t('bookMonitor.update')}</button>
          <button type="button" data-testid="monitor-cancel" onClick={cancel}>{t('bookMonitor.keep')}</button>
        </div>
      </div> : data.state === 'waiting'
        ? <>
          {book && question?.kind === 'offer' && data.reference && <OfferLimit data={data} prices={data.reference} />}
          {book && question?.kind === 'supplier_offer' && data.reference
            && <SupplierOffer data={data} prices={data.reference} question={question} />}
          <p data-testid="monitor-waiting">{book && question?.kind === 'supplier_offer' && data.reason === 'no_offer'
            ? t('spreadAnswer.waitBook') : t('monitor.wait.' + data.reason)}</p><small>{watching}</small>
        </>
        : <Pair data={data} context={watching} question={question} movement={movement}
          expanded={expanded} onExpand={setExpanded}
          crossing={'kind' in source && source.kind !== 'review'} />}
      <button type="button" data-testid="monitor-stop" onClick={() => change(false, data)}>
        {t('monitor.stop')}
      </button>
    </>;

    if (book && !data.book_supported) {
      // A quote can stand on its own. Explain market coverage when the
      // buyer opens monitoring or asks Vela about it.
      if (!('kind' in source) && assumptions) return null;
      return <>{history}<p>{t('bookMonitor.unsupported')}</p></>;
    }
    if (book && timedPrompt) return <>{expired && history}{timedPrompt}</>;
    if (book && (!assumptions || (proposal && !currentReview))) {
      // A direct reply can be just three prices. Older reviews and saved
      // voyages still need the vessel and port in the next request.
      if (directReply && currentReview && !assumptions) {
        return <p data-testid="monitor-question">{t('bookMonitor.need', market)}</p>;
      }
      // Dialog callers provide their own close-and-prefill handler. Both
      // paths are absent while the editor contains an unsent message.
      const prefill = onCompose ?? suggest;
      const safe = [data.vessel, data.port].every(label => /^[\p{L}\p{M}\p{N} .’'()-]+$/u.test(label));
      return <>
        {history}
        {proposal && !history && <p>{t('bookMonitor.need', market)}</p>}
        {prefill && safe && <button type="button" data-testid="monitor-ask"
          onClick={() => prefill(t('bookMonitor.prompt', market) + ' ')}>{t('bookMonitor.ask')}</button>}
      </>;
    }
    const stale = proposal?.expected_version !== undefined && !currentReview;
    if (review !== data.version && (review !== 'initial' || stale)) return <>
      {history}
      <button type="button" data-testid="monitor-start" onClick={() => setReview(data.version)}>
        {t(book ? 'bookMonitor.start' : 'monitor.start')}
      </button>
    </>;
    return <>
      {stale ? history : invitation}
      {book && assumptions ? <>
        <p>{t('bookMonitor.watch', market)}</p>
        <BookAssumptions reference={assumptions} />
        <small>{until ? t('bookMonitor.reviewEnd', { until }) : t('bookMonitor.permission')}</small>
      </> : <>
        <p>{t('monitor.watch', market)}</p>
        <p>{t('monitor.terms', { ...market, period: data.hedge_period, entry: rate(data.entry_usd_per_mt) })}</p>
        <small>{t('monitor.permission', { cutoff: bookingLabel(data.cutoff_at, data.timezone, i18n.language) })}</small>
      </>}
      <div className="flex flex-wrap items-center gap-x-4">
        <button type="button" data-testid="monitor-confirm" className="voyage-reply-save"
          onClick={() => change(true, data)}>{t(book && !until ? 'bookMonitor.confirm' : 'monitor.confirm')}</button>
        <button type="button" onClick={cancel}>{t('monitor.cancel')}</button>
      </div>
    </>;
  };

  return <div ref={root} tabIndex={-1} data-monitor-status="" data-testid="spread-monitor" className="voyage-reply min-h-1">
    {result === 'failed' && history}
    {result === 'loading' && saving && <small role="status">{t('monitor.saving')}</small>}
    {result === 'failed' && <div role="status">
      <p>{t('monitor.failed')}</p>
      <button type="button" onClick={() => run.current()}>{t('monitor.retry')}</button>
    </div>}
    {typeof result !== 'string' && <>
      {!result.enabled && stoppedAt !== undefined && result.version > stoppedAt && <p role="status">
        {t('monitor.stopped', { vessel: source.vessel, nest: false })}
      </p>}
      {render(result)}
    </>}
  </div>;
}

export function SpreadMonitor({ source, artifactId, assumptions, onCompose, history, invitation, directReply, hasHeading }: Props) {
  const firm = useSpreadMonitoring();
  const book = useBookMonitoring();
  const latest = useContext(LatestMonitor).get(source.watch_id);
  const { t } = useTranslation('desk');
  const id = 'artifact_id' in source ? source.artifact_id : artifactId;
  const current = !id || !latest || latest === id;
  const kind = 'kind' in source ? source.kind : undefined;
  const crossing = kind === 'crossing' || kind === 'book_crossing';
  const reference = 'reference' in source ? source.reference : assumptions;
  const deadline = 'review_until' in source ? source.review_until : undefined;
  const eligible = book ? kind !== 'crossing' && (deadline === undefined || utcInstant(deadline))
    : firm && !reference && deadline === undefined && kind !== 'book_crossing';
  const active = eligible && current && Date.parse(source.cutoff_at) > Date.now()
    && (!('status' in source) || source.status === 'active');
  return <>
    {crossing && !hasHeading && <p data-testid="monitor-crossing">{t(kind === 'book_crossing' ? 'bookMonitor.crossing' : 'monitor.crossing', {
      vessel: source.vessel, port: source.port, nest: false,
    })}</p>}
    {active ? <Controls key={JSON.stringify([source.watch_id, source.revision, id, book])}
      source={source} book={book} assumptions={reference} onCompose={onCompose}
      invitation={invitation} history={history} directReply={directReply} /> : history}
  </>;
}
