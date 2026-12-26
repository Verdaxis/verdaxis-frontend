import React, { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import { formatAvailabilityWindow, MONTH_WINDOW_RE } from '../../../../utils/availabilityWindow';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import type { BookingReminderArtifact } from '../../api/deskTypes';
import { DeskApiError } from '../../api/deskTransport';
import { subscribeVoyageChanges, voyagesApi, type VoyageRecap } from '../../api/voyages';
import { compareDecimals, formatUsdDecimal, formatUsdDifference, sumDecimals } from '../../format';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { useOpenVoyage } from '../DeskActionsContext';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { bookingLabel, relatedBookingLabel } from './bookingTime';
import { canSuggestQuotes } from './quoteQuestion';

function LastCheck({ recap, reminder }: { recap: VoyageRecap; reminder: BookingReminderArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const { last_check: check, target_usd_per_mt: target, comparator } = recap;
  const label = (instant: string) => relatedBookingLabel(instant, reminder.cutoff_at, reminder.timezone, i18n.language);
  const perTonne = (amount: string) => t('voyages.perTonne', { amount });
  const goal = t(comparator === 'lt' ? 'bookingNudge.below' : 'bookingNudge.atMost',
    { target: perTonne(formatUsdDifference(target)) });
  const book = recap.physical_book;
  const physical = book && t(comparator === 'lt' ? 'bookingNudge.askAbove' : 'bookingNudge.askMinimum', {
    product: formatMarketProduct(book.market_product),
    window: book.availability_window === 'SPOT' || MONTH_WINDOW_RE.test(book.availability_window)
      ? formatAvailabilityWindow(book.availability_window, i18n.language) : book.availability_window,
    ask: perTonne(formatUsdDecimal(book.ask_usd_per_mt)), nest: false,
    bid: perTonne(formatUsdDecimal(book.bid_before_charges_usd_per_mt)),
    time: label(book.observed_at),
  });
  if (!check) return <div data-testid="booking-recap" className="space-y-1">
    <p>{goal}</p>
    {physical && <p>{physical}</p>}
  </div>;
  const { spread_usd_per_mt: spread, required_bid_usd_per_mt: bid } = check;
  const difference = sumDecimals([spread, target.startsWith('-') ? target.slice(1) : '-' + target])!;
  const direction = compareDecimals(difference, '0');
  const gap = perTonne(formatUsdDecimal(difference.replace(/^-/, '')));
  const result = direction === 0
    ? t(check.target_met ? 'bookingNudge.justMet' : 'bookingNudge.justMissed')
    : t(direction === 1 ? 'bookingNudge.over' : 'bookingNudge.under', { gap });
  const boundary = compareDecimals(bid, '0') !== 1 ? t('bookingNudge.anyBid')
    : t(comparator === 'lt' ? 'bookingNudge.aboveBid' : 'bookingNudge.minimumBid', { bid: perTonne(formatUsdDecimal(bid)) });
  return <div data-testid="booking-recap" data-met={check.target_met} className="space-y-1">
    <p>{goal} {t('bookingNudge.last', {
      time: label(check.checked_at), spread: perTonne(formatUsdDifference(spread)), result,
    })}</p>
    <p>{physical || boundary}</p>
  </div>;
}

// The feed event contains only a dated reminder. Prices stay in this private,
// short-lived read and are never added to the event or notification payload.
function PrivateRecap({ reminder, visible }: { reminder: BookingReminderArtifact; visible: boolean }) {
  const { t } = useTranslation('desk');
  const { watch_id: id, revision, cutoff_at, vessel, port } = reminder;
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const revoked = useRef(false);
  const [recap, setRecap] = useState<VoyageRecap | 'retry'>();
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);
  const open = useOpenVoyage();
  const suggest = useContext(PriceQuestionContext);
  const currentSuggestion = useRef(suggest);
  useLayoutEffect(() => { currentSuggestion.current = suggest; }, [suggest]);

  const allowed = useCallback(() => !revoked.current && owner === getAuthGeneration() && account?.active !== false
    && !getMarketSupportContextId() && Date.now() < Date.parse(cutoff_at), [owner, account, cutoff_at]);

  const refresh = useCallback(async (question?: string) => {
    request.current?.abort();
    if (!allowed()) {
      setRecap(undefined);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    try {
      const result = await voyagesApi.recap(id, controller.signal);
      if (controller.signal.aborted) return;
      if (!allowed() || result.watch_id !== id || result.revision !== revision) {
        setRecap(undefined);
        return;
      }
      setRecap(result);
      if (question) currentSuggestion.current?.(question);
    } catch (error) {
      if (controller.signal.aborted) return;
      // An expired, paused or replaced voyage is historical. A temporary
      // network error can be retried without repeating the buyer's action.
      const retry = !(error instanceof DeskApiError) || error.status === 408
        || error.status === 429 || error.status >= 500;
      setRecap(retry ? 'retry' : undefined);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setChecking(false);
      }
    }
  }, [allowed, id, revision]);

  useLayoutEffect(() => {
    const clear = () => {
      revoked.current = true;
      request.current?.abort();
      request.current = null;
      setRecap(undefined);
    };
    const onFocus = () => { if (visible && !request.current) void refresh(); };
    const onOffline = () => {
      const pending = Boolean(request.current);
      request.current?.abort();
      request.current = null;
      setChecking(false);
      setRecap(previous => pending || previous ? 'retry' : undefined);
    };
    // A read started on the old connection may still be pending. Replace it
    // on reconnect without replaying any request to fill the composer.
    const onOnline = () => { if (visible) void refresh(); };
    const unsubscribe = subscribeVoyageChanges(watchId => {
      if (watchId !== id) return;
      if (visible) void refresh();
      else setRecap(undefined);
    });
    window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, clear);
    window.addEventListener('verdaxis:auth-logout', clear);
    window.addEventListener('focus', onFocus);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (visible) void refresh();
    return () => {
      request.current?.abort();
      request.current = null;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, clear);
      window.removeEventListener('verdaxis:auth-logout', clear);
    };
  }, [id, refresh, visible]);

  if (!open || !allowed()) return null;
  if (recap === 'retry') return <div className="flex flex-wrap items-center gap-x-3 text-sm">
    <p role="status">{t('bookingNudge.readError')}</p>
    <button type="button" className="min-h-11 font-bold text-[var(--desk-accent)]"
      disabled={checking} onClick={() => void refresh()}>{t('actions.retry')}</button>
  </div>;
  if (!recap) return null;
  const canAsk = suggest && canSuggestQuotes(reminder);
  return <div data-booking-recap="" className="space-y-1">
    <LastCheck recap={recap} reminder={reminder} />
    <div className="flex flex-wrap gap-x-4 text-sm text-[var(--desk-accent)]">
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
  const [now, setNow] = useState(Date.now);
  const deadline = Date.parse(reminder.cutoff_at);
  const expired = now >= deadline;

  useEffect(() => {
    if (expired) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_000_000_000, Math.max(0, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [deadline, expired, now]);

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
