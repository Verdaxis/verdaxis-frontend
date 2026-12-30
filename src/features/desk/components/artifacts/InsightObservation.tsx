import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ProcurementInsightArtifact } from '../../api/deskTypes';
import { positiveAmount, utcInstant } from '../../api/alertPrice';
import { compareDecimals, formatDateTime, formatDecimal, formatUsdDecimal, sumDecimals } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { PriceReplyContext } from '../DeskComposer';
import { PortMapLink } from '../PortMapLink';
import { marketTerms } from './MarketQuestion';
import './InsightObservation.css';

// The saved price level can cover several listings. It never identifies a
// particular seller or establishes that any quantity has been purchased.
function priceLevel(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const { market_product, delivery_point, availability_window, price_usd_per_mt, offered_mt, needed_mt } =
    raw as Record<string, unknown>;
  if (typeof market_product !== 'string' || typeof delivery_point !== 'string' || typeof availability_window !== 'string'
    || !positiveAmount(price_usd_per_mt) || !positiveAmount(offered_mt)
    || (needed_mt != null && !positiveAmount(needed_mt))) return;
  const market = marketTerms(market_product, availability_window, [delivery_point]);
  if (!market) return;
  return { market, port: delivery_point, price: price_usd_per_mt, offered: offered_mt, needed: needed_mt };
}

type Level = NonNullable<ReturnType<typeof priceLevel>>;

function PriceDetails({ level, when }: { level: Level; when: string }) {
  const { t } = useTranslation('desk');
  const reply = React.useContext(PriceReplyContext);
  const { market, port, price, offered, needed } = level;
  const short = needed && compareDecimals(needed, offered) === 1;
  const gap = short && sumDecimals([needed, '-' + offered]);
  // Only the decorative bar uses a floating-point proportion.
  const fraction = short ? Number(offered) / Number(needed) : 1;
  return <>
    <p className="desk-level-size"><strong>{t('terms.quantityMt', { quantity: formatDecimal(offered) })}</strong> {t('insight.offered')}</p>
    <p><PortMapLink port={port} /> · {market.product} · {market.window} · {t('proposal.perMt', { price: formatUsdDecimal(price) })}</p>
    {needed && <>
      <div className="desk-level-meter" aria-hidden><span style={{ width: fraction * 100 + '%' }} /></div>
      <div className="desk-level-amounts">
        <span>{t('insight.required', { quantity: formatDecimal(needed) })}</span>
        <strong>{gap ? t('insight.gap', { quantity: formatDecimal(gap) }) : t('insight.enough')}</strong>
      </div>
    </>}
    <small>{t('insight.source', { when })}</small>
    {reply && <button type="button" className="desk-reply-price" onClick={() => reply({
      port, price: formatUsdDecimal(price), quote: t('insight.quote', { port, product: market.product, window: market.window, price, offered, when }),
    })}>{t('insight.reply')}</button>}
  </>;
}

export function InsightObservation({ card, createdAt }: { card: ProcurementInsightArtifact; createdAt: string }) {
  const { t, i18n } = useTranslation('desk');
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  const id = useId();
  const { observation, booking } = card;
  const dated = utcInstant(createdAt);
  const when = formatDateTime(createdAt, i18n.language);
  const level = dated && priceLevel(card.offer);
  const elapsed = useDeadlinePassed(level ? Date.parse(createdAt) + 60_000 : undefined);
  let body: React.ReactNode = observation;
  let details: React.ReactNode;
  if (level) {
    // Link only an exact, unique price printed by the server in the saved
    // observation's language. Never infer terms from the model's prose.
    const token = [`$${level.price}/MT`, `每吨 ${level.price} 美元`].find(value => observation.includes(value));
    if (token && observation.indexOf(token) === observation.lastIndexOf(token)
      && observation.slice(0, observation.indexOf(token)).includes(level.port)) {
      const [before, after] = observation.split(token);
      const portIndex = before.lastIndexOf(level.port);
      body = <>
        {before.slice(0, portIndex)}<PortMapLink port={level.port} />{before.slice(portIndex + level.port.length)}
        <button ref={button} type="button" className="desk-price-link" onMouseDown={event => event.preventDefault()} aria-expanded={open} aria-controls={id}
          onClick={() => setOpen(value => !value)}>{token}</button>{after}
      </>;
      details = <div ref={panel} hidden={!open} id={id} className="desk-price-level">
        {open && <>
          <PriceDetails level={level} when={when} />
          <button type="button" aria-label={t('insight.close')} onClick={() => {
            setOpen(false);
            button.current?.focus();
          }}><ChevronUp aria-hidden size={18} /></button>
        </>}
      </div>;
    }
  }
  return <>
    {dated && <time dateTime={createdAt} title={when}>{level && !elapsed && Date.parse(createdAt) <= Date.now() ? t('insight.now') : when}</time>}
    {booking && utcInstant(booking.cutoff_at) && typeof booking.vessel === 'string' && booking.vessel.trim() &&
      <h3 data-vela-cutoff={booking.cutoff_at} data-vela-watch={booking.watch_id}>{t('insight.booking', { vessel: booking.vessel, nest: false })}</h3>}
    <p>{body}</p>
    {details}
  </>;
}
