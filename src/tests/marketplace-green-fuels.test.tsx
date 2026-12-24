import React from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderWithProviders } from './test-utils';
import { Marketplace } from '../components/Marketplace';
import i18n, { loadNamespace } from '../i18n';
import { clearMarketSupportContextId, setMarketSupportContextId } from '../services/marketSupportContextStore';
import { OWN_ORDERS_REFRESH_DEBOUNCE_MS, announceOwnOrdersChanged } from '../services/orderStreamEvents';
import { AbilitiesProvider } from '../context/AbilitiesContext';
import { abilitiesPayload } from './abilities-fixtures';

const { abilitiesMine, userRole, marketSupportActive, orderPlaceModalSpy, listAsksPaged, listBidsPaged, snapshot, productCounts, myOrders, cancelOrder, deliveryPoints, toggleSlice, togglePin, tradeTapeList, tradesInitiate, pricingOverlay, products, TestApiError, TestApiOutcomeUnknownError } = vi.hoisted(() => ({
  abilitiesMine: vi.fn(),
  userRole: { current: 'BUYER' as 'BUYER' | 'SUPPLIER' | 'ADMIN' },
  marketSupportActive: { current: false },
  pricingOverlay: vi.fn(),
  products: vi.fn(),
  orderPlaceModalSpy: vi.fn(),
  listAsksPaged: vi.fn(),
  listBidsPaged: vi.fn(),
  snapshot: vi.fn(),
  productCounts: vi.fn(),
  myOrders: vi.fn(),
  cancelOrder: vi.fn(),
  deliveryPoints: vi.fn(),
  toggleSlice: vi.fn(),
  togglePin: vi.fn(),
  tradeTapeList: vi.fn(),
  tradesInitiate: vi.fn(),
  TestApiError: class extends Error {
    constructor(public status: number, public code: string | null = null) { super('API error'); }
  },
  TestApiOutcomeUnknownError: class extends Error {},
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { role: userRole.current },
  }),
}));

vi.mock('../context/MarketSupportContext', () => ({
  useMarketSupport: () => ({ isActive: marketSupportActive.current }),
}));

vi.mock('../hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    radar: {
      id: 'radar-1',
      name: 'Watchlist',
      kind: 'RADAR_DEFAULT',
      unread_event_count: 0,
      slices: [],
      created_at: new Date().toISOString(),
    },
    events: [],
    loading: false,
    error: null,
    trackedSliceKeys: new Set(['BIO_METHANOL::dp-1::SPOT']),
    pinnedOrderIds: new Set(['ask-1']),
    nextCursor: null,
    refresh: vi.fn(),
    loadMoreEvents: vi.fn(),
    toggleSlice,
    togglePin,
    removeTarget: vi.fn(),
    markEventRead: vi.fn(),
  }),
}));

vi.mock('../components/OrderPlaceModal', () => ({
  OrderPlaceModal: (props: unknown) => {
    orderPlaceModalSpy(props);
    return null;
  },
}));

vi.mock('../components/ui/Pagination', () => ({
  Pagination: () => null,
}));

vi.mock('../services/api', () => ({
  ApiError: TestApiError,
  ApiOutcomeUnknownError: TestApiOutcomeUnknownError,
  isKycRequiredError: (error: unknown) => error instanceof TestApiError && error.code === 'KYC_REQUIRED',
  api: {
    abilities: { mine: abilitiesMine },
    catalog: {
      products,
      deliveryPoints,
    },
    orderbook: {
      listAsksPaged,
      listBidsPaged,
      snapshot,
      productCounts,
      myOrders,
      cancel: cancelOrder,
    },
    trades: {
      initiate: tradesInitiate,
    },
    tradeTape: {
      list: tradeTapeList,
    },
    compliance: {
      pricingOverlay,
    },
  },
}));

const overlayAssumptionsFixture = {
  eur_usd_rate: '1.08',
  vlsfo_baseline_gco2_mj: '91.16',
  ghgie_actual_gco2_mj: '91.16',
  fleet_intensity_basis: 'DEFAULT_VLSFO' as const,
  fleet_vessel_count: 0,
  penalty_eur_per_tonne: '2400',
  year: 2026,
  year_target: '89.34',
  excluded_factors: ['RFNBO_MULTIPLIER', 'DEFICIT_ESCALATION', 'EXTRA_EU_VOYAGE_SCOPE'],
};

const listingsResponse = {
  items: [
    {
      id: 'ask-1',
      terms_digest: 'terms-digest-1',
      side: 'ASK',
      product_id: 'product-1',
      product_name: 'Bio Methanol',
      market_product: 'BIO_METHANOL',
      fuel_type: 'Methanol',
      fuel_grade: 'Bio',
      delivery_point_id: 'dp-1',
      delivery_point_name: 'Singapore',
      region: 'Asia',
      quantity_mt: 1000,
      remaining_quantity_mt: 1000,
      price_per_mt_usd: 1080,
      availability_window: 'SPOT',
      certifications: ['ISCC'],
      certification_declared: true,
      is_verdaxis_verified: true,
      off_spec: false,
      status: 'OPEN',
      benchmark_price_per_mt_usd: 1092,
      premium_discount_per_mt_usd: -12,
      created_at: new Date().toISOString(),
    },
  ],
  total: 1,
  skip: 0,
  limit: 20,
};

function setMarketplaceSlice({
  port = 'Singapore',
  product = 'BIO_METHANOL',
  window = 'SPOT',
}: {
  port?: string | null;
  product?: string | null;
  window?: string | null;
} = {}) {
  if (port == null) {
    localStorage.removeItem('verdaxis_marketplace_port');
  } else {
    localStorage.setItem('verdaxis_marketplace_port', port);
  }

  if (product == null) {
    localStorage.removeItem('verdaxis_marketplace_product');
  } else {
    localStorage.setItem('verdaxis_marketplace_product', product);
  }

  if (window == null) {
    localStorage.removeItem('verdaxis_marketplace_window');
  } else {
    localStorage.setItem('verdaxis_marketplace_window', window);
  }
}

describe('Marketplace green fuels surface', () => {
  beforeEach(async () => {
    await loadNamespace('trading');
    await loadNamespace('rfq');
    await i18n.changeLanguage('en');
    vi.clearAllMocks();
    userRole.current = 'BUYER';
    marketSupportActive.current = false;
    clearMarketSupportContextId();
    localStorage.clear();
    listAsksPaged.mockImplementation(async (params?: { market_product?: string }) => {
      if (!params?.market_product || params.market_product === 'BIO_METHANOL') {
        return listingsResponse;
      }
      return { items: [], total: 0, skip: 0, limit: 20 };
    });
    listBidsPaged.mockImplementation(async (params?: { market_product?: string }) => {
      if (!params?.market_product || params.market_product === 'BIO_METHANOL') {
        return {
          ...listingsResponse,
          items: listingsResponse.items.map((item) => ({ ...item, side: 'BID' })),
        };
      }
      return { items: [], total: 0, skip: 0, limit: 20 };
    });
    snapshot.mockImplementation(async (params: { market_product: string; delivery_point_id: string; availability_window: string }) => ({
      ...params,
      generated_at: new Date().toISOString(),
      source_kind: 'LIVE_ORDER',
      scope: 'DELIVERY_POINT',
      demo_status: 'REAL_ONLY',
      bids: [],
      asks: listingsResponse.items.map((item) => ({ ...item, market_product: params.market_product })),
    }));
    productCounts.mockResolvedValue({
      counts: {
        BIO_METHANOL: 1,
        E_METHANOL: 0,
        BIO_ETHANOL: 0,
        SYNTHETIC_ETHANOL: 0,
      },
      total: 1,
    });
    myOrders.mockResolvedValue([]);
    cancelOrder.mockResolvedValue(undefined);
    products.mockResolvedValue([{ id: 'ucome-product', market_product: 'UCOME_B100', execution_mode: 'ORDERBOOK', is_active: true, available_delivery_point_ids: ['dp-1'] }]);
    deliveryPoints.mockResolvedValue([
      { id: 'dp-1', name: 'Singapore', region: 'Asia', is_active: true },
      { id: 'dp-2', name: 'Rotterdam', region: 'Europe', is_active: true },
      { id: 'dp-3', name: 'Santos', region: 'South America', is_active: true },
    ]);
    toggleSlice.mockResolvedValue(true);
    togglePin.mockResolvedValue(true);
    tradeTapeList.mockResolvedValue({ items: [], total: 0, market_hours: true });
    tradesInitiate.mockResolvedValue({
      id: 'trade-1', status: 'PENDING_CONFIRMATION', quantity_mt: 1000, price_per_mt_usd: 1080,
      product_name: 'Bio Methanol', delivery_point_name: 'Singapore', fuel_type: 'Methanol', region: 'Asia',
    });
    pricingOverlay.mockResolvedValue({ overlays: {}, assumptions: overlayAssumptionsFixture });
  });

  it('collects and reviews buyer fuel terms before taking a B100 ask through the standard trade API', async () => {
    const b100 = { ...listingsResponse.items[0], id: 'b100-ask', version: 3, market_product: 'UCOME_B100', product_name: 'UCOME B100', fuel_type: 'FAME',
      fame_terms: { side: 'ASK', schema_version: 1, neat_fame: true, standard: 'EN_14214', standard_edition: '2012+A2:2019', sustainability_scheme: 'ISCC_EU', nomination_status: 'PENDING', uco_mass_pct: 100, evidence_status: 'PENDING', certificate_valid_until: '2027-12-31', evidence_due: 'BEFORE_LOADING', cfpp_c: null, ci_gco2e_mj: null } };
    listAsksPaged.mockResolvedValue({ items: [b100], total: 1, skip: 0, limit: 20 });
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?product=UCOME_B100' });
    fireEvent.click(await screen.findByRole('button', { name: 'Lift Ask' }));
    const edition = await screen.findByRole('textbox', { name: 'Standard edition' });
    expect(edition).toHaveProperty('value', '2012+A2:2019');
    fireEvent.click(screen.getByRole('button', { name: 'Submit Trade' }));
    expect(tradesInitiate).not.toHaveBeenCalled();
    expect(await screen.findByText(/Review both sides/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Trade' }));
    await waitFor(() => expect(tradesInitiate).toHaveBeenCalledWith(expect.objectContaining({
      order_id: 'b100-ask', expected_order_version: 3, fame_terms: expect.objectContaining({ side: 'BID', standard: 'EN_14214', standard_edition: '2012+A2:2019', max_ci_gco2e_mj: null }),
    })));
  });

  it('uses the same executable Listings and My Listings for B100 as other fuels', async () => {
    const b100 = { ...listingsResponse.items[0], id: 'b100-ask', version: 3, market_product: 'UCOME_B100', product_name: 'UCOME B100', fuel_type: 'FAME' };
    listAsksPaged.mockResolvedValue({ items: [b100], total: 1, skip: 0, limit: 20 });
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?product=UCOME_B100' });
    expect(await screen.findByRole('button', { name: 'Lift Ask' })).toBeTruthy();
    expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    expect(screen.getByRole('button', { name: 'Orderbook' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'UCOME B100 RFQ' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'My Listings' }));
    await waitFor(() => expect(myOrders).toHaveBeenCalled());
  });

  it('recovers B100 execution capability on Refresh after a catalog load failure', async () => {
    const b100 = { ...listingsResponse.items[0], market_product: 'UCOME_B100', product_name: 'UCOME B100', fuel_type: 'FAME' };
    listAsksPaged.mockResolvedValue({ ...listingsResponse, items: [b100] });
    products.mockRejectedValueOnce(new Error('Temporary catalog failure'));
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?product=UCOME_B100' });
    expect(await screen.findByText('Could not check trading availability. Select Refresh to try again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lift Ask' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('button', { name: 'Lift Ask' })).toBeTruthy();
    expect(products).toHaveBeenLastCalledWith(expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });

  it('includes B100 in All products and restores a stored B100 selection', async () => {
    localStorage.setItem('verdaxis_marketplace_product', 'UCOME_B100');
    const b100 = { ...listingsResponse.items[0], id: 'ucome-order', product_name: 'UCOME B100', market_product: 'UCOME_B100', fuel_type: 'FAME' };
    listAsksPaged.mockResolvedValue({ ...listingsResponse, items: [b100], total: 1 });
    renderWithProviders(<Marketplace />);
    expect(await screen.findByRole('button', { name: 'Lift Ask' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'UCOME B100' }).getAttribute('aria-pressed')).toBe('true');
    expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    fireEvent.click(screen.getByRole('button', { name: 'All products' }));
    await waitFor(() => expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({ market_product: undefined }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
    await waitFor(() => expect(document.querySelector('[data-order-id="ucome-order"]')).toBeTruthy());
    expect(tradesInitiate).not.toHaveBeenCalled();
  });

  it('uses the exact slice product when a conflicting product query is present', async () => {
    const CurrentLocation = () => {
      const location = useLocation();
      return <output data-testid="conflicting-url">{location.pathname}{location.search}</output>;
    };
    renderWithProviders(<><CurrentLocation /><Marketplace initialSlice={{ product: 'BIO_METHANOL', port: 'Singapore', window: '2028-Q1' }} /></>,
      { route: '/app/m/bio-methanol/singapore/2028-q1?product=UCOME_B100&view=orderbook' });
    await waitFor(() => expect(screen.getByTestId('conflicting-url').textContent).toBe('/app/m/bio-methanol/singapore/2028-q1?view=orderbook'));
    expect(listAsksPaged.mock.calls.every(([params]) => params.market_product === 'BIO_METHANOL')).toBe(true);
    expect(screen.getByRole('button', { name: /Bio Methanol/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Orderbook' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps B100 slice URLs and their delivery window on the standard market', async () => {
    const CurrentLocation = () => {
      const location = useLocation();
      return <output data-testid="current-url">{location.pathname}{location.search}</output>;
    };
    renderWithProviders(<><CurrentLocation /><Marketplace initialSlice={{ product: 'UCOME_B100', port: 'Singapore', window: '2026-Q4' }} /></>,
      { route: '/app/m/UCOME_B100/Singapore/2026-Q4' });
    await waitFor(() => expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({ market_product: 'UCOME_B100', delivery_point_id: 'dp-1', availability: '2026-Q4' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
    expect(screen.getByTestId('current-url').textContent).toBe('/app/m/ucome-b100/singapore/2026-q4');
    expect(screen.getByRole('button', { name: 'Orderbook' })).toBeTruthy();
  });

  it('opens standard Listings from the B100 chip and follows browser history', async () => {
    function HistoryControls() {
      const navigate = useNavigate();
      const location = useLocation();
      return <><button onClick={() => navigate(-1)}>Go back</button><button onClick={() => navigate(1)}>Go forward</button><output data-testid="current-url">{location.pathname}{location.search}</output></>;
    }
    renderWithProviders(<><HistoryControls /><Marketplace /></>, { route: '/app/marketplace' });
    await screen.findByRole('button', { name: 'Lift Ask' });
    fireEvent.click(screen.getByRole('button', { name: 'UCOME B100' }));
    await waitFor(() => expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
    expect(screen.getByTestId('current-url').textContent).toBe('/app/marketplace?product=UCOME_B100');
    expect(screen.getByRole('button', { name: 'UCOME B100' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Orderbook' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More Filters' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(await screen.findByRole('button', { name: 'Lift Ask' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go forward' }));
    await waitFor(() => expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
  });

  it('uses the same delivery filters and Orderbook view for B100', async () => {
    setMarketplaceSlice({ product: 'BIO_ETHANOL', port: 'Singapore', window: 'Q4 2026' });
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?product=UCOME_B100&view=orderbook' });
    await waitFor(() => expect(snapshot).toHaveBeenCalledWith({ market_product: 'UCOME_B100', delivery_point_id: 'dp-1', availability_window: '2026-Q4' }, { cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    expect(screen.getByRole('button', { name: 'Orderbook' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Bio Methanol/ }));
    await waitFor(() => expect(snapshot).toHaveBeenLastCalledWith({ market_product: 'BIO_METHANOL', delivery_point_id: 'dp-1', availability_window: '2026-Q4' }, { cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });

  it('offers no separate history of earlier offers or requests for quotes', async () => {
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?product=UCOME_B100' });
    expect(await screen.findByRole('button', { name: 'Orderbook' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'History' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post Supply' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create request' })).toBeNull();
  });

  it('opens the shared ASK modal for B100 and uses standard supplier My Listings', async () => {
    userRole.current = 'SUPPLIER';
    renderWithProviders(<Marketplace viewMode="SUPPLIER" />, { route: '/app/marketplace?product=UCOME_B100' });
    fireEvent.click(await screen.findByRole('button', { name: 'Place Ask' }));
    await waitFor(() => expect(orderPlaceModalSpy).toHaveBeenLastCalledWith(expect.objectContaining({ isOpen: true, side: 'ASK', prefillMarketProduct: 'UCOME_B100' })));
    fireEvent.click(screen.getByRole('button', { name: 'My Listings' }));
    await waitFor(() => expect(myOrders).toHaveBeenCalled());
    expect(listBidsPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });


  it('clears a canonical B100 query when clearing all market filters', async () => {
    myOrders.mockResolvedValue(listingsResponse.items);
    function CurrentUrl() {
      const location = useLocation();
      return <output data-testid="clear-filters-url">{location.pathname}{location.search}</output>;
    }
    renderWithProviders(<><Marketplace /><CurrentUrl /></>, { route: '/app/marketplace?product=UCOME_B100&view=my_orders' });
    fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      expect(screen.getByTestId('clear-filters-url').textContent).toBe('/app/marketplace?view=my_orders');
      expect(screen.getByRole('button', { name: 'All products' }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(myOrders).toHaveBeenCalled();
    expect(listAsksPaged).not.toHaveBeenCalled();
  });

  it('shows canonical market product chips instead of generic fuel families', async () => {
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByText('Marketplace')).toBeTruthy();
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Bio Methanol \(1\)/i })).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /e-Methanol/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Bio Ethanol/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /e-Ethanol/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Methanol( \(|$)/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Ethanol$/i })).toBeNull();
    expect(productCounts).toHaveBeenCalledTimes(1);
    expect(productCounts).toHaveBeenCalledWith({
      side: 'ASK',
      region: undefined,
      delivery_point_id: undefined,
      availability_window: undefined,
      include_off_spec: false,
    }, expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });

  it('waits for the port catalog and avoids paged listings on a direct orderbook route', async () => {
    let resolveDeliveryPoints!: (points: Array<{ id: string; name: string; region: string; is_active: boolean }>) => void;
    deliveryPoints.mockReturnValue(new Promise(resolve => { resolveDeliveryPoints = resolve; }));
    setMarketplaceSlice();

    renderWithProviders(<Marketplace />, { route: '/app/marketplace?view=orderbook' });

    await waitFor(() => expect(deliveryPoints).toHaveBeenCalledTimes(1), { timeout: 15_000 });
    expect(listAsksPaged).not.toHaveBeenCalled();
    expect(productCounts).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();

    await act(async () => {
      resolveDeliveryPoints([{ id: 'dp-1', name: 'Singapore', region: 'Asia', is_active: true }]);
    });

    await waitFor(() => {
      expect(productCounts).toHaveBeenCalledWith(expect.objectContaining({
        region: undefined,
        delivery_point_id: 'dp-1',
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
      expect(snapshot).toHaveBeenCalledWith(expect.objectContaining({
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'dp-1',
      }), { cacheOwner: 'query', signal: expect.any(AbortSignal) });
      expect(tradeTapeList).toHaveBeenCalledWith(expect.objectContaining({
        region: undefined,
        delivery_point_id: 'dp-1',
      }));
    }, { timeout: 15_000 });
    expect(listAsksPaged).not.toHaveBeenCalled();
  }, 45_000);

  it('clears counts when a new market scope count request fails', async () => {
    productCounts
      .mockResolvedValueOnce({
        counts: { BIO_METHANOL: 1, E_METHANOL: 0, BIO_ETHANOL: 0, SYNTHETIC_ETHANOL: 0 },
        total: 1,
      })
      .mockRejectedValueOnce(new Error('Counts unavailable'));

    renderWithProviders(<Marketplace />);
    expect(await screen.findByRole('button', { name: /Bio Methanol \(1\)/i }, { timeout: 15_000 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Port' }));
    fireEvent.click(await screen.findByRole('option', { name: /Rotterdam/i }, { timeout: 15_000 }));

    await waitFor(() => {
      expect(productCounts).toHaveBeenLastCalledWith(expect.objectContaining({
        region: undefined,
        delivery_point_id: 'dp-2',
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    }, { timeout: 15_000 });
    expect(screen.queryByRole('button', { name: /Bio Methanol \(1\)/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^Bio Methanol$/i })).toBeTruthy();
  }, 45_000);

  it('keeps window, expiry and qualification accessible in the compact product cell', async () => {
    renderWithProviders(<Marketplace />);
    const action = await screen.findByRole('button', { name: 'Lift Ask' });
    const row = action.closest('tr')!;
    const productCell = row.querySelector('td')!;
    expect(within(productCell).getByText('Spot')).toBeTruthy();
    expect(productCell.textContent).toContain('Expiry');
    const disclosure = productCell.querySelector('details')!;
    expect(disclosure).toBeTruthy();
    expect(disclosure.textContent).toContain('ISCC');
    expect(disclosure.querySelector('summary')?.textContent).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Listings' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'My Listings' }));
    });
    expect(screen.getByRole('button', { name: 'My Listings' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Listings' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('forces fresh listings and grouped counts when the user refreshes', async () => {
    productCounts
      .mockResolvedValueOnce({
        counts: { BIO_METHANOL: 1, E_METHANOL: 0, BIO_ETHANOL: 0, SYNTHETIC_ETHANOL: 0 },
        total: 1,
      })
      .mockResolvedValueOnce({
        counts: { BIO_METHANOL: 2, E_METHANOL: 0, BIO_ETHANOL: 0, SYNTHETIC_ETHANOL: 0 },
        total: 2,
      });

    renderWithProviders(<Marketplace />);
    await screen.findByRole('button', { name: /Bio Methanol \(1\)/i });

    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));

    await screen.findByRole('button', { name: /Bio Methanol \(2\)/i });
    expect(listAsksPaged).toHaveBeenLastCalledWith(expect.any(Object), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    expect(productCounts).toHaveBeenLastCalledWith(expect.any(Object), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });

  it('keeps valid listings visible after a refresh error and resets them for a new filter', async () => {
    renderWithProviders(<Marketplace />);
    expect(await screen.findByRole('button', { name: /lift ask/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));
    expect(screen.getByText('Current slice').parentElement?.textContent).toContain('1 matching order');

    listAsksPaged.mockRejectedValueOnce(new Error('Refresh unavailable'));
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Listings could not be loaded.');
    expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
    expect(screen.getByText('Current slice').parentElement?.textContent).toContain('1 matching order');

    listAsksPaged.mockRejectedValueOnce(new Error('Changed filter unavailable'));
    fireEvent.click(screen.getByRole('button', { name: /^e-Methanol/i }));

    expect((await screen.findByRole('alert')).textContent).toContain('Listings could not be loaded.');
    expect(screen.queryByRole('button', { name: /lift ask/i })).toBeNull();
    expect(screen.getByText('Current slice').parentElement?.textContent).toContain('0 matching orders');
  });

  describe('pre-Query route re-entry at +5 seconds', () => {
    afterEach(() => vi.useRealTimers());

    function Workspace({ product }: { product?: string }) {
      const navigate = useNavigate();
      return <><button onClick={() => navigate('/away')}>leave workspace</button>
        <button onClick={() => navigate(`/market${product ? `?product=${product}` : ''}`)}>return workspace</button>
        <Routes><Route path="/market" element={<Marketplace />} />
          <Route path="/away" element={<div>another workspace</div>} /></Routes></>;
    }

    it.each(['success', 'initial failure', 'failed refresh'] as const)(
      'resets local listings and warning after %s without replacing the application client', async scenario => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        if (scenario === 'initial failure') listAsksPaged.mockRejectedValueOnce(new Error('Initial unavailable'));
        const view = renderWithProviders(<Workspace />, { route: '/market' });
        const client = view.queryClient;
        if (scenario === 'initial failure') await screen.findByRole('alert');
        else {
          await screen.findByRole('button', { name: /lift ask/i });
          if (scenario === 'failed refresh') {
            listAsksPaged.mockRejectedValueOnce(new Error('Refresh unavailable'));
            fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
            await screen.findByRole('alert');
            expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
          }
        }
        const before = listAsksPaged.mock.calls.length;
        fireEvent.click(screen.getByText('leave workspace'));
        act(() => vi.advanceTimersByTime(5000));
        expect(listAsksPaged).toHaveBeenCalledTimes(before);
        let finish!: (value: typeof listingsResponse) => void;
        listAsksPaged.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        fireEvent.click(screen.getByText('return workspace'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: /lift ask/i })).toBeNull();
        await waitFor(() => expect(finish).toBeDefined());
        expect(document.querySelectorAll('[data-tour="marketplace-listings-table"] .animate-pulse').length).toBeGreaterThan(0);
        await act(async () => { finish(listingsResponse); });
        expect(await screen.findByRole('button', { name: /lift ask/i })).toBeTruthy();
        expect(view.queryClient).toBe(client);
        expect(screen.queryByRole('alert')).toBeNull();
        view.unmount();
      });

    it.each(['UCOME_B100', 'BIO_LNG'] as const)('rechecks %s catalog across all +5-second re-entry outcomes', async product => {
      for (const scenario of ['success', 'initial failure', 'failure after success'] as const) {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        const b100 = { ...listingsResponse.items[0], market_product: product,
          product_name: product === 'UCOME_B100' ? 'UCOME B100' : 'Bio LNG', fuel_type: product === 'UCOME_B100' ? 'FAME' : 'LNG' };
        listAsksPaged.mockResolvedValue({ ...listingsResponse, items: [b100] });
        const catalog = [{ id: 'typed-product', market_product: product, execution_mode: 'ORDERBOOK',
          is_active: true, available_delivery_point_ids: ['dp-1'] }];
        products.mockResolvedValue(catalog);
        if (scenario === 'initial failure') products.mockRejectedValueOnce(new Error('Catalog unavailable'));
        const view = renderWithProviders(<Workspace product={product} />, { route: `/market?product=${product}` });
        const client = view.queryClient;
        const unavailable = 'Could not check trading availability. Select Refresh to try again.';
        if (scenario === 'initial failure') {
          await screen.findByText(unavailable);
          expect(screen.queryByRole('button', { name: 'Lift Ask' })).toBeNull();
        } else {
          await screen.findByRole('button', { name: 'Lift Ask' });
          if (scenario === 'failure after success') {
            products.mockRejectedValueOnce(new Error('Catalog refresh unavailable'));
            fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
            await screen.findByText(unavailable);
            expect(screen.queryByRole('button', { name: 'Lift Ask' })).toBeNull();
          }
        }
        const before = products.mock.calls.length;
        fireEvent.click(screen.getByText('leave workspace'));
        act(() => vi.advanceTimersByTime(5000));
        expect(products).toHaveBeenCalledTimes(before);
        let finishCatalog!: (value: typeof catalog) => void;
        products.mockImplementationOnce(() => new Promise(resolve => { finishCatalog = resolve; }));
        fireEvent.click(screen.getByText('return workspace'));
        await waitFor(() => expect(finishCatalog).toBeDefined());
        expect(screen.queryByRole('button', { name: 'Lift Ask' })).toBeNull();
        expect(screen.queryByText(unavailable)).toBeNull();
        await act(async () => { finishCatalog(catalog); });
        expect(await screen.findByRole('button', { name: 'Lift Ask' })).toBeTruthy();
        expect(products).toHaveBeenCalledTimes(before + 1);
        expect(view.queryClient).toBe(client);
        view.unmount();
        localStorage.clear();
      }
    });
  });

  it('suppresses unknown backend English behind the Chinese listings fallback', async () => {
    await i18n.changeLanguage('zh');
    const backendError = new Error('Sensitive backend diagnostic in English');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listAsksPaged.mockRejectedValue(backendError);

    try {
      renderWithProviders(<Marketplace />);

      expect(await screen.findByText('挂牌加载失败。请检查网络连接，然后点击“重试”。')).toBeTruthy();
      expect(screen.queryByText(backendError.message)).toBeNull();
      expect(screen.getByRole('alert').textContent).not.toContain(backendError.message);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('shows the benchmark price next to the row delta in listings', async () => {
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByText('Marketplace')).toBeTruthy();
    });

    await waitFor(() => {
      expect(screen.getByText(/Benchmark ref \$1,092.00/i)).toBeTruthy();
    });
    expect(screen.getByTitle(/resting quote reference \$1,092.00\/MT · open-order quote reference, not confirmed-trade VWAP · source: source unavailable · reference time unavailable/i)).toBeTruthy();
    expect(screen.getByText(/-\$12.00/i)).toBeTruthy();
  });

  it('saves the exact listing when the row watchlist button is pressed', async () => {
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /pinned/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /pinned/i }));

    await waitFor(() => {
      expect(togglePin).toHaveBeenCalledWith('ask-1');
    });
    expect(toggleSlice).not.toHaveBeenCalled();
  });

  it('lets the user save the current filtered slice from the filter bar', async () => {
    localStorage.setItem('verdaxis_marketplace_port', 'Singapore');
    localStorage.setItem('verdaxis_marketplace_product', 'BIO_METHANOL');
    localStorage.setItem('verdaxis_marketplace_window', 'SPOT');

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /watching market/i })).toBeTruthy();
    });

    await waitFor(() => {
      expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({
        region: undefined,
        delivery_point_id: 'dp-1',
        market_product: 'BIO_METHANOL',
        availability: 'SPOT',
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });

    fireEvent.click(screen.getByRole('button', { name: /watching market/i }));

    await waitFor(() => {
      expect(toggleSlice).toHaveBeenCalledWith({
        marketProductCode: 'BIO_METHANOL',
        deliveryPointId: 'dp-1',
        availabilityWindowCode: 'SPOT',
      });
    });
  });


  it('uses the same slice filters when switching from listings to orderbook', async () => {
    localStorage.setItem('verdaxis_marketplace_port', 'Singapore');
    localStorage.setItem('verdaxis_marketplace_product', 'BIO_METHANOL');
    localStorage.setItem('verdaxis_marketplace_window', 'SPOT');

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^listings$/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /^orderbook$/i }));

    await waitFor(() => {
      expect(snapshot).toHaveBeenCalledWith({
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'dp-1',
        availability_window: 'SPOT',
      }, { cacheOwner: 'query', signal: expect.any(AbortSignal) });
      expect(tradeTapeList).toHaveBeenCalledWith({
        fuel_type: undefined,
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'dp-1',
        region: undefined,
        availability_window: 'SPOT',
        limit: 20,
      });
    });

    expect(screen.getByText(/one exact product, port, and availability window/i)).toBeTruthy();
    expect(screen.getByText(/delivery-point trade tape history/i)).toBeTruthy();
    expect(await screen.findByText('Trade Tape')).toBeTruthy();
  });

  it('keeps orderbook inspection available while assisted trade execution stays blocked', async () => {
    marketSupportActive.current = true;
    setMarketplaceSlice();

    renderWithProviders(<Marketplace />);

    fireEvent.click(await screen.findByRole('button', { name: /^orderbook$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /open ask .* in listings/i }));

    await waitFor(() => {
      expect(document.querySelector('[data-order-id="ask-1"]')?.className).toContain('ring-2');
    });
    expect(screen.queryByRole('button', { name: /lift ask/i })).toBeNull();
  });

  it('does not combine a region-wide book when the named port cannot be resolved', async () => {
    setMarketplaceSlice();
    deliveryPoints.mockResolvedValue([
      { id: 'dp-2', name: 'Rotterdam', region: 'Europe', is_active: true },
    ]);
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?view=orderbook' });
    expect(await screen.findByText(/select a fuel, port, and window to show orderbook/i)).toBeTruthy();
    expect(tradeTapeList).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('does not expose supplied offers or Gasoil through the withdrawn preview URL', async () => {
    setMarketplaceSlice();
    renderWithProviders(<Marketplace />, { route: '/app/marketplace?view=orderbook&preview=supply' });
    expect(await screen.findByText('Trade Tape')).toBeTruthy();
    expect(screen.queryByText('Staging supply preview · 5 offers')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview supplied offers' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gasoil' })).toBeNull();
    expect(document.querySelector('[data-preview-offer]')).toBeNull();
    expect(tradesInitiate).not.toHaveBeenCalled();
  });

  it('keeps the orderbook tab in the URL when changing the canonical product', async () => {
    function CurrentUrl() {
      const location = useLocation();
      return <output data-testid="current-url">{location.pathname}{location.search}</output>;
    }
    renderWithProviders(<>
      <Marketplace initialSlice={{ product: 'BIO_METHANOL', port: 'Singapore', window: 'SPOT' }} />
      <CurrentUrl />
    </>, { route: '/app/m/bio-methanol/singapore/spot?view=orderbook' });
    fireEvent.click(await screen.findByRole('button', { name: /^e-Methanol/ }));
    await waitFor(() => expect(screen.getByTestId('current-url').textContent)
      .toBe('/app/m/e-methanol/singapore/spot?view=orderbook'));
    expect(screen.getByRole('button', { name: 'Orderbook' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(snapshot).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'E_METHANOL' }), { cacheOwner: 'query', signal: expect.any(AbortSignal) }));
  });

  it.each([
    {
      name: 'missing fuel',
      slice: { port: 'Singapore', product: null, window: 'SPOT' },
      labels: ['All products', 'Singapore', 'Spot'],
      states: [/fuel: missing/i, /port: selected/i, /window: selected/i],
    },
    {
      name: 'missing window',
      slice: { port: 'Singapore', product: 'BIO_METHANOL', window: null },
      labels: ['Bio Methanol', 'Singapore', 'Any window'],
      states: [/fuel: selected/i, /port: selected/i, /window: missing/i],
    },
    {
      name: 'missing port',
      slice: { port: null, product: 'BIO_METHANOL', window: 'SPOT' },
      labels: ['Bio Methanol', 'All ports', 'Spot'],
      states: [/fuel: selected/i, /port: missing/i, /window: selected/i],
    },
  ])('does not show orderbook depth for an inexact slice: $name', async ({ slice, labels, states }) => {
    setMarketplaceSlice(slice);
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^orderbook$/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /^orderbook$/i }));

    expect(screen.getByText(/select a fuel, port, and window to show orderbook/i)).toBeTruthy();
    expect(screen.getByText(/choose a specific fuel, port, and availability window above/i)).toBeTruthy();
    const marketScope = screen.getByLabelText(/market scope/i);
    labels.forEach((label) => expect(within(marketScope).getByText(label)).toBeTruthy());
    states.forEach((state) => expect(within(marketScope).getByLabelText(state)).toBeTruthy());
    expect(snapshot).not.toHaveBeenCalled();
  });


  it('collapses advanced filters by default while keeping fuel selection visible', async () => {
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /more filters/i })).toBeTruthy();
    });

    // The fuel-count badge fills in after the async listings fetch resolves.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /bio methanol \(1\)/i })).toBeTruthy();
    });
    expect(screen.queryByRole('combobox', { name: 'Port' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));

    expect(screen.getByRole('combobox', { name: 'Port' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Window' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /hide filters/i })).toBeTruthy();
  });

  it('persists a changed delivery window, restores it after reload, and clears it', async () => {
    const firstView = renderWithProviders(<Marketplace />);

    fireEvent.click(await screen.findByRole('button', { name: /more filters/i }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Window' }));
    fireEvent.click(await screen.findByRole('option', { name: /^Spot$/i }));

    await waitFor(() => {
      expect(localStorage.getItem('verdaxis_marketplace_window')).toBe('SPOT');
      expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({
        availability: 'SPOT',
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });

    firstView.unmount();
    listAsksPaged.mockClear();

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({
        availability: 'SPOT',
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });

    fireEvent.click(screen.getByRole('button', { name: /more filters/i }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Window' }));
    fireEvent.click(await screen.findByRole('option', { name: /^Any window$/i }));

    await waitFor(() => {
      expect(localStorage.getItem('verdaxis_marketplace_window')).toBeNull();
      expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({
        availability: undefined,
      }), expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });
  });

  it('filters My Listings by the active market slice', async () => {
    localStorage.setItem('verdaxis_marketplace_product', 'E_METHANOL');
    myOrders.mockResolvedValue([
      {
        ...listingsResponse.items[0],
        id: 'mine-bio',
        side: 'BID',
        market_product: 'BIO_METHANOL',
        product_name: 'Bio Methanol',
      },
      {
        ...listingsResponse.items[0],
        id: 'mine-e',
        side: 'BID',
        market_product: 'E_METHANOL',
        product_name: 'e-Methanol',
      },
    ]);

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /my listings/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /my listings/i }));

    await waitFor(() => {
      expect(screen.getByText('e-Methanol')).toBeTruthy();
    });

    expect(screen.queryByText('Bio Methanol')).toBeNull();

    const myListingsRefresh = screen.getAllByRole('button', { name: /^refresh$/i }).at(-1);
    expect(myListingsRefresh).toBeTruthy();
    fireEvent.click(myListingsRefresh as HTMLButtonElement);
    await waitFor(() => expect(myOrders).toHaveBeenLastCalledWith(expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
  });

  it('forces My Listings after the order placement modal closes from that tab', async () => {
    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /my listings/i }));
    await waitFor(() => expect(myOrders).toHaveBeenCalled());

    const placeOrder = document.querySelector('[data-tour="marketplace-primary-action"]');
    expect(placeOrder).toBeTruthy();
    fireEvent.click(placeOrder as HTMLButtonElement);
    await waitFor(() => expect(orderPlaceModalSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ isOpen: true, onClose: expect.any(Function) }),
    ));
    const modalProps = orderPlaceModalSpy.mock.calls.at(-1)?.[0] as { onClose: () => void };
    myOrders.mockClear();

    act(() => modalProps.onClose());

    await waitFor(() => expect(myOrders).toHaveBeenCalledWith(expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) })));
  });

  describe('live private order changes', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reloads My Listings in place after an order event, without a loading flash', async () => {
      myOrders.mockResolvedValue([
        { ...listingsResponse.items[0], id: 'mine-1', side: 'BID', price_per_mt_usd: 7771, status: 'OPEN' },
      ]);
      renderWithProviders(<Marketplace />);
      fireEvent.click(await screen.findByRole('button', { name: /my listings/i }));
      expect(await screen.findByText('$7,771.00')).toBeTruthy();
      myOrders.mockClear();
      let finishReload!: (orders: unknown[]) => void;
      myOrders.mockReturnValueOnce(new Promise((resolve) => { finishReload = resolve; }));

      act(() => announceOwnOrdersChanged());
      expect(myOrders).not.toHaveBeenCalled(); // debounced
      await waitFor(() => expect(myOrders).toHaveBeenCalledTimes(1), { timeout: 3000 });

      expect(myOrders).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.any(AbortSignal) }));
      // The old list stays on screen while the new one loads.
      expect(screen.queryByText('Loading your listings...')).toBeNull();
      expect(screen.getByText('$7,771.00')).toBeTruthy();
      await act(async () => {
        finishReload([
          { ...listingsResponse.items[0], id: 'mine-2', side: 'BID', price_per_mt_usd: 8882, status: 'OPEN' },
        ]);
      });
      expect(await screen.findByText('$8,882.00')).toBeTruthy();
      expect(screen.queryByText('$7,771.00')).toBeNull();
    });

    it('keeps the visible list when a background reload fails', async () => {
      myOrders.mockResolvedValue([
        { ...listingsResponse.items[0], id: 'mine-1', side: 'BID', product_name: 'Bio Methanol', status: 'OPEN' },
      ]);
      renderWithProviders(<Marketplace />);
      fireEvent.click(await screen.findByRole('button', { name: /my listings/i }));
      expect(await screen.findByText('Bio Methanol')).toBeTruthy();
      myOrders.mockRejectedValueOnce(new Error('offline'));

      act(() => announceOwnOrdersChanged());

      expect(await screen.findByRole('alert', {}, { timeout: 2000 })).toBeTruthy();
      expect(screen.getByText('Bio Methanol')).toBeTruthy();
    });

    it('does not read My Listings for an order event while another tab of the page is shown', async () => {
      renderWithProviders(<Marketplace />);
      await screen.findByRole('button', { name: /my listings/i });
      await waitFor(() => expect(listAsksPaged).toHaveBeenCalled());
      myOrders.mockClear();
      listAsksPaged.mockClear();
      vi.useFakeTimers();

      act(() => announceOwnOrdersChanged());
      act(() => { vi.advanceTimersByTime(OWN_ORDERS_REFRESH_DEBOUNCE_MS); });

      expect(myOrders).not.toHaveBeenCalled();
      // The public listings follow the public refresh signal, not this private one.
      expect(listAsksPaged).not.toHaveBeenCalled();
    });
  });

  it('shows a filtered empty state in My Listings when account orders exist outside the active slice', async () => {
    localStorage.setItem('verdaxis_marketplace_product', 'E_METHANOL');
    myOrders.mockResolvedValue([
      {
        ...listingsResponse.items[0],
        id: 'mine-bio-only',
        side: 'BID',
        market_product: 'BIO_METHANOL',
        product_name: 'Bio Methanol',
      },
    ]);

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /my listings/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /my listings/i }));

    await waitFor(() => {
      expect(screen.getByText(/no listings match current filters/i)).toBeTruthy();
    });

    expect(screen.getAllByRole('button', { name: 'Clear filters' })).toHaveLength(2);
    expect(screen.queryByText('Bio Methanol')).toBeNull();
  });

  it('hides filled listings from My Listings even if the API returns them', async () => {
    myOrders.mockResolvedValue([
      {
        ...listingsResponse.items[0],
        id: 'open-order',
        side: 'BID',
        product_name: 'Bio Methanol',
        status: 'OPEN',
      },
      {
        ...listingsResponse.items[0],
        id: 'filled-order',
        side: 'BID',
        product_name: 'Filled Bio Methanol',
        status: 'FILLED',
        remaining_quantity_mt: 0,
      },
    ]);

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /my listings/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /my listings/i }));

    await waitFor(() => {
      expect(screen.getByText('Bio Methanol')).toBeTruthy();
    });

    expect(screen.queryByText('Filled Bio Methanol')).toBeNull();
  });

  it('retries cancellation with the frozen reason, ETag, and key', async () => {
    let rejectFirstCancellation!: (reason?: unknown) => void;
    const firstCancellation = new Promise<never>((_resolve, reject) => { rejectFirstCancellation = reject; });
    myOrders.mockResolvedValue([{ ...listingsResponse.items[0], id: 'mine-retry', side: 'BID', etag: '"v7"' }]);
    cancelOrder.mockReturnValueOnce(firstCancellation).mockResolvedValueOnce(undefined);
    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /my listings/i }));
    const row = (await screen.findByText('Bio Methanol')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /cancel/i }));
    const reason = screen.getByRole('textbox', { name: /cancellation reason/i });
    fireEvent.change(reason, { target: { value: '  Stop this listing  ' } });
    fireEvent.click(screen.getByRole('button', { name: /cancel listing/i }));

    await waitFor(() => expect(cancelOrder).toHaveBeenCalledTimes(1));
    expect(cancelOrder.mock.calls[0]).toEqual(['mine-retry', { reason: 'Stop this listing', etag: '"v7"', idempotencyKey: expect.any(String) }]);
    expect(reason).toHaveProperty('disabled', true);

    await act(async () => {
      rejectFirstCancellation(new TestApiOutcomeUnknownError('Outcome unknown'));
    });
    const retry = await screen.findByRole('button', { name: /retry safely with the same request/i });
    expect(reason).toHaveProperty('disabled', true);
    fireEvent.click(retry);

    await waitFor(() => expect(cancelOrder).toHaveBeenCalledTimes(2));
    expect(cancelOrder.mock.calls[1]).toEqual(cancelOrder.mock.calls[0]);
  });

  it('refuses a retained cancellation after the support context changes', async () => {
    marketSupportActive.current = true;
    setMarketSupportContextId('support-context-1');
    myOrders.mockResolvedValue([{ ...listingsResponse.items[0], id: 'mine-assisted', side: 'BID', etag: '"v9"', creation_method: 'MARKET_SUPPORT' }]);
    cancelOrder.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown'));
    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /my listings/i }));
    const row = (await screen.findByText('Bio Methanol')).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: /cancel/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel listing/i }));
    const retry = await screen.findByRole('button', { name: /retry safely with the same request/i });
    setMarketSupportContextId('support-context-2');
    fireEvent.click(retry);
    expect(cancelOrder).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/account or assisted context changed/i)).toBeTruthy();
  });

  it('opens the lift ask modal even when marketplace is nested inside a form', async () => {
    renderWithProviders(
      <form>
        <Marketplace />
      </form>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
    });

    const liftAsk = screen.getByRole('button', { name: /lift ask/i });
    expect(liftAsk.getAttribute('type')).toBe('button');

    fireEvent.click(liftAsk);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /submit trade/i })).toBeTruthy();
    });
  });

  it('requires final confirmation and cancels post-trade refresh on unmount', async () => {
    tradesInitiate.mockResolvedValueOnce({
      // The trade boundary converts both, and the take-result card uses the
      // shared display formats (decision 71): "875" and "1,075.00".
      id: 'trade-returned', status: 'PENDING_CONFIRMATION', quantity_mt: 875, price_per_mt_usd: 1075,
      product_name: 'Returned Bio Methanol', delivery_point_name: 'Returned Singapore', fuel_type: 'Methanol', region: 'Asia',
    });
    const view = renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /lift ask/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /submit trade/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /submit trade/i }));

    expect(tradesInitiate).not.toHaveBeenCalled();
    expect(screen.getByText(/confirm irreversible trade request/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /confirm trade/i }));

    await waitFor(() => {
      expect(tradesInitiate).toHaveBeenCalledWith(expect.objectContaining({
        order_id: 'ask-1',
        quantity_mt: 1000,
        expected_terms_digest: 'terms-digest-1',
        idempotency_key: expect.any(String),
      }));
    });
    await screen.findByText('Trade Request Sent');
    expect(screen.getByText('Returned Bio Methanol')).toBeTruthy();
    expect(screen.getByText('875 MT')).toBeTruthy();
    expect(screen.getByText('$1,075.00/MT')).toBeTruthy();
    const readsBeforeUnmount = listAsksPaged.mock.calls.length;
    view.unmount();
    await new Promise(resolve => setTimeout(resolve, 2100));
    expect(listAsksPaged).toHaveBeenCalledTimes(readsBeforeUnmount);
  });

  it('retries a timed-out trade with the same payload and idempotency key', async () => {
    let rejectFirstTrade!: (reason?: unknown) => void;
    const firstTrade = new Promise<never>((_resolve, reject) => { rejectFirstTrade = reject; });
    tradesInitiate
      .mockReturnValueOnce(firstTrade)
      .mockResolvedValueOnce({
        id: 'trade-1', status: 'PENDING_CONFIRMATION', quantity_mt: 1000, price_per_mt_usd: 1080,
        product_name: 'Bio Methanol', delivery_point_name: 'Singapore', fuel_type: 'Methanol', region: 'Asia',
      });
    renderWithProviders(<Marketplace />);
    await waitFor(() => expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /lift ask/i }));
    fireEvent.click(await screen.findByRole('button', { name: /submit trade/i }));
    fireEvent.click(await screen.findByRole('button', { name: /confirm trade/i }));

    await waitFor(() => expect(tradesInitiate).toHaveBeenCalledTimes(1));
    const firstPayload = tradesInitiate.mock.calls[0]?.[0];
    expect(firstPayload?.idempotency_key).toBeTruthy();
    expect(screen.getByRole('button', { name: /close trade modal/i })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /^cancel$/i })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /submitting/i })).toHaveProperty('disabled', true);

    await act(async () => {
      rejectFirstTrade(new TestApiOutcomeUnknownError('Request timed out. Please try again.'));
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /retry safely/i })).toBeTruthy());
    expect(screen.getByText(/check My Trades before you try again/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('button', { name: /^(cancel|back)$/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /retry safely/i }));

    await waitFor(() => expect(tradesInitiate).toHaveBeenCalledTimes(2));
    expect(tradesInitiate.mock.calls[1]?.[0]).toEqual(firstPayload);
  });

  it('says that a repeat was refused, and why, without calling the first request a failure', async () => {
    tradesInitiate
      .mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown'))
      .mockRejectedValueOnce(new TestApiError(403, 'KYC_REQUIRED'));
    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /lift ask/i }));
    fireEvent.click(await screen.findByRole('button', { name: /submit trade/i }));
    fireEvent.click(await screen.findByRole('button', { name: /confirm trade/i }));
    fireEvent.click(await screen.findByRole('button', { name: /retry safely/i }));

    expect(await screen.findByText(/retry was refused.*still unknown\. Check My Trades/i)).toBeTruthy();
    expect(document.querySelector('a[href="/kyc"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /retry safely/i }));
    await waitFor(() => expect(tradesInitiate).toHaveBeenCalledTimes(3));
    expect(tradesInitiate.mock.calls[2]?.[0]).toEqual(tradesInitiate.mock.calls[0]?.[0]);
  });

  it('requires a fresh order review when a cached listing has no terms digest', async () => {
    listAsksPaged.mockResolvedValue({
      ...listingsResponse,
      items: listingsResponse.items.map(({ terms_digest: _termsDigest, ...item }) => item),
    });
    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /lift ask/i }));
    fireEvent.click(await screen.findByRole('button', { name: /submit trade/i }));

    expect(await screen.findByText(/does not include review data/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /refresh and review/i })).toBeTruthy();
    expect(tradesInitiate).not.toHaveBeenCalled();
  });

  it('marks demo listings and blocks trade submission', async () => {
    const demoResponse = {
      ...listingsResponse,
      items: listingsResponse.items.map((item) => ({
        ...item,
        is_demo_listing: true,
      })),
    };
    listAsksPaged.mockImplementation(async (params?: { market_product?: string }) => {
      if (!params?.market_product || params.market_product === 'BIO_METHANOL') {
        return demoResponse;
      }
      return { items: [], total: 0, skip: 0, limit: 20 };
    });

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /view demo/i })).toBeTruthy();
    });

    expect(screen.getByText('Demo')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /view demo/i }));

    await waitFor(() => {
      expect(screen.getAllByText(/demo listing/i).length).toBeGreaterThan(0);
    });

    const disabledTrade = screen.getByRole('button', { name: /demo listing - trading disabled/i });
    expect((disabledTrade as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(disabledTrade);
    expect(tradesInitiate).not.toHaveBeenCalled();
  });

  it('passes the active canonical slice into the supplier ask modal', async () => {
    userRole.current = 'SUPPLIER';
    localStorage.setItem('verdaxis_marketplace_port', 'Singapore');
    localStorage.setItem('verdaxis_marketplace_product', 'BIO_METHANOL');
    localStorage.setItem('verdaxis_marketplace_window', 'SPOT');

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /place ask/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /place ask/i }));

    await waitFor(() => {
      expect(orderPlaceModalSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          isOpen: true,
          side: 'ASK',
          prefillMarketProduct: 'BIO_METHANOL',
          prefillDeliveryPointId: 'dp-1',
          prefillAvailabilityWindow: 'SPOT',
        })
      );
    });
  });

  it('uses the supplier-side controls when an admin switches to supplier view', async () => {
    userRole.current = 'ADMIN';
    localStorage.setItem('verdaxis_marketplace_port', 'Singapore');
    localStorage.setItem('verdaxis_marketplace_product', 'BIO_METHANOL');
    localStorage.setItem('verdaxis_marketplace_window', 'SPOT');

    renderWithProviders(<Marketplace viewMode="SUPPLIER" />);

    await waitFor(() => {
      expect(listBidsPaged).toHaveBeenCalledWith({
        region: undefined,
        delivery_point_id: 'dp-1',
        market_product: 'BIO_METHANOL',
        availability: 'SPOT',
        sort_by: 'price_desc',
        skip: 0,
        limit: 8,
      }, expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
      expect(productCounts).toHaveBeenCalledWith({
        side: 'BID',
        region: undefined,
        delivery_point_id: 'dp-1',
        availability_window: 'SPOT',
        include_off_spec: false,
      }, expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });
    expect(listAsksPaged).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /place ask/i }));

    await waitFor(() => {
      expect(orderPlaceModalSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          isOpen: true,
          side: 'ASK',
          prefillMarketProduct: 'BIO_METHANOL',
          prefillDeliveryPointId: 'dp-1',
          prefillAvailabilityWindow: 'SPOT',
        })
      );
    });
  });

  it('disables trade submission when the quantity input is invalid', async () => {
    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /lift ask/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /submit trade/i })).toBeTruthy();
    });

    fireEvent.change(screen.getByRole('spinbutton'), {
      target: { value: 'abc' },
    });

    const submit = screen.getByRole('button', { name: /submit trade/i });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(submit);
    expect(tradesInitiate).not.toHaveBeenCalled();
  });

  it('fetches the FuelEU overlay for visible asks and renders the hint', async () => {
    pricingOverlay.mockResolvedValue({
      overlays: {
        'ask-1': {
          penalty_avoided_eur_per_mt: '768.75',
          penalty_avoided_usd_per_mt: '830.25',
          tco2e_avoided_per_mt: '1.197',
          ci_gco2_mj: '31',
          ci_basis: 'LISTING',
          lcv_mj_kg: '19.9',
          lcv_basis: 'PRODUCT_DEFAULT',
        },
      },
      assumptions: overlayAssumptionsFixture,
    });

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(pricingOverlay).toHaveBeenCalledWith(['ask-1'], expect.objectContaining({ cacheOwner: 'query', signal: expect.any(AbortSignal) }));
    });
    await waitFor(() => {
      expect(screen.getByText('Regulatory benefit unpriced')).toBeTruthy();
    });
    expect(screen.getByText('1.20 tCO₂e/MT lifecycle gap')).toBeTruthy();
  });

  it('degrades to no hint when the overlay fetch fails', async () => {
    pricingOverlay.mockRejectedValue(new Error('boom'));

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(pricingOverlay).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /lift ask/i })).toBeTruthy();
    });
    expect(screen.queryByText(/Regulatory benefit unpriced/)).toBeNull();
  });

  it('does not request overlays for bid listings (supplier view)', async () => {
    userRole.current = 'SUPPLIER';

    renderWithProviders(<Marketplace />);

    await waitFor(() => {
      expect(listBidsPaged).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText('Marketplace')).toBeTruthy();
    });
    expect(pricingOverlay).not.toHaveBeenCalled();
  });

  it('discards a stale response after the user changes market product', async () => {
    let resolveBio!: (value: typeof listingsResponse) => void;
    let resolveE!: (value: typeof listingsResponse) => void;
    const bioRequest = new Promise<typeof listingsResponse>(resolve => { resolveBio = resolve; });
    const eRequest = new Promise<typeof listingsResponse>(resolve => { resolveE = resolve; });
    setMarketplaceSlice();
    listAsksPaged.mockImplementation(({ market_product } = {}) => (
      market_product === 'E_METHANOL' ? eRequest : bioRequest
    ));

    renderWithProviders(<Marketplace />);
    fireEvent.click(await screen.findByRole('button', { name: /e-Methanol/i }));

    await act(async () => {
      resolveE({
        ...listingsResponse,
        items: [{ ...listingsResponse.items[0], id: 'ask-e', market_product: 'E_METHANOL', product_name: 'e-Methanol' }],
      });
    });
    let listingRow = (await screen.findByRole('button', { name: /lift ask/i })).closest('tr') as HTMLElement;
    expect(within(listingRow).getByText('e-Methanol')).toBeTruthy();

    await act(async () => {
      resolveBio(listingsResponse);
    });
    listingRow = screen.getByRole('button', { name: /lift ask/i }).closest('tr') as HTMLElement;
    expect(within(listingRow).getByText('e-Methanol')).toBeTruthy();
    expect(within(listingRow).queryByText('Bio Methanol')).toBeNull();
  });

  describe('server abilities', () => {
    // Later top-level describes reuse the shared mocks without resetting them.
    afterEach(() => {
      userRole.current = 'BUYER';
      marketSupportActive.current = false;
      abilitiesMine.mockReset();
    });
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const renderWithAbilities = () => renderWithProviders(<AbilitiesProvider><Marketplace /></AbilitiesProvider>);

    it('keeps Place Bid open as a preview and disables Lift Ask, with the server reasons, when both are denied', async () => {
      abilitiesMine.mockResolvedValue(abilitiesPayload({
        place_bid_order: { code: 'ACCOUNT_NOT_APPROVED' },
        hit_ask_order: { code: 'ORGANIZATION_PROVENANCE_UNVERIFIED' },
      }));

      renderWithAbilities();

      const row = await screen.findByRole('row', { name: /Bio Methanol/ });
      await waitFor(() => expect(screen.getAllByTestId('ability-denial-note').length).toBe(2));
      const placeBid = screen.getByRole('button', { name: /Place Bid/ }) as HTMLButtonElement;
      // The form opens for a preview; the form's own submit stays disabled.
      expect(placeBid.disabled).toBe(false);
      expect(placeBid.getAttribute('title')).toBe('Your account has not been approved yet.');
      const hit = within(row).getByRole('button', { name: 'Lift Ask' }) as HTMLButtonElement;
      expect(hit.disabled).toBe(true);
      expect(hit.getAttribute('title')).toBe('Your organization is not yet verified for live market trading.');
      fireEvent.click(hit);
      expect(screen.queryByTestId('trade-modal')).toBeNull();
      // The denied hit message differs from the place-order message, so both are visible.
      const notes = screen.getAllByTestId('ability-denial-note').map((note) => note.textContent);
      expect(notes).toEqual(expect.arrayContaining([
        expect.stringContaining('Your account has not been approved yet.'),
        expect.stringContaining('not yet verified for live market trading'),
      ]));
      fireEvent.click(placeBid);
      await waitFor(() => expect(orderPlaceModalSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ isOpen: true, side: 'BID' }),
      ));
    });

    it('renders the normal enabled buttons when the server allows both actions', async () => {
      abilitiesMine.mockResolvedValue(abilitiesPayload());

      renderWithAbilities();

      const row = await screen.findByRole('row', { name: /Bio Methanol/ });
      await settle();
      expect((screen.getByRole('button', { name: /Place Bid/ }) as HTMLButtonElement).disabled).toBe(false);
      expect((within(row).getByRole('button', { name: 'Lift Ask' }) as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByTestId('ability-denial-note')).toBeNull();
    });

    it('keeps a supplier on the ask and BID-hit abilities', async () => {
      userRole.current = 'SUPPLIER';
      abilitiesMine.mockResolvedValue(abilitiesPayload({
        place_ask_order: { code: 'SUPPLIER_ROLE_REQUIRED' },
        hit_bid_order: { code: 'KYC_REJECTED' },
        place_bid_order: { code: 'BUYER_ROLE_REQUIRED' },
      }));

      renderWithAbilities();

      await screen.findByRole('row', { name: /Bio Methanol/ });
      await waitFor(() => expect(screen.getAllByTestId('ability-denial-note').length).toBe(2));
      const notes = screen.getAllByTestId('ability-denial-note').map((note) => note.getAttribute('data-reason-code'));
      expect(notes.sort()).toEqual(['KYC_REJECTED', 'SUPPLIER_ROLE_REQUIRED']);
    });

    it('does not apply the administrator\'s own denial while acting inside a support context', async () => {
      userRole.current = 'ADMIN';
      marketSupportActive.current = true;
      abilitiesMine.mockResolvedValue(abilitiesPayload({ place_bid_order: { code: 'ADMIN_CANNOT_EXECUTE' } }));

      renderWithAbilities();

      await screen.findByText('Marketplace');
      await settle();
      expect((screen.getByRole('button', { name: /Place Bid/ }) as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByTestId('ability-denial-note')).toBeNull();
    });
  });

});
