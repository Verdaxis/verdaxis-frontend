import { isLegacyInterruption } from '../voice/legacyInterruption';
import { NO_CALL_CARDS, type CallCards } from '../hooks/useCallCards';
import { highlightTarget } from '../voice/highlight';
import React, { createContext, useContext, useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Bell, ChevronDown, CornerRightDown, CornerUpLeft, Forward, History, Mic, Phone, Radio } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { DeskArtifact, DeskEvent, DeskRole, ExecutionReceiptArtifact } from '../api/deskTypes';
import { utcInstant, validPriceAlert } from '../api/alertPrice';
import type { EarlierFeed } from '../hooks/useDeskFeedStream';
import type { EarlierMessages, PendingQuestion } from '../hooks/useDeskThread';
import { earlierOrderPairs, type EarlierOrder, type EarlierOrders } from '../api/earlierOrder';
import { useDeskLive } from '../hooks/useDeskLive';
import { findClientTurn } from '../hooks/useReplyRecovery';
import { displayedOrder, matchesDeepLink, needsOrderRecovery } from '../liveUpdates';
import MarkdownRenderer from '../../../components/ui/MarkdownRenderer';
import { formatMarketProduct } from '../../../utils/marketProduct';
import { formatDateTime, formatUsdDecimal } from '../format';
import { earlierHedges } from '../api/hedgeReply';
import { alertLabel } from './voyages/bookingTime';
import { ProactiveOpportunityCard, standardLastLook } from './artifacts/ProactiveOpportunityCard';
import { AnnualReplyTarget, MorningBriefReply, standardBrief } from './artifacts/MorningBriefReply';
import { ArtifactRenderer } from './artifacts/ArtifactRenderer';
import { ExecutionReceiptCard, repeatedReceipt } from './artifacts/ExecutionReceiptCard';
import type { AnswerQuestion, QuestionSource } from './clarificationReplies';
import { UnsavedCards, useBookMonitoring } from './DeskActionsContext';
import { BookAssumptions, LatestMonitor, SpreadMonitor } from './voyages/SpreadMonitor';
import { bookingLabel, relatedBookingLabel } from './voyages/bookingTime';
import { VoyageReply } from './voyages/VoyageReply';
import { CoverageReply } from './voyages/CoverageReply';
import { WatchHandoff, type Reading } from './voyages/watchReading';
import { BookingReminder } from './voyages/BookingReminder';
import { DeskPriceCheck, PriceQuestionContext } from './DeskPriceCheck';
import { PhysicalAlertNotice, PhysicalAlertReply } from './voyages/PhysicalAlertReply';
import { PortComparisonReply, PortSavingsNotice } from './artifacts/PortComparisonReply';
import { PriceDraftContext } from './PriceDraftComparison';
import './DeskFeed.css';

export { matchesDeepLink };

const ForwardedSource: React.FC<{ text: string }> = ({ text }) => {
  const { t } = useTranslation('desk');
  const source = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<'short' | 'more' | 'end'>('short');

  useLayoutEffect(() => {
    const body = source.current;
    if (!open || !body) return;
    const measure = () => {
      const range = body.scrollHeight - body.clientHeight;
      setPosition(range <= 1 ? 'short' : body.scrollTop < range - 1 ? 'more' : 'end');
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(body);
    body.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer?.disconnect();
      body.removeEventListener('scroll', measure);
    };
  }, [open, text]);

  const scrollable = position !== 'short';
  return (
    <details className="desk-source" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Forward aria-hidden size={16} />
        {t('feed.forwardedAttachment')}
        <ChevronDown aria-hidden size={17} />
      </summary>
      <div className="desk-source-page" data-scroll={scrollable || undefined}>
        <p ref={source} tabIndex={scrollable ? 0 : undefined} role={scrollable ? 'region' : undefined}
          aria-label={scrollable ? t('feed.forwardedAttachment') : undefined}>{text}</p>
        {position === 'more' && <span aria-hidden><ChevronDown size={16} /></span>}
      </div>
    </details>
  );
};

const ViewQuestion = React.createContext<(source: QuestionSource, key: string) => void>(() => {});

function QuestionLink({ source, turnId }: { source: QuestionSource; turnId: string }) {
  const { t } = useTranslation('desk');
  const view = React.useContext(ViewQuestion);
  const { question, artifact_id } = source.card;
  const action = t('feed.viewQuestion', { question });
  // The pending button is replaced on save. Only the exact same three
  // validated IDs may receive focus on return.
  const key = [source.event.id, artifact_id, turnId].join(':');
  return (
    <button type="button" data-desk-answer-question={key} aria-label={source.request ? [source.request, action].join(' · ') : action}
      onClick={() => view(source, key)}>
      <CornerUpLeft aria-hidden size={14} />
      <span>{source.request ?? question}</span>
    </button>
  );
}

function AnswerText({ question, text, turnId, icon }: {
  question?: QuestionSource; text: string; turnId?: string | null; icon?: React.ReactNode;
}) {
  return (
    <>
      {question && turnId && <QuestionLink source={question} turnId={turnId} />}
      <p className="whitespace-pre-wrap">{icon}{text}</p>
    </>
  );
}

const UserMessage: React.FC<{ event: DeskEvent; question?: QuestionSource }> = ({ event, question }) => {
  const { t } = useTranslation('desk');
  const attached = event.content.attached_untrusted_text;
  const spokenLabel = t(event.mode === 'call' ? 'feed.viaCall' : 'feed.viaDictation');
  const SpokenIcon = event.mode === 'call' ? Phone : Mic;
  const spoken = event.kind === 'user_voice' && (
    <span className="desk-spoken" title={spokenLabel}>
      <SpokenIcon aria-hidden="true" className="h-3 w-3" />
      <span className="sr-only">{spokenLabel}</span>
    </span>
  );
  return (
    <div className="flex justify-end" role="group" aria-label={t('feed.you')}>
      <div className="desk-message desk-user">
        {event.content.text && (
          <AnswerText question={question} text={event.content.text} turnId={event.client_turn_id} icon={spoken} />
        )}
        {attached && <ForwardedSource text={attached} />}
      </div>
    </div>
  );
};

// Fold supporting data when Vela has already answered in chat. Keep
// warnings, unanswered quotes and approval controls in the conversation.
function detailLabel(card: DeskArtifact, t: TFunction) {
  switch (card.artifact_type) {
    case 'voyage_attention':
      if (card.summary.total < 2 || card.summary.items.some(row => row.coverage_required)) return;
      return t('voyageAttention.details', { total: card.summary.total });
    case 'trade_digest':
      if (card.includes_demo_trades || card.trades.some(row => row.provenance === 'DEMO')) return;
      return t('feed.tradeDetails', {
        period: t(`digest.periods.${card.period}`, { defaultValue: card.period }),
      });
    case 'offer_table':
      if (card.annual_screen != null || !card.rows.length || !card.rows.every(row => row.executable && row.provenance === 'LIVE')) return;
      return t('feed.offerDetails', { product: formatMarketProduct(card.market_product), window: card.availability_window });
    case 'spread_snapshot': {
      const slices = [card.slice_a, card.slice_b];
      if (!slices.every(slice => slice.demo_status === 'REAL_ONLY'
        && slice.best_bid_usd_per_mt != null && slice.best_ask_usd_per_mt != null)) return;
      const sameWindow = card.window_a === card.window_b;
      const label = t('feed.spreadDetails', {
        product: formatMarketProduct(card.market_product),
        a: sameWindow ? card.point_a : [card.point_a, card.window_a].join(' '),
        b: sameWindow ? card.point_b : [card.point_b, card.window_b].join(' '),
      });
      return slices.some(slice => slice.benchmark_usd_per_mt != null)
        ? [label, t('spread.levels.benchmark')].join(' · ') : label;
    }
  }
}

const CallCardsContext = createContext<CallCards>(NO_CALL_CARDS);

/** One card of the conversation. A card that waits below it leaves one line here, so its place stays clear. */
const FeedArtifact: React.FC<{ artifact: DeskArtifact; event?: DeskEvent }> = ({ artifact, event }) => {
  const { t } = useTranslation('desk');
  const { pinnedIds, movableIds, setPlacement, orders } = useContext(CallCardsContext);
  const order = orders.get(artifact.artifact_id);
  const projected = order && order.event === event && artifact.artifact_type === 'order_proposal'
    ? order.artifact : artifact;
  const card = <ArtifactRenderer artifact={projected} eventArtifacts={event?.artifacts} event={event} />;
  // A call order keeps its anchor after settlement so the panel can reveal
  // its record without wrapping every other artifact in a second element.
  if (artifact.artifact_type !== 'order_proposal' || (event && event.mode !== 'call')) return card;
  if (pinnedIds.has(artifact.artifact_id)) {
    return (
      <p className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
        <ArrowDown aria-hidden="true" className="h-3 w-3" />
        {t('voice.cards.cardBelow')}
      </p>
    );
  }
  return (
    <div data-desk-artifact-id={artifact.artifact_id} className="w-full rounded-xl">
      {card}
      {movableIds.has(artifact.artifact_id) && (
        <button
          type="button"
          onClick={() => setPlacement('call')}
          className="mt-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100
            dark:text-slate-300 dark:hover:bg-slate-800"
        >
          {t('voice.cards.cardToCall')}
        </button>
      )}
    </div>
  );
};

export interface CallCaptions {
  heard: string;
  said: string;
}

const Caption: React.FC<{ from: 'user' | 'vela'; text: string; compact: boolean }> = ({ from, text, compact }) => {
  const { t } = useTranslation('desk');
  return (
    <p
      data-testid={`desk-caption-${from}`}
      aria-live="off"
      role="group"
      aria-label={t(from === 'user' ? 'voice.you' : 'voice.desk')}
      tabIndex={compact ? 0 : undefined}
      className={`desk-message desk-caption ${from === 'user' ? 'desk-user self-end' : 'self-start'}`}
    >
      {text}
    </p>
  );
};

const ArtifactList: React.FC<{ event: DeskEvent; cards?: DeskArtifact[]; compact?: boolean; latest?: boolean }> = ({
  event, cards = event.artifacts, compact, latest,
}) => {
  const { t } = useTranslation('desk');
  return cards.length > 0 ? (
    <div className={`mt-3 flex w-full min-w-0 flex-col gap-3 ${latest ? 'motion-stagger' : ''}`}>
      {cards.map(artifact => {
        // Let a checked chat answer lead. Keep the calculation in view if
        // this is the only evidence, a mixed reply or an incomplete check.
        const guard = event.content.guard;
        if (compact && artifact.artifact_type === 'voyage_quote' && event.artifacts.length === 1
          && (event.mode === 'type' || event.mode === 'dictate')
          && (event.turn_state == null || event.turn_state === 'completed')
          && event.content.stopped == null && guard?.replaced === false
          && Array.isArray(guard.unverified) && guard.unverified.length === 0) {
          return <VoyageReply key={artifact.artifact_id} artifact={artifact} compactQuote />;
        }
        // A replacement reply can refer the buyer to the dated reminder outcomes.
        const showDeadlines = artifact.artifact_type === 'voyage_attention' && event.content.guard?.replaced;
        const label = compact && !showDeadlines && detailLabel(artifact, t);
        const card = <FeedArtifact key={artifact.artifact_id} artifact={artifact} event={event} />;
        return label ? (
          <details key={artifact.artifact_id} className="desk-reply-detail">
            <summary>{label}<ChevronDown aria-hidden size={16} /></summary>
            {card}
          </details>
        ) : card;
      })}
    </div>
  ) : null;
};

const pastQuestions = {
  movement: ['spreadAnswer.pastMovement', 'spreadAnswer.basisMovement'],
  delivery: ['spreadAnswer.pastDelivery', 'spreadAnswer.basisDelivery'],
  delivery_increase: ['spreadAnswer.pastIncrease', 'spreadAnswer.basisIncrease'],
  delivery_total_increase: ['spreadAnswer.pastTotalIncrease', 'spreadAnswer.basisTotalIncrease'],
  margin: ['spreadAnswer.pastMargin', 'spreadAnswer.basisMargin'],
  bid: ['spreadAnswer.pastBid', 'spreadAnswer.basisBid'],
  offer: ['spreadAnswer.pastOffer', 'spreadAnswer.basisOffer'],
  supplier_offer: ['spreadAnswer.pastSupplier', 'spreadAnswer.basisSupplier'],
} as const;

// Repeat the vessel in a collapsed follow-up only if there is another
// watch in this conversation. It stays available on expansion and by voice.
function PastWatchLabel({ topic, vessel, port }: { topic: string; vessel: string; port: string }) {
  const { t } = useTranslation('desk');
  const multiple = React.useContext(LatestMonitor).size > 1;
  const name = t('spreadAnswer.vessel', { vessel, nest: false }) + ' · ' + port;
  const full = t(topic) + ' · ' + name;
  return <>
    <summary aria-label={full}>{multiple ? full : t(topic)}<ChevronDown aria-hidden size={16} /></summary>
    {!multiple && <small>{name} · </small>}
  </>;
}

const AssistantMessage: React.FC<{ event: DeskEvent; linked: boolean; latest: boolean; repriced: boolean }> = ({
  event, linked, latest, repriced,
}) => {
  const { t, i18n } = useTranslation('desk');
  const text = event.mode === 'call' && isLegacyInterruption(event.content.text)
    ? undefined : event.content.text?.trim();
  if (!text && event.artifacts.length === 0) return null;
  const body = text && (text.includes('**') || text.includes('\n')
    ? <div className="desk-message desk-prose"><MarkdownRenderer content={text} /></div>
    : <p className="desk-message whitespace-pre-wrap">{text}</p>);
  const card = event.artifacts.length === 1 && event.artifacts[0];
  // A standalone invitation belongs to its decision, including on reload.
  // Mixed replies keep their original explanation and other artifacts.
  const draft = card && card.artifact_type === 'voyage_draft' && event.mode !== 'proactive' ? card : undefined;
  const coverage = card && (card.artifact_type === 'voyage_coverage' || card.artifact_type === 'voyage_balance')
    && event.mode === 'type' ? card : undefined;
  const alert = card && card.artifact_type === 'physical_offer_draft' && event.mode !== 'proactive' ? card : undefined;
  const review = card && card.artifact_type === 'spread_monitor' && card.kind === 'review'
    && event.mode !== 'proactive' ? card : undefined;
  const past = review?.question && pastQuestions[review.question.kind];
  return (
    <div className="flex min-w-0 flex-col items-start" role="group" aria-label={t('shell.agent')}>
      {draft ? <VoyageReply key={draft.artifact_id} artifact={draft} invitation={body} />
        : coverage ? <CoverageReply key={JSON.stringify(coverage)} card={coverage} event={event} invitation={body} />
        : card && card.artifact_type === 'port_comparison' && card.voyage
          ? <PortComparisonReply key={card.artifact_id} artifact={card} event={event} lead={body} />
        : alert ? <PhysicalAlertReply key={JSON.stringify([alert.artifact_id, alert.terms])} card={alert} event={event} invitation={body} />
        : review ? <SpreadMonitor source={review} directReply={latest} invitation={body} history={
        <details className="desk-reply-detail desk-watch-history" data-testid="monitor-history">
          {past ? <PastWatchLabel topic={past[0]} vessel={review.vessel} port={review.port} /> : <summary>
            {t(review.reference ? (review.expected_enabled ? 'bookMonitor.proposed' : 'bookMonitor.history')
              : 'monitor.history', { vessel: review.vessel, nest: false })}
            <ChevronDown aria-hidden size={16} />
          </summary>}
          <time dateTime={event.created_at}>{formatDateTime(event.created_at, i18n.language)}</time>
          {past ? <p>{t(past[1])}</p> : body || <p>{review.vessel} · {review.port}</p>}
          {review.reference && <BookAssumptions reference={review.reference} />}
          {review.review_until && utcInstant(review.review_until) && <small>{t('bookMonitor.proposedEnd', {
            until: bookingLabel(review.review_until, review.timezone, i18n.language, true),
          })}</small>}
        </details>
      } /> : repriced && !linked && card && card.artifact_type === 'hedge_check' ? (
        <details className="desk-reply-detail w-full" data-testid="hedge-history">
          <summary>{t('hedge.earlier', { spread: formatUsdDecimal(card.spread_usd_per_mt) })}
            <ChevronDown aria-hidden size={16} />
          </summary>
          {body}
          <PriceQuestionContext.Provider value={null}>
            <ArtifactList event={event} />
          </PriceQuestionContext.Provider>
        </details>
      ) : <>
        {body}
        <ArtifactList event={event} latest={latest} compact={!!text && !linked && event.kind === 'assistant_turn' && event.mode !== 'proactive'} />
      </>}
    </div>
  );
};

// A booking deadline and a price crossing are independent updates. Within
// each, keep one current action and leave older notifications addressable.
const WatchAlerts = createContext<{
  reminders: ReadonlyMap<string, string>;
  show: (artifactId: string) => void;
} | null>(null);

// Only the follow-up depends on composer availability. Typing must not
// refresh every price alert and booking reminder in the feed.
function InsightFollowUp({ observation, createdAt }: { observation: string; createdAt: string }) {
  const prefill = useContext(PriceQuestionContext);
  const { t, i18n } = useTranslation('desk');
  if (!prefill) return null;
  return <button type="button" className="desk-market-question text-sm"
    onClick={() => prefill(t('insight.prompt', {
      when: formatDateTime(createdAt, i18n.language), observation, nest: false,
    }))}>{t('insight.ask')}</button>;
}

const ProactiveCard: React.FC<{ event: DeskEvent; linked: boolean }> = ({ event, linked }) => {
  const { t, i18n } = useTranslation('desk');
  const latest = React.useContext(LatestMonitor);
  const briefTarget = useContext(AnnualReplyTarget);
  const source = useContext(PriceDraftContext);
  const alerts = useContext(WatchAlerts);
  const [first, ...rest] = event.artifacts;
  const crossing = first?.artifact_type === 'spread_monitor' && first.kind !== 'review'
    && event.mode === 'proactive' ? first : undefined;
  const reminder = first?.artifact_type === 'booking_reminder' && event.mode === 'proactive' ? first : undefined;
  const opportunity = first?.artifact_type === 'proactive_opportunity' ? first : undefined;
  const price = event.mode === 'proactive' && event.id && !rest.length && opportunity && validPriceAlert(opportunity)
    ? opportunity : undefined;
  const text = event.content.text;
  // Keep distinct event details. The usual alert repeats its summary as a fallback.
  const repeated = event.artifacts.some((card) =>
    card.artifact_type === 'proactive_opportunity' && (card.summary === text || card.headline === text));
  const current = crossing ? latest.get(crossing.watch_id) : reminder && alerts?.reminders.get(reminder.watch_id);
  const earlier = !rest.length && current && current !== first.artifact_id;
  // Keep alert and quote timestamps in the same port zone. Only a full
  // booking reminder has an adjacent deadline supplying the year and offset.
  const zone = reminder?.timezone ?? crossing?.timezone;
  const sent = Number.isFinite(Date.parse(event.created_at)) && (
    <time dateTime={event.created_at} aria-label={reminder && bookingLabel(event.created_at, reminder.timezone, i18n.language)}>
      {reminder && !earlier ? relatedBookingLabel(event.created_at, reminder.cutoff_at, reminder.timezone, i18n.language)
        : zone ? bookingLabel(event.created_at, zone, i18n.language, !!crossing)
        : formatDateTime(event.created_at, i18n.language)}
    </time>
  );
  if (first?.artifact_type === 'procurement_insight' && event.mode === 'proactive' && !rest.length) {
    const { observation, question } = first;
    return <div data-testid="desk-proactive-card" className="desk-message">
      {sent && <div className="mb-1 text-xs text-[var(--desk-muted)]">{sent}</div>}
      <p>{observation}</p>
      <p>{question}</p>
      {sent && <InsightFollowUp observation={observation} createdAt={event.created_at} />}
    </div>;
  }
  // Only archived events describe the original hit. The latest quote can
  // move outside the target or disappear while this heading stays visible.
  const crossingLabel = crossing && t((crossing.kind === 'book_crossing' ? 'bookMonitor.' : 'monitor.')
    + (earlier ? 'past' : 'crossing'), {
    vessel: crossing.vessel, port: crossing.port, nest: false,
  });
  const reminderLabel = reminder?.heads_up_hours ? t('bookingNudge.early', { hours: reminder.heads_up_hours })
    : t('voyages.reminderTitle');
  if (opportunity?.physical_offer_alert && !rest.length && event.mode === 'proactive') {
    // An owner's notifications have a separate feed thread from their chat.
    if (source?.role !== 'BUYER') return null;
    return <div data-testid="desk-proactive-card" className="desk-activity">
      <div className="desk-update">
        <p className="desk-update-title">
          <span><Bell aria-hidden="true" size={16} />{t('physicalAlert.title', {
            vessel: opportunity.physical_offer_alert.terms.vessel, nest: false,
          })}</span>
        </p>
        {text && !repeated && <p>{text}</p>}
        <PhysicalAlertNotice alert={opportunity.physical_offer_alert} />
      </div>
    </div>;
  }
  if (opportunity?.port_savings && !rest.length && event.mode === 'proactive') {
    if (source?.role !== 'BUYER') return null;
    const { comparison: { as_of: observed }, voyage } = opportunity.port_savings;
    return <div data-testid="desk-proactive-card" className="desk-activity">
      <div className="desk-update">
        <p className="desk-update-title">
          <span><Bell aria-hidden="true" size={16} />{t('portSavings.title')}</span>
          <time dateTime={observed}>{alertLabel(observed, voyage?.timezone ?? 'UTC', i18n.language, !!voyage)}</time>
        </p>
        {text && !repeated && <p>{text}</p>}
        <PortSavingsNotice snapshot={opportunity.port_savings} event={event} />
      </div>
    </div>;
  }
  const brief = opportunity && !rest.length && (!text || repeated) && standardBrief(opportunity);
  if (brief && opportunity) {
    return <div data-testid="desk-proactive-card" className="desk-activity">
      <div className="desk-update">
        <MorningBriefReply brief={brief} annual={opportunity.annual_availability} sent={sent} ask={briefTarget === event.id} />
      </div>
    </div>;
  }
  if (earlier) {
    return <div data-testid="desk-proactive-card" className="desk-earlier-crossing"
      data-desk-spread-crossing={crossing ? event.id : undefined}>
      {reminder ? <span>{reminder.vessel} · {reminder.port} · {reminderLabel}</span>
        : <span data-testid="monitor-crossing">{crossingLabel}</span>}
      {sent}
      {linked && alerts && (
        <button type="button" className="min-h-11 font-bold text-[var(--desk-accent)]"
          onClick={() => alerts.show(current)}>{t(reminder ? 'bookingNudge.latest' : 'monitor.latest')}</button>
      )}
    </div>;
  }
  return (
    <div data-testid="desk-proactive-card" className="desk-activity">
      <div className="desk-update" data-desk-spread-crossing={crossing && !rest.length ? event.id : undefined}>
        <p className="desk-update-title">
          <span data-testid={crossing ? 'monitor-crossing' : undefined} className={crossing ? 'desk-crossing-label' : undefined}>
            <Bell aria-hidden="true" size={16} />{crossingLabel ?? (reminder ? reminderLabel : t('feed.proactive'))}
          </span>
          {sent}
        </p>
        {crossing ? <SpreadMonitor source={crossing} hasHeading /> : reminder ? <BookingReminder key={reminder.artifact_id} reminder={reminder} /> : text && !repeated && <p>{text}</p>}
        {price ? (
          <DeskPriceCheck key={JSON.stringify([event.id, price.artifact_id, price.price_alert])}
            eventId={event.id} createdAt={event.created_at} artifact={price} />
        ) : opportunity && (
          <ProactiveOpportunityCard artifact={opportunity} eventArtifacts={event.artifacts}
            lastLookRule={standardLastLook(event)} inline />
        )}
      </div>
      {/* The actual order keeps the full message width and its original event. */}
      <ArtifactList event={event} cards={crossing || opportunity || reminder ? rest : event.artifacts} />
    </div>
  );
};

// Appends reuse the existing events. A transcript correction or card change
// supplies a new event object even when its ID stays the same.
const FeedEvent = React.memo(function FeedEvent({ event, linked, latest, repriced, source, card, request, receipt }: {
  linked: boolean;
  repriced: boolean;
  latest: boolean;
  receipt?: ExecutionReceiptArtifact;
  event: DeskEvent; source?: DeskEvent; card?: QuestionSource['card']; request?: string;
}) {
  switch (event.kind) {
    case 'user_text':
    case 'user_voice':
    case 'user_forwarded':
      return <UserMessage event={event} question={source && card ? { event: source, card, request } : undefined} />;
    case 'assistant_turn':
    case 'artifact':
      return <AssistantMessage event={event} linked={linked} latest={latest} repriced={repriced} />;
    case 'proactive_card':
      return <ProactiveCard event={event} linked={linked} />;
    case 'system_event':
      if (receipt) return <ExecutionReceiptCard artifact={receipt} event={event} compact />;
      return (
        <div className="flex flex-col items-center">
          {event.content.text && (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400">{event.content.text}</p>
          )}
          <ArtifactList event={event} />
        </div>
      );
    default:
      return null;
  }
});

/**
 * The artifacts of a voice session that the thread does not show yet. When the
 * thread reloads with the saved events, their copies of an artifact replace the live one.
 */
export function unsavedArtifacts(events: DeskEvent[], live: DeskArtifact[]): DeskArtifact[] {
  if (live.length === 0) return live;
  const saved = new Set(events.flatMap((event) => event.artifacts.map((artifact) => artifact.artifact_id)));
  return live.filter((artifact) => !saved.has(artifact.artifact_id));
}

// Existing utilities only: a new Tailwind class adds bytes to the global CSS that every page loads.
const HIGHLIGHT_CLASS = 'rounded-2xl ring-2 ring-emerald-500 ring-offset-4 ring-offset-[var(--desk-surface)]';

const HISTORY_PAGE = 100;
const NO_LIVE_ARTIFACTS: DeskArtifact[] = [];

function needsAttention(event: DeskEvent): boolean {
  return event.turn_state === 'running' || event.artifacts.some((card) => {
    switch (card.artifact_type) {
      case 'order_proposal': return card.status === 'pending' || needsOrderRecovery(card);
      case 'ladder_proposal': return card.rows.some((row) => row.status === 'pending');
      case 'mandate_proposal': return card.status === 'proposed';
      case 'clarification': return true;
      default: return false;
    }
  });
}

interface HistoryProps {
  answerQuestion?: AnswerQuestion;
  earlier?: EarlierMessages;
  earlierFeed?: EarlierFeed;
  cachedFeedStart?: DeskEvent;
  onReveal: () => void;
  events: DeskEvent[];
  restored?: DeskEvent;
  linkedEvent?: DeskEvent;
  revealedUpdate?: string;
  linkedRef: React.RefObject<HTMLDivElement | null>;
  liveArtifacts: DeskArtifact[];
}

// The server cursor is the start of the continuous suffix. Move only the
// *displayed* control over touching pins, including an answer-only overlap.
// A gap between two earlier turns is a label, never a second paging action.
function historyGaps(earlier?: EarlierMessages) {
  let boundary = earlier?.before;
  let between = false;
  const separated = new Set<string>();
  if (boundary !== undefined) {
    let nextQuestion: DeskEvent | undefined;
    for (const [question, answer] of earlierOrderPairs(earlier?.pinned).reverse()) {
      if (question.seq >= boundary) continue;
      if (answer.seq + 1 >= boundary) {
        boundary = question.seq;
        continue;
      }
      between = true;
      if (nextQuestion && answer.seq + 1 < nextQuestion.seq) separated.add(nextQuestion.id);
      nextQuestion = question;
    }
  }
  return { boundary, between, separated };
}

const isUpdate = (event: DeskEvent) => event.mode === 'proactive'
  && (event.kind === 'proactive_card' || event.kind === 'system_event');

// Use the local calendar for both grouping and display. Absolute dates
// stay accurate overnight and across New Year without a running timer.
function localDay(value: string): string | undefined {
  // Date.parse also accepts bare numbers such as '0' as calendar dates.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

// When paging moves a date to an earlier row, anchor the message text.
function messageTop(row: HTMLElement) {
  const first = row.firstElementChild;
  const body = first?.classList.contains('desk-history-day') ? first.nextElementSibling : null;
  return (body ?? row).getBoundingClientRect().top;
}

const MessageHistory = React.memo(function MessageHistory({
  events, restored, linkedEvent, linkedRef, revealedUpdate, liveArtifacts, earlier, earlierFeed, cachedFeedStart, onReveal, answerQuestion,
}: HistoryProps) {
  const { t, i18n } = useTranslation('desk');
  const repriced = useMemo(() => earlierHedges(events), [events]);
  const dayFormat = useMemo(() => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }), [i18n.language]);
  // A notification can load one isolated update well before the continuous
  // page. Only the feed's own cursor identifies where it is safe to continue.
  const anchorId = earlierFeed?.anchorId;
  const feedAnchor = useMemo(() => anchorId ? events.find(event =>
    event.id === anchorId && isUpdate(event)) : undefined, [events, anchorId]);
  // Returning from another tab can restore more than a local page even
  // after the server has no cursor left. This never enables a remote read.
  const [feedStart, setFeedStart] = useState(feedAnchor ?? cachedFeedStart);
  useLayoutEffect(() => {
    if (!feedStart && feedAnchor) setFeedStart(feedAnchor);
  }, [feedAnchor, feedStart]);
  // Only collapse messages from the initial read. A moving slice would unmount
  // approvals, lose keyboard focus and drop proposal watches on every append.
  const [{ older, updates }] = useState(() => {
    const positions = new Map<string, number>();
    const updates = new Map<string, number>();
    // Reserve a visible page of cached updates even if a full page of chat
    // arrived later. Reveal older cached pages before requesting another.
    const firstVisible = feedStart && events.filter(event => isUpdate(event)
      && event.thread_id === feedStart.thread_id && event.seq >= feedStart.seq).at(-HISTORY_PAGE);
    for (let i = 0; i < events.length - HISTORY_PAGE; i++) {
      const event = events[i];
      if (earlier?.pinned?.some(row => row.id === event.id)) continue;
      if (event !== restored && event.id !== restored?.content.reply_to && !needsAttention(event)) {
        if (feedStart && isUpdate(event) && event.thread_id === feedStart.thread_id && event.seq >= feedStart.seq) {
          if (firstVisible && event.seq < firstVisible.seq) updates.set(event.id, updates.size);
        } else positions.set(event.id, positions.size);
      }
    }
    return { older: positions, updates };
  });
  const [remaining, setRemaining] = useState(older.size);
  const [remainingUpdates, setRemainingUpdates] = useState(updates.size);
  const [start] = useState(() => earlier && { threadId: earlier.threadId, seq: earlier.before });
  const [retrying, setRetrying] = useState<'messages' | 'updates'>();
  const anchor = useRef<{
    row: HTMLElement; top: number; button: HTMLButtonElement; focused: boolean; buttonTop: number; before?: number;
    feed: boolean; keyboard: boolean; existing?: Set<Element>;
  } | null>(null);
  const reveal = (event: React.MouseEvent<HTMLButtonElement>, feed: boolean) => {
    const page = feed ? earlierFeed : earlier;
    if (page?.loading) return;
    const button = event.currentTarget;
    let row = button.parentElement?.nextElementSibling;
    while (row && !row.hasAttribute('data-desk-event-id')) row = row.nextElementSibling;
    if (row instanceof HTMLElement) {
      anchor.current = {
        row, top: messageTop(row), button, focused: document.activeElement === button,
        buttonTop: button.getBoundingClientRect().top, before: earlier?.before, feed, keyboard: event.detail === 0,
        // A page can overlap a notification already opened by ID.
        existing: feed ? new Set(row.parentElement?.querySelectorAll('[data-desk-older-update]')) : undefined,
      };
    }
    if (feed && remainingUpdates) setRemainingUpdates(count => Math.max(0, count - HISTORY_PAGE));
    else if (!feed && gap >= 0) setRemaining(count => Math.max(0, count - HISTORY_PAGE));
    else if (page) {
      setRetrying(page.error ? (feed ? 'updates' : 'messages') : undefined);
      void page.load();
    }
  };

  useLayoutEffect(() => {
    const pending = anchor.current;
    if (!pending) return;
    const { row, button, focused, feed } = pending;
    const page = feed ? earlierFeed : earlier;
    const viewport = row.closest('[role="log"]')?.parentElement;
    if (page?.loading) {
      // If the reader scrolls away during a slow request, preserve that new
      // position. The browser may also anchor the log when the page arrives.
      const remember = () => {
        pending.top = messageTop(row);
        pending.buttonTop = button.getBoundingClientRect().top;
      };
      viewport?.addEventListener('scroll', remember, { passive: true });
      return () => viewport?.removeEventListener('scroll', remember);
    }
    anchor.current = null;
    if (page?.error || !row.isConnected) return;
    const keepFocus = focused && (document.activeElement === button || document.activeElement === document.body);
    const { before } = pending;
    // A page can advance the cursor but only repeat mounted turns. Anchor
    // the moving button in that case so the next Enter still loads history.
    if (!feed && keepFocus && button.isConnected && earlier?.pinned && before !== undefined && earlier.before < before
      && !events.some(event => event.thread_id === earlier.threadId && event.seq >= earlier.before && event.seq < before
        && !earlier.pinned?.some(pin => pin.id === event.id))) {
      if (viewport) viewport.scrollTop += button.getBoundingClientRect().top - pending.buttonTop;
      button.focus({ preventScroll: true });
      onReveal();
      return;
    }
    if (viewport) viewport.scrollTop += messageTop(row) - pending.top;
    onReveal();
    if (!keepFocus) return;
    // The two histories are interleaved. Focus only the page that was requested.
    let revealed = row.previousElementSibling;
    while (revealed && (!revealed.hasAttribute('data-desk-historical')
      || revealed.hasAttribute('data-desk-older-update') !== feed || pending.existing?.has(revealed))) {
      revealed = revealed.previousElementSibling;
    }
    if (feed && !revealed) revealed = row;
    // The last page can consist entirely of the already-mounted pair.
    if (!revealed && row.hasAttribute('data-desk-historical')) revealed = row;
    // Page Down can leave the button focused far above the reader. In that
    // case put keyboard focus on the first message starting in view.
    const bounds = viewport?.getBoundingClientRect();
    // The newly revealed update can be far taller than the button it
    // replaced. Keep its beginning visible for a keyboard reader.
    if (feed && pending.keyboard && revealed instanceof HTMLElement && viewport && bounds?.height
      && pending.buttonTop >= bounds.top - 1 && pending.buttonTop < bounds.bottom) {
      const top = revealed.getBoundingClientRect().top;
      if (top < bounds.top || top >= bounds.bottom) viewport.scrollTop += top - bounds.top;
      revealed.focus({ preventScroll: true });
      onReveal();
      return;
    }
    if (bounds?.height && revealed && revealed.getBoundingClientRect().bottom <= bounds.top) {
      revealed = row;
      while (revealed.nextElementSibling && revealed.getBoundingClientRect().top < bounds.top
        && revealed.nextElementSibling.getBoundingClientRect().top < bounds.bottom) {
        revealed = revealed.nextElementSibling;
      }
    }
    if (revealed instanceof HTMLElement) revealed.focus({ preventScroll: true });
  }, [remaining, remainingUpdates, earlier, earlierFeed, events, onReveal]);

  const liveIds = new Set(liveArtifacts.map((artifact) => artifact.artifact_id));
  // Decide whether the first date is needed only after finding the visible rows.
  const rows: (React.ReactElement | { index: number; historical: boolean; day?: string; receipt?: ExecutionReceiptArtifact })[] = [];
  let previousDay: string | undefined;
  let multipleDays = false;
  let gap = -1;
  let feedGap = -1;
  const continuous = feedAnchor ?? (remainingUpdates ? feedStart : undefined);
  // The first cursor can arrive after the log collapsed its initial rows.
  // Exhausting it must not put the visible updates back into chat paging.
  const feedThreadId = continuous?.thread_id ?? feedStart?.thread_id;
  let remoteGap = -1;
  const { boundary, between, separated } = historyGaps(earlier);
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const linked = event === linkedEvent;
    const update = isUpdate(event);
    const inFeed = update && event.thread_id === feedThreadId && (!continuous || event.seq >= continuous.seq);
    const position = inFeed ? updates.get(event.id) : older.get(event.id);
    const historical = position !== undefined || (start && event.thread_id === start.threadId && event.seq < start.seq)
      || (update && feedStart && event.thread_id === feedStart.thread_id && event.seq < feedStart.seq);
    if (position !== undefined && position < (inFeed ? remainingUpdates : remaining) && !linked && event.id !== revealedUpdate && !needsAttention(event)
      && !event.artifacts.some((artifact) => liveIds.has(artifact.artifact_id))) {
      if (inFeed) feedGap = -1;
      else gap = rows.length;
      continue;
    }
    if (event.seq === boundary && event.thread_id === earlier?.threadId) remoteGap = rows.length;
    if (separated.has(event.id)) {
      rows.push(<div className="desk-history-gap" key={`gap-${event.id}`}>{t('feed.unloadedGap')}</div>);
    }
    if (inFeed && continuous && feedGap < 0) feedGap = rows.length;
    const receipt = event.kind === 'system_event' ? repeatedReceipt(event) : undefined;
    const day = receipt && !utcInstant(event.created_at) ? undefined : localDay(event.created_at);
    const beginsDay = day && day !== previousDay;
    if (beginsDay) {
      if (previousDay) multipleDays = true;
      previousDay = day;
    }
    // Dated alerts and receipts already introduce their day in the shared timeline.
    const showDay = beginsDay && event.kind !== 'proactive_card' && !receipt;
    rows.push({ index: i, historical: !!historical, day: showDay ? day : undefined, receipt });
  }
  const pagingButton = (feed: boolean) => {
    const page = feed ? earlierFeed : earlier;
    const key = feed ? 'updates' : 'messages';
    const label = t(feed ? 'feed.earlierUpdates' : between ? 'feed.showBetween' : 'feed.showEarlier');
    const Icon = feed ? Bell : History;
    return (
      <div key={key} className="desk-earlier" data-desk-earlier-updates={feed ? '' : undefined}>
        {/* Keep the same space while retrying so the button and messages stay put. */}
        {(page?.error || (page?.loading && retrying === key)) && (
          <p role="alert" className={page.loading ? 'invisible' : undefined}>{t(feed ? 'feed.updatesError' : 'feed.earlierError')}</p>
        )}
        <button type="button" onClick={event => reveal(event, feed)} aria-label={label}
          aria-disabled={page?.loading} aria-busy={page?.loading}>
          <Icon aria-hidden size={16} />
          <span className={page?.loading ? 'invisible' : undefined}>{label}</span>
          {page?.loading && <span className="absolute inset-0 flex items-center justify-center">{t('session.loading')}</span>}
        </button>
      </div>
    );
  };
  if (feedGap >= 0) rows.splice(feedGap, 0, pagingButton(true));
  // The chat cursor excludes pinned rows. They can already cover everything
  // back to sequence 1, unless we still need to reconcile disputed terms.
  const needsPage = earlier && (boundary !== 1 || earlier.verifyingOrders || earlier.error || earlier.loading);
  if (gap >= 0 || needsPage) {
    const first = Math.max(gap >= 0 ? gap : remoteGap, 0);
    rows.splice(first + (feedGap >= 0 && feedGap < first ? 1 : 0), 0, pagingButton(false));
  }
  return rows.map(row => {
    if (React.isValidElement(row)) return row;
    const { index: i, historical } = row;
    const event = events[i];
    const linked = event === linkedEvent;
    const update = isUpdate(event);
    const question = event.kind === 'user_text' ? answerQuestion?.(event, events[i - 1]) : undefined;
    return (
      <div
        key={event.id}
        ref={linked ? linkedRef : undefined}
        data-desk-event-id={event.id}
        data-desk-kind={event.kind}
        data-desk-older-update={update && historical ? '' : undefined}
        data-linked={linked ? 'true' : undefined}
        className={(revealedUpdate ? event.id === revealedUpdate : linked) ? HIGHLIGHT_CLASS : undefined}
        data-desk-historical={historical ? '' : undefined}
        // Live captions and unspoken replies already have their own announcements.
        aria-live={historical || event.mode === 'call' ? 'off' : undefined}
        tabIndex={-1}
      >
        {multipleDays && row.day && (
          <time className="desk-history-day" dateTime={row.day} aria-live="off">
            {dayFormat.format(new Date(event.created_at))}
          </time>
        )}
        <FeedEvent event={event} linked={linked} latest={i === events.length - 1} repriced={repriced.has(event.id)}
          receipt={row.receipt} source={question?.event} card={question?.card} request={question?.request} />
      </div>
    );
  });
});

// Alerts from other threads can sort after a reply that just arrived.
function latestReplyId(events: DeskEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.kind === 'assistant_turn' && event.mode !== 'call') return event.id;
  }
}

/** One shortcut follows the first order that still needs review. Both
 * history paging and live updates can settle an individual card. */
function EarlierOrderJump({ pinned, events, jump, endRef }: {
  pinned: EarlierOrders;
  events: DeskEvent[];
  jump: (pair: EarlierOrder) => void;
  endRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation('desk');
  const { proposals } = useDeskLive();
  const productId = useId();
  // The last page can remove the shortcut itself. Move focus before the
  // history anchor mistakes a detached shortcut for its own paging button.
  const returnFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) endRef.current?.focus({ preventScroll: true });
    };
  }, [endRef]);
  const pending = earlierOrderPairs(pinned).filter(([, answer]) => {
    const order = events.find(event => event.id === answer.id)?.artifacts[0];
    if (order?.artifact_type !== 'order_proposal') return false;
    const state = displayedOrder(order, proposals.get(order.proposal_id));
    return state.status === 'pending' || needsOrderRecovery(state) || (!state.order_id && needsOrderRecovery(order));
  });
  if (!pending.length) return null;
  const label = pending.length === 1 ? t('feed.earlierOrder') : t('feed.earlierOrders', { count: pending.length });
  const card = pending[0][1].artifacts[0];
  const product = pending.length === 1 && card?.artifact_type === 'order_proposal'
    ? formatMarketProduct(card.market_product) : '';
  return (
    <button ref={returnFocus} type="button" className="desk-latest" aria-label={label}
      aria-describedby={product ? productId : undefined} onClick={() => jump(pending[0])}>
      <ArrowUp aria-hidden="true" className="h-4 w-4" />
      <span>{label}</span>
      {product && <span id={productId} className="desk-earlier-product">{product}</span>}
    </button>
  );
}

interface DeskFeedProps {
  threadId?: string | null;
  role?: DeskRole;
  answerQuestion?: AnswerQuestion;
  revealChoice?: React.RefObject<((option: HTMLButtonElement) => void) | null>;
  pending?: PendingQuestion;
  recoveringTurnId?: string;
  earlier?: EarlierMessages;
  earlierFeed?: EarlierFeed;
  cachedFeedStart?: DeskEvent;
  events: DeskEvent[];
  sending: boolean;
  voiceActive?: boolean;
  captions?: CallCaptions;
  callCards?: CallCards;
  examples?: { role: DeskRole; alerts?: boolean; voyages?: boolean; procurement?: boolean; onSelect: (text: string) => void };
  /** Artifacts that a voice session sent before the thread saved them. */
  liveArtifacts?: DeskArtifact[];
  /**
   * The event or artifact ID of a deep link, such as `/m/desk?event=<id>` from
   * a push notification. The feed scrolls to it once and highlights it.
   */
  linkedId?: string | null;
  visitKey?: string;
  onWatchJump?: (eventId: string) => void;
  receiptId?: string;
  returnLadder?: string;
}

// The session also owns the draft, interim voice transcript and call timer.
// None of those updates needs to walk the message history.
export const DeskFeed = React.memo(function DeskFeed({
  events, sending, examples, voiceActive, captions, callCards = NO_CALL_CARDS, earlier, earlierFeed, cachedFeedStart, pending, recoveringTurnId, revealChoice, answerQuestion,
  liveArtifacts = NO_LIVE_ARTIFACTS, linkedId = null, visitKey, onWatchJump, threadId, role, receiptId, returnLadder,
}: DeskFeedProps) {
  const { t } = useTranslation('desk');
  const logRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const linkedRef = useRef<HTMLDivElement>(null);
  const handledVisit = useRef<string | null>(null);
  const linkedEvent = useMemo(() => {
    if (returnLadder) return events.find(event => event.id === linkedId && event.thread_id === threadId && event.kind === 'assistant_turn');
    if (linkedId) return events.find(event => matchesDeepLink(event, linkedId));
    if (receiptId) return events.find(event => event.id === receiptId && event.kind === 'system_event' && event.mode === 'proactive');
  }, [events, linkedId, receiptId, returnLadder, threadId]);
  const live = useMemo(() => unsavedArtifacts(events, liveArtifacts), [events, liveArtifacts]);
  const bookMonitoring = useBookMonitoring();
  const handoff = useMemo(() => new Map<string, Reading>(), [threadId]);
  const { monitors, reminders } = useMemo(() => {
    const latest = new Map<string, string>();
    const revisions = new Map<string, number>();
    const record = (watch: { watch_id: string; revision: number }, artifact: string) => {
      // A replay projects the *current* status on the original receipt. A
      // later quote is a snapshot, and may predate a stop, resize or pause.
      if (watch.revision < (revisions.get(watch.watch_id) ?? 0)) return;
      revisions.set(watch.watch_id, watch.revision);
      latest.set(watch.watch_id, artifact);
    };
    const reminders = new Map<string, string>();
    for (const event of events) for (const card of event.artifacts) {
      if (card.artifact_type === 'booking_reminder' && event.mode === 'proactive' && event.kind === 'proactive_card') {
        reminders.set(card.watch_id, card.artifact_id);
      } else if (card.artifact_type === 'spread_monitor' && (card.kind !== 'review') === (event.mode === 'proactive')) {
        record(card, card.artifact_id);
      } else if (bookMonitoring && card.artifact_type === 'voyage_quote') {
        record(card.watch, card.artifact_id);
      } else if (card.artifact_type === 'voyage_draft') {
        const receipt = card.superseded_watch ?? card.saved_watch;
        if (receipt) record(receipt, card.artifact_id);
      }
    }
    return { monitors: latest, reminders };
  }, [events, bookMonitoring]);
  const empty = events.length === 0 && live.length === 0 && !sending && !captions?.heard && !captions?.said;
  const [showJump, setShowJump] = useState(false);
  const [reviewing, setReviewing] = useState<'reply' | 'price' | null>(null);
  const returnTo = useRef<string | { from: HTMLButtonElement; fallback: HTMLButtonElement } | null>(null);
  const detachedQuote = useRef<string | null>(null);
  const mountedEvents = useRef(events);
  const captionOnly = !!captions && !events.length && !live.length && !sending;
  const following = useRef(true);
  // Showing a settled call card is a one-time scroll, not a reader leaving the tail.
  const shownCardTop = useRef<number | null>(null);
  const followed = useRef<{ top: number; height: number; content: number } | undefined>(undefined);
  const rememberEnd = useCallback((viewport: HTMLElement) => {
    followed.current = { top: viewport.scrollTop, height: viewport.clientHeight, content: viewport.scrollHeight };
  }, []);
  const wasSending = useRef(false);
  const replyId = useMemo(() => latestReplyId(events), [events]);
  const previousReplyId = useRef(replyId);
  // The answer may already be in history when a drawer reopens. Its own
  // question identifies it even when other answers and alerts came later.
  const restored = useMemo(() => {
    if (!recoveringTurnId) return;
    const question = findClientTurn(events, recoveringTurnId);
    if (!question) return;
    return events.find(event => event.kind === 'assistant_turn' && event.content.reply_to === question.id) ?? question;
  }, [events, recoveringTurnId]);
  // An automatic scroll to the question pauses tail following. Still open
  // its reply at the start unless the reader moved away (null).
  const recovery = useRef<{ turnId?: string; top?: number | null }>({});
  const jumpAnchor = useRef<{ row: HTMLElement; scroll: () => void; top: number } | null>(null);

  // Measure on scroll, before an incoming message changes the log's height.
  // Leave room for the log's bottom padding and fractional scroll positions.
  const trackPosition = useCallback(() => {
    const viewport = logRef.current?.parentElement;
    if (!viewport) return;
    if (shownCardTop.current !== null) {
      if (Math.abs(viewport.scrollTop - shownCardTop.current) <= 1) return;
      shownCardTop.current = null;
    }
    // The jump button takes a row on taller screens. Compare with the space
    // available once it disappears so it can't keep itself visible.
    const available = viewport.parentElement?.clientHeight || viewport.clientHeight;
    const atEnd = viewport.scrollHeight - viewport.scrollTop - available <= 32;
    if (atEnd === following.current) return;
    following.current = atEnd;
    setShowJump(!atEnd);
  }, []);

  // After the keyboard closes, keep the intended pair in view only while
  // the reader has kept the same focus and scroll position.
  const reveal = useCallback((row: HTMLElement, scroll = () => row.scrollIntoView?.({ block: 'center' })) => {
    const viewport = logRef.current?.parentElement;
    if (!viewport || !viewport.contains(row)) return;
    recovery.current.top = null;
    row.focus({ preventScroll: true });
    scroll();
    jumpAnchor.current = { row, scroll, top: viewport.scrollTop };
    trackPosition();
  }, [trackPosition]);
  useImperativeHandle(revealChoice, () => option => reveal(option), [reveal]);

  // Pin just the requested row if it was folded into older updates. Only
  // a click may move the reader, never an arriving alert or a later rerender.
  const [watchJump, setWatchJump] = useState<{ id: string; visit?: string | null }>();
  const watchVisit = visitKey ?? linkedId;
  const jumpedTo = watchJump?.visit === watchVisit ? watchJump : undefined;
  const watchAlerts = useMemo(() => ({
    reminders,
    show(artifactId: string) {
      const row = mountedEvents.current.find(event => event.artifacts.some(card => card.artifact_id === artifactId));
      if (!row) return;
      setWatchJump({ id: row.id, visit: watchVisit });
      onWatchJump?.(row.id);
    },
  }), [reminders, watchVisit, onWatchJump]);
  useLayoutEffect(() => {
    const log = logRef.current;
    const viewport = log?.parentElement;
    if (!jumpedTo || !log || !viewport) return;
    const row = Array.from(log.children).find(node => node.getAttribute('data-desk-event-id') === jumpedTo.id);
    if (row instanceof HTMLElement) reveal(row, () => {
      // Scroll only the conversation. Moving an outer container can leave
      // the heading behind the phone header when private prices load.
      viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 8;
    });
  }, [jumpedTo, reveal]);

  const viewQuestion = useCallback(({ event, card }: QuestionSource, key: string) => {
    const log = logRef.current;
    const viewport = log?.parentElement;
    if (!log || !viewport) return;
    // Only the scoped, UUID-validated event and card can be a destination.
    // Already answered choices are disabled, so focus their named group.
    const group = log.querySelector<HTMLElement>(
      `[data-desk-event-id="${event.id}"] [data-desk-clarification-id="${card.artifact_id}"]`,
    );
    if (!group) return;
    const request = mountedEvents.current.find(row => row.id === event.content.reply_to && row.thread_id === event.thread_id
      && row.seq < event.seq && row.kind.startsWith('user_'));
    const parent = request && log.querySelector<HTMLElement>(`[data-desk-event-id="${request.id}"]`);
    returnTo.current = key;
    setReviewing('reply');
    reveal(group, () => {
      // A long instruction, another card or the keyboard can hide the selected
      // option. Include as much context as fits, remeasuring after a resize.
      const selected = group.querySelector<HTMLElement>('button[aria-pressed="true"]') ?? group;
      const bottom = selected.getBoundingClientRect().bottom;
      const target = [parent, group.closest<HTMLElement>('.desk-artifact'), group].find(node =>
        node && viewport.contains(node) && bottom - node.getBoundingClientRect().top <= viewport.clientHeight);
      (target ?? selected).scrollIntoView?.({ block: 'start' });
    });
  }, [reveal]);

  const revealCard = useCallback((control: HTMLElement, frame: Element, price = false) => {
    const viewport = logRef.current?.parentElement;
    if (!viewport) return;
    reveal(control, () => {
      // Open at the top of the order. On return include the checked
      // price and its controls, even if the original alert is taller.
      // Keep focus visible as the keyboard opens or the header wraps.
      const card = frame.getBoundingClientRect();
      const focus = control.getBoundingClientRect();
      const padding = Math.max(0, Math.min(8, (viewport.clientHeight - focus.height) / 2));
      const quote = price ? frame.querySelector('[role=status]')?.getBoundingClientRect() : null;
      const bottom = Math.max(focus.bottom, quote?.bottom ?? focus.bottom);
      const top = Math.max(card.top - padding, bottom + padding - viewport.clientHeight);
      viewport.scrollTop += Math.min(top, focus.top - padding) - viewport.getBoundingClientRect().top;
    });
  }, [reveal]);

  const drafts = useMemo(() => ({
    threadId, role, events, voice: live,
    view(event: DeskEvent, from: HTMLButtonElement, fallback: HTMLButtonElement) {
      const rows = Array.from(logRef.current?.querySelectorAll<HTMLElement>('[data-desk-event-id]') ?? [])
        .filter(row => row.dataset.deskEventId === event.id);
      const badge = rows.length === 1 && rows[0].querySelector<HTMLElement>('[data-desk-order-badge]');
      if (!badge || !badge.querySelector('[data-status="pending"]')) return;
      const card = badge.closest('.desk-artifact');
      if (!card) return;
      returnTo.current = { from, fallback };
      setReviewing('price');
      revealCard(badge, card);
    },
  }), [events, threadId, role, live, revealCard]);

  const closeReview = useCallback(() => {
    returnTo.current = null;
    setReviewing(null);
  }, []);
  const findOrigin = useCallback(() => {
    const source = returnTo.current;
    const log = logRef.current;
    if (!source || !log) return;
    if (typeof source === 'string') return log.querySelector<HTMLElement>(`[data-desk-answer-question="${source}"]`);
    // A settlement removes the draft comparison but leaves its quote intact.
    if (log.contains(source.from)) return source.from;
    if (log.contains(source.fallback)) return source.fallback;
  }, []);
  const goBack = () => {
    const quote = findOrigin();
    closeReview();
    if (!quote) return;
    const price = reviewing === 'price' && quote.closest('.desk-update');
    if (price) revealCard(quote, price, true);
    else reveal(quote);
  };
  // Escape may return to a pending quote before its POST settles. The saved
  // bubble is a separate row. Remember only a button still focused at removal.
  const pendingRow = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    return () => {
      const active = document.activeElement;
      if (active && row.contains(active)) detachedQuote.current = active.getAttribute('data-desk-answer-question');
    };
  }, []);
  useLayoutEffect(() => {
    // Keep the jump handler stable on append. Look up the parent only on demand.
    mountedEvents.current = events;
    // A stale or refused send can remove the quote entirely.
    if (returnTo.current && !findOrigin()) closeReview();
  }, [events, pending, answerQuestion, closeReview, findOrigin]);

  useLayoutEffect(() => {
    const log = logRef.current;
    const viewport = log?.parentElement;
    if (!log || !viewport) return;
    const privateHeights = new WeakMap<Element, number>();
    const onScroll = () => {
      // The scroll event from following may run *after* a private read grew
      // the log or a keyboard shrank the viewport. If the reader has not
      // moved, let ResizeObserver handle that change in available space.
      const previous = followed.current;
      followed.current = undefined;
      if (following.current && previous?.top === viewport.scrollTop
        && (previous.height > viewport.clientHeight || previous.content < viewport.scrollHeight)) return;
      const { top } = recovery.current;
      if (top != null && Math.abs(viewport.scrollTop - top) > 1) recovery.current.top = null;
      if (jumpAnchor.current && Math.abs(viewport.scrollTop - jumpAnchor.current.top) > 1) jumpAnchor.current = null;
      trackPosition();
    };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    // Removing a composer hint can clamp the log to a new bottom, with its
    // scroll still queued when useDeskViewport shrinks the shell. Capture
    // that exact position before layout changes, only if still at the end.
    const visual = window.visualViewport;
    const beforeResize = () => {
      if (following.current && Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop) <= 1) {
        rememberEnd(viewport);
      }
    };
    visual?.addEventListener('resize', beforeResize, true);
    // A taller composer, including a pasted quote, can shrink the viewport
    // without adding a message. Follow the bottom only for a reader already
    // there. Keep the page and any open approval dialog in place.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      // Closing a phone keyboard can remove the side gutter, rewrap the
      // request and clip the heading. Respect any later focus or scroll.
      const jump = jumpAnchor.current;
      if (jump && document.activeElement === jump.row && Math.abs(viewport.scrollTop - jump.top) <= 1
        && entries.some(entry => entry.target === viewport)) {
        jump.scroll();
        jump.top = viewport.scrollTop;
      }
      // A private quote or a focused order check can grow after its first
      // render. Follow it at the end so the jump row cannot hide Refresh.
      // Opening an unrelated disclosure must still preserve the reading position.
      let privateStatusGrew = false;
      const statusPanels = '[data-booking-recap], [data-monitor-status], [data-desk-check]';
      for (const status of log.querySelectorAll<HTMLElement>(statusPanels)) {
        if (status.hasAttribute('data-desk-check') && !status.contains(document.activeElement)) continue;
        const height = status.offsetHeight;
        if (height > (privateHeights.get(status) ?? 0) && !status.querySelector('details[open]')) privateStatusGrew = true;
        privateHeights.set(status, height);
      }
      const contentOnly = entries.length === 1 && entries[0].target === log;
      if (returnTo.current || shownCardTop.current !== null || !following.current || (contentOnly && !privateStatusGrew)) {
        trackPosition();
      } else if (following.current && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
        // A shorter price result can dismiss Jump to latest. Following the
        // final padding on that resize would hide the focused retry button.
        const action = document.activeElement;
        if (action?.matches('[data-desk-price-check] button') && log.contains(action)) {
          const top = action.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
          if (top >= -1 && top < viewport.clientHeight) {
            viewport.scrollTop += Math.max(0, top - 4);
            return;
          }
        }
        viewport.scrollTop = viewport.scrollHeight;
        rememberEnd(viewport);
      }
    });
    observer?.observe(viewport);
    observer?.observe(log);
    return () => {
      observer?.disconnect();
      viewport.removeEventListener('scroll', onScroll);
      visual?.removeEventListener('resize', beforeResize, true);
    };
  }, [empty, trackPosition, rememberEnd]);

  const jumpToLatest = useCallback(() => {
    shownCardTop.current = null;
    following.current = true;
    setShowJump(false);
    endRef.current?.scrollIntoView?.({ block: 'end' });
    const viewport = logRef.current?.parentElement;
    if (viewport) rememberEnd(viewport);
  }, [rememberEnd]);

  // A deliberate send resumes following. Incoming alerts, replies and voice
  // cards leave a reader at their place, including behind an approval dialog.
  useLayoutEffect(() => {
    if (recovery.current.turnId !== recoveringTurnId) recovery.current = { turnId: recoveringTurnId };
    const startedSending = sending && !wasSending.current;
    wasSending.current = sending;
    const newReply = replyId && replyId !== previousReplyId.current;
    previousReplyId.current = replyId;
    const transfer = detachedQuote.current;
    detachedQuote.current = null;
    // Back/Forward can return to a previously handled history key.
    if (!linkedRef.current) handledVisit.current = null;
    // Keep room for the original button when the dialog returns focus to it.
    if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    const targetKey = visitKey ?? linkedId ?? receiptId ?? null;
    if (handledVisit.current !== targetKey && linkedRef.current) {
      if (returnTo.current) closeReview();
      handledVisit.current = targetKey;
      const row = linkedRef.current;
      if (returnLadder) {
        // Refocus only the requested group, including on a multi-card turn.
        // A user who moved away during the history read keeps their focus.
        const panel = row.querySelector<HTMLElement>(`[data-desk-ladder="${returnLadder}"]`);
        const check = panel?.querySelector<HTMLButtonElement>('.desk-ladder-refresh:enabled');
        const target = check ?? row;
        const scroll = () => (check ? panel : row)?.scrollIntoView?.({ block: 'center' });
        if (document.activeElement === document.body) reveal(target, scroll);
        else {
          scroll();
          trackPosition();
        }
        return;
      }
      // On a small phone the receipt can be taller than the pane. Keep
      // its opener in view when returning, including after Jump appears.
      const opener = !linkedId && receiptId ? row.querySelector<HTMLButtonElement>('[data-desk-receipt-rule]') : null;
      const scroll = () => {
        row.scrollIntoView?.({ block: 'center' });
        opener?.scrollIntoView?.({ block: 'nearest' });
      };
      const active = document.activeElement;
      if (opener && (active === document.body || active?.matches('[role="tab"][aria-selected="true"], nav a[aria-current="page"]'))) {
        reveal(opener, scroll);
      } else {
        scroll();
        trackPosition();
      }
      return;
    }
    if (returnTo.current) {
      if (!startedSending) return;
      closeReview();
    }
    if (transfer && !startedSending && document.activeElement === document.body) {
      const saved = logRef.current?.querySelectorAll<HTMLElement>('[data-desk-kind="user_text"] [data-desk-answer-question]');
      const quote = saved && Array.from(saved).find(button => button.dataset.deskAnswerQuestion === transfer);
      if (quote) {
        reveal(quote, () => quote.scrollIntoView?.({ block: 'nearest' }));
        return;
      }
    }
    const restore = restored && !linkedId && recovery.current.top !== null;
    if (startedSending || following.current || (restore && recovery.current.top !== undefined)) {
      // Open a new, oversized answer at its first line. Loading an existing
      // conversation and explicitly jumping to the end still show the tail.
      const log = logRef.current;
      const viewport = log?.parentElement;
      const target = restore ? restored.id : newReply && replyId !== restored?.id ? replyId : undefined;
      const row = target && log
        ? Array.from(log.querySelectorAll<HTMLElement>('[data-desk-event-id]'))
          .find((item) => item.dataset.deskEventId === target)
        : null;
      if (viewport && row && !row.hasAttribute('data-desk-historical')) {
        const bounds = row.getBoundingClientRect();
        const start = viewport.scrollTop + bounds.top - viewport.getBoundingClientRect().top;
        // Include any alerts after the answer when checking whether it fits.
        if (bounds.height && viewport.scrollHeight - start > viewport.clientHeight) {
          viewport.scrollTop = Math.max(0, start - 12);
          if (restore) recovery.current.top = viewport.scrollTop;
          trackPosition();
          return;
        }
      }
      jumpToLatest();
    }
  }, [events.length, replyId, recoveringTurnId, restored?.id, live.length, captions?.said, captions?.heard, sending, pending?.clientTurnId, linkedId, visitKey, receiptId, returnLadder,
    linkedEvent?.id, jumpToLatest, trackPosition, closeReview, reveal]);

  const pinnedBefore = useRef(callCards.pinnedIds);
  useLayoutEffect(() => {
    const left = [...pinnedBefore.current].find(id => !callCards.pinnedIds.has(id));
    pinnedBefore.current = callCards.pinnedIds;
    const log = logRef.current;
    if (!left || !log || returnTo.current || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    // A reader of older messages stays put, unless they explicitly moved the card.
    if (!following.current && !callCards.movableIds.has(left)) return;
    const selector = `[data-desk-artifact-id=${JSON.stringify(left)}]`;
    const card = log.querySelector(selector);
    if (!card) return;
    card.scrollIntoView?.({ block: 'nearest' });
    if (following.current) shownCardTop.current = log.parentElement?.scrollTop ?? null;
    return highlightTarget(selector);
  }, [callCards.pinnedIds, callCards.movableIds]);

  if (empty && voiceActive) return null;
  if (empty) {
    const supplier = examples?.role === 'SUPPLIER';
    const starters = [
      t(supplier ? 'feed.exampleBid' : examples?.procurement ? 'feed.exampleProcurement' : 'feed.exampleOffer'),
      t(examples?.voyages && !supplier ? 'voyages.start' : 'feed.exampleTrades'),
    ];
    if (examples?.alerts) starters.push(t(supplier ? 'feed.exampleAlertSupplier' : 'feed.exampleAlertBuyer'));
    return (
      <div className="desk-welcome">
        <h2>{t('feed.emptyTitle')}</h2>
        {examples && (
          <div className="desk-starters">
            {starters.map(question => (
              <button key={question} type="button" onClick={() => examples.onSelect(question)}>
                {question}
                <CornerRightDown aria-hidden size={17} />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const jumpLabel = t(reviewing === 'price' ? 'priceCheck.back' : reviewing ? 'feed.backToReply' : 'feed.jumpToLatest');
  return (
    <div className="desk-messages flex h-full min-h-0 flex-col" onKeyDown={event => {
      if (!reviewing || event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing
        || !event.currentTarget.contains(event.target as Node) || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      goBack();
    }}>
      <CallCardsContext.Provider value={callCards}>
      <PriceDraftContext.Provider value={drafts}>
      <LatestMonitor.Provider value={monitors}>
      <WatchAlerts.Provider value={watchAlerts}>
      <WatchHandoff.Provider value={handoff}>
      <ViewQuestion.Provider value={viewQuestion}>
      <div className={`min-h-0 flex-1 overflow-y-auto ${showJump ? '' : '[overflow-anchor:none]'}`}>
        <div ref={logRef} role="log" aria-live="polite" aria-label={t('feed.label')}
          tabIndex={captionOnly ? 0 : undefined} className="desk-log">
          {events.length > 0 && (
            <MessageHistory events={events} restored={restored} linkedEvent={linkedEvent} linkedRef={linkedRef} liveArtifacts={liveArtifacts}
              earlier={earlier} earlierFeed={earlierFeed} cachedFeedStart={cachedFeedStart}
              onReveal={trackPosition} answerQuestion={answerQuestion} revealedUpdate={jumpedTo?.id} />
          )}
          {captions?.heard && <Caption from="user" text={captions.heard} compact={!captionOnly} />}
          {live.length > 0 && (
            <div data-testid="desk-live-artifacts" aria-live={captions ? 'off' : undefined} className="flex w-full min-w-0 flex-col items-start gap-3">
              <p className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <Radio aria-hidden="true" className="h-3 w-3" />
                {t('voice.liveArtifacts')}
              </p>
              <UnsavedCards>
                {live.map((artifact) => <FeedArtifact key={artifact.artifact_id} artifact={artifact} />)}
              </UnsavedCards>
            </div>
          )}
          {captions?.said && <Caption from="vela" text={captions.said} compact={!captionOnly} />}
          {sending && pending && (
            <div ref={pendingRow} className="flex justify-end" data-desk-pending="" role="group" aria-label={t('feed.you')}>
              <div className="desk-message desk-user">
                {pending.mode !== 'type' && (
                  <span className="mb-0.5 flex items-center gap-1 text-[11px] opacity-80">
                    {pending.mode === 'forwarded' ? <Forward aria-hidden size={13} /> : <Mic aria-hidden size={13} />}
                    {t(pending.mode === 'forwarded' ? 'feed.forwardedAttachment' : 'feed.viaDictation')}
                  </span>
                )}
                <AnswerText question={answerQuestion?.(pending, live.length ? undefined : events.at(-1))}
                  turnId={pending.clientTurnId} text={pending.text} />
              </div>
            </div>
          )}
          {sending && (
            <p role="status" className="desk-thinking">
              <svg aria-hidden="true" focusable="false" width="32" height="24" viewBox="0 0 32 24" fill="none">
                <g className="desk-thinking__boat">
                  <path fill="#498ecc" d="M15 1v12H6C10.5 10 13.8 6 15 1Z" />
                  <path fill="#8cb048" d="M17 4c4 2 6.4 5.2 7 9h-7Z" />
                  <path className="desk-thinking__hull" d="M5 14.5h22c-1 2.6-2.6 4.5-5 4.5H10c-2.4 0-4-1.9-5-4.5Z" />
                </g>
                <path className="desk-thinking__water" stroke="#94a9bd" strokeWidth="1.75" strokeLinecap="round"
                  d="M3 21.5q3.25-2 6.5 0t6.5 0 6.5 0 6.5 0" />
              </svg>
              {t('feed.thinking')}
            </p>
          )}
          <div ref={endRef} tabIndex={-1} />
        </div>
      </div>
      </ViewQuestion.Provider>
      </WatchHandoff.Provider>
      </WatchAlerts.Provider>
      </LatestMonitor.Provider>
      </PriceDraftContext.Provider>
      </CallCardsContext.Provider>
      {!reviewing && !showJump && earlier?.pinned && (
        <EarlierOrderJump pinned={earlier.pinned} events={events} endRef={endRef} jump={pair => {
          const viewport = logRef.current?.parentElement;
          const rows = Array.from(logRef.current?.querySelectorAll<HTMLElement>('[data-desk-event-id]') ?? []);
          const question = rows.find(row => row.dataset.deskEventId === pair[0].id);
          const answer = rows.find(row => row.dataset.deskEventId === pair[1].id);
          if (!viewport || !question || !answer) return;
          recovery.current.top = null;
          // A long source or an open phone keyboard can push the whole order
          // below the scrollport. Start at its heading in that case.
          const header = answer.querySelector<HTMLElement>('.desk-artifact > header');
          const compact = header
            && header.getBoundingClientRect().bottom - question.getBoundingClientRect().top > viewport.clientHeight;
          (compact ? answer : question).focus({ preventScroll: true });
          (compact ? header : question).scrollIntoView?.({ block: 'start' });
          jumpAnchor.current = compact
            ? { row: answer, scroll: () => header.scrollIntoView?.({ block: 'start' }), top: viewport.scrollTop }
            : null;
          trackPosition();
        }} />
      )}
      {(reviewing || showJump) && (
        <button
          type="button"
          className="desk-latest"
          aria-label={jumpLabel}
          title={jumpLabel}
          aria-keyshortcuts={reviewing ? 'Escape' : undefined}
          onClick={() => {
            if (reviewing) return goBack();
            recovery.current.top = null;
            jumpToLatest();
            endRef.current?.focus({ preventScroll: true });
          }}
        >
          <ArrowDown aria-hidden="true" className="h-4 w-4" />
          <span>{jumpLabel}</span>
        </button>
      )}
    </div>
  );
});
