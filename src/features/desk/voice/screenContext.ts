import { type MapSelection, readMapSelection, readCurveSelection, readMarketplaceSelection, subscribeCurveSelection } from '../../../utils/curveSelection';
import { parseSlicePath, type MarketSlice } from '../../../utils/sliceUrl';
import type { ScreenPage } from './screenView';

export type ScreenContext = { page: ScreenPage; market?: MarketSlice | MapSelection } | null;

const pages = new Map<string, ScreenPage>([
  ['/app/home', 'home'], ['/app/watchlist', 'watchlist'],
  ['/app/analytics', 'analytics'], ['/app/trades', 'trades'],
]);

// Only send catalog identifiers. Never read the DOM, query string, prices or form values.
export function screenContext(path: string): ScreenContext {
  if (path === '/app/map') {
    const selected = readMapSelection();
    if (!selected) return { page: 'map' };
    const { product, port } = selected;
    return { page: 'map', market: { product, port, window: 'SPOT' } };
  }
  if (path === '/app/curve' || path === '/app/marketplace') {
    const curve = path === '/app/curve';
    const page = curve ? 'forward_curve' : 'marketplace';
    const resolved = curve ? readCurveSelection() : readMarketplaceSelection();
    if (!resolved) return { page };
    const { product, port, window } = resolved;
    return { page, market: { product, port, window } };
  }
  const match = /^\/app\/m\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (match) {
    const market = parseSlicePath(match[1], match[2], match[3]);
    return market ? { page: 'marketplace', market } : null;
  }
  const page = pages.get(path);
  return page ? { page } : null;
}

export function followScreen(send: (selection: ScreenContext) => void) {
  let last: string | undefined;
  let path = window.location.pathname;
  function update() {
    path = window.location.pathname;
    const selection = screenContext(path);
    const key = JSON.stringify(selection);
    if (key === last) return;
    last = key;
    send(selection);
  }
  update();
  const unsubscribe = subscribeCurveSelection(update);
  // SPA navigation via pushState doesn't emit popstate. Only poll the pathname during a call.
  const timer = setInterval(() => { if (path !== window.location.pathname) update(); }, 300);
  return () => { unsubscribe(); clearInterval(timer); };
}
