import React, { useContext, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatAvailabilityWindow, MONTH_WINDOW_RE } from '../../../../utils/availabilityWindow';
import { formatMarketProduct, isOrderbookMarketProduct } from '../../../../utils/marketProduct';
import type { BookingReminderArtifact } from '../../api/deskTypes';
import { datedWindowEnd } from '../../api/voyageChecks';
import type { HedgedVoyageRecap } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal, formatUsdDifference, sumDecimals } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { useOpenVoyage } from '../DeskActionsContext';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { bookingLabel, relatedBookingLabel } from './bookingTime';
import { canSuggestQuotes } from './quoteQuestion';
import { CheckOffers, OfferResult } from './BookingOffer';
import { useBookingRecap } from './useBookingRecap';

function LastCheck({ recap, reminder }: { recap: HedgedVoyageRecap; reminder: BookingReminderArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const { target_usd_per_mt: target, comparator, physical_book: snapshot } = recap;
  const now = Date.now();
  // A booking cutoff can outlast the delivery period. Do not fall back to an
  // earlier threshold for the same period once that window has ended.
  const end = datedWindowEnd(snapshot?.availability_window);
  const ended = useDeadlinePassed(end);
  const check = !ended && recap.last_check && Date.parse(recap.last_check.checked_at) <= now ? recap.last_check : null;
  // The book records an observation, not an expiry or a firm supplier quote.
  const book = !ended && snapshot && snapshot.delivery_point.toLowerCase() === reminder.port.toLowerCase()
    && Date.parse(snapshot.observed_at) <= now && isOrderbookMarketProduct(snapshot.market_product)
    && (snapshot.availability_window === 'SPOT' || end !== undefined) ? snapshot : null;
  const label = (instant: string) => relatedBookingLabel(instant, reminder.cutoff_at, reminder.timezone, i18n.language);
  const perTonne = (amount: string) => t('voyages.perTonne', { amount });
  const goal = t(comparator === 'lt' ? 'bookingNudge.below' : 'bookingNudge.atMost',
    { target: perTonne(formatUsdDifference(target)) });

  let decision = goal;
  let listing;
  if (book) {
    const ask = perTonne(formatUsdDecimal(book.ask_usd_per_mt));
    const time = label(book.observed_at);
    decision = t(comparator === 'lt' ? 'bookingNudge.askAbove' : 'bookingNudge.askMinimum', {
      ask, time, bid: perTonne(formatUsdDecimal(book.bid_before_charges_usd_per_mt)),
    });
    listing = t('bookingNudge.listed', {
      window: book.availability_window === 'SPOT' || MONTH_WINDOW_RE.test(book.availability_window)
        ? formatAvailabilityWindow(book.availability_window, i18n.language) : book.availability_window,
      product: formatMarketProduct(book.market_product), quantity: formatDecimal(book.available_mt), ask, time, nest: false,
    });
  } else if (check) {
    const time = label(check.checked_at);
    const bid = check.required_bid_usd_per_mt;
    decision = compareDecimals(bid, '0') !== 1 ? t('bookingNudge.anyBid', { time })
      : t(comparator === 'lt' ? 'bookingNudge.aboveBid' : 'bookingNudge.minimumBid', { bid: perTonne(formatUsdDecimal(bid)), time });
  }

  let previous;
  if (check) {
    const spread = check.spread_usd_per_mt;
    const difference = sumDecimals([spread, target.startsWith('-') ? target.slice(1) : '-' + target])!;
    const direction = compareDecimals(difference, '0');
    const gap = perTonne(formatUsdDecimal(difference.replace(/^-/, '')));
    const result = direction === 0
      ? t(check.target_met ? 'bookingNudge.justMet' : 'bookingNudge.justMissed')
      : t(direction === 1 ? 'bookingNudge.over' : 'bookingNudge.under', { gap });
    previous = t('bookingNudge.last', { time: label(check.checked_at), spread: perTonne(formatUsdDifference(spread)), result });
  }
  return <div data-testid="booking-recap" data-met={check?.target_met} className="space-y-1">
    <p data-testid="booking-decision">{decision}</p>
    {(listing || previous) && <details className="desk-reply-detail" onToggle={({ currentTarget }) => {
      if (currentTarget.open) currentTarget.closest('.desk-update')?.scrollIntoView?.({ block: 'nearest' });
    }}>
      <summary><ChevronDown aria-hidden size={16} />{t('bookingNudge.details')}</summary>
      <div className="space-y-1 text-sm" data-testid="booking-evidence">
        <p>{goal}</p>
        {listing && <p>{listing}</p>}
        {previous && <p>{previous}</p>}
      </div>
    </details>}
  </div>;
}

function PrivateRecap({ reminder, visible }: { reminder: BookingReminderArtifact; visible: boolean }) {
  const { t } = useTranslation('desk');
  const { watch_id: id, vessel, port } = reminder;
  const open = useOpenVoyage();
  const suggest = useContext(PriceQuestionContext);
  const read = useBookingRecap(reminder, visible);
  const { recap, allowed, checking, refresh } = read;
  if (!open || !allowed() || !recap || recap === 'inactive') return null;
  if (recap === 'retry' && !read.requested) return <div className="flex flex-wrap items-center gap-x-3 text-sm">
    <p role="status">{t('bookingNudge.readError')}</p>
    <button type="button" className="min-h-11 font-bold text-[var(--desk-accent)]"
      disabled={checking} onClick={() => void refresh()}>{t('actions.retry')}</button>
  </div>;
  if (recap !== 'retry' && 'coverage_hold_id' in recap) {
    return <div data-booking-recap="" data-testid="booking-coverage">
      <p>{t('coverage.reminder')}</p>
      <button type="button" data-testid="voyage-reminder-details" className="min-h-11 font-bold text-[var(--desk-accent)]"
        onClick={() => { if (allowed()) open(id); }}>{t('coverage.review')}</button>
    </div>;
  }
  const physical = recap === 'retry' || recap.objective === 'physical';
  const canAsk = !physical && suggest && canSuggestQuotes(reminder);
  return <div data-booking-recap="" className="space-y-1" data-testid={physical ? 'booking-recap' : undefined}>
    {physical ? <OfferResult source={reminder} read={read} /> : <LastCheck recap={recap} reminder={reminder} />}
    <div className="flex flex-wrap gap-x-4 text-sm text-[var(--desk-accent)]">
      {physical && <CheckOffers read={read} />}
      {canAsk && <button type="button" data-testid="voyage-reminder" disabled={checking}
        className="min-h-11 font-bold"
        onClick={() => void refresh(t('voyages.askQuotes', { vessel, port, nest: false }) + ' ')}>
        {t('bookingNudge.check')}
      </button>}
      <button type="button" data-testid="voyage-reminder-details" disabled={checking} className="min-h-11"
        onClick={() => { if (allowed()) open(id); }}>
        {t('voyages.terms')}
      </button>
    </div>
  </div>;
}

export function BookingReminder({ reminder }: { reminder: BookingReminderArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const open = useOpenVoyage();
  const account = useContext(DeskReloadOwner);
  const anchor = useRef<HTMLParagraphElement>(null);
  // Retain the height of a visited reminder as it leaves the viewport.
  const [visible, setVisible] = useState<boolean | null>(() => typeof IntersectionObserver === 'undefined' ? true : null);
  const deadline = Date.parse(reminder.cutoff_at);
  const expired = useDeadlinePassed(deadline);

  // Scrolling through history should not fetch every past voyage.
  useEffect(() => {
    if (!open || expired || !anchor.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(seen => entry.isIntersecting || (seen === null ? null : false));
    }, { rootMargin: '150px' });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [open, expired]);

  const cutoff = bookingLabel(reminder.cutoff_at, reminder.timezone, i18n.language, deadline % 60_000 >= 1000);
  return <>
    <p ref={anchor}>{t(expired ? 'voyages.bookingClosed' : 'voyages.bookingReminder',
      { vessel: reminder.vessel, port: reminder.port, cutoff, nest: false })}</p>
    {open && visible !== null && !expired && <PrivateRecap visible={visible}
      key={JSON.stringify([account?.id, reminder.watch_id, reminder.revision, reminder.cutoff_at])} reminder={reminder} />}
  </>;
}
