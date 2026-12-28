import React, { useEffect, useState } from 'react';
import { ChevronRight, Clock3 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import type { DeskEvent } from '../../api/deskTypes';
import { useClosingBooking } from '../../hooks/useClosingBooking';
import { alertLabel } from './bookingTime';
import './NextBooking.css';

// A matching visible feed entry already gives the buyer the next step.
// Only suppress for the same booking revision, never a vessel name alone.
function useVisibleReminder(session: React.RefObject<HTMLElement | null>, id?: string) {
  const [seen, setSeen] = useState<{ id: string; visible: boolean }>();
  useEffect(() => {
    if (!id) return;
    const row = Array.from(session.current?.querySelectorAll('[data-desk-event-id]') ?? [])
      .find(node => node.getAttribute('data-desk-event-id') === id);
    if (!row || typeof IntersectionObserver === 'undefined') {
      setSeen({ id, visible: !!row });
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setSeen({ id, visible: entry.isIntersecting }));
    observer.observe(row);
    return () => observer.disconnect();
  }, [id, session]);
  return !!id && (id !== seen?.id || seen.visible);
}

interface Props {
  owner: string;
  session: React.RefObject<HTMLElement | null>;
  feed: DeskEvent[];
  quiet: boolean;
  onOpen: (id: string) => void;
}

export function NextBooking({ owner, session, feed, quiet, onOpen }: Props) {
  const { t, i18n } = useTranslation('desk');
  const closing = useClosingBooking(owner);
  const item = closing?.item;
  let reminderId;
  for (let i = feed.length - 1; item && i >= 0; i--) {
    const event = feed[i];
    const card = event.artifacts[0];
    if (event.kind === 'proactive_card' && card?.artifact_type === 'booking_reminder'
      && card.watch_id === item.watch_id && card.revision === item.revision
      && Date.parse(card.cutoff_at) === Date.parse(item.cutoff_at)) {
      reminderId = event.id;
      break;
    }
  }
  const visible = useVisibleReminder(session, reminderId);
  if (!item || !closing || quiet || visible) return null;
  const time = alertLabel(item.cutoff_at, item.timezone, i18n.language, Date.parse(item.cutoff_at) % 60_000 >= 1000);
  return (
    <button type="button" className="desk-next-booking" data-testid="booking-next" onClick={() => {
      if (closing.generation === getAuthGeneration() && !getMarketSupportContextId()
        && Date.now() < closing.until) onOpen(item.watch_id);
    }}>
      <Clock3 aria-hidden="true" size={16} />
      <span>
        <strong><bdi>{item.vessel}</bdi> · <bdi>{item.port}</bdi></strong>
        <time dateTime={item.cutoff_at}>{t('voyageAttention.closes', { time })}</time>
      </span>
      <ChevronRight aria-hidden="true" size={16} />
    </button>
  );
}
