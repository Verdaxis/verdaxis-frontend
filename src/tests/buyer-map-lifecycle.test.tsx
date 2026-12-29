import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';

import { screenContext } from '../features/desk/voice/screenContext';
import { PORTS } from '../data';
import { BuyerMap } from '../components/BuyerMap';
import i18n from '../i18n';
import { renderWithProviders } from './test-utils';

const lifecycle = vi.hoisted(() => ({
  ready: false,
  constructors: 0,
  flyTo: vi.fn(),
  fitBounds: vi.fn(),
  removes: 0,
  container: null as HTMLElement | null,
  contentReady: false,
  idleHandlers: new Set<() => void>(),
}));

vi.mock('../hooks/useNamespace', () => ({
  useNamespace: () => ({ ready: lifecycle.ready, t: (key: string) => key }),
}));

vi.mock('../hooks/useDashboardContentReady', () => ({
  useDashboardContentReady: (_page: string, ready: boolean) => {
    lifecycle.contentReady = ready;
  },
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: () => ({ isConnected: false }) }));
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../map/loadEcaLayers', () => ({
  loadEcaLayers: vi.fn().mockResolvedValue({
    addEcaLayers: vi.fn(),
    setEcaLayersVisible: vi.fn(),
  }),
}));
vi.mock('../components/map/MarketWatchTicker', () => ({ MarketWatchTicker: () => null }));
vi.mock('../components/map/IntelligencePanel', () => ({ IntelligencePanel: () => null }));
vi.mock('../components/map/MapLegend', () => ({ MapLegend: () => null }));
vi.mock('../components/ui/VerdaxisSelect', () => ({ VerdaxisSelect: () => null }));

vi.mock('../services/api', () => ({
  api: {
    ports: { list: vi.fn().mockResolvedValue([]) },
    catalog: { deliveryPoints: vi.fn().mockResolvedValue([]), products: vi.fn().mockResolvedValue([]) },
    orderbook: { compactMapSummary: vi.fn().mockResolvedValue({ markets: [], demo_groups: [], recent_asks: [] }) },
    vessels: { list: vi.fn().mockResolvedValue([]) },
  },
}));

vi.mock('mapbox-gl', () => {
  class MockMap {
    constructor(options: { container: HTMLElement }) {
      lifecycle.constructors += 1;
      lifecycle.container = options.container;
    }
    addControl() {}
    addLayer() {}
    addSource() {}
    flyTo = lifecycle.flyTo;
    fitBounds = lifecycle.fitBounds;
    getZoom() { return 2; }
    getCanvas() { return { style: {} }; }
    getLayer() { return undefined; }
    getSource() { return undefined; }
    hasImage() { return true; }
    isStyleLoaded() { return true; }
    loaded() { return true; }
    off(event: string, callback: () => void) {
      if (event === 'idle') lifecycle.idleHandlers.delete(callback);
    }
    on(event: string, callback: () => void) {
      if (event === 'style.load') callback();
    }
    once(event: string, callback: () => void) {
      if (event === 'idle') lifecycle.idleHandlers.add(callback);
    }
    remove() { lifecycle.removes += 1; }
    resize() {}
    setLanguage() {}
    setStyle() {}
    stop() {}
  }

  class MockPopup {
    addTo() { return this; }
    getElement() { return document.createElement('div'); }
    remove() {}
    setHTML() { return this; }
    setLngLat() { return this; }
  }

  return {
    default: {
      Map: MockMap,
      Popup: MockPopup,
      NavigationControl: class {},
    },
  };
});

describe('BuyerMap retained lifecycle', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    lifecycle.ready = false;
    lifecycle.constructors = 0;
    lifecycle.flyTo.mockClear();
    lifecycle.fitBounds.mockClear();
    lifecycle.removes = 0;
    lifecycle.container = null;
    lifecycle.contentReady = false;
    lifecycle.idleHandlers.clear();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => vi.unstubAllGlobals());

  it('focuses a requested market once and follows manual filters only while active', async () => {
    lifecycle.ready = true;
    const props = { onPortSelect: vi.fn(), onNavigate: vi.fn() };
    const request = { key: 'a', product: 'E_METHANOL', port: 'Singapore' };
    const view = renderWithProviders(<BuyerMap {...props} mapRequest={request} />);
    await act(async () => { await Promise.resolve(); });
    const { lng, lat } = PORTS.find(port => port.name === 'Singapore')!.location;
    expect(lifecycle.flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [lng, lat] }));
    expect(screen.getByText('e-Methanol').getAttribute('aria-pressed')).toBe('true');
    expect(screenContext('/app/map')).toEqual({ page: 'map', market: { product: 'E_METHANOL', port: 'Singapore', window: 'SPOT' } });

    fireEvent.click(screen.getByText('Bio Ethanol'));
    view.rerender(<BuyerMap {...props} mapRequest={{ ...request }} />);
    expect(lifecycle.flyTo).toHaveBeenCalledTimes(1);
    expect(screenContext('/app/map')?.market?.product).toBe('BIO_ETHANOL');

    view.rerender(<BuyerMap {...props} mapRequest={{ key: 'b', port: 'Shanghai' }} />);
    expect(screenContext('/app/map')?.market).toEqual({ product: '', port: 'Shanghai', window: 'SPOT' });
    view.rerender(<BuyerMap {...props} active={false} />);
    expect(screenContext('/app/map')).toEqual({ page: 'map' });

    view.rerender(<BuyerMap {...props} mapRequest={{ key: 'c', product: 'B30' }} />);
    expect(screenContext('/app/map')?.market).toEqual({ product: 'B30', port: '', window: 'SPOT' });
    view.rerender(<BuyerMap {...props} mapRequest={{ key: 'd' }} />);
    expect(screenContext('/app/map')).toEqual({ page: 'map' });
    expect(lifecycle.fitBounds).toHaveBeenCalledTimes(2);
    expect(lifecycle.constructors).toBe(1);
  });

  it('keeps a restricted market without a valid catalog lane off the map', async () => {
    lifecycle.ready = true;
    renderWithProviders(<BuyerMap onNavigate={vi.fn()} onPortSelect={vi.fn()}
      mapRequest={{ key: 'bad', port: 'Singapore', product: 'BIO_LNG' }} />);
    expect(await screen.findByText('buyerMap.unavailableSelection')).toBeTruthy();
    expect(lifecycle.flyTo).not.toHaveBeenCalled();
    expect(screenContext('/app/map')).toEqual({ page: 'map' });
  });

  it('creates after a hide-before-ready transition and retains the canvas through later readiness changes', async () => {
    const props = { onPortSelect: vi.fn(), onNavigate: vi.fn() };
    const view = renderWithProviders(<BuyerMap active {...props} />);
    await act(async () => { await Promise.resolve(); });
    const loadingContainer = document.querySelector('.verdaxis-buyer-map');
    expect(lifecycle.constructors).toBe(0);

    view.rerender(<BuyerMap active={false} {...props} />);
    lifecycle.ready = true;
    view.rerender(<BuyerMap active={false} {...props} />);
    expect(lifecycle.constructors).toBe(0);

    view.rerender(<BuyerMap active {...props} />);
    await act(async () => { await Promise.resolve(); });
    expect(lifecycle.constructors).toBe(1);
    expect(lifecycle.container).toBe(loadingContainer);

    lifecycle.ready = false;
    view.rerender(<BuyerMap active {...props} />);
    lifecycle.ready = true;
    view.rerender(<BuyerMap active {...props} />);
    expect(lifecycle.constructors).toBe(1);
    expect(lifecycle.removes).toBe(0);
    expect(document.querySelector('.verdaxis-buyer-map')).toBe(loadingContainer);
  });

  it('finishes deferred language readiness after hide and return', async () => {
    lifecycle.ready = true;
    const props = { onPortSelect: vi.fn(), onNavigate: vi.fn() };
    const view = renderWithProviders(<BuyerMap active {...props} />);
    await act(async () => { await Promise.resolve(); });
    expect(lifecycle.contentReady).toBe(true);

    await act(async () => { await i18n.changeLanguage('zh'); });
    expect(lifecycle.contentReady).toBe(false);
    expect(lifecycle.idleHandlers.size).toBe(1);

    view.rerender(<BuyerMap active={false} {...props} />);
    view.rerender(<BuyerMap active {...props} />);
    expect(lifecycle.contentReady).toBe(false);
    expect(lifecycle.idleHandlers.size).toBe(1);

    await act(async () => {
      const handlers = [...lifecycle.idleHandlers];
      lifecycle.idleHandlers.clear();
      handlers.forEach(handler => handler());
    });
    expect(lifecycle.contentReady).toBe(true);
  });
});
