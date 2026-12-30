import { isOrderbookMarketProduct } from '../../../utils/marketProduct';
import { isApprovedTradingPortName } from '../../../utils/tradingPorts';
import { CALENDAR_WINDOW_RE, MONTH_WINDOW_RE, QUARTER_WINDOW_RE } from '../../../utils/availabilityWindow';
import type { MarketProduct } from '../../../types';

// The places in the app that Vela can show beside a call or a typed chat. The server checks
// every name against the catalog; the app checks them again before it moves.

export const SCREEN_PAGES = [
  'home', 'map', 'marketplace', 'forward_curve', 'watchlist', 'analytics', 'trades',
] as const;

export type ScreenPage = (typeof SCREEN_PAGES)[number];

export type ScreenView =
  | { kind: 'page'; page: Exclude<ScreenPage, 'forward_curve' | 'map'> }
  | { kind: 'page'; page: 'forward_curve' | 'map'; market_product?: MarketProduct; delivery_point?: string; availability_window?: string }
  | { kind: 'market'; market_product: string; delivery_point: string; availability_window: string };

/** Reads the `view` of a `show_view` frame. An unknown page or a malformed market gives `null`. */
export function parseScreenView(value: unknown): ScreenView | null {
  if (value === null || typeof value !== 'object') return null;
  const view = value as Record<string, unknown>;
  if (view.kind === 'page') {
    const page = SCREEN_PAGES.find((known) => known === view.page);
    if (page !== 'forward_curve' && page !== 'map') return page ? { kind: 'page', page } : null;
    const target: ScreenView = { kind: 'page', page };
    const { market_product, delivery_point, availability_window } = view;
    if (market_product != null) {
      if (typeof market_product !== 'string' || !isOrderbookMarketProduct(market_product)) return null;
      target.market_product = market_product;
    }
    if (delivery_point != null) {
      if (typeof delivery_point !== 'string' || !isApprovedTradingPortName(delivery_point)) return null;
      target.delivery_point = delivery_point.trim();
    }
    if (availability_window != null) {
      if (page === 'map' || typeof availability_window !== 'string' || (availability_window !== 'SPOT'
        && ![MONTH_WINDOW_RE, QUARTER_WINDOW_RE, CALENDAR_WINDOW_RE].some(re => re.test(availability_window)))) return null;
      target.availability_window = availability_window;
    }
    return target;
  }
  const { market_product, delivery_point, availability_window } = view;
  if (
    view.kind !== 'market'
    || typeof market_product !== 'string'
    || typeof delivery_point !== 'string'
    || typeof availability_window !== 'string'
  ) return null;
  return { kind: 'market', market_product, delivery_point, availability_window };
}
