import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishCurveSelection, publishMapSelection, publishMarketplaceSelection } from '../../../../utils/curveSelection';
import type { ScreenView } from '../../voice/screenView';
import { useVelaScreen } from '../useVelaScreen';

const SINGAPORE: ScreenView = {
  kind: 'market', market_product: 'BIO_METHANOL', delivery_point: 'Singapore', availability_window: 'SPOT',
};
const TRADES: ScreenView = { kind: 'page', page: 'trades' };

function renderScreen() {
  const onNavigate = vi.fn();
  const onOpenMarket = vi.fn();
  const hook = renderHook(() => useVelaScreen({ onNavigate, onOpenMarket }));
  return { ...hook, onNavigate, onOpenMarket };
}

function addElement(html: string): HTMLElement {
  document.body.insertAdjacentHTML('beforeend', html);
  return document.body.lastElementChild as HTMLElement;
}

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/app/home');
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('useVelaScreen', () => {
  it('keeps the camera steady on a repeated port request and still changes products', () => {
    window.history.replaceState(null, '', '/app/map');
    const clear = publishMapSelection({ product: 'BIO_ETHANOL', port: 'Singapore', window: 'SPOT' });
    const { result, onNavigate } = renderScreen();
    try {
      act(() => result.current.show({ kind: 'page', page: 'map', delivery_point: 'Singapore', market_product: 'BIO_ETHANOL' }, true));
      expect(onNavigate).not.toHaveBeenCalled();
      act(() => result.current.show({ kind: 'page', page: 'map', delivery_point: 'Singapore', market_product: 'BIO_METHANOL' }, true));
      expect(onNavigate).toHaveBeenCalledTimes(1);
    } finally {
      clear();
    }
  });

  it('offers the looked-up market without navigating until a tap or explicit request', () => {
    const { result, onNavigate, onOpenMarket } = renderScreen();

    act(() => result.current.show(SINGAPORE, false));
    expect(onOpenMarket).not.toHaveBeenCalled();
    expect(result.current.latest).toEqual({ view: SINGAPORE, held: true });
    act(() => result.current.openHeld());
    expect(onOpenMarket).toHaveBeenCalledWith({ product: 'BIO_METHANOL', port: 'Singapore', window: 'SPOT' });
    expect(result.current.latest).toEqual({ view: SINGAPORE, held: false });

    act(() => result.current.show(TRADES, true));
    expect(onNavigate).toHaveBeenCalledWith('TRADES');
  });

  it('holds a map filter and can reset an already open map without reusing a stale product', () => {
    window.history.replaceState(null, '', '/app/map');
    const { result, onNavigate } = renderScreen();
    act(() => result.current.toggleFollow());
    act(() => result.current.show({ kind: 'page', page: 'map', delivery_point: 'Shanghai' }, true));
    expect(onNavigate).not.toHaveBeenCalled();
    act(() => result.current.openHeld());
    expect(onNavigate).toHaveBeenCalledWith('MAP', { port: 'Shanghai' });
    act(() => result.current.toggleFollow());
    act(() => result.current.show({ kind: 'page', page: 'map' }, true));
    expect(onNavigate).toHaveBeenLastCalledWith('MAP', {});
  });

  it('pins a held curve request to the active order book, including the period', () => {
    window.history.replaceState(null, '', '/app/m/e-methanol/singapore/spot?view=orderbook');
    const { result, onNavigate } = renderScreen();
    act(() => result.current.toggleFollow());
    act(() => result.current.show({ kind: 'page', page: 'forward_curve' }, true));
    expect(onNavigate).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/app/home');
    act(() => result.current.openHeld());
    expect(onNavigate).toHaveBeenCalledWith('FORWARD_CURVE', {
      product: 'E_METHANOL', port: 'Singapore', window: 'SPOT',
    });
  });

  it.each(['2027-01', ''])('carries generic marketplace filters for window %s', (period) => {
    window.history.replaceState(null, '', '/app/marketplace');
    const slice = { product: 'E_METHANOL', port: 'Singapore', window: period } as const;
    const clear = publishMarketplaceSelection(slice);
    try {
      const { result, onNavigate } = renderScreen();
      act(() => result.current.show({ kind: 'page', page: 'forward_curve' }, true));
      expect(onNavigate).toHaveBeenCalledWith('FORWARD_CURVE', { ...slice, window: period || 'SPOT' });
    } finally { clear(); }
  });

  it('can switch product or port on the open curve without changing other dimensions', () => {
    window.history.replaceState(null, '', '/app/curve');
    const clear = publishCurveSelection({ product: 'E_METHANOL', port: 'Singapore', window: '2027-01' });
    try {
      const { result, onNavigate } = renderScreen();
      act(() => result.current.show({ kind: 'page', page: 'forward_curve' }, true));
      expect(onNavigate).not.toHaveBeenCalled();
      act(() => result.current.show({ kind: 'page', page: 'forward_curve', market_product: 'BIO_ETHANOL' }, true));
      expect(onNavigate).toHaveBeenCalledWith('FORWARD_CURVE', {
        product: 'BIO_ETHANOL', port: 'Singapore', window: '2027-01',
      });
      act(() => result.current.show({ kind: 'page', page: 'forward_curve', delivery_point: 'Shanghai' }, true));
      expect(onNavigate).toHaveBeenCalledWith('FORWARD_CURVE', {
        product: 'E_METHANOL', port: 'Shanghai', window: '2027-01',
      });
    } finally { clear(); }
  });

  it('adds no history step for a view that is already open', () => {
    const { result, onNavigate, onOpenMarket } = renderScreen();
    window.history.replaceState(null, '', '/app/m/bio-methanol/singapore/spot?view=orderbook');
    act(() => result.current.show(SINGAPORE, true));
    window.history.replaceState(null, '', '/app/trades');
    act(() => result.current.show(TRADES, true));

    expect(onOpenMarket).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('returns from another marketplace tab to the listings', () => {
    const { result, onNavigate } = renderScreen();
    window.history.replaceState(null, '', '/app/marketplace?view=my_orders');
    act(() => result.current.show({ kind: 'page', page: 'marketplace' }, true));
    expect(onNavigate).toHaveBeenCalledWith('MARKETPLACE');
  });

  it('ignores a market that the app has no route for', () => {
    const { result, onOpenMarket } = renderScreen();
    act(() => result.current.show({ ...SINGAPORE, market_product: 'UNKNOWN' }, true));
    act(() => result.current.show({ ...SINGAPORE, delivery_point: '../admin' }, true));

    expect(onOpenMarket).not.toHaveBeenCalled();
    expect(result.current.latest).toBeNull();
  });

  it('holds the view while a dialog is open, and opens it when the user asks', () => {
    const { result, onOpenMarket } = renderScreen();
    const dialog = addElement('<div role="dialog" aria-modal="true"></div>');
    act(() => result.current.show(SINGAPORE, true));
    expect(result.current.latest).toEqual({ view: SINGAPORE, held: true });

    // The dialog must close first, so its input is never lost behind a new page.
    act(() => result.current.openHeld());
    expect(onOpenMarket).not.toHaveBeenCalled();

    dialog.remove();
    act(() => result.current.openHeld());
    expect(onOpenMarket).toHaveBeenCalledTimes(1);
    expect(result.current.latest).toEqual({ view: SINGAPORE, held: false });
  });

  it('holds the view while the user types in the workspace, but not in the drawer', () => {
    const { result, onOpenMarket } = renderScreen();
    const field = addElement('<input />');
    field.focus();
    act(() => result.current.show(SINGAPORE, true));
    expect(onOpenMarket).not.toHaveBeenCalled();

    const drawer = addElement('<aside data-testid="desktop-side-desk"><textarea></textarea></aside>');
    drawer.querySelector('textarea')?.focus();
    act(() => result.current.show(SINGAPORE, true));
    expect(onOpenMarket).toHaveBeenCalledTimes(1);
  });

  it('leaves a form page only when the user asked for the view', () => {
    const { result, onNavigate, onOpenMarket } = renderScreen();
    window.history.replaceState(null, '', '/app/settings');
    act(() => result.current.show(SINGAPORE, false));
    expect(onOpenMarket).not.toHaveBeenCalled();
    act(() => result.current.show(TRADES, true));
    expect(onNavigate).toHaveBeenCalledWith('TRADES');
  });

  it('never moves the screen while it is turned off, and remembers the choice', () => {
    const first = renderScreen();
    act(() => first.result.current.toggleFollow());
    act(() => first.result.current.show(TRADES, true));
    expect(first.onNavigate).not.toHaveBeenCalled();
    expect(first.result.current.latest?.held).toBe(true);
    first.unmount();

    const second = renderScreen();
    expect(second.result.current.follow).toBe(false);
    act(() => second.result.current.show(TRADES, true));
    act(() => second.result.current.openHeld());
    expect(second.onNavigate).toHaveBeenCalledWith('TRADES');
  });

  it('highlights the opened view once it is on the page, without moving the focus', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderScreen();
    act(() => result.current.show(TRADES, true));
    const item = addElement('<a data-tour="nav-TRADES" href="/app/trades">Trades</a>');
    const cancel = vi.fn();
    item.animate = vi.fn(() => ({ cancel }) as unknown as Animation);
    item.getClientRects = () => [{}] as unknown as DOMRectList;
    const focused = document.activeElement;
    vi.advanceTimersByTime(500);

    expect(item.animate).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(focused);
    unmount();
    expect(cancel).toHaveBeenCalled();
  });
});
