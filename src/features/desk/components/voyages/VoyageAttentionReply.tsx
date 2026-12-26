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

function Deadline({ item }: { item: VoyageDeadline }) {
  const { t, i18n } = useTranslation('desk');
  const expired = useDeadlinePassed(Date.parse(item.cutoff_at));
  // An early reminder is a whole number of hours before the same cutoff.
  const seconds = Date.parse(item.cutoff_at) % 60_000 >= 1_000;
  return (
    <li>
      <strong>{item.vessel}</strong> · {item.port}
      {item.check_in_at && item.check_in_reminder && <p>
        {t(`voyageAttention.checkIn.${item.check_in_reminder}`)} · <time dateTime={item.check_in_at}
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
      {!expired && item.coverage_required && <p>{t('coverage.label')}</p>}
    </li>
  );
}

// Keep the original snapshot readable in history. Only the first active deadline
// can suggest a question, and only until that specific booking closes.
function BookingAction({ item }: { item: VoyageDeadline }) {
  const { t } = useTranslation('desk');
  const open = useOpenVoyage();
  const suggest = useContext(PriceQuestionContext);
  const cutoff = Date.parse(item.cutoff_at);
  const expired = useDeadlinePassed(cutoff);
  if (!open || expired) return null;
  // The dated summary carries no private watch ID. Let the buyer choose
  // the current voyage, even if a draft is already in the composer.
  if (item.coverage_required || item.objective === 'physical') {
    return <button type="button" onClick={() => open()}>{t('voyages.viewSaved')}</button>;
  }
  if (!suggest || !canSuggestQuotes(item)) return null;
  return (
    <button type="button" onClick={() => {
      if (Date.now() < cutoff) suggest(t('voyages.askQuotes', { vessel: item.vessel, port: item.port, nest: false }) + ' ');
    }}>{t('voyageAttention.check', { vessel: item.vessel })}</button>
  );
}

export function VoyageAttentionReply({ artifact }: { artifact: VoyageAttentionArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const { as_of, items, total } = artifact.summary;
  const [first] = items;
  const physical = usePhysicalVoyages();
  const canReview = first && (first.priority === 'urgent' || first.priority === 'today')
    && (first.objective === 'physical' ? typeof physical === 'boolean'
      : !items.slice(1).some(row => row.vessel === first.vessel && row.port === first.port));
  const rows = items.map((item, index) => <Deadline key={index} item={item} />);
  return (
    <section className="voyage-reply" data-testid="voyage-attention">
      <small><time dateTime={as_of}>{t('voyageAttention.asOf', { time: formatDateTime(as_of, i18n.language) })}</time></small>
      {total === 0 ? <p>{t('voyageAttention.empty')}</p> : <ol className="space-y-3">{rows.slice(0, 3)}</ol>}
      {items.length > 3 && <details>
        <summary>{t('voyageAttention.more', { count: items.length - 3 })}</summary>
        <ol start={4} className="space-y-3">{rows.slice(3)}</ol>
        {total > items.length && <small>{t('voyageAttention.limited', { total })}</small>}
      </details>}
      {canReview && <BookingAction key={artifact.artifact_id} item={first} />}
    </section>
  );
}
