import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { CornerRightDown, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { formatMarketProduct, isOrderbookMarketProduct } from '../../../utils/marketProduct';
import { isApprovedTradingPortName } from '../../../utils/tradingPorts';
import { withDeskDeadline } from '../api/deskApi';
import { utcInstant } from '../api/alertPrice';
import type { AlertPriceCheck, PriceAlert, ProactiveOpportunityArtifact } from '../api/deskTypes';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../format';
import { DeskReloadOwner } from '../hooks/pendingTurn';
import { useDeskActions } from './DeskActionsContext';
import { PriceDraftComparison } from './PriceDraftComparison';
import { ProactiveOpportunityCard, standardSnapshot } from './artifacts/ProactiveOpportunityCard';
import { ProvenanceBadge } from './artifacts/cardParts';

// Only follow-up suggestions need to know when the editor becomes empty.
// Keep the action context independent of keystrokes in an active draft.
export const PriceQuestionContext = createContext<((text: string) => void) | null>(null);

const Observation: React.FC<{ result: AlertPriceCheck; compareAt?: string }> = ({ result, compareAt }) => {
  const { t, i18n } = useTranslation('desk');
  const { current, price_alert: alert, checked_at: time } = result;
  const offer = alert.side === 'ASK';
  const checked = formatDateTime(time, i18n.language);
  if (compareAt && current) {
    // The alert header already shows the local date. Repeat it if the check
    // happened on another day, including across midnight or New Year.
    const date = new Date(time);
    const when = date.toDateString() === new Date(compareAt).toDateString()
      ? date.toLocaleTimeString(i18n.language, { timeStyle: 'short' }) : checked;
    return (
      <>
        <div className="desk-price-now">
          <div className="desk-price-label">
            <span>{t(offer ? 'priceCheck.offer' : 'priceCheck.bid')}</span>
            <time dateTime={time} title={checked}>{t('priceCheck.checked', { time: when })}</time>
          </div>
          <p className="desk-price-quote">
            <strong>{t('priceCheck.price', { price: formatUsdDecimal(current.price_usd_per_mt) })}</strong>
            <span>{t('priceCheck.quantity', { quantity: formatDecimal(current.quantity_mt) })}</span>
          </p>
        </div>
        <p data-desk-price-then="">
          <ProvenanceBadge provenance="LIVE" atAlert />
          <span>{t('priceCheck.price', { price: formatUsdDecimal(alert.price_usd_per_mt) })}</span>
          <span>{t('priceCheck.quantity', { quantity: formatDecimal(alert.quantity_mt) })}</span>
        </p>
        <p data-desk-price-threshold="">
          <span>
            <span aria-hidden="true">{t('priceCheck.alert')} {offer ? '≤' : '≥'} </span>
            <span className="sr-only">{t(offer ? 'priceCheck.below' : 'priceCheck.above')} </span>
            {t('priceCheck.price', { price: formatUsdDecimal(alert.threshold_usd_per_mt) })}
          </span>
          <span data-met={current.meets_threshold}>{t(current.meets_threshold ? 'priceCheck.met' : 'priceCheck.missed')}</span>
        </p>
      </>
    );
  }
  return (
    <>
      {current ? (
        <>
          <p className="desk-price-quote">
            <span>{t(offer ? 'priceCheck.offer' : 'priceCheck.bid')}</span>
            <strong>{t('priceCheck.price', { price: formatUsdDecimal(current.price_usd_per_mt) })}</strong>
            <span>{t('priceCheck.quantity', { quantity: formatDecimal(current.quantity_mt) })}</span>
          </p>
          <p>{t(current.meets_threshold ? 'priceCheck.meets' : 'priceCheck.outside',
            { threshold: formatUsdDecimal(alert.threshold_usd_per_mt) })}</p>
        </>
      ) : <p>{t(offer ? 'priceCheck.noOffers' : 'priceCheck.noBids')}</p>}
      <time dateTime={time}>{t('priceCheck.checked', { time: checked })}</time>
    </>
  );
};

// Only a checked price can fill the editor. Unchecked alerts need no
// updates as the trader starts and clears a draft.
function PriceQuestion({ quote, available }: { quote: AlertPriceCheck; available: () => boolean }) {
  const { t } = useTranslation('desk');
  const prefill = useContext(PriceQuestionContext);
  const { current, price_alert: market } = quote;
  if (!prefill || !current || !market || !isOrderbookMarketProduct(market.market_product)
    || !isApprovedTradingPortName(market.delivery_point)) return null;
  // A checked level can cover multiple orders. Keep it in the past tense
  // and ask for a new read. Never turn alert prose into user instructions.
  const question = t(market.side === 'ASK' ? 'priceCheck.askOffer' : 'priceCheck.askBid', {
    // This is the catalog name Vela knows. The short label on cards is e-Ethanol.
    product: market.market_product === 'SYNTHETIC_ETHANOL' ? 'Synthetic Ethanol' : formatMarketProduct(market.market_product),
    point: market.delivery_point,
    price: current.price_usd_per_mt, quantity: current.quantity_mt,
  });
  return (
    <button type="button" onClick={() => {
      if (available()) prefill(question);
    }}>
      <CornerRightDown size={16} aria-hidden="true" />
      {t('priceCheck.ask')}
    </button>
  );
}

/** An explicit, temporary market read. The original alert stays in history unchanged. */
export const DeskPriceCheck: React.FC<{
  eventId: string;
  createdAt: string;
  artifact: ProactiveOpportunityArtifact & { price_alert: PriceAlert };
}> = ({ eventId, createdAt, artifact }) => {
  const { t } = useTranslation('desk');
  const { checkAlertPrice } = useDeskActions();
  const account = useContext(DeskReloadOwner);
  const [generation] = useState(getAuthGeneration);
  const request = useRef<AbortController | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<'idle' | 'failed' | { pendingHeight: number; compact: boolean } | { quote: AlertPriceCheck }>('idle');
  const pending = typeof result === 'object' && 'pendingHeight' in result;
  const quote = typeof result === 'object' && 'quote' in result ? result.quote : null;
  const active = () => generation === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
  const enabled = !!checkAlertPrice && active();
  const compact = enabled && (pending ? result.compact : !!quote?.current && standardSnapshot(artifact, artifact.price_alert));
  const reveal = useRef(false);

  // The parent keys this component to the saved event and exact alert terms.
  useLayoutEffect(() => {
    setResult('idle');
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [account, checkAlertPrice]);

  useLayoutEffect(() => {
    const button = action.current;
    if (!reveal.current || !button || document.activeElement !== button || pending || result === 'idle') return;
    reveal.current = false;
    // Reveal the addition in the feed only if the reader is still at the
    // action. Never pull them back from the composer or another message.
    const log = button.closest('[role="log"]');
    const viewport = log?.parentElement;
    const card = button.closest('.desk-update');
    if (!log || !viewport || !card) return;
    const bounds = viewport.getBoundingClientRect();
    const top = button.getBoundingClientRect().top;
    // Include the card padding and gap to the next row (or end marker).
    // Otherwise a few hidden pixels can summon the Jump to latest row.
    const box = card.getBoundingClientRect();
    const end = box.bottom + (parseFloat(getComputedStyle(log).rowGap) || 0);
    const start = Math.min(top, Math.max(box.top, end - bounds.height));
    if (end > bounds.bottom || start < bounds.top) viewport.scrollTop += start - bounds.top;
  }, [pending, result]);

  const check = async () => {
    if (request.current || !checkAlertPrice || !active()) return;
    const controller = new AbortController();
    request.current = controller;
    // Remove the old price immediately, preserving its space until the
    // response arrives so a bottom-pinned feed keeps the action in place.
    setResult({ pendingHeight: action.current?.closest('[data-desk-price-check]')?.getBoundingClientRect().height ?? 0, compact });
    try {
      const fresh = await withDeskDeadline(4_000, signal => checkAlertPrice(eventId, artifact, signal), controller.signal);
      if (request.current === controller) setResult(active() ? { quote: fresh } : 'idle');
    } catch {
      if (request.current === controller) setResult(active() ? 'failed' : 'idle');
    } finally {
      if (request.current === controller) {
        request.current = null;
        // The new layout can move the button above the scrollport. Measure
        // before the change, so scrolling away during a slow check still wins.
        const button = action.current;
        const bounds = button?.closest('[role="log"]')?.parentElement?.getBoundingClientRect();
        const top = button?.getBoundingClientRect().top;
        reveal.current = !!bounds && top != null && document.activeElement === button && top >= bounds.top - 1 && top < bounds.bottom;
      }
    }
  };

  const available = () => !request.current && active();
  const question = quote?.current && <PriceQuestion quote={quote} available={available} />;
  const label = t(pending ? 'priceCheck.checking' : result === 'failed' ? 'actions.retry' : 'priceCheck.check');
  const origin = <ProactiveOpportunityCard inline artifact={artifact} priceAlert={artifact.price_alert} comparing={compact} />;
  if (!enabled) return origin;
  return <>{origin}
    <div data-desk-price-check="" data-compared={compact ? '' : undefined}
      style={pending ? { minHeight: result.pendingHeight } : undefined}>
      <div className="desk-price-actions">
        <button type="button" ref={action} aria-disabled={pending} title={compact ? label : undefined} onClick={check}>
          <RefreshCw size={16} aria-hidden="true" />
          <span className={compact ? 'sr-only' : undefined}>{label}</span>
        </button>
        {compact && pending && <span aria-hidden="true">{label}</span>}
      </div>
      <div role="status" aria-atomic="true">
        {result === 'failed' && <p>{t('priceCheck.failed')}</p>}
        {quote && <Observation result={quote} compareAt={compact ? createdAt : undefined} />}
      </div>
      {quote?.current && utcInstant(createdAt) && Date.parse(createdAt) <= Date.parse(quote.checked_at)
        ? <PriceDraftComparison key={quote.checked_at} quote={quote} check={action} available={available}>{question}</PriceDraftComparison>
        : question}
    </div>
  </>;
};
