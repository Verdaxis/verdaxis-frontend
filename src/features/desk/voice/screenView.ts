// The places in the app that Vela can show beside a call. The server checks
// every name against the catalog; the app checks them again before it moves.

export const SCREEN_PAGES = [
  'home', 'map', 'marketplace', 'forward_curve', 'watchlist', 'analytics', 'trades',
] as const;

export type ScreenPage = (typeof SCREEN_PAGES)[number];

export type ScreenView =
  | { kind: 'page'; page: ScreenPage }
  | { kind: 'market'; market_product: string; delivery_point: string; availability_window: string };

/** Reads the `view` of a `show_view` frame. An unknown page or a malformed market gives `null`. */
export function parseScreenView(value: unknown): ScreenView | null {
  if (value === null || typeof value !== 'object') return null;
  const view = value as Record<string, unknown>;
  if (view.kind === 'page') {
    const page = SCREEN_PAGES.find((known) => known === view.page);
    return page ? { kind: 'page', page } : null;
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
