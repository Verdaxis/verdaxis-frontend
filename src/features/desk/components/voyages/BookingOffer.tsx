import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAvailabilityWindow } from '../../../../utils/availabilityWindow';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { instant } from '../../api/marketAsk';
import type { PhysicalOffer, VoyageWatch } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { useCostActions } from '../DeskActionsContext';
import { relatedBookingLabel } from './bookingTime';
import { type BookingSource, useBookingRecap } from './useBookingRecap';

type Read = ReturnType<typeof useBookingRecap>;
type RenderOffer = (offer: PhysicalOffer) => React.ReactNode;
export type BookingRequirement = BookingSource & Pick<VoyageWatch, 'quantity_mt' | 'delivery_window' | 'product'>;
type Source = BookingSource | BookingRequirement;

// Private reminders carry only a port and deadline. A saved receipt has the
// original terms too. Never widen a named date or a month's delivery to SPOT.
function covers(offer: PhysicalOffer, source: Source) {
  const expires = instant(offer.expires_at);
  const cutoff = instant(source.cutoff_at);
  if (expires == null || cutoff == null || expires > cutoff
    || offer.delivery_point.toLowerCase() !== source.port.toLowerCase()) return false;
  if (!('quantity_mt' in source)) return true;
  if (offer.availability_window !== source.delivery_window.toUpperCase()
    || compareDecimals(offer.quantity_mt, source.quantity_mt) !== 0) return false;
  const aliases: Record<string, string[]> = {
    BIO_METHANOL: ['biomethanol', 'bio-methanol', '生物甲醇'],
    BIO_ETHANOL: ['bioethanol', 'bio-ethanol', '生物乙醇'],
    SYNTHETIC_ETHANOL: ['synthetic ethanol'],
  };
  return [offer.market_product, formatMarketProduct(offer.market_product), ...(aliases[offer.market_product] ?? [])]
    .some(label => label.toLowerCase() === source.product.toLowerCase());
}

export function CheckOffers({ read }: { read: Read }) {
  const { t } = useTranslation('desk');
  const actions = useCostActions();
  const { checking, refresh, requested, recap } = read;
  if (!actions?.checkPhysicalOffers || recap === 'inactive') return null;
  const checked = requested || (typeof recap === 'object' && recap.objective === 'physical' && !!recap.physical_offer);
  return <button type="button" data-testid="voyage-check-offers" aria-disabled={checking}
    className="min-h-11 font-bold" onClick={() => { if (!checking) void refresh(undefined, true); }}>
    {t(checked ? 'bookingNudge.refreshOffers' : 'bookingNudge.checkOffers')}
  </button>;
}

export function OfferResult({ source, read, renderOffer }: { source: Source; read: Read; renderOffer?: RenderOffer }) {
  const { t, i18n } = useTranslation('desk');
  const { recap, checking, requested } = read;
  const physical = typeof recap === 'object' && recap.objective === 'physical' ? recap : undefined;
  const offer = physical?.physical_offer;
  const observed = useDeadlinePassed(offer && Date.parse(offer.as_of));
  const stale = useDeadlinePassed(offer && Date.parse(offer.expires_at));
  if (!checking && offer && observed && !stale && covers(offer, source)) {
    if (renderOffer) return <div data-testid="voyage-physical-offer" role="status" className="basis-full">
      {renderOffer(offer)}
    </div>;
    return <p data-testid="voyage-physical-offer" role={requested ? 'status' : undefined} className="basis-full">
      {t('bookingNudge.physicalOffer', {
        time: relatedBookingLabel(offer.as_of, source.cutoff_at, source.timezone, i18n.language, true),
        quantity: formatDecimal(offer.quantity_mt), product: formatMarketProduct(offer.market_product),
        window: formatAvailabilityWindow(offer.availability_window, i18n.language),
        ask: t('voyages.perTonne', { amount: formatUsdDecimal(offer.ask_usd_per_mt) }), nest: false,
      })}
    </p>;
  }
  if (!requested) return null;
  const status = checking ? 'checking' : recap === 'inactive' ? 'changed'
    : stale ? 'expired' : physical?.physical_offer_status ?? 'unavailable';
  return <p role="status" className="basis-full" data-testid="voyage-offer-status">
    {t('bookingNudge.offer.' + status)}
  </p>;
}

export function SavedBookingOffer({ watch, renderOffer }: { watch: BookingRequirement; renderOffer?: RenderOffer }) {
  const read = useBookingRecap(watch);
  if (!read.allowed()) return null;
  return <>
    <CheckOffers read={read} />
    <OfferResult source={watch} read={read} renderOffer={renderOffer} />
  </>;
}
