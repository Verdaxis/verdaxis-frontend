import React from 'react';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { BuyerMap } from '../components/BuyerMap';
import i18n, { loadNamespace } from '../i18n';
import { renderWithProviders } from './test-utils';
import { queuePublicMarketRefresh } from '../services/publicMarketSync';

const themeMock = vi.hoisted(() => ({ theme: 'light' }));
const portsListMock = vi.fn();
const productsMock = vi.fn();
const deliveryPointsMock = vi.fn();
const addSourceMock = vi.fn();
const mapOnMock = vi.fn();
const popupHtmlMock = vi.fn();
const mapOptionsMock = vi.fn();
const fitBoundsMock = vi.fn();
const flyToMock = vi.fn();
const resizeMock = vi.fn();
const stopMock = vi.fn();
const setLanguageMock = vi.fn();
const setStyleMock = vi.fn();
const compactMapSummaryMock = vi.fn();
const useSSEMock = vi.fn();
const removeMock = vi.fn();
const tickerPropsMock = vi.fn();
const intelligencePropsMock = vi.fn();

vi.mock('../services/api', () => ({
  api: {
    ports: { list: (...args: unknown[]) => portsListMock(...args) },
    catalog: { deliveryPoints: (...args: unknown[]) => deliveryPointsMock(...args), products: (...args: unknown[]) => productsMock(...args) },
    orderbook: {
      compactMapSummary: (...args: unknown[]) => compactMapSummaryMock(...args),
    },
    vessels: { list: () => Promise.resolve([]) },
  },
}));

vi.mock('../hooks/useSSE', () => ({
  useSSE: (...args: unknown[]) => {
    useSSEMock(...args);
    return { isConnected: false };
  },
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => themeMock,
}));

vi.mock('../map/loadEcaLayers', () => ({
  loadEcaLayers: vi.fn().mockResolvedValue({
    addEcaLayers: vi.fn(),
    setEcaLayersVisible: vi.fn(),
  }),
}));

vi.mock('../components/map/MarketWatchTicker', () => ({
  MarketWatchTicker: (props: unknown) => {
    tickerPropsMock(props);
    return null;
  },
}));

vi.mock('../components/map/IntelligencePanel', () => ({
  IntelligencePanel: (props: { onClose: () => void; isOpen: boolean; portOptions?: unknown[]; selectedProduct?: string }) => {
    intelligencePropsMock(props);
    return <>{props.isOpen && <button onClick={props.onClose}>关闭情报面板</button>}<div data-testid="fallback-port-count" data-product={props.selectedProduct}>{props.portOptions?.length ?? 0}</div></>;
  },
}));

vi.mock('mapbox-gl', () => {
  class MockMap {
    constructor(options: unknown) { mapOptionsMock(options); }
    addControl() {}
    addLayer() {}
    addSource(...args: unknown[]) { addSourceMock(...args); }
    getCanvas() { return { style: {} }; }
    getLayer() { return undefined; }
    getSource() { return undefined; }
    getZoom() { return 4; }
    getCenter() { return { lng: 104, lat: 1 }; }
    getBearing() { return 0; }
    getPitch() { return 0; }
    fitBounds(...args: unknown[]) { fitBoundsMock(...args); }
    flyTo(...args: unknown[]) { flyToMock(...args); }
    hasImage() { return true; }
    isStyleLoaded() { return true; }
    loaded() { return true; }
    on(...args: unknown[]) { mapOnMock(...args); }
    off() {}
    once(_event: string, callback: () => void) { callback(); }
    resize() { resizeMock(); }
    setLanguage(...args: unknown[]) { setLanguageMock(...args); }
    setStyle(...args: unknown[]) { setStyleMock(...args); }
    stop() { stopMock(); }
    remove() { removeMock(); }
  }

  class MockPopup {
    element = document.createElement('div');
    addTo() { return this; }
    getElement() { return this.element; }
    remove() {}
    setHTML(html: string) { this.element.innerHTML = html; popupHtmlMock(html, this.element); return this; }
    setLngLat() { return this; }
  }

  return {
    default: {
      Map: MockMap,
      Popup: MockPopup,
      AttributionControl: class {},
      NavigationControl: class {},
    },
  };
});

function RouteProbe() {
  const location = useLocation();
  return <div data-testid="map-route">{location.pathname}{location.search}</div>;
}

describe('BuyerMap failure localization', () => {
  beforeEach(async () => {
    portsListMock.mockReset();
    productsMock.mockReset().mockResolvedValue([]);
    deliveryPointsMock.mockReset().mockResolvedValue([]);
    addSourceMock.mockReset();
    mapOnMock.mockReset();
    popupHtmlMock.mockReset();
    mapOptionsMock.mockReset();
    fitBoundsMock.mockReset();
    flyToMock.mockReset();
    resizeMock.mockReset();
    stopMock.mockReset();
    setLanguageMock.mockReset();
    setStyleMock.mockReset();
    compactMapSummaryMock.mockReset();
    compactMapSummaryMock.mockResolvedValue({ markets: [], demo_groups: [], recent_asks: [] });
    useSSEMock.mockReset();
    removeMock.mockReset();
    tickerPropsMock.mockReset();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    portsListMock.mockRejectedValue(new Error('ports unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await loadNamespace('dashboard');
    await i18n.changeLanguage('zh');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('returns focus to Show Insights when the panel is dismissed', async () => {
    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '关闭情报面板' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '显示洞察' }));
  });

  it.each(['light', 'dark'])('uses the %s Mapbox style and keeps localized fallback ports', async (theme) => {
    themeMock.theme = theme;
    vi.stubEnv('VITE_MAPBOX_PUBLIC_TOKEN', 'pk.test');
    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);

    expect(await screen.findByRole('region', { name: '交互式市场情报地图' })).toBeTruthy();
    expect(screen.getByTestId('fallback-port-count').textContent).toBe('8');
    expect((await screen.findByRole('alert')).textContent).toContain('部分港口或燃料未能加载');
    fireEvent.click(screen.getByRole('button', { name: /图层/ }));
    const switches = screen.getAllByRole('switch');
    expect(switches[1].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('市场可售量')).toBeTruthy();
    expect(screen.getByText('暂无有效卖单。')).toBeTruthy();
    expect(screen.getByText('暂无有效挂牌指示价。')).toBeTruthy();
    await waitFor(() => {
      expect(mapOptionsMock).toHaveBeenCalledWith(expect.objectContaining({
        accessToken: 'pk.test',
        style: `mapbox://styles/mapbox/${theme}-v11`,
        language: 'zh-Hans',
        projection: 'mercator',
        locale: expect.objectContaining({
          'AttributionControl.ToggleAttribution': '切换地图版权信息',
        }),
      }));
    });

    const legendButton = screen.getByRole('button', { name: '地图情报图例' });
    fireEvent.click(legendButton);
    expect(screen.getByText('港口 — 订单量与价差')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('港口 — 订单量与价差')).toBeNull();
    expect(document.activeElement).toBe(legendButton);
  });

  // The compact-summary mock replaces the api client wholesale, so its fixture
  // carries the mapped numbers the real boundary would produce.
  it('renders B100 map data and keeps all ticker fallbacks after selecting a map fuel', async () => {
    portsListMock.mockResolvedValue([]);
    const b100Row = {
      product_id: 'ucome-b100',
      product_name: 'UCOME B100',
      market_product: 'UCOME_B100',
      fuel_type: 'FAME',
      delivery_point_id: 'sg-sin',
      delivery_point_name: 'Singapore',
      region: 'Singapore',
      evidence_class: 'REAL',
      source_kind: 'LIVE_ORDER',
      scope: 'DELIVERY_POINT',
      demo_status: 'REAL_ONLY',
      bid_min_price: null,
      bid_max_price: null,
      bid_total_quantity: 0,
      bid_order_count: 0,
      ask_min_price: 777,
      ask_max_price: 777,
      ask_total_quantity: 9999,
      ask_order_count: 1,
      spot_best_bid: null,
      spot_best_ask: 777,
      observed_at: '2026-09-09T00:00:00Z',
    };
    compactMapSummaryMock.mockResolvedValueOnce({
      markets: [{
        product_id: 'bio-methanol',
        product_name: 'Bio Methanol',
        market_product: 'BIO_METHANOL',
        fuel_type: 'Methanol',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        region: 'Singapore',
        evidence_class: 'REAL',
        source_kind: 'LIVE_ORDER',
        scope: 'DELIVERY_POINT',
        demo_status: 'REAL_ONLY',
        bid_min_price: null,
        bid_max_price: null,
        bid_total_quantity: 0,
        bid_order_count: 0,
        ask_min_price: 999,
        ask_max_price: 999,
        ask_total_quantity: 1234,
        ask_order_count: 1,
        spot_best_bid: null,
        spot_best_ask: 999,
        observed_at: '2026-09-08T00:00:00Z',
      }, b100Row],
      demo_groups: [{
        product_id: 'bio-methanol',
        product_name: 'Bio Methanol',
        market_product: 'BIO_METHANOL',
        fuel_type: 'Methanol',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        availability_window: 'SPOT',
        region: 'Singapore',
        side: 'ASK',
        min_price: 999,
        max_price: 999,
        total_quantity: 1234,
        order_count: 1,
        product_total_order_count: 1,
        evidence_class: 'DEMO',
        source_kind: 'DEMO_SEED',
        scope: 'DELIVERY_POINT',
        demo_status: 'DEMO_ONLY',
        observed_at: '2026-09-08T00:00:00Z',
      }, {
        product_id: 'ucome-b100',
        product_name: 'UCOME B100',
        market_product: 'UCOME_B100',
        fuel_type: 'FAME',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        availability_window: 'SPOT',
        region: 'Singapore',
        side: 'ASK',
        min_price: 777,
        max_price: 777,
        total_quantity: 9999,
        order_count: 1,
      }],
      recent_asks: [{
        product_id: 'bio-methanol',
        product_name: 'Bio Methanol',
        market_product: 'BIO_METHANOL',
        fuel_type: 'Methanol',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        region: 'Singapore',
        price_per_mt_usd: 999,
        remaining_quantity_mt: 1234,
        created_at: '2026-09-08T00:00:00Z',
        evidence_class: 'DEMO',
      }, {
        product_id: 'ucome-b100',
        product_name: 'UCOME B100',
        market_product: 'UCOME_B100',
        fuel_type: 'FAME',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        region: 'Singapore',
        price_per_mt_usd: 777,
        remaining_quantity_mt: 9999,
        created_at: '2026-09-09T00:00:00Z',
      }],
    });

    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /图层/ }));
    expect(screen.getAllByRole('switch')[1].getAttribute('aria-checked')).toBe('true');

    expect(await screen.findByText('11,233 MT')).toBeTruthy();
    expect(screen.getByText('$777')).toBeTruthy();
    expect(compactMapSummaryMock).toHaveBeenCalledWith({ force: false });
    expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([
      expect.objectContaining({ availability_window: 'SPOT', min_price: 999 }),
      expect.objectContaining({ market_product: 'UCOME_B100', min_price: 777 }),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'UCOME B100' }));
    await waitFor(() => {
      expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([
        expect.objectContaining({ market_product: 'BIO_METHANOL', min_price: 999 }),
        expect.objectContaining({ market_product: 'UCOME_B100', min_price: 777 }),
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Bio Methanol' }));
    expect((await screen.findByText('$999')).parentElement?.textContent).toContain('演示');
  });

  it.each(['B30', 'B100'])('hides methanol intelligence for %s, including the All-products reference', async product => {
    await i18n.changeLanguage('en');
    vi.stubEnv('VITE_MAPBOX_PUBLIC_TOKEN', 'pk.test');
    portsListMock.mockResolvedValue([{
      id: 'sg-sin', name: 'Singapore', location: { lat: 1.3, lng: 103.8 },
      methanolSupply: 'High', details: { priceHistory: [456], plattsPrice: 456, swapPrice: 457,
        forecastSupply: 'High', activeBarges: 2, avgWaitingTime: 1 },
    }]);
    compactMapSummaryMock.mockResolvedValue({ markets: [{
      market_product: product, product_name: product, delivery_point_name: 'Singapore',
      delivery_point_id: 'sg-sin', bid_order_count: 0, ask_order_count: 1,
      bid_total_quantity: 0, ask_total_quantity: 200, bid_min_price: null, bid_max_price: null,
      ask_min_price: 900, ask_max_price: 900, spot_best_bid: null, spot_best_ask: 900,
      source_kind: 'LIVE_ORDER', demo_status: 'REAL_ONLY',
    }], demo_groups: [], recent_asks: [] });
    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    await screen.findByRole('button', { name: product });
    for (const explicit of [false, true]) {
      if (explicit) fireEvent.click(screen.getByRole('button', { name: product }));
      await waitFor(() => expect(addSourceMock.mock.calls.some(([name]) => name === 'ports')).toBe(true));
      const source = addSourceMock.mock.calls.filter(([name]) => name === 'ports').at(-1)?.[1];
      const singapore = source.data.features.find((feature: any) => feature.properties.name === 'Singapore');
      const click = mapOnMock.mock.calls.filter(([event, layer]) => event === 'click' && layer === 'port-fills').at(-1)?.[2];
      act(() => click({ features: [singapore] }));
      const selected = intelligencePropsMock.mock.calls.at(-1)?.[0].selectedPort;
      expect(selected.details).toMatchObject({ priceHistory: [], forecastSupply: 'Unknown' });
      expect(selected.methanolSupply).toBe('Unknown');
      expect(popupHtmlMock.mock.calls.at(-1)?.[0]).not.toContain('$456.00');
      expect(popupHtmlMock.mock.calls.at(-1)?.[0]).not.toContain('$457.00');
    }
  });

  it.each(['en', 'zh'])('uses shared B100 map data, controls and trading navigation at its catalog port (%s)', async language => {
    await i18n.changeLanguage(language);
    vi.stubEnv('VITE_MAPBOX_PUBLIC_TOKEN', 'pk.test');
    portsListMock.mockResolvedValue([]);
    const singaporeId = '73835e92-820e-584b-8280-bb61c63aa28e';
    productsMock.mockResolvedValue([{
      id: 'e561e43f-d9b2-598e-981c-f1d28d515ddc', name: 'UCOME B100',
      market_product: 'UCOME_B100', execution_mode: 'ORDERBOOK', is_active: true,
      available_delivery_point_ids: [singaporeId],
    }]);
    deliveryPointsMock.mockResolvedValue([{ id: singaporeId, name: 'Singapore', is_active: true }]);
    renderWithProviders(<><BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} /><RouteProbe /></>);

    const filter = await screen.findByRole('button', { name: 'UCOME B100' });
    await waitFor(() => expect(mapOptionsMock).toHaveBeenCalled());
    expect(screen.getByTestId('fallback-port-count').textContent).toBe('8');
    fireEvent.click(filter);
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('fallback-port-count').textContent).toBe('1');
    expect(screen.getByTestId('fallback-port-count').getAttribute('data-product')).toBe('UCOME_B100');
    expect(flyToMock).toHaveBeenCalled();

    await waitFor(() => {
      const portSources = addSourceMock.mock.calls.filter(([name]) => name === 'ports');
      const features = portSources.at(-1)?.[1].data.features;
      expect(features).toHaveLength(1);
      expect(features[0].properties).toMatchObject({
        name: 'Singapore', referencePrice: 0, totalVolume: 0,
      });
    });
    const latestSource = addSourceMock.mock.calls.filter(([name]) => name === 'ports').at(-1)?.[1];
    const clickPort = mapOnMock.mock.calls.find(([event, layer]) => event === 'click' && layer === 'port-fills')?.[2];
    act(() => clickPort({ features: latestSource.data.features }));
    const popup = popupHtmlMock.mock.calls.at(-1)?.[0] ?? '';
    expect(popup).not.toContain('RFQ');
    expect(popup).toContain(language === 'zh' ? '在 Singapore 交易' : 'Trade at Singapore');
    act(() => (window as unknown as { __verdaxisTradeAt: (portId: string) => void }).__verdaxisTradeAt(latestSource.data.features[0].properties.id));
    expect(screen.getByTestId('map-route').textContent).toBe('/app/m/ucome-b100/singapore/spot');
    expect(filter.getAttribute('aria-pressed')).toBe('true');
    expect(removeMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '全部' : 'All' }));
    expect(screen.getByTestId('fallback-port-count').textContent).toBe('8');
    expect(screen.getByRole('button', { name: 'UCOME B100' })).toBeTruthy();
  });

  it('shows a map warning when the compact market summary is unavailable', async () => {
    portsListMock.mockResolvedValue([]);
    compactMapSummaryMock.mockRejectedValueOnce(new Error('market unavailable'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);

    expect((await screen.findByRole('alert')).textContent).toContain('市场价格未能加载。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenLastCalledWith({ force: true }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('loads the ports again and clears the warning', async () => {
    portsListMock.mockRejectedValueOnce(new Error('ports unavailable')).mockResolvedValue([]);
    renderWithProviders(<BuyerMap onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('部分港口或燃料未能加载。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(portsListMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reuses the map and preserves camera and filters across visibility, language and theme changes', async () => {
    await i18n.changeLanguage('en');
    themeMock.theme = 'light';
    const onPortSelect = vi.fn();
    const onNavigate = vi.fn();
    const view = renderWithProviders(<BuyerMap active onPortSelect={onPortSelect} onNavigate={onNavigate} />);
    await screen.findByRole('region', { name: 'Interactive market intelligence map' });
    expect(mapOptionsMock.mock.calls[0][0].bounds).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Bio Methanol' }));
    fireEvent.click(screen.getByRole('button', { name: 'All ports' }));
    expect(fitBoundsMock).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ retainPadding: false }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Go to port' }));
    fireEvent.click(screen.getByRole('option', { name: 'Singapore' }));
    expect(flyToMock).toHaveBeenCalledWith(expect.objectContaining({
      center: expect.any(Array), padding: expect.objectContaining({ right: 344 }), retainPadding: false,
    }));
    expect(flyToMock.mock.calls[0][0].essential).not.toBe(true);
    await act(async () => { await i18n.changeLanguage('zh'); });
    expect(setLanguageMock).toHaveBeenLastCalledWith('zh-Hans');

    themeMock.theme = 'dark';
    view.rerender(<BuyerMap active onPortSelect={onPortSelect} onNavigate={onNavigate} />);
    expect(setStyleMock).toHaveBeenLastCalledWith('mapbox://styles/mapbox/dark-v11');
    view.rerender(<BuyerMap active={false} onPortSelect={onPortSelect} onNavigate={onNavigate} />);
    expect(stopMock).toHaveBeenCalledOnce();
    view.rerender(<BuyerMap active onPortSelect={onPortSelect} onNavigate={onNavigate} />);
    await waitFor(() => expect(resizeMock.mock.calls.length).toBeGreaterThan(1));
    expect(compactMapSummaryMock).toHaveBeenNthCalledWith(1, { force: false });
    expect(compactMapSummaryMock).toHaveBeenLastCalledWith({ force: true });
    expect(screen.getByRole('button', { name: 'Bio Methanol' }).getAttribute('aria-pressed')).toBe('true');
    expect(mapOptionsMock).toHaveBeenCalledOnce();
  });


  it('refreshes after a hidden committed signal and ignores the stale pre-resume failure', async () => {
    await i18n.changeLanguage('en');
    portsListMock.mockResolvedValue([]);
    let rejectStaleRequest!: (reason?: unknown) => void;
    const staleRequest = new Promise<never>((_resolve, reject) => {
      rejectStaleRequest = reject;
    });
    compactMapSummaryMock
      .mockImplementationOnce(() => staleRequest)
      .mockResolvedValueOnce({ markets: [], demo_groups: [], recent_asks: [] });
    let hidden = true;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    renderWithProviders(<BuyerMap active onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    try {
      await act(async () => {
        queuePublicMarketRefresh();
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(compactMapSummaryMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenCalledTimes(2));
    expect(compactMapSummaryMock).toHaveBeenLastCalledWith({ force: true });

    await act(async () => {
      rejectStaleRequest(new Error('stale request failed'));
      await Promise.resolve();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('applies an older valid summary after a newer forced refresh fails', async () => {
    await i18n.changeLanguage('en');
    portsListMock.mockResolvedValue([]);
    const olderSummary = {
      markets: [],
      demo_groups: [{
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        min_price: 650,
      }],
      recent_asks: [],
    };
    let resolveOlderRequest!: (summary: typeof olderSummary) => void;
    const olderRequest = new Promise<typeof olderSummary>((resolve) => {
      resolveOlderRequest = resolve;
    });
    compactMapSummaryMock
      .mockImplementationOnce(() => olderRequest)
      .mockRejectedValueOnce(new Error('forced refresh failed'));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    renderWithProviders(<BuyerMap active onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect((await screen.findByRole('alert')).textContent).toContain('Market prices did not load.');
    // It shares the toolbar's flow, so the price bar and the fuel buttons cannot cover it.
    const toolbar = screen.getByRole('button', { name: /Layers/ }).parentElement!.parentElement!;
    expect(toolbar.contains(screen.getByRole('alert'))).toBe(true);

    await act(async () => {
      resolveOlderRequest(olderSummary);
      await olderRequest;
    });

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
      expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([
        expect.objectContaining({ market_product: 'BIO_METHANOL', min_price: 650 }),
      ]);
    });
    expect(compactMapSummaryMock).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer successful summary when an older valid request finishes later', async () => {
    await i18n.changeLanguage('en');
    portsListMock.mockResolvedValue([]);
    const olderSummary = {
      markets: [],
      demo_groups: [{
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        min_price: 650,
      }],
      recent_asks: [],
    };
    const newerSummary = {
      markets: [],
      demo_groups: [{
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        min_price: 900,
      }],
      recent_asks: [],
    };
    let resolveOlderRequest!: (summary: typeof olderSummary) => void;
    const olderRequest = new Promise<typeof olderSummary>((resolve) => {
      resolveOlderRequest = resolve;
    });
    compactMapSummaryMock
      .mockImplementationOnce(() => olderRequest)
      .mockResolvedValueOnce(newerSummary);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);

    renderWithProviders(<BuyerMap active onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([
        expect.objectContaining({ market_product: 'BIO_METHANOL', min_price: 900 }),
      ]);
    });

    await act(async () => {
      resolveOlderRequest(olderSummary);
      await olderRequest;
    });

    expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([
      expect.objectContaining({ market_product: 'BIO_METHANOL', min_price: 900 }),
    ]);
    expect(compactMapSummaryMock).toHaveBeenCalledTimes(2);
  });

  it('ignores a pending summary after the map becomes inactive', async () => {
    await i18n.changeLanguage('en');
    portsListMock.mockResolvedValue([]);
    const inactiveSummary = {
      markets: [],
      demo_groups: [{
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'sg-sin',
        delivery_point_name: 'Singapore',
        min_price: 650,
      }],
      recent_asks: [],
    };
    let resolveInactiveRequest!: (summary: typeof inactiveSummary) => void;
    const inactiveRequest = new Promise<typeof inactiveSummary>((resolve) => {
      resolveInactiveRequest = resolve;
    });
    compactMapSummaryMock.mockImplementationOnce(() => inactiveRequest);

    const view = renderWithProviders(
      <BuyerMap active onPortSelect={vi.fn()} onNavigate={vi.fn()} />,
    );
    await waitFor(() => expect(compactMapSummaryMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      view.rerender(<BuyerMap active={false} onPortSelect={vi.fn()} onNavigate={vi.fn()} />);
    });
    await act(async () => {
      resolveInactiveRequest(inactiveSummary);
      await inactiveRequest;
    });

    expect(tickerPropsMock.mock.calls.at(-1)?.[0].aggregatedData).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(compactMapSummaryMock).toHaveBeenCalledTimes(1);
  });

});
