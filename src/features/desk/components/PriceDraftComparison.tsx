import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { CornerUpLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isOrderbookMarketProduct } from '../../../utils/marketProduct';
import { isApprovedTradingPortName } from '../../../utils/tradingPorts';
import { positiveAmount, utcInstant } from '../api/alertPrice';
import type { AlertPriceCheck, DeskArtifact, DeskEvent, DeskRole, OrderProposalArtifact } from '../api/deskTypes';
import { sameTerms } from '../api/proposalTerms';
import { formatUsdDecimal, sumDecimals } from '../format';
import { useDeskLive } from '../hooks/useDeskLive';
import { deskLiveStore, type DeskLiveSnapshot } from '../liveUpdates';
import { useDeskActions } from './DeskActionsContext';

interface DraftSource {
  threadId?: string | null;
  role?: DeskRole;
  events: readonly DeskEvent[];
  voice?: readonly DeskArtifact[];
  view: (event: DeskEvent, from: HTMLButtonElement, fallback: HTMLButtonElement) => void;
}

export const PriceDraftContext = createContext<DraftSource | null>(null);

/** Compare the checked side with a single opposite limit in this chat.
 * A voice draft can make that choice ambiguous even before it is saved. */
export function priceDraft(source: DraftSource | null, quote: AlertPriceCheck, live: DeskLiveSnapshot,
  conflicts?: ReadonlySet<string>) {
  const { price_alert: market, current, checked_at } = quote;
  const side = source?.role === 'BUYER' ? 'BID' : source?.role === 'SUPPLIER' ? 'ASK' : null;
  if (!source?.threadId || !side || !current || !utcInstant(checked_at)
    || market.side !== (side === 'BID' ? 'ASK' : 'BID') || market.availability_window !== 'SPOT'
    || !isOrderbookMarketProduct(market.market_product) || !isApprovedTradingPortName(market.delivery_point)) return;
  const checked = Date.parse(checked_at);
  const matches = (card: DeskArtifact): card is OrderProposalArtifact =>
    card.artifact_type === 'order_proposal' && card.side === side && card.market_product === market.market_product
    && card.delivery_point === market.delivery_point && card.availability_window === market.availability_window
    && (card.status === 'pending' || card.status === 'unknown');
  if (source.voice?.some(matches)) return;
  let found: { event: DeskEvent; card: OrderProposalArtifact; difference: string } | undefined;
  for (const event of source.events) {
    if (event.thread_id !== source.threadId || event.kind !== 'assistant_turn') continue;
    for (const card of event.artifacts) {
      if (!matches(card)) continue;
      const id = card.proposal_id;
      const row = live.proposals.get(id);
      if (row && (row.kind !== 'single_order' || row.thread_id !== source.threadId || row.event_id !== event.id
        || !sameTerms(card, row))) return;
      if (row && row.status !== 'pending') continue;
      // The price is an observation, so a later draft cannot be its target.
      if (card.expires_at != null) {
        if (!utcInstant(card.expires_at)) return;
        if (Date.parse(card.expires_at) <= checked) continue;
      }
      const ids = 'proposal_ids' in event.content ? event.content.proposal_ids : undefined;
      if (found || event.mode !== 'type' || card.status === 'unknown' || !event.id || !id || !card.artifact_id
        || event.artifacts.length !== 1
        || (ids !== undefined && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== id))
        || !utcInstant(event.created_at) || Date.parse(event.created_at) > checked
        || card.order_id != null || row?.order_id != null || card.order_recovery_required || row?.order_recovery_required
        || live.unresolvedOrders.has(id) || live.orderActions.has(id) || conflicts?.has(id)
        || !positiveAmount(card.quantity_mt) || !positiveAmount(card.limit_price_usd)) return;
      const difference = sumDecimals([current.price_usd_per_mt, '-' + card.limit_price_usd]);
      if (!difference) return;
      found = { event, card, difference };
    }
  }
  return found;
}

/** Subscribe only when a price has actually been checked. A settlement
 * can remove this comparison, never silently redirect it to another bid. */
export function PriceDraftComparison({ quote, check, available, children }: {
  quote: AlertPriceCheck;
  check: React.RefObject<HTMLButtonElement | null>;
  available: () => boolean;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation('desk');
  const description = useId();
  const source = useContext(PriceDraftContext);
  const live = useDeskLive();
  const { conflictingOrders } = useDeskActions();
  const match = useMemo(() => priceDraft(source, quote, live, conflictingOrders), [source, quote, live, conflictingOrders]);
  const [original] = useState(match);
  const [expired, setExpired] = useState(false);
  // An expiry or settlement may remove the link while a keyboard reader
  // is on it. Leave any later focus choice intact.
  const returnFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) check.current?.focus();
    };
  }, [check]);
  const expires = original?.card.expires_at;
  useEffect(() => {
    if (!expires) return;
    // Use the server interval, independent of the device clock. The longest
    // permitted order lifetime (30 days) exceeds a browser timer's range.
    const end = Date.now() + Date.parse(expires) - Date.parse(quote.checked_at);
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const remaining = end - Date.now();
      if (remaining <= 0) setExpired(true);
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    }
    schedule();
    return () => clearTimeout(timer);
  }, [expires, quote.checked_at]);
  if (!source || !original || expired || match?.event.id !== original.event.id
    || match.card.proposal_id !== original.card.proposal_id || match.card.artifact_id !== original.card.artifact_id
    || !sameTerms(match.card, original.card)) return children ?? null;
  const bid = match.card.side === 'BID';
  const gap = match.difference;
  const direction = /^0(?:\.0+)?$/.test(gap) ? 'equal' : gap.startsWith('-') ? 'below' : 'above';
  const amount = formatUsdDecimal(gap.replace(/^-/, ''));
  return (
    <div data-desk-draft-price="">
      <p id={description}>{t(`priceCheck.${direction}${bid ? 'Bid' : 'Offer'}`, { amount })}</p>
      <button type="button" ref={returnFocus} aria-describedby={description} onClick={event => {
        if (!available() || !check.current || deskLiveStore.getSnapshot() !== live) return;
        source.view(match.event, event.currentTarget, check.current);
      }}>
        <CornerUpLeft size={16} aria-hidden="true" />
        {t(bid ? 'priceCheck.viewBid' : 'priceCheck.viewOffer')}
      </button>
    </div>
  );
}
