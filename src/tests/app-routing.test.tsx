import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';

import i18n from '../i18n';
import type { WorkspaceNavigation } from '../features/desk/hooks/useVelaScreen';
import { AppRoutes } from '../App';
import { Layout } from '../components/Layout';
import { NotificationList } from '../components/notifications/NotificationList';

type Role = 'BUYER' | 'SUPPLIER' | 'ADMIN';

const {
  authControl,
  notificationsControl,
  supportControl,
  mapLifecycle,
  listAsksPaged,
  listBidsPaged,
  orderbookSnapshot,
  productCounts,
  myOrders,
  products,
  deliveryPoints,
  tradeTapeList,
  tradesInitiate,
} = vi.hoisted(() => {
  const makeAuth = (
    role: Role | null,
    isAuthenticated = true,
    organizationId: string | undefined = 'org-1',
  ) => ({
    user: isAuthenticated
      ? {
          id: 'user-1',
          email: 'user@example.com',
          first_name: 'Test',
          last_name: 'User',
          role,
          organization_id: organizationId,
          must_change_password: false,
        }
      : null,
    isAuthenticated,
    isLoading: false,
    isBackendUnavailable: false,
    checkAuth: () => undefined,
    login: async () => undefined,
    logout: () => undefined,
  });

  return {
    authControl: { current: makeAuth('BUYER'), makeAuth },
    notificationsControl: {
      current: {
        notifications: [] as Array<Record<string, unknown>>,
        markAsRead: () => undefined,
        markAllAsRead: () => undefined,
        unreadCount: 0,
      },
    },
    supportControl: {
      current: {
        context: null as any,
        isLoading: false as boolean,
        isActive: false as boolean,
        exit: async () => undefined,
      },
    },
    mapLifecycle: { mounts: 0, unmounts: 0 },
    listAsksPaged: vi.fn(),
    listBidsPaged: vi.fn(),
    orderbookSnapshot: vi.fn(),
    productCounts: vi.fn(),
    myOrders: vi.fn(),
    products: vi.fn(),
    deliveryPoints: vi.fn(),
    tradeTapeList: vi.fn(),
    tradesInitiate: vi.fn(),
  };
});

vi.mock('../context/AuthContext', () => ({
  useAuth: () => authControl.current,
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../context/TutorialContext', () => ({
  scheduleTutorial: vi.fn(),
  useTutorial: () => ({ isRunning: false, start: () => undefined }),
  TutorialProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../context/NotificationContext', () => ({
  useNotifications: () => notificationsControl.current,
  NotificationProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../context/MarketSupportContext', () => ({
  useMarketSupport: () => supportControl.current,
  MarketSupportProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../components/GuidedTutorial', () => ({ GuidedTutorial: () => null }));
vi.mock('../components/MobileDesktopGate', () => ({
  MobileDesktopGate: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../components/notifications/NotificationBell', () => ({ NotificationBell: () => null }));
vi.mock('../components/LanguageSelector', () => ({ default: () => null }));
vi.mock('../features/desk/components/DeskLauncher', () => ({
  DeskLauncher: ({ onNavigate }: WorkspaceNavigation) => (
    <button onClick={() => onNavigate('MAP', { product: 'BIO_ETHANOL', port: 'Shanghai' })}>vela-go-map</button>
  ),
}));
const orderForm = vi.hoisted(() => ({ loaded: false, mounted: vi.fn() }));
vi.mock('../components/OrderPlaceModal', () => {
  orderForm.loaded = true;
  return { OrderPlaceModal: ({ isOpen, prefillMarketProduct, side, onClose }: { isOpen: boolean; prefillMarketProduct?: string; side: string; onClose: () => void }) => {
    React.useEffect(() => { orderForm.mounted(); }, []);
    return isOpen ? <div role="dialog" aria-label="Place order" data-testid="order-place-dialog" data-product={prefillMarketProduct} data-side={side}>
      <button onClick={onClose}>Close order</button>
    </div> : null;
  } };
});
vi.mock('../components/public/DataOcean', () => ({ DataOcean: () => null }));
vi.mock('../components/ui/Pagination', () => ({ Pagination: () => null }));
vi.mock('../pages/public/LandingPage', () => ({ LandingPage: () => null }));
vi.mock('../pages/public/PartnerLandingPage', () => ({ PartnerLandingPage: () => null }));
vi.mock('../pages/public/NotFoundPage', () => ({ NotFoundPage: () => <div data-testid="page-not-found">custom-404</div> }));

vi.mock('../components/CommandCenter', () => ({
  BuyerDashboard: ({ openOrderId }: { openOrderId?: string }) => (
    <div data-testid="page-buyer-dashboard">{openOrderId ? `order:${openOrderId}` : 'no-order'}</div>
  ),
  SupplierDashboard: ({ openOrderId }: { openOrderId?: string }) => (
    <div data-testid="page-supplier-dashboard">{openOrderId ? `order:${openOrderId}` : 'no-order'}</div>
  ),
}));
vi.mock('../components/SupplierQuotes', () => ({ SupplierQuotes: () => <div data-testid="page-quotes" /> }));
vi.mock('../components/DataAnalytics', () => ({ DataAnalytics: () => <div data-testid="page-data-analytics" /> }));
vi.mock('../components/Training', () => ({ Training: () => <div data-testid="page-training" /> }));
vi.mock('../components/Settings', () => ({
  Settings: ({ viewMode }: { viewMode: string }) => <div data-testid="page-settings">{viewMode}</div>,
}));
vi.mock('../components/TradeHistoryPage', () => ({ TradeHistoryPage: () => <div data-testid="page-trades" /> }));
vi.mock('../components/ForwardCurveWorkspace', () => ({
  ForwardCurveWorkspace: () => {
    const [loadedScope] = React.useState(() => supportControl.current.context?.id ?? 'direct');
    return <div data-testid="page-curve">{loadedScope}</div>;
  },
}));
vi.mock('../components/WatchlistPage', () => ({ WatchlistPage: () => <div data-testid="page-watchlist" /> }));
vi.mock('../components/Compliance', () => ({ Compliance: () => <div data-testid="page-compliance" /> }));
vi.mock('../components/admin/AdminDashboard', () => ({ AdminDashboard: () => <div data-testid="page-admin" /> }));
vi.mock('../components/BuyerMap', () => ({
  BuyerMap: ({ active, mapRequest, onPortSelect }: { active: boolean; mapRequest?: { port?: string; product?: string }; onPortSelect: (port: { id: string; name: string }) => void }) => {
    const [filter, setFilter] = React.useState('all-products');
    React.useEffect(() => {
      mapLifecycle.mounts += 1;
      return () => { mapLifecycle.unmounts += 1; };
    }, []);
    return (
      <div data-active={active} data-testid="page-map" data-product={mapRequest?.product} data-port={mapRequest?.port}>
        <span data-testid="map-filter">{filter}</span>
        <button type="button" onClick={() => setFilter('bio-methanol')}>select-map-filter</button>
        <button type="button" onClick={() => onPortSelect({ id: 'port-sg', name: 'Singapore' })}>
          select-singapore
        </button>
      </div>
    );
  },
}));

vi.mock('../hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    radar: null,
    events: [],
    loading: false,
    error: null,
    trackedSliceKeys: new Set<string>(),
    pinnedOrderIds: new Set<string>(),
    nextCursor: null,
    refresh: () => undefined,
    loadMoreEvents: () => undefined,
    toggleSlice: async () => true,
    togglePin: async () => true,
    removeTarget: () => undefined,
    markEventRead: () => undefined,
  }),
}));

vi.mock('../services/api', () => ({
  isKycRequiredError: () => false,
  api: {
    catalog: {
      products,
      deliveryPoints,
    },
    orderbook: {
      listAsksPaged,
      listBidsPaged,
      snapshot: orderbookSnapshot,
      productCounts,
      myOrders,
    },
    trades: {
      initiate: tradesInitiate,
    },
    tradeTape: {
      list: tradeTapeList,
    },
  },
}));

const emptyListings = { items: [], total: 0, skip: 0, limit: 8 };
// Migrated Marketplace and OrderBook reads hand cache ownership and cancellation to Query.
const queryRead = { cacheOwner: 'query', signal: expect.any(AbortSignal) };

const LocationSpy: React.FC = () => {
  const location = useLocation();
  return <><div data-testid="location-pathname">{location.pathname}</div><div data-testid="location-search">{location.search}</div></>;
};

const NavigateButton: React.FC<{ to: string }> = ({ to }) => {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      navigate-to-target
    </button>
  );
};

type InitialEntry = string | { pathname: string; state?: unknown };

function buildApp(initialEntry: InitialEntry, extra?: React.ReactNode) {
  return (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AppRoutes />
        <LocationSpy />
        {extra}
      </MemoryRouter>
    </I18nextProvider>
  );
}

function renderApp(initialEntry: InitialEntry, extra?: React.ReactNode) {
  return render(buildApp(initialEntry, extra));
}

const currentPathname = () => screen.getByTestId('location-pathname').textContent;

const dashboardPageAttr = () => document.querySelector('main')?.getAttribute('data-dashboard-page');

const setRole = (role: Role, isAuthenticated = true) => {
  authControl.current = authControl.makeAuth(role, isAuthenticated);
};

describe('app routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.__VERDAXIS_NAV_METRICS__ = [];
    mapLifecycle.mounts = 0;
    mapLifecycle.unmounts = 0;
    supportControl.current = {
      context: null,
      isLoading: false,
      isActive: false,
      exit: async () => undefined,
    };
    setRole('BUYER');
    notificationsControl.current = {
      notifications: [],
      markAsRead: () => undefined,
      markAllAsRead: () => undefined,
      unreadCount: 0,
    };
    listAsksPaged.mockResolvedValue(emptyListings);
    listBidsPaged.mockResolvedValue(emptyListings);
    orderbookSnapshot.mockResolvedValue({ bids: [], asks: [], generated_at: '2026-10-03T00:00:00Z' });
    productCounts.mockResolvedValue({ counts: {}, total: 0 });
    myOrders.mockResolvedValue([]);
    products.mockResolvedValue([
      { id: 'bio-methanol', market_product: 'BIO_METHANOL', fuel_type: 'Methanol', is_active: true, execution_mode: 'ORDERBOOK' },
      { id: 'ucome', market_product: 'UCOME_B100', name: 'UCOME B100', fuel_type: 'FAME', is_active: true, execution_mode: 'ORDERBOOK', available_delivery_point_ids: ['dp-1'] },
    ]);
    deliveryPoints.mockResolvedValue([
      { id: 'dp-1', name: 'Singapore', region: 'Asia', is_active: true },
      { id: 'dp-2', name: 'Rotterdam', region: 'Europe', is_active: true },
    ]);
    tradeTapeList.mockResolvedValue({ items: [], total: 0, market_hours: true });
    tradesInitiate.mockResolvedValue({ status: 'PENDING_CONFIRMATION' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads the sidebar order dialog on demand and leaves Settings visible', async () => {
    renderApp('/app/settings');
    // The first dashboard mount loads nested routes after the shell commits.
    // Wait for Settings itself, including a cold module transform in CI.
    expect(await screen.findByTestId('page-settings', {}, { timeout: 5_000 })).toBeTruthy();
    expect(orderForm.loaded).toBe(false);
    expect(orderForm.mounted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Post a Bid' }));
    expect(screen.getByTestId('page-settings')).toBeTruthy();
    expect(await screen.findByRole('dialog', { name: 'Place order' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close order' }));
    expect(screen.queryByRole('dialog', { name: 'Place order' })).toBeNull();
  });

  it('offers a skip link before dashboard navigation and focuses main content', () => {
    const { container } = render(
      <MemoryRouter>
        <Layout viewMode="BUYER" currentPage="DASHBOARD" onNavigate={vi.fn()} onSwitchView={vi.fn()}>
          <h1>Dashboard</h1>
        </Layout>
      </MemoryRouter>,
    );
    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    const main = screen.getByRole('main');
    expect(container.querySelector('a[href], button, [tabindex="0"]')).toBe(skipLink);
    expect(skipLink.getAttribute('href')).toBe(`#${main.id}`);
    expect(main.tabIndex).toBe(-1);

    skipLink.focus();
    fireEvent.click(skipLink);
    expect(document.activeElement).toBe(main);
  });

  it('folds the sidebar while Vela shares a laptop screen and keeps each choice', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...matchMedia(query), matches: query.includes('min-width: 1280px'),
    })) as typeof window.matchMedia;
    const layout = (sideOpen: boolean) => (
      <MemoryRouter>
        <Layout viewMode="BUYER" currentPage="DASHBOARD" onNavigate={vi.fn()} onSwitchView={vi.fn()} sideOpen={sideOpen}>
          <h1>Dashboard</h1>
        </Layout>
      </MemoryRouter>
    );
    const expanded = () => screen.getByRole('button', { name: /(collapse|expand) navigation/i }).getAttribute('aria-expanded');
    try {
      const { rerender } = render(layout(false));
      expect(expanded()).toBe('true');
      rerender(layout(true));
      expect(expanded()).toBe('false');
      fireEvent.click(screen.getByRole('button', { name: /expand navigation/i }));
      expect(expanded()).toBe('true');
      rerender(layout(false));
      expect(expanded()).toBe('true');
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  describe('route → component per viewMode', () => {
    it('renders the BUYER-viewMode component and legacy page value for each route', async () => {
      const cases: Array<[string, string, string]> = [
        ['/app/home', 'page-buyer-dashboard', 'DASHBOARD'],
        ['/app/map', 'page-map', 'MAP'],
        ['/app/curve', 'page-curve', 'FORWARD_CURVE'],
        ['/app/watchlist', 'page-watchlist', 'WATCHLISTS'],
        ['/app/analytics', 'page-data-analytics', 'DATA_ANALYTICS'],
        ['/app/trades', 'page-trades', 'TRADES'],
        ['/app/compliance', 'page-compliance', 'COMPLIANCE'],
        ['/app/training', 'page-training', 'TRAINING'],
        ['/app/settings', 'page-settings', 'SETTINGS'],
      ];
      for (const [path, marker, page] of cases) {
        const view = renderApp(path);
        expect(await screen.findByTestId(marker, {}, { timeout: 5000 })).toBeTruthy();
        expect(dashboardPageAttr()).toBe(page);
        await waitFor(() => expect(sessionStorage.getItem('verdaxis_currentPage')).toBe(page));
        view.unmount();
      }
    });

    it('renders the SUPPLIER-viewMode component for shared paths', async () => {
      setRole('SUPPLIER');
      const cases: Array<[string, string, string]> = [
        ['/app/home', 'page-supplier-dashboard', 'DASHBOARD'],
        ['/app/analytics', 'page-data-analytics', 'DATA_ANALYTICS'],
        ['/app/quotes', 'page-quotes', 'QUOTES'],
        ['/app/settings', 'page-settings', 'SETTINGS'],
      ];
      for (const [path, marker, page] of cases) {
        const view = renderApp(path);
        expect(await screen.findByTestId(marker, {}, { timeout: 5000 })).toBeTruthy();
        expect(dashboardPageAttr()).toBe(page);
        view.unmount();
      }
    });

    it('keeps the shared analytics component when an admin switches viewMode', async () => {
      setRole('ADMIN');
      sessionStorage.setItem('verdaxis_viewMode', 'SUPPLIER');
      const supplierView = renderApp('/app/analytics');
      expect(await screen.findByTestId('page-data-analytics')).toBeTruthy();
      supplierView.unmount();

      sessionStorage.setItem('verdaxis_viewMode', 'BUYER');
      renderApp('/app/analytics');
      expect(await screen.findByTestId('page-data-analytics')).toBeTruthy();
    });

    it('passes the viewMode through to Settings', async () => {
      setRole('SUPPLIER');
      renderApp('/app/settings');
      expect((await screen.findByTestId('page-settings')).textContent).toBe('SUPPLIER');
    });
  });

  describe('viewMode guards', () => {
    it('redirects BUYER viewMode away from /app/quotes', async () => {
      renderApp('/app/quotes');
      expect(await screen.findByTestId('page-buyer-dashboard')).toBeTruthy();
      expect(currentPathname()).toBe('/app/home');
    });

    it('redirects SUPPLIER viewMode away from /app/compliance and /app/training', async () => {
      setRole('SUPPLIER');
      for (const path of ['/app/compliance', '/app/training']) {
        const view = renderApp(path);
        expect(await screen.findByTestId('page-supplier-dashboard')).toBeTruthy();
        expect(currentPathname()).toBe('/app/home');
        view.unmount();
      }
    });
  });

  describe('redirects', () => {
    it('renders the custom 404 for unknown /app/* paths', async () => {
      renderApp('/app/inventory');
      expect(await screen.findByTestId('page-not-found')).toBeTruthy();
      expect(currentPathname()).toBe('/app/inventory');
    });

    it('renders the custom 404 for unknown localized, catalog, language, and unprefixed paths', async () => {
      const paths = [
        '/en/not-a-page',
        '/en/education/not-an-article',
        '/en/fuels/not-a-sector',
        '/fr/not-a-page',
        '/not-a-page',
      ];
      for (const path of paths) {
        const view = renderApp(path);
        expect(await screen.findByTestId('page-not-found')).toBeTruthy();
        expect(currentPathname()).toBe(path);
        view.unmount();
      }
    });

    it('restores the stored page at bare /app', async () => {
      sessionStorage.setItem('verdaxis_currentPage', 'TRAINING');
      renderApp('/app');
      expect(await screen.findByTestId('page-training')).toBeTruthy();
      expect(currentPathname()).toBe('/app/training');
    });

    it('maps the legacy ORDERBOOK value to the marketplace', async () => {
      sessionStorage.setItem('verdaxis_currentPage', 'ORDERBOOK');
      renderApp('/app');
      await act(() => vi.dynamicImportSettled());
      await waitFor(() => expect(currentPathname()).toBe('/app/marketplace'));
    });

    it('maps INVENTORY, junk, and missing values to home', async () => {
      for (const stored of ['INVENTORY', 'RFQS', 'NOT_A_PAGE', null]) {
        if (stored === null) {
          sessionStorage.removeItem('verdaxis_currentPage');
        } else {
          sessionStorage.setItem('verdaxis_currentPage', stored);
        }
        const view = renderApp('/app');
        await waitFor(() => expect(currentPathname()).toBe('/app/home'));
        view.unmount();
      }
    });

    it('leaves the onboarding pending-tutorial flag untouched', async () => {
      localStorage.setItem('verdaxis_tutorial_pending', 'true');
      renderApp('/app');
      await waitFor(() => expect(currentPathname()).toBe('/app/home'));
      expect(localStorage.getItem('verdaxis_tutorial_pending')).toBe('true');
    });
  });

  describe('admin', () => {
    it('allows an ADMIN without an organization to open the admin dashboard', async () => {
      authControl.current = authControl.makeAuth('ADMIN', true, undefined);
      renderApp('/app/admin');
      expect(await screen.findByTestId('page-admin')).toBeTruthy();
      expect(currentPathname()).toBe('/app/admin');
    });

    it('renders the admin dashboard for ADMIN users at /app/admin', async () => {
      setRole('ADMIN');
      renderApp('/app/admin');
      expect(await screen.findByTestId('page-admin')).toBeTruthy();
      expect(dashboardPageAttr()).toBe('ADMIN');
    });

    it('redirects non-admin users home from /app/admin', async () => {
      renderApp('/app/admin');
      expect(await screen.findByTestId('page-buyer-dashboard')).toBeTruthy();
      expect(currentPathname()).toBe('/app/home');
    });

    it('redirects the legacy /admin prefix to /app/admin', async () => {
      setRole('ADMIN');
      renderApp('/admin/users');
      await waitFor(() => expect(currentPathname()).toBe('/app/admin'));
      expect(await screen.findByTestId('page-admin')).toBeTruthy();
    });
  });

  describe('marketplace slice URLs', () => {
    it('opens the canonical B100 query in standard Listings with shared orderbook navigation', async () => {
      renderApp('/app/marketplace?product=UCOME_B100');
      await act(() => vi.dynamicImportSettled());
      await waitFor(() => expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), queryRead));
      expect(currentPathname()).toBe('/app/marketplace');
      expect(screen.getByTestId('location-search').textContent).toBe('?product=UCOME_B100');
      expect(screen.getByRole('button', { name: 'Listings' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: 'Orderbook' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Post a Bid' })).toBeTruthy();
      expect(dashboardPageAttr()).toBe('MARKETPLACE');
    });

    it('keeps B100 slice bookmarks and their exact delivery windows', async () => {
      for (const [windowPath, availability] of [['spot', 'SPOT'], ['2028-q1', '2028-Q1']]) {
        const path = `/app/m/ucome-b100/singapore/${windowPath}`;
        const view = renderApp(path);
        await waitFor(() => expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100', availability, delivery_point_id: 'dp-1' }), queryRead));
        expect(currentPathname()).toBe(path);
        expect(screen.getByTestId('location-search').textContent).toBe('');
        expect(dashboardPageAttr()).toBe('MARKETPLACE');
        expect(document.querySelector('[data-market-product="UCOME_B100"]')?.getAttribute('aria-pressed')).toBe('true');
          view.unmount();
      }
    });

    it('has no route for the retired request-for-quote page', async () => {
      renderApp('/app/rfqs');
      expect(await screen.findByTestId('page-not-found')).toBeTruthy();
      expect(listAsksPaged).not.toHaveBeenCalled();
    });

    it.each(['history_rfqs', 'history_offers', 'history_my_offers', 'requests'])('opens the retired link view=%s as executable Listings', async (view) => {
      renderApp(`/app/marketplace?product=UCOME_B100&view=${view}`);
      await waitFor(() => expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'UCOME_B100' }), queryRead));
      expect(screen.getByRole('button', { name: 'Listings' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: 'Orderbook' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Back to market' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'History' })).toBeNull();
    });

    it('routes B100 My Listings through standard supplier orders', async () => {
      setRole('SUPPLIER');
      renderApp('/app/marketplace?product=UCOME_B100&view=my_orders');
      await waitFor(() => expect(myOrders).toHaveBeenCalled());
      expect(dashboardPageAttr()).toBe('MARKETPLACE');
      expect(screen.getByRole('button', { name: 'My Listings' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByRole('button', { name: 'Post Supply' })).toBeTruthy();
    });

    it('loads the B100 orderbook from an exact slice without losing its route', async () => {
      renderApp('/app/m/ucome-b100/singapore/2028-q1?view=orderbook');
      await waitFor(() => expect(orderbookSnapshot).toHaveBeenCalledWith({
        market_product: 'UCOME_B100',
        delivery_point_id: 'dp-1',
        availability_window: '2028-Q1',
      }, queryRead));
      expect(currentPathname()).toBe('/app/m/ucome-b100/singapore/2028-q1');
      expect(screen.getByTestId('location-search').textContent).toBe('?view=orderbook');
    });

    it.each(['/app/marketplace?product=UCOME_B100', '/app/m/ucome-b100/singapore/2028-q1'])('keeps B100 selected in the sidebar order action from %s', async (path) => {
      renderApp(path);
      fireEvent.click(await screen.findByRole('button', { name: 'Post a Bid' }));
      expect(await screen.findByTestId('order-place-dialog')).toHaveProperty('dataset.product', 'UCOME_B100');
      expect(screen.getByTestId('order-place-dialog')).toHaveProperty('dataset.side', 'BID');
    });

    it('preselects the slice from a valid deep link', async () => {
      renderApp('/app/m/bio-methanol/singapore/spot');
      await act(() => vi.dynamicImportSettled());
      await waitFor(() => {
        const chip = document.querySelector('[data-market-product="BIO_METHANOL"]');
        expect(chip?.getAttribute('aria-pressed')).toBe('true');
      });
      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({
          market_product: 'BIO_METHANOL',
          availability: 'SPOT',
          delivery_point_id: 'dp-1',
          region: undefined,
        }), queryRead);
      });
      expect(currentPathname()).toBe('/app/m/bio-methanol/singapore/spot');
      expect(dashboardPageAttr()).toBe('MARKETPLACE');
    });

    it('canonicalizes case-variant slice URLs in place', async () => {
      renderApp('/app/m/BIO-METHANOL/Singapore/SPOT');
      await waitFor(() => expect(currentPathname()).toBe('/app/m/bio-methanol/singapore/spot'));
    });

    it('redirects invalid slices to the generic marketplace', async () => {
      const invalidPaths = [
        '/app/m/unknown-product/singapore/spot',
        '/app/m/bio-methanol/atlantis/spot',
        '/app/m/bio-methanol/singapore/someday',
      ];
      for (const path of invalidPaths) {
        const view = renderApp(path);
        await waitFor(() => expect(currentPathname()).toBe('/app/marketplace'));
        view.unmount();
      }
    });

    it('re-syncs the marketplace on slice→slice navigation', async () => {
      renderApp(
        '/app/m/bio-methanol/singapore/spot',
        <NavigateButton to="/app/m/e-methanol/rotterdam/2026-q1" />,
      );
      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({
          market_product: 'BIO_METHANOL',
          availability: 'SPOT',
        }), queryRead);
      });

      fireEvent.click(screen.getByText('navigate-to-target'));

      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({
          market_product: 'E_METHANOL',
          availability: '2026-Q1',
          delivery_point_id: 'dp-2',
        }), queryRead);
      });
      expect(currentPathname()).toBe('/app/m/e-methanol/rotterdam/2026-q1');
      const chip = document.querySelector('[data-market-product="E_METHANOL"]');
      expect(chip?.getAttribute('aria-pressed')).toBe('true');
    });

    it('rewrites the slice URL when the user switches product in-page', async () => {
      renderApp('/app/m/bio-methanol/singapore/spot');
      const chip = await waitFor(() => {
        const node = document.querySelector('[data-market-product="E_METHANOL"]');
        expect(node).toBeTruthy();
        return node as HTMLElement;
      });

      fireEvent.click(chip);

      await waitFor(() => expect(currentPathname()).toBe('/app/m/e-methanol/singapore/spot'));
    });

    it('keeps the generic /app/marketplace URL stable', async () => {
      renderApp('/app/marketplace');
      const chip = await waitFor(() => {
        const node = document.querySelector('[data-market-product="E_METHANOL"]');
        expect(node).toBeTruthy();
        return node as HTMLElement;
      });

      fireEvent.click(chip);

      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({ market_product: 'E_METHANOL' }), queryRead);
      });
      expect(currentPathname()).toBe('/app/marketplace');
    });
  });

  describe('map → marketplace handoff', () => {
    it('discards loaded page state on entry to and exit from assisted mode', async () => {
      setRole('ADMIN');
      const view = renderApp('/app/curve');
      expect((await screen.findByTestId('page-curve')).textContent).toBe('direct');

      supportControl.current = {
        context: {
          id: 'support-1',
          organization: { type: 'REAL' },
          actor: { name: 'Support Admin' },
          supportReference: 'CASE-1',
          expiresAt: '2026-09-09T00:00:00Z',
        },
        isLoading: false,
        isActive: true,
        exit: async () => undefined,
      };
      view.rerender(buildApp('/app/curve'));
      await waitFor(() => expect(screen.getByTestId('page-curve').textContent).toBe('support-1'));

      supportControl.current = { ...supportControl.current, context: null, isActive: false };
      view.rerender(buildApp('/app/curve'));
      await waitFor(() => expect(screen.getByTestId('page-curve').textContent).toBe('direct'));
    });

    it('passes a Vela focus request to the retained map without changing the URL or remounting', async () => {
      renderApp('/app/map');
      const map = await screen.findByTestId('page-map');
      fireEvent.click(await screen.findByText('vela-go-map'));
      await waitFor(() => expect(map.dataset.port).toBe('Shanghai'));
      expect(map.dataset.product).toBe('BIO_ETHANOL');
      expect(currentPathname()).toBe('/app/map');
      expect(mapLifecycle.mounts).toBe(1);
    });

    it('keeps one visited map mounted, hidden and inert across away/back navigation', async () => {
      renderApp('/app/map');
      await screen.findByTestId('page-map');
      fireEvent.click(screen.getByText('select-map-filter'));
      expect(screen.getByTestId('map-filter').textContent).toBe('bio-methanol');
      expect(mapLifecycle.mounts).toBe(1);

      fireEvent.click(document.querySelector('[data-tour="nav-DASHBOARD"]') as HTMLElement);
      await screen.findByTestId('page-buyer-dashboard');
      const retainedMap = screen.getByTestId('persistent-map') as HTMLDivElement;
      expect(retainedMap.hidden).toBe(true);
      expect(retainedMap.getAttribute('aria-hidden')).toBe('true');
      expect(retainedMap.hasAttribute('inert')).toBe(true);
      expect(screen.getByTestId('page-map').getAttribute('data-active')).toBe('false');
      expect(mapLifecycle.unmounts).toBe(0);

      fireEvent.click(document.querySelector('[data-tour="nav-MAP"]') as HTMLElement);
      await waitFor(() => expect(currentPathname()).toBe('/app/map'));
      expect(retainedMap.hidden).toBe(false);
      expect(screen.getByTestId('map-filter').textContent).toBe('bio-methanol');
      expect(screen.getByTestId('page-map').getAttribute('data-active')).toBe('true');
      expect(mapLifecycle.mounts).toBe(1);
    });

    it('discards the retained map when account, organization or assisted context changes', async () => {
      const view = renderApp('/app/map');
      await screen.findByTestId('page-map');
      fireEvent.click(screen.getByText('select-map-filter'));
      fireEvent.click(document.querySelector('[data-tour="nav-DASHBOARD"]') as HTMLElement);
      await screen.findByTestId('page-buyer-dashboard');

      authControl.current = {
        ...authControl.current,
        user: { ...authControl.current.user!, organization_id: 'org-2' },
      };
      view.rerender(buildApp('/app/home'));
      await waitFor(() => expect(mapLifecycle.unmounts).toBe(1));

      fireEvent.click(document.querySelector('[data-tour="nav-MAP"]') as HTMLElement);
      await screen.findByTestId('page-map');
      expect(screen.getByTestId('map-filter').textContent).toBe('all-products');
      expect(mapLifecycle.mounts).toBe(2);

      fireEvent.click(document.querySelector('[data-tour="nav-DASHBOARD"]') as HTMLElement);
      await screen.findByTestId('page-buyer-dashboard');
      authControl.current = {
        ...authControl.current,
        user: { ...authControl.current.user!, id: 'user-2' },
      };
      view.rerender(buildApp('/app/home'));
      await waitFor(() => expect(mapLifecycle.unmounts).toBe(2));

      fireEvent.click(document.querySelector('[data-tour="nav-MAP"]') as HTMLElement);
      await screen.findByTestId('page-map');
      expect(mapLifecycle.mounts).toBe(3);
      fireEvent.click(document.querySelector('[data-tour="nav-DASHBOARD"]') as HTMLElement);
      await screen.findByTestId('page-buyer-dashboard');
      supportControl.current = {
        context: {
          id: 'support-1',
          organization: { type: 'REAL' },
          actor: { name: 'Support Admin' },
          supportReference: 'CASE-1',
          expiresAt: '2026-09-09T00:00:00Z',
        },
        isLoading: false,
        isActive: true,
        exit: async () => undefined,
      };
      view.rerender(buildApp('/app/home'));
      await waitFor(() => expect(mapLifecycle.unmounts).toBe(3));
    });

    it('carries the selected port through router state', async () => {
      renderApp('/app/map');
      fireEvent.click(await screen.findByText('select-singapore'));

      await waitFor(() => expect(currentPathname()).toBe('/app/marketplace'));
      await act(() => vi.dynamicImportSettled());
      await waitFor(() => {
        expect(document.querySelector('[data-market-product="BIO_METHANOL"]')).toBeTruthy();
      });
      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenLastCalledWith(expect.objectContaining({
          delivery_point_id: 'dp-1',
          region: undefined,
          market_product: undefined,
        }), queryRead);
      });
    });
  });

  describe('notifications', () => {
    it.each([
      { title: 'Trade Confirmed', data: { order_id: 'order-42' }, target: 'order-42' },
      { title: 'New Trade Request', data: { trade_id: 'trade-1' }, target: 'trade-1' },
      { title: 'New Trade Request', data: { trade_id: 'trade-2', order_id: 'order-42' }, target: 'trade-2' },
    ])('opens $target from a notification and clears the target on plain home navigation', async ({ title, data, target }) => {
      notificationsControl.current.notifications = [{
        id: 'notif-1', type: 'ORDER_UPDATE', title, message: 'Trade update', data,
        is_read: false, created_at: new Date().toISOString(),
      }];
      renderApp('/app/trades', <>
        <NotificationList onClose={() => undefined} />
        <NavigateButton to="/app/home" />
      </>);
      expect(await screen.findByTestId('page-trades')).toBeTruthy();

      fireEvent.click(screen.getByText(title));
      await waitFor(() => expect(currentPathname()).toBe('/app/home'));
      const dashboard = await screen.findByTestId('page-buyer-dashboard');
      await waitFor(() => expect(dashboard.textContent).toBe(`order:${target}`));

      fireEvent.click(screen.getByText('navigate-to-target'));
      await waitFor(() => expect(screen.getByTestId('page-buyer-dashboard').textContent).toBe('no-order'));
    });
  });

  describe('sidebar', () => {
    it('renders real anchors with route hrefs', async () => {
      setRole('ADMIN');
      renderApp('/app/home');
      await screen.findByTestId('page-buyer-dashboard');

      const hrefOf = (tourId: string) => document.querySelector(`[data-tour="${tourId}"]`)?.getAttribute('href');
      expect(hrefOf('nav-DASHBOARD')).toBe('/app/home');
      expect(hrefOf('nav-MAP')).toBe('/app/map');
      expect(hrefOf('nav-MARKETPLACE')).toBe('/app/marketplace');
      expect(hrefOf('nav-FORWARD_CURVE')).toBe('/app/curve');
      expect(hrefOf('nav-WATCHLISTS')).toBe('/app/watchlist');
      expect(hrefOf('nav-ANALYTICS')).toBe('/app/analytics');
      expect(hrefOf('nav-TRADES')).toBe('/app/trades');

      const anchors = Array.from(document.querySelectorAll('aside a'));
      const hrefs = anchors.map((anchor) => anchor.getAttribute('href'));
      expect(hrefs).toContain('/app/settings');
      expect(hrefs).toContain('/app/admin');
    });

    it('closes the mobile drawer when a nav link is clicked', async () => {
      renderApp('/app/home');
      await screen.findByTestId('page-buyer-dashboard');

      fireEvent.click(document.querySelector('[data-tour="mobile-menu"]') as HTMLElement);
      const aside = document.querySelector('aside') as HTMLElement;
      expect(aside.className).not.toContain('-translate-x-full');

      fireEvent.click(document.querySelector('[data-tour="nav-TRADES"]') as HTMLElement);
      expect(await screen.findByTestId('page-trades')).toBeTruthy();
      expect(aside.className).toContain('-translate-x-full');
    });

    it('does not complete nav metrics at route commit alone', async () => {
      renderApp('/app/home');
      await screen.findByTestId('page-buyer-dashboard');

      fireEvent.click(document.querySelector('[data-tour="nav-TRADES"]') as HTMLElement);
      await screen.findByTestId('page-trades');

      expect(window.__VERDAXIS_NAV_METRICS__).toEqual([]);
      expect(sessionStorage.getItem('verdaxis_currentPage')).toBe('TRADES');
    });
  });

  it('announces one loading state while restoring a session and removes it when ready', async () => {
    authControl.current.isLoading = true;
    const { rerender } = renderApp('/app/home');

    const status = await screen.findByRole('status');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(status.textContent).toBe(i18n.t('loading'));
    expect(screen.queryByTestId('page-buyer-dashboard')).toBeNull();

    authControl.current.isLoading = false;
    rerender(buildApp('/app/home'));

    await screen.findByTestId('page-buyer-dashboard');
    expect(screen.queryByRole('status')).toBeNull();
  });

  describe('mobile Desk return after first role selection', () => {
    const startSetup = async (role: 'BUYER' | 'SUPPLIER', saved = Promise.resolve(Response.json({ role }))) => {
      const first = await screen.findByLabelText('First Name');
      const replace = vi.fn();
      vi.stubGlobal('location', { replace });
      vi.stubGlobal('fetch', vi.fn(() => saved));
      fireEvent.change(first, { target: { value: 'Test' } });
      fireEvent.change(screen.getByLabelText('Last Name'), { target: { value: 'Member' } });
      fireEvent.click(screen.getByRole('button', { name: new RegExp(role, 'i') }));
      fireEvent.submit(first.closest('form')!);
      return replace;
    };

    const submitProfile = async (role: 'BUYER' | 'SUPPLIER') => {
      const replace = await startSetup(role);
      await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
      return replace.mock.calls[0][0];
    };

    it('keeps only the alert through sign-in and a successful buyer setup', async () => {
      const entry = '/m/desk?event=alert-42&next=ignored#ignored';
      setRole('BUYER', false);
      const { rerender } = renderApp(entry);
      await waitFor(() => expect(currentPathname()).toBe('/login'));
      authControl.current = authControl.makeAuth(null);
      rerender(buildApp(entry));
      await waitFor(() => expect(currentPathname()).toBe('/onboarding'));
      expect(await submitProfile('BUYER')).toBe('/m/desk?event=alert-42');
    });

    it.each([
      ['/m/orders?event=ignore', '/m/orders'],
      ['/m/profile', '/m/profile'],
      ['/m/desk?event=invalid%26next%3Dother', '/m/desk'],
      ['/m/other', '/app'],
      ['/app/home', '/app'],
    ])('returns an authenticated supplier from %s to %s', async (entry, destination) => {
      authControl.current = authControl.makeAuth(null);
      renderApp(entry);
      expect(await submitProfile('SUPPLIER')).toBe(destination);
    });

    it('does not follow a previous workspace’s late success', async () => {
      authControl.current = authControl.makeAuth(null);
      const { rerender } = renderApp('/m/orders');
      let finish!: (response: Response) => void;
      const saved = new Promise<Response>(resolve => { finish = resolve; });
      const replace = await startSetup('BUYER', saved);
      expect(fetch).toHaveBeenCalledTimes(1);
      authControl.current = authControl.makeAuth(null, true, 'org-2');
      rerender(buildApp('/m/orders'));
      await act(async () => { finish(Response.json({ role: 'BUYER' })); });
      expect(replace).not.toHaveBeenCalled();
    });

    it.each([
      { userId: 'user-1', organizationId: 'org-1', deskTab: '//outside.example' },
      { userId: 'user-2', organizationId: 'org-1', deskTab: 'orders' },
      { userId: 'user-1', organizationId: 'org-2', deskTab: 'profile' },
      { from: { pathname: '/m/desk' } },
    ])('ignores untrusted or stale setup state %#', async state => {
      authControl.current = authControl.makeAuth(null);
      renderApp({ pathname: '/onboarding', state });
      expect(await submitProfile('BUYER')).toBe('/app');
    });
  });

  describe('login redirect', () => {
    it('does not mount the authenticated map on the login route', async () => {
      setRole('BUYER', false);
      renderApp('/login');
      await waitFor(() => expect(currentPathname()).toBe('/login'));
      expect(mapLifecycle.mounts).toBe(0);
      expect(screen.queryByTestId('persistent-map')).toBeNull();
    });

    it('returns to the denied deep link after authentication (auto-redirect site)', async () => {
      setRole('BUYER', false);
      const entry = '/app/m/bio-methanol/singapore/spot';
      const { rerender } = renderApp(entry);
      await waitFor(() => expect(currentPathname()).toBe('/login'));

      setRole('BUYER');
      // Fresh (structurally identical) elements so React re-renders the
      // tree without remounting the router.
      rerender(buildApp(entry));

      await waitFor(() => expect(currentPathname()).toBe('/app/m/bio-methanol/singapore/spot'));
      await waitFor(() => {
        expect(listAsksPaged).toHaveBeenCalledWith(expect.objectContaining({
          market_product: 'BIO_METHANOL',
          availability: 'SPOT',
        }), queryRead);
      });
    });

    it('returns to the denied page after form submit (post-submit site)', async () => {
      setRole('BUYER', false);
      authControl.current.login = async () => {
        setRole('BUYER');
      };
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ access_token: 'token-1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )));

      renderApp('/app/curve');
      await waitFor(() => expect(currentPathname()).toBe('/login'));

      const emailInput = await waitFor(() => {
        const node = document.querySelector('input[type="email"]');
        expect(node).toBeTruthy();
        return node as HTMLInputElement;
      });
      fireEvent.change(emailInput, { target: { value: 'user@example.com' } });
      fireEvent.change(document.querySelector('input[type="password"]') as HTMLInputElement, {
        target: { value: 'secret' },
      });
      fireEvent.submit(document.querySelector('form') as HTMLFormElement);

      await waitFor(() => expect(currentPathname()).toBe('/app/curve'));
      expect(await screen.findByTestId('page-curve')).toBeTruthy();
    });
  });
});
