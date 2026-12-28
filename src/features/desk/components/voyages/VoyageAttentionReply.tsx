import React, { useContext } from 'react';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { useTranslation } from 'react-i18next';
import type { VoyageAttentionArtifact, VoyageDeadline } from '../../api/deskTypes';
import { formatDateTime } from '../../format';
import { useOpenVoyage, usePhysicalVoyages } from '../DeskActionsContext';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { bookingLabel, relatedBookingLabel } from './bookingTime';
import { canSuggestQuotes } from './quoteQuestion';
import './VoyageReply.css';

function Deadline({ item, canQuote, showPending }: { item: VoyageDeadline; canQuote: boolean; showPending?: boolean }) {
  const { t, i18n } = useTranslation('desk');
  const suggest = useContext(PriceQuestionContext);
  const cutoff = Date.parse(item.cutoff_at);
  const expired = useDeadlinePassed(cutoff);
  const checkIn = item.check_in_reminder === 'suppressed' && item.check_in_skip_reason
    && item.check_in_skip_reason !== 'unknown' ? item.check_in_skip_reason : item.check_in_reminder;
  // An early reminder is a whole number of hours before the same cutoff.
  const seconds = Date.parse(item.cutoff_at) % 60_000 >= 1_000;
  return (
    <li>
      <strong>{item.vessel}</strong> · {item.port}
      {item.check_in_at && checkIn && <p>
        {t(`voyageAttention.checkIn.${checkIn}`)} · <time dateTime={item.check_in_at}
          aria-label={bookingLabel(item.check_in_at, item.timezone, i18n.language, seconds)}>
          {relatedBookingLabel(item.check_in_at, item.cutoff_at, item.timezone, i18n.language, seconds)}
        </time>
      </p>}
      <small>
        {t(expired ? 'voyageAttention.passed' : `voyageAttention.${item.priority}`)} · <time dateTime={item.cutoff_at} title={item.timezone}>
          {bookingLabel(item.cutoff_at, item.timezone, i18n.language, seconds)}
        </time>
      </small>
      {item.reminder === 'suppressed' && <p>{t('voyages.suppressed')}</p>}
      {item.reminder === 'sent' && <p>{t('voyages.reminded')}</p>}
      {showPending && item.reminder === 'pending' && <p>{t('voyageAttention.pending')}</p>}
      {!expired && item.coverage_required && <p>{t('coverage.label')}</p>}
      {!expired && canQuote && suggest && <button type="button" onClick={() => {
        if (Date.now() < cutoff) suggest(t('voyages.askQuotes', { vessel: item.vessel, port: item.port, nest: false }) + ' ');
      }}>{t('voyageAttention.check', { vessel: item.vessel, nest: false })}</button>}
    </li>
  );
}

function active(item: VoyageDeadline) {
  return item.priority === 'urgent' || item.priority === 'today';
}

export function VoyageAttentionReply({ artifact, showAll }: { artifact: VoyageAttentionArtifact; showAll?: boolean }) {
  const { t, i18n } = useTranslation('desk');
  const { as_of, items, total } = artifact.summary;
  const open = useOpenVoyage();
  const physical = usePhysicalVoyages();
  // The snapshot has no private IDs. A fuel booking or quantity review
  // opens the current owner list. A quote question belongs to its own row.
  const reviewUntil = Math.max(0, ...items.filter(item => active(item)
    && (item.coverage_required || (item.objective === 'physical' && typeof physical === 'boolean')))
    .map(item => Date.parse(item.cutoff_at)));
  const canReview = !useDeadlinePassed(reviewUntil);
  const rows = items.map((item, index) => {
    const canQuote = !!open && active(item) && item.objective !== 'physical' && !item.coverage_required
      && total === items.length && canSuggestQuotes(item)
      && !items.some((row, i) => i !== index && row.vessel.toLowerCase() === item.vessel.toLowerCase()
        && row.port.toLowerCase() === item.port.toLowerCase());
    return <Deadline key={index} item={item} canQuote={canQuote} showPending={showAll} />;
  });
  return (
    <section className="voyage-reply" data-testid="voyage-attention">
      <small><time dateTime={as_of}>{t('voyageAttention.asOf', { time: formatDateTime(as_of, i18n.language) })}</time></small>
      {total === 0 ? <p>{t('voyageAttention.empty')}</p> : <ol className="space-y-3">{rows.slice(0, 3)}</ol>}
      {items.length > 3 && <details open={showAll}>
        <summary>{t(showAll ? 'voyageAttention.additional' : 'voyageAttention.more', { count: items.length - 3 })}</summary>
        <ol start={4} className="space-y-3">{rows.slice(3)}</ol>
        {total > items.length && <small>{t('voyageAttention.limited', { total })}</small>}
      </details>}
      {open && canReview && <button type="button" onClick={() => open()}>{t('voyages.viewSaved')}</button>}
    </section>
  );
}
