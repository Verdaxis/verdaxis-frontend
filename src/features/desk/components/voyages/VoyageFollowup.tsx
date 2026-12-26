import React from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { VoyageQuoteArtifact } from '../../api/deskTypes';
import type { VoyageTerms, VoyageWatch } from '../../api/voyages';
import { bookingLabel, relatedBookingLabel } from './bookingTime';
import { SpreadMovement } from './SpreadMovement';
import { compareDecimals, formatUsdDecimal, sumDecimals } from '../../format';

// Compute elapsed hours before converting to the booking zone. A 24-hour
// check-in can fall at a different wall-clock hour across a DST transition.
export function earlyCheckAt(terms: VoyageTerms) {
  return terms.heads_up_hours ? Date.parse(terms.cutoff_at) - terms.heads_up_hours * 3_600_000 : undefined;
}

export const FINAL_ONLY_MS = 45 * 60_000;

/** Scheduled times are distinct from delivery receipts. Only the closing
 * reminder carries a sent or suppressed state in a saved voyage. */
export function VoyageReminderTimes({ terms, watch, now, scheduleOnly }: {
  terms: VoyageTerms; watch?: VoyageWatch; now: number; scheduleOnly?: boolean;
}) {
  const { t, i18n } = useTranslation('desk');
  const early = earlyCheckAt(terms);
  if (early == null) return null;
  const cutoff = Date.parse(terms.cutoff_at);
  const final = watch ? Date.parse(watch.remind_at) : cutoff - 30 * 60_000;
  const label = (ms: number, preceding?: number) => relatedBookingLabel(new Date(ms).toISOString(),
    terms.cutoff_at, terms.timezone, i18n.language, ms % 60_000 >= 1000, preceding);
  const full = (ms: number) => bookingLabel(new Date(ms).toISOString(), terms.timezone, i18n.language, ms % 60_000 >= 1000);
  const state = watch || scheduleOnly ? 'scheduled' : now >= final ? 'dueNow'
    : now >= cutoff - FINAL_ONLY_MS ? 'finalOnly' : now >= early ? 'earlyDue' : 'both';
  return (
    <span data-testid="voyage-reminder-times">
      <Trans ns="desk" i18nKey={`voyageFollowup.${state}`}
        values={{ first: label(early), last: label(final, state === 'both' || state === 'scheduled' ? early : undefined) }}
        components={{
          early: <time data-testid="voyage-early-at" aria-label={full(early)} dateTime={new Date(early).toISOString()} />,
          closing: <time data-testid="voyage-final-at" aria-label={full(final)} dateTime={new Date(final).toISOString()} />,
        }} />
      {watch && !scheduleOnly && (watch.reminder_suppressed ? <> {t('voyages.suppressed')}</>
        : watch.reminded_at ? <> {t('voyages.reminded')}</>
        : now >= final ? <> {t('voyages.due')}</> : null)}
    </span>
  );
}

function difference(left: string, right: string) {
  return sumDecimals([left, right.startsWith('-') ? right.slice(1) : '-' + right]);
}

// Compare the signed spread, not its absolute value. A move from -2 to -5
// lowers the buyer's effective cost even though its magnitude increases.
export function QuoteChange({ artifact }: { artifact: VoyageQuoteArtifact }) {
  const { t } = useTranslation('desk');
  const { previous_check: prior, result, watch } = artifact;
  if (!prior) return null;
  const current = result.spread_usd_per_mt;
  const delta = difference(current, prior.spread_usd_per_mt);
  const distance = difference(current, watch.target_usd_per_mt);
  if (delta == null || distance == null) return null;
  const rate = (value: string) => t('voyages.perTonne', { amount: formatUsdDecimal(value) });
  const target = rate(watch.target_usd_per_mt);
  const movement = compareDecimals(delta, '0') === 0 ? 'flat' : delta.startsWith('-') ? 'lower' : 'higher';
  const position = compareDecimals(distance, '0') === 0
    ? result.target_met ? 'voyageFollowup.exact' : 'voyages.strictEquality'
    : result.target_met ? 'voyageFollowup.below' : 'voyageFollowup.above';
  return (
    <p data-testid="voyage-spread-change">
      {t(`voyageFollowup.${movement}`, {
        before: rate(prior.spread_usd_per_mt), spread: rate(current), delta: rate(delta.replace(/^-/, '')),
      })}{' '}
      {t(position, { target, gap: rate(distance.replace(/^-/, '')) })}{' '}
      {t('voyages.hedged', { cost: rate(result.effective_usd_per_mt) })}
    </p>
  );
}

export function PreviousCheck({ artifact }: { artifact: VoyageQuoteArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const { previous_check: prior, result, watch } = artifact;
  if (!prior) return null;
  const bid = t('voyages.perTonne', { amount: formatUsdDecimal(prior.required_bid_usd_per_mt) });
  const boundary = compareDecimals(prior.required_bid_usd_per_mt, '0') === 1
    ? t(watch.comparator === 'lt' ? 'voyageFollowup.strict' : 'voyageFollowup.inclusive', { bid })
    : t('voyageFollowup.any');
  return (
    <>
      <small>
        {t('voyageFollowup.previous', { time: bookingLabel(prior.checked_at, watch.timezone, i18n.language) })} · {t(prior.target_met ? 'voyages.inside' : 'voyages.outside')} · {boundary}
      </small>
      <SpreadMovement
        earlier={{ spread: prior.spread_usd_per_mt, requiredBid: prior.required_bid_usd_per_mt }}
        current={{ spread: result.spread_usd_per_mt, requiredBid: result.required_bid_usd_per_mt }}
        quantity={watch.quantity_mt}
      />
    </>
  );
}
