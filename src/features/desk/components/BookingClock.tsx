import { useEffect, useMemo, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { DeskEvent } from '../api/deskTypes';
import { utcInstant } from '../api/utcInstant';
import { voyageId } from '../api/voyageChecks';
import { subscribeVoyageChanges, voyagesApi } from '../api/voyages';
import { useDeadlinePassed } from '../hooks/useDeadlinePassed';

function latestBooking(events: DeskEvent[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    for (const card of events[i].artifacts) {
      const booking = card.artifact_type === 'booking_reminder' ? card :
        card.artifact_type === 'procurement_insight' ? card.booking : undefined;
      if (booking && utcInstant(booking.cutoff_at) && typeof booking.watch_id === 'string'
        && voyageId.test(booking.watch_id) && typeof booking.vessel === 'string'
        && Number.isInteger(booking.revision)) return booking;
    }
  }
}

// An old observation remains readable. Only a current, confirmed watch can
// put a running clock in the header, and only once its headline scrolls away.
export function BookingClock({ events, session }: { events: DeskEvent[]; session: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation('desk');
  const booking = useMemo(() => latestBooking(events), [events]);
  const until = booking ? Date.parse(booking.cutoff_at) : undefined;
  const expired = useDeadlinePassed(until);
  const [target, setTarget] = useState<Element>();
  const [minutes, setMinutes] = useState(0);
  useEffect(() => {
    setTarget(undefined);
    if (!booking || !until || expired || typeof IntersectionObserver === 'undefined') return;
    const slot = session.current?.closest('.desk-shell')?.querySelector('.desk-countdown');
    const title = Array.from(session.current?.querySelectorAll(
      `[data-vela-cutoff="${booking.cutoff_at}"][data-vela-watch="${booking.watch_id}"]`,
    ) ?? []).at(-1);
    if (!title || !slot) return;
    let request: AbortController | undefined;
    let timer: number | undefined;
    let above = false;
    function check() {
      if (!booking || !until || !slot) return;
      request?.abort();
      window.clearTimeout(timer);
      if (!above || document.hidden || until <= Date.now()) {
        setTarget(undefined);
        return;
      }
      request = new AbortController();
      const { signal } = request;
      void voyagesApi.get(booking.watch_id, signal).then(watch => {
        if (signal.aborted) return;
        const matches = watch.status === 'active' && watch.revision === booking.revision &&
          watch.vessel === booking.vessel && Date.parse(watch.cutoff_at) === until;
        setMinutes(Math.ceil((until - Date.now()) / 60000));
        setTarget(matches ? slot : undefined);
        if (matches) timer = window.setTimeout(check, 60000);
      }).catch(() => { if (!signal.aborted) setTarget(undefined); });
    }
    const observer = new IntersectionObserver(([entry]) => {
      above = !entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0);
      check();
    }, { root: title.closest('[role="log"]')?.parentElement });
    observer.observe(title);
    const unsubscribe = subscribeVoyageChanges(id => {
      if (id === booking.watch_id) { setTarget(undefined); check(); }
    });
    document.addEventListener('visibilitychange', check);
    return () => {
      observer.disconnect();
      unsubscribe();
      document.removeEventListener('visibilitychange', check);
      window.clearTimeout(timer);
      request?.abort();
    };
  }, [booking, expired, session, until]);
  if (!target || !booking || expired || minutes <= 0) return null;
  const label = minutes >= 60 && minutes % 60 === 0
    ? t('insight.hours', { count: minutes / 60 })
    : t('insight.minutes', { count: minutes });
  return createPortal(<time dateTime={booking.cutoff_at} title={booking.vessel}>
    <span className="sr-only">{booking.vessel} </span>{label}
  </time>, target);
}
