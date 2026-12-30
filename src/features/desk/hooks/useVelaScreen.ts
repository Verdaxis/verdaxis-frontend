import { useCallback, useEffect, useRef, useState } from 'react';
import type { Page } from '../../../types';
import { isOrderbookMarketProduct } from '../../../utils/marketProduct';
import { parseSlicePath, sliceToPath, type MarketSlice } from '../../../utils/sliceUrl';
import { readCurveSelection, readMapSelection, readMarketplaceCurveTarget } from '../../../utils/curveSelection';
import { highlightTarget } from '../voice/highlight';
import type { ScreenPage, ScreenView } from '../voice/screenView';

/** The app navigation that the workspace gives to the side Desk. */
export interface WorkspaceNavigation {
  onNavigate: (page: Page, market?: Partial<MarketSlice>) => void;
  /** Opens the order book of one market. */
  onOpenMarket: (slice: MarketSlice) => void;
}

export interface VelaScreen {
  /** True while Vela may move the screen. */
  follow: boolean;
  toggleFollow: () => void;
  /** The newest view of the call or the typed chat. A held view waits for the user to open it. */
  latest: { view: ScreenView; held: boolean } | null;
  show: (view: ScreenView, requested: boolean) => void;
  openHeld: () => void;
  reset: () => void;
}

const FOLLOW_STORAGE_KEY = 'verdaxis_velaFollow';

const PAGES: Record<ScreenPage, { page: Page; path: string; target: string }> = {
  home: { page: 'DASHBOARD', path: '/app/home', target: 'nav-DASHBOARD' },
  map: { page: 'MAP', path: '/app/map', target: 'nav-MAP' },
  marketplace: { page: 'MARKETPLACE', path: '/app/marketplace', target: 'nav-MARKETPLACE' },
  forward_curve: { page: 'FORWARD_CURVE', path: '/app/curve', target: 'nav-FORWARD_CURVE' },
  watchlist: { page: 'WATCHLISTS', path: '/app/watchlist', target: 'nav-WATCHLISTS' },
  analytics: { page: 'DATA_ANALYTICS', path: '/app/analytics', target: 'nav-ANALYTICS' },
  trades: { page: 'TRADES', path: '/app/trades', target: 'nav-TRADES' },
};

/** Pages whose forms can hold unsaved input. A market lookup never leaves them by itself. */
const FORM_PAGES = ['/app/settings', '/app/admin', '/app/compliance'];

const EDITABLE = 'input, textarea, select, [contenteditable="true"], [role="combobox"]';

/** True while the user works in a dialog, the guided tour or a field of the workspace. */
export function workspaceBusy(): boolean {
  if (document.querySelector('[aria-modal="true"], .react-joyride__tooltip')) return true;
  const active = document.activeElement;
  return active !== null && active.matches(EDITABLE) && !active.closest('[data-testid="desktop-side-desk"]');
}

/** The market of a view, or `null` when this app has no order book for it. */
function sliceOf(view: Extract<ScreenView, { kind: 'market' }>): MarketSlice | null {
  if (!isOrderbookMarketProduct(view.market_product)) return null;
  const path = sliceToPath({
    product: view.market_product,
    port: view.delivery_point,
    window: view.availability_window,
  });
  // Read the path back, so only a market that the route accepts can open.
  const [product, port, window] = path.split('/').slice(3);
  return parseSlicePath(product, port, window);
}

function readFollow(): boolean {
  try {
    return localStorage.getItem(FOLLOW_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

/**
 * Moves the workspace to the views that Vela shows in a call or a typed chat. The user
 * can turn it off, and it never interrupts a form or a dialog: the view then
 * waits as a button. It only navigates; it never fills in or submits anything.
 */
export function useVelaScreen({ onNavigate, onOpenMarket }: WorkspaceNavigation): VelaScreen {
  const [follow, setFollow] = useState(readFollow);
  const [latest, setLatest] = useState<VelaScreen['latest']>(null);
  const stopHighlight = useRef<(() => void) | undefined>(undefined);
  const navigation = useRef({ onNavigate, onOpenMarket });

  useEffect(() => {
    navigation.current = { onNavigate, onOpenMarket };
  });
  useEffect(() => () => stopHighlight.current?.(), []);

  const open = useCallback((view: ScreenView) => {
    let target: string;
    if (view.kind === 'page') {
      const { page, path, target: item } = PAGES[view.page];
      // The query of the marketplace selects one of its tabs, so a bare path opens the listings.
      const otherTab = view.page === 'marketplace' && window.location.search !== '';
      if (view.page === 'map') {
        // The server resolved inheritance when the caller asked. Missing fields
        // mean all products/ports, including an explicit return to the overview.
        // Repeated calls for the same focused port must not restart the camera animation.
        const active = readMapSelection();
        if (!view.delivery_point || window.location.pathname !== path || active?.port !== view.delivery_point
          || active.product !== (view.market_product ?? '')) {
          navigation.current.onNavigate(page, { product: view.market_product, port: view.delivery_point });
        }
      } else if (view.page === 'forward_curve' && (view.market_product || view.delivery_point || view.availability_window)) {
        const curve = { product: view.market_product, port: view.delivery_point, window: view.availability_window };
        const active = readCurveSelection();
        if (!active || active.product !== curve.product || active.port !== curve.port || active.window !== curve.window) {
          navigation.current.onNavigate(page, curve);
        }
      } else if (window.location.pathname !== path || otherTab) navigation.current.onNavigate(page);
      target = item;
    } else {
      const slice = sliceOf(view);
      if (!slice) return;
      // A market that is already open adds no step to the browser history.
      const shown = window.location.pathname === sliceToPath(slice)
        && new URLSearchParams(window.location.search).get('view') === 'orderbook';
      if (!shown) navigation.current.onOpenMarket(slice);
      target = 'orderbook-panel';
    }
    stopHighlight.current?.();
    stopHighlight.current = highlightTarget(`[data-tour="${target}"]`);
  }, []);

  const show = useCallback((view: ScreenView, requested: boolean) => {
    if (view.kind === 'market' && !sliceOf(view)) return;
    // Pin a held request to the market the caller was looking at when they asked.
    if (view.kind === 'page' && view.page === 'forward_curve') {
      const [product, port, period] = window.location.pathname.split('/').slice(3);
      const active = window.location.pathname.startsWith('/app/m/')
        ? parseSlicePath(product, port, period) : readCurveSelection() ?? readMarketplaceCurveTarget();
      if (active) view = {
        ...view,
        market_product: view.market_product ?? active.product,
        delivery_point: view.delivery_point ?? active.port,
        availability_window: view.availability_window ?? active.window,
      };
    }
    const onForm = !requested && FORM_PAGES.some((path) => window.location.pathname.startsWith(path));
    const held = !follow || onForm || workspaceBusy();
    setLatest({ view, held });
    if (!held) open(view);
  }, [follow, open]);

  const openHeld = useCallback(() => {
    if (!latest?.held || document.querySelector('[aria-modal="true"]')) return;
    setLatest({ view: latest.view, held: false });
    open(latest.view);
  }, [latest, open]);

  const toggleFollow = useCallback(() => {
    const next = !follow;
    setFollow(next);
    try {
      localStorage.setItem(FOLLOW_STORAGE_KEY, next ? 'on' : 'off');
    } catch {
      // Without storage the choice lasts until the drawer closes.
    }
  }, [follow]);

  const reset = useCallback(() => setLatest(null), []);

  return { follow, toggleFollow, latest, show, openHeld, reset };
}
