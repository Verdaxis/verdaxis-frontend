import { LoadingScreen } from './components/LoadingScreen';
import { LazySkeleton, preloadSkeletons } from './components/skeleton/LazySkeleton';

import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { onboardingState } from './pages/onboardingReturn';
import { AbilitiesProvider } from './context/AbilitiesContext';
import { ThemeProvider } from './context/ThemeContext';
// Copilot removed per Gavin feedback — was unreliable and exposed API key in client bundle
import { NotificationProvider } from './context/NotificationContext';
import { TutorialProvider, useTutorial } from './context/TutorialContext';
import { MarketSupportProvider, useMarketSupport } from './context/MarketSupportContext';
import { defaultMarketSupportView } from './types/marketSupport';
import { useAnyAbilityAllowed } from './hooks/useAbilityDenial';
import { useScrollMemory } from './hooks/useScrollMemory';
import { ADMIN_ABILITY_IDS } from './types/abilities';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MobileDesktopGate } from './components/MobileDesktopGate';
import { ToastProvider } from './components/Toast';
import { AnalyticsProvider } from './components/AnalyticsProvider';
import { DeploymentUpdateNotice } from './components/DeploymentUpdateNotice';
import { RouteMetadata } from './components/RouteMetadata';
import { PublicMarketSync } from './components/PublicMarketSync';
import { analytics } from './services/analytics';
import type { Layout as DashboardShell } from './components/Layout';
import { ViewMode, Page, PAGE_SLUGS, Port, AvailabilityWindow } from './types';
import { readMarketplaceCurveTarget } from './utils/curveSelection';
import { MarketSlice, parseSlicePath, sliceToPath } from './utils/sliceUrl';
import { isOrderbookMarketProduct } from './utils/marketProduct';
import {
  cancelDashboardNavigation,
  recordDashboardNavigationStart,
  recordDashboardRouteCommit,
} from './utils/navigationPerformance';
import { PublicLayout } from './components/public/PublicLayout';
import LanguageRedirect from './components/public/LanguageRedirect';
import PublicLanguageWrapper from './components/public/PublicLanguageWrapper';
import LegacyRedirect from './components/public/LegacyRedirect';
import { useTranslation } from 'react-i18next';
import { EDUCATION_SLUGS } from './routeMetadata';
import { publicPageLoaders, type PreparedPublicPage } from './publicPageLoaders';
import { lazyWithRetry } from './utils/lazyWithRetry';

const loadBuyerMap = () => import('./components/BuyerMap').then((module) => ({ default: module.BuyerMap }));

const BuyerMap = lazyWithRetry(loadBuyerMap);

// Trade alerts (sounds, browser notifications, election between tabs) matter only
// to a signed-in user, so their code loads after sign-in, not with the public pages.
const loadTradeNotifier = () => import('./components/TradeNotifier').then((module) => ({ default: module.TradeNotifier }));
const TradeNotifier = lazyWithRetry(loadTradeNotifier, { notice: 'error.boundary.tradeAlerts' });

const SignedInTradeNotifier: React.FC = () => {
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated) return null;
  return <Suspense fallback={null}><TradeNotifier /></Suspense>;
};
const ProducerMapPage = lazyWithRetry(publicPageLoaders.producerMap);

// The sidebar order form opens only inside the dashboard, so the public pages
// never load it. It stays mounted after its first use.
const loadOrderPlaceModal = () => import('./components/OrderPlaceModal')
  .then((module) => ({ default: module.OrderPlaceModal }));
const OrderPlaceModal = lazyWithRetry(loadOrderPlaceModal);

// The mobile Desk (`/m/*`) and the desktop Desk launcher load only after sign-in.
const MobileDeskShell = lazyWithRetry(() => import('./features/desk/components/MobileDeskShell'));
const loadAccountDraftScope = () => import('./features/desk/components/DeskDraftScope')
  .then((module) => ({ default: module.AccountDraftScope }));
const AccountDraftScope = lazyWithRetry(loadAccountDraftScope);
const loadDeskLauncher = () => import('./features/desk/components/DeskLauncher')
  .then((module) => ({ default: module.DeskLauncher }));
const DeskLauncher = lazyWithRetry(loadDeskLauncher);

// react-joyride (and its react-floater / redux peers) is a heavy dependency
// for a tour that mounts only inside the dashboard, so it must not ride in the
// entry chunk. The lazy wrapper renders nothing until the chunk arrives, which
// is what the tour renders when it is not running anyway.
const loadGuidedTutorial = () => import('./components/GuidedTutorial').then((module) => ({ default: module.GuidedTutorial }));
const GuidedTutorial = lazyWithRetry(loadGuidedTutorial, { notice: 'error.boundary.loadTitle' });

// Bound on its own line, a loader keeps the module's component type — and with it the
// route's real prop types — through `React.lazy`. Inlining the loader in the
// `lazyWithRetry(...)` call makes the checker infer the component type from the props
// parameter instead, which widens it to `ComponentType<never>` and fails.
const loadBuyerDashboard = () => import('./components/CommandCenter').then((module) => ({ default: module.BuyerDashboard }));
const BuyerDashboard = lazyWithRetry(loadBuyerDashboard);
const loadSupplierDashboard = () => import('./components/CommandCenter').then((module) => ({ default: module.SupplierDashboard }));
const SupplierDashboard = lazyWithRetry(loadSupplierDashboard);
const loadSupplierQuotes = () => import('./components/SupplierQuotes').then((module) => ({ default: module.SupplierQuotes }));
const SupplierQuotes = lazyWithRetry(loadSupplierQuotes);
const loadTradeHistoryPage = () => import('./components/TradeHistoryPage').then((module) => ({ default: module.TradeHistoryPage }));
const TradeHistoryPage = lazyWithRetry(loadTradeHistoryPage);
const loadMarketplace = () => import('./components/Marketplace').then((module) => ({ default: module.Marketplace }));
const Marketplace = lazyWithRetry(loadMarketplace);
const loadWatchlistPage = () => import('./components/WatchlistPage').then((module) => ({ default: module.WatchlistPage }));
const WatchlistPage = lazyWithRetry(loadWatchlistPage);
const loadCompliance = () => import('./components/Compliance').then((module) => ({ default: module.Compliance }));
const Compliance = lazyWithRetry(loadCompliance);
const loadAdminDashboard = () => import('./components/admin/AdminDashboard').then((module) => ({ default: module.AdminDashboard }));
const AdminDashboard = lazyWithRetry(loadAdminDashboard);

// Route code loads when needed; reuse the existing deploy-safe chunk retry.
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'));
const RegisterPage = lazyWithRetry(() => import('./pages/RegisterPage'));
const loadInvitePage = () => import('./pages/InvitePage').then((module) => ({ default: module.InvitePage }));
const InvitePage = lazyWithRetry(loadInvitePage);
const ForgotPasswordPage = lazyWithRetry(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazyWithRetry(() => import('./pages/ResetPasswordPage'));
const AcceptInvitationPage = lazyWithRetry(() => import('./pages/AcceptInvitationPage'));
const ForcePasswordChangePage = lazyWithRetry(() => import('./pages/ForcePasswordChangePage'));
const MaintenancePage = lazyWithRetry(() => import('./pages/MaintenancePage'));
const loadOnboardingPage = () => import('./pages/OnboardingPage').then((module) => ({ default: module.OnboardingPage }));
const OnboardingPage = lazyWithRetry(loadOnboardingPage);
const CreateOrganizationPage = lazyWithRetry(() => import('./pages/CreateOrganizationPage'));
const VerifyEmailPage = lazyWithRetry(() => import('./pages/VerifyEmailPage'));
const KycPage = lazyWithRetry(() => import('./pages/KycPage'));
const loadDataAnalytics = () => import('./components/DataAnalytics').then((module) => ({ default: module.DataAnalytics }));
const DataAnalytics = lazyWithRetry(loadDataAnalytics);
const loadTraining = () => import('./components/Training').then((module) => ({ default: module.Training }));
const Training = lazyWithRetry(loadTraining);
const loadSettings = () => import('./components/Settings').then((module) => ({ default: module.Settings }));
const Settings = lazyWithRetry(loadSettings);
const loadForwardCurveWorkspace = () => import('./components/ForwardCurveWorkspace').then((module) => ({ default: module.ForwardCurveWorkspace }));
const ForwardCurveWorkspace = lazyWithRetry(loadForwardCurveWorkspace);
const LandingPage = lazyWithRetry(publicPageLoaders.landing);
const HowItWorksPage = lazyWithRetry(publicPageLoaders.howItWorks);
const FuelCoveragePage = lazyWithRetry(publicPageLoaders.fuelCoverage);
const ComplianceInfoPage = lazyWithRetry(publicPageLoaders.compliance);
const ProducerUseCasePage = lazyWithRetry(publicPageLoaders.producers);
const BuyerUseCasePage = lazyWithRetry(publicPageLoaders.buyers);
const TraderUseCasePage = lazyWithRetry(publicPageLoaders.traders);
const FinancierUseCasePage = lazyWithRetry(publicPageLoaders.financiers);
const GovernancePage = lazyWithRetry(publicPageLoaders.governance);
const PilotPage = lazyWithRetry(publicPageLoaders.pilot);
const EducationPage = lazyWithRetry(publicPageLoaders.education);
const PartnersPage = lazyWithRetry(publicPageLoaders.partners);
const EducationArticlePage = lazyWithRetry(publicPageLoaders.educationArticle);
const RoadmapPage = lazyWithRetry(publicPageLoaders.roadmap);
const EnergyCalculatorPage = lazyWithRetry(publicPageLoaders.energyCalculator);
const loadPartnerShowcasePage = () => import('./pages/public/PartnerShowcasePage').then((module) => ({ default: module.PartnerShowcasePage }));
const PartnerShowcasePage = lazyWithRetry(loadPartnerShowcasePage);
const loadPartnerLandingPage = () => import('./pages/public/PartnerLandingPage').then((module) => ({ default: module.PartnerLandingPage }));
const PartnerLandingPage = lazyWithRetry(loadPartnerLandingPage);
const PrivacyPage = lazyWithRetry(publicPageLoaders.privacy);
const TermsPage = lazyWithRetry(publicPageLoaders.terms);
const loadNotFoundPage = () => import('./pages/public/NotFoundPage').then((module) => ({ default: module.NotFoundPage }));
const NotFoundPage = lazyWithRetry(loadNotFoundPage);
const loadThankYouPage = () => import('./pages/public/ThankYouPage').then((module) => ({ default: module.ThankYouPage }));
const ThankYouPage = lazyWithRetry(loadThankYouPage);

/** Public pages scroll the window. Inside the app, Layout's main element scrolls. */
const WindowScroll: React.FC = () => {
  const { pathname } = useLocation();
  useScrollMemory(null, 'window', !pathname.startsWith('/app'));
  return null;
};

// Protected Route Wrapper
// Boot checks are usually fast; the oil drop appears only if one takes longer.
const BOOT_LOADING_DELAY_MS = 300;

const ProtectedRoute = ({ children }: { children: React.ReactElement }) => {
    const { user, isAuthenticated, isLoading, isBackendUnavailable, checkAuth } = useAuth();
    const location = useLocation();
    if (isBackendUnavailable) {
        return <MaintenancePage onRetry={checkAuth} isRetrying={isLoading} />;
    }

    if (isLoading) {
        return <LoadingScreen fullScreen delayMs={BOOT_LOADING_DELAY_MS} />;
    }

    if (!isAuthenticated) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    if (user?.must_change_password) {
        return <ForcePasswordChangePage />;
    }

    return children;
};

const BackendRequiredRoute = ({ children }: { children: React.ReactElement }) => {
    const { isBackendUnavailable, isLoading, checkAuth } = useAuth();

    if (isBackendUnavailable) {
        return <MaintenancePage onRetry={checkAuth} isRetrying={isLoading} />;
    }

    return children;
};

// Guard: Forces user to onboarding if profile is incomplete
const RequireProfile = ({ children }: { children: React.ReactElement }) => {
    const { user, isLoading } = useAuth();
    const location = useLocation();

    if (isLoading) return null;

    // If user exists (valid auth) but has no role, send to onboarding
    // check user.role is falsy or not in allowed roles
    if (user && !user.role) {
        return <Navigate to="/onboarding" state={onboardingState(user, location)} replace />;
    }

    return children;
};

// Guard: Forces user to create/join organization
const RequireOrganization = ({ children }: { children: React.ReactElement }) => {
    const { user, isLoading } = useAuth();

    if (isLoading) return null;

    if (user && user.role !== 'ADMIN' && !user.organization_id) {
        return <Navigate to="/create-organization" replace />;
    }

    return children;
};

// Guard: Prevents users with completed profile from accessing onboarding
const OnboardingGuard = ({ children }: { children: React.ReactElement }) => {
    const { user, isLoading } = useAuth();

    if (isLoading) return null;

    if (user && user.role) {
        return <Navigate to="/app" replace />;
    }

    return children;
};

const DASHBOARD_PAGES = new Set<Page>([
  'MAP',
  'MARKETPLACE',
  'COMPLIANCE',
  'TRAINING',
  'SETTINGS',
  'DASHBOARD',
  'QUOTES',
  'INVENTORY',
  'FORWARD_CURVE',
  'ANALYTICS',
  'ORDERBOOK',
  'DEMAND_FEED',
  'TRADES',
  'ADMIN',
  'WATCHLISTS',
  'DATA_ANALYTICS',
]);

const sanitizeDashboardPage = (page: string | null | undefined): Page => {
  if (!page) return 'DASHBOARD';
  if (page === 'ORDERBOOK') return 'MARKETPLACE';
  return DASHBOARD_PAGES.has(page as Page) ? page as Page : 'DASHBOARD';
};

interface DashboardLocationState {
  openOrderId?: string;
}

interface MarketplaceLocationState {
  initialPort?: Port;
}

interface DashboardOutletContext {
  viewMode: ViewMode;
  onNavigate: (page: Page) => void;
  onOpenSlice: (slice: MarketSlice) => void;
}

const useDashboard = () => useOutletContext<DashboardOutletContext>();

const pageToPath = (page: Page): string => `/app/${PAGE_SLUGS[sanitizeDashboardPage(page)]}`;

// Legacy Page value per route — feeds Sidebar active state, the
// <main data-dashboard-page> dogfood contract, and session persistence.
const pathToPage = (pathname: string): Page => {
  if (pathname.startsWith('/app/admin')) return 'ADMIN';
  if (pathname.startsWith('/app/m/')) return 'MARKETPLACE';
  switch (pathname.split('/')[2] ?? '') {
    case 'home': return 'DASHBOARD';
    case 'map': return 'MAP';
    case 'marketplace': return 'MARKETPLACE';
    case 'curve': return 'FORWARD_CURVE';
    case 'watchlist': return 'WATCHLISTS';
    case 'analytics': return 'DATA_ANALYTICS';
    case 'trades': return 'TRADES';
    case 'quotes': return 'QUOTES';
    case 'compliance': return 'COMPLIANCE';
    case 'training': return 'TRAINING';
    case 'settings': return 'SETTINGS';
    default: return 'DASHBOARD';
  }
};

const DashboardQueryProvider = lazy(() => import('./lib/query/QueryProvider').then(module => ({ default: module.QueryProvider })));

// The dashboard content Suspense keeps the app shell (sidebar/header) mounted;
// only the content area swaps to a skeleton shaped like the page being opened.
// `loading` is undefined while the real page chunk loads, so unknown routes
// fall back to the generic page skeleton.
const dashboardSkeleton = (loading: Page | undefined): React.ReactElement => {
    switch (loading) {
        case 'DASHBOARD': return <LazySkeleton name="commandCenter" />;
        case 'WATCHLISTS': return <LazySkeleton name="watchlist" />;
        case 'TRADES': return <LazySkeleton name="myTrades" />;
        default: return <LazySkeleton name="page" />;
    }
};

const DashboardRoute = lazyWithRetry(() => import('./components/Layout').then(({ Layout }) => ({
  default: () => <DashboardLayout Shell={Layout} />,
})));

const DashboardLayout: React.FC<{ Shell: typeof DashboardShell }> = ({ Shell }) => {
  const { user } = useAuth();
  const { context, isLoading: isMarketSupportLoading } = useMarketSupport();
  const { isRunning: isTutorialRunning } = useTutorial();
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation('common');
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = sessionStorage.getItem('verdaxis_viewMode');
    return (saved as ViewMode) || (user?.role === 'SUPPLIER' ? 'SUPPLIER' : 'BUYER');
  });
  const [sidebarModalSide, setSidebarModalSide] = useState<'BID' | 'ASK' | null>(null);
  const [orderModalLoaded, setOrderModalLoaded] = useState(false);
  const [velaOpen, setVelaOpen] = useState(false);
  const [visitedMapScope, setVisitedMapScope] = useState<string | null>(null);
  const initializedSupportContext = useRef<string | null>(null);

  const effectiveViewMode: ViewMode = viewMode;

  useEffect(() => {
    if (!context) {
      initializedSupportContext.current = null;
      return;
    }
    if (initializedSupportContext.current === context.id) return;
    initializedSupportContext.current = context.id;

    const defaultView = defaultMarketSupportView(context.organization.type);
    if (!defaultView) return;
    setViewMode(defaultView);
    sessionStorage.setItem('verdaxis_viewMode', defaultView);
  }, [context]);

  useEffect(() => {
    if (context && location.pathname.startsWith('/app/admin')) {
      navigate('/app/home', { replace: true });
    }
  }, [context, location.pathname, navigate]);

  // Bare /app only redirects; it must not clobber the stored page the
  // index redirect is about to restore, and it is not a navigation.
  const isBareAppPath = location.pathname === '/app' || location.pathname === '/app/';
  const currentPage = pathToPage(location.pathname);
  const sliceSegments = location.pathname.startsWith('/app/m/') ? location.pathname.split('/').slice(3) : [];
  const sidebarMarketSlice = parseSlicePath(sliceSegments[0], sliceSegments[1], sliceSegments[2]);
  const isMapActive = !isBareAppPath && currentPage === 'MAP';
  const dashboardScopeKey = `${user?.id ?? 'account'}:${user?.organization_id ?? 'no-organization'}:${context?.id ?? 'direct'}`;
  const shouldRenderMap = isMapActive || visitedMapScope === dashboardScopeKey;

  useEffect(() => {
    if (isMapActive) setVisitedMapScope(dashboardScopeKey);
  }, [isMapActive, dashboardScopeKey]);

  useEffect(() => () => cancelDashboardNavigation(), []);

  // Fetch the skeleton chunk ahead of the first route change.
  useEffect(() => { preloadSkeletons(); }, []);

  // Session persistence: the sole writer of the legacy Page value.
  useEffect(() => {
    if (isBareAppPath) return;
    sessionStorage.setItem('verdaxis_currentPage', currentPage);
  }, [currentPage, isBareAppPath]);

  // Nav metrics: a single passive observer around the route commit covers
  // sidebar clicks, adapter navigations, deep links, and back/forward.
  const previousPageRef = useRef<Page | null>(null);
  useEffect(() => {
    if (isBareAppPath) return;
    const previousPage = previousPageRef.current;
    previousPageRef.current = currentPage;
    if (previousPage === null || previousPage === currentPage) return;
    recordDashboardNavigationStart(previousPage, currentPage, effectiveViewMode);
    recordDashboardRouteCommit(currentPage, effectiveViewMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveViewMode, location.pathname]);

  const handleSwitchView = (mode: ViewMode) => {
    setViewMode(mode);
    sessionStorage.setItem('verdaxis_viewMode', mode);
    navigate('/app/home');
  };

  const handleNavigate = (page: Page, market?: Partial<MarketSlice>) => {
    const destination = sanitizeDashboardPage(page);
    analytics.track('platform_navigation', { destination: PAGE_SLUGS[destination], view_mode: effectiveViewMode });
    recordDashboardNavigationStart(currentPage, destination, effectiveViewMode);
    const path = pageToPath(destination);
    // The page that is already open adds no second entry for Back.
    const selection = destination === 'FORWARD_CURVE' ? market ?? sidebarMarketSlice ?? readMarketplaceCurveTarget() : null;
    navigate(path, {
      replace: path === location.pathname + location.search,
      state: selection ? { curve: selection } : destination === 'MAP' && market ? { map: market } : null,
    });
  };

  const handleOpenSlice = (slice: MarketSlice) => {
    recordDashboardNavigationStart(currentPage, 'MARKETPLACE', effectiveViewMode);
    navigate(sliceToPath(slice));
  };

  const handleOpenOrderbook = (slice: MarketSlice) => {
    recordDashboardNavigationStart(currentPage, 'MARKETPLACE', effectiveViewMode);
    navigate(`${sliceToPath(slice)}?view=orderbook`);
  };

  const openMarketplaceAtPort = (port: Port) => {
    recordDashboardNavigationStart(currentPage, 'MARKETPLACE', effectiveViewMode);
    navigate('/app/marketplace', { state: { initialPort: port } satisfies MarketplaceLocationState });
  };

  const outletContext: DashboardOutletContext = {
    viewMode: effectiveViewMode,
    onNavigate: handleNavigate,
    onOpenSlice: handleOpenSlice,
  };

  // A marketplace product deep link preselects that product in the sidebar order modal.
  const marketplaceDeepLinkProduct = new URLSearchParams(location.search).get('product');
  const sidebarPrefillProduct = sidebarMarketSlice?.product
    ?? (currentPage === 'MARKETPLACE' && isOrderbookMarketProduct(marketplaceDeepLinkProduct)
      ? marketplaceDeepLinkProduct : undefined);

  if (isMarketSupportLoading) {
    return <LoadingScreen fullScreen label={t('marketSupport.restoring')} delayMs={BOOT_LOADING_DELAY_MS} />;
  }

  return (
    <Shell
      // The Desk acts only for the signed-in user, never in an assisted workspace.
      headerAction={!context && <Suspense fallback={null}><DeskLauncher key={`${dashboardScopeKey}:${user?.role}`} onNavigate={handleNavigate} onOpenMarket={handleOpenOrderbook} onOpenChange={setVelaOpen} /></Suspense>}
      sideOpen={velaOpen}
      viewMode={effectiveViewMode}
      onSwitchView={handleSwitchView}
      currentPage={currentPage}
      onNavigate={handleNavigate}
      onPrimaryAction={() => {
        setOrderModalLoaded(true);
        setSidebarModalSide(effectiveViewMode === 'BUYER' ? 'BID' : 'ASK');
      }}
    >
      {/* The tour library loads when a tour starts, never on first paint. The
          tour renders nothing until `isRunning`, so gating on it is invisible. */}
      {isTutorialRunning && !context && (
        <Suspense fallback={null}>
          <GuidedTutorial viewMode={effectiveViewMode} />
        </Suspense>
      )}
      {shouldRenderMap && (
        <div
          className="h-full"
          data-testid="persistent-map"
          hidden={!isMapActive}
          inert={!isMapActive}
          aria-hidden={!isMapActive}
        >
          <ErrorBoundary key={dashboardScopeKey}>
            <Suspense fallback={<LazySkeleton name="buyerMap" />}>
              <BuyerMap
                active={isMapActive}
                besideVela={velaOpen}
                mapRequest={isMapActive && location.state?.map
                  ? { key: location.key, product: location.state.map.product, port: location.state.map.port }
                  : undefined}
                onPortSelect={openMarketplaceAtPort}
                onNavigate={handleNavigate}
                onOrderClick={openMarketplaceAtPort}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}
      {!isMapActive && (
        <ErrorBoundary key={dashboardScopeKey}>
          <Suspense fallback={dashboardSkeleton(currentPage)}>
            <Outlet context={outletContext} />
          </Suspense>
        </ErrorBoundary>
      )}
      {orderModalLoaded && (
        <Suspense fallback={null}>
          <OrderPlaceModal
            isOpen={sidebarModalSide !== null}
            onClose={() => setSidebarModalSide(null)}
            side={sidebarModalSide || 'BID'}
            prefillMarketProduct={sidebarPrefillProduct}
            prefillRegion={sidebarMarketSlice?.port}
            prefillAvailabilityWindow={sidebarMarketSlice?.window}
          />
        </Suspense>
      )}
    </Shell>
  );
};

// /app bare entry: restore the last page (legacy Page value in
// sessionStorage, sanitized: ORDERBOOK→marketplace, INVENTORY/junk→home).
const DashboardIndexRedirect: React.FC = () => {
  const page = sanitizeDashboardPage(sessionStorage.getItem('verdaxis_currentPage'));
  return <Navigate to={pageToPath(page)} replace />;
};

const HomeRoute: React.FC = () => {
  const { viewMode, onNavigate, onOpenSlice } = useDashboard();
  const { user } = useAuth();
  const { context } = useMarketSupport();
  const location = useLocation();
  const openOrderId = (location.state as DashboardLocationState | null)?.openOrderId;
  const dashboardScopeKey = `${user?.id ?? 'account'}:${context?.id ?? user?.organization_id ?? 'real-account'}`;

  return viewMode === 'SUPPLIER'
    ? <SupplierDashboard key={`${dashboardScopeKey}:${user?.role}`} onNavigate={onNavigate} onOpenSlice={onOpenSlice} openOrderId={openOrderId} />
    : <BuyerDashboard key={`${dashboardScopeKey}:${user?.role}`} onNavigate={onNavigate} onOpenSlice={onOpenSlice} openOrderId={openOrderId} />;
};

const MarketplaceRoute: React.FC = () => {
  const { viewMode } = useDashboard();
  const location = useLocation();
  const params = useParams();

  const isSlicePath = params.product !== undefined;
  const slice = isSlicePath ? parseSlicePath(params.product, params.port, params.window) : null;
  if (isSlicePath && !slice) {
    return <Navigate to="/app/marketplace" replace />;
  }

  const initialPort = (location.state as MarketplaceLocationState | null)?.initialPort ?? null;
  return <Marketplace initialPort={initialPort} viewMode={viewMode} initialSlice={slice} />;
};

const CurveRoute: React.FC = () => {
  const { onNavigate, onOpenSlice } = useDashboard();
  const location = useLocation();
  const curve = (location.state as { curve?: Partial<MarketSlice> } | null)?.curve;
  return <ForwardCurveWorkspace key={location.key} initialMarket={curve} onNavigate={onNavigate} onOpenSlice={onOpenSlice} />;
};

const AnalyticsRoute: React.FC = () => {
  return <DataAnalytics />;
};

const QuotesRoute: React.FC = () => {
  const { viewMode } = useDashboard();
  if (viewMode !== 'SUPPLIER') return <Navigate to="/app/home" replace />;
  return <SupplierQuotes />;
};

const ComplianceRoute: React.FC = () => {
  const { viewMode } = useDashboard();
  if (viewMode !== 'BUYER') return <Navigate to="/app/home" replace />;
  return <Compliance />;
};

const TrainingRoute: React.FC = () => {
  const { viewMode } = useDashboard();
  if (viewMode !== 'BUYER') return <Navigate to="/app/home" replace />;
  return <Training />;
};

const SettingsRoute: React.FC = () => {
  const { viewMode } = useDashboard();
  const { isActive } = useMarketSupport();
  if (isActive) return <Navigate to="/app/home" replace />;
  return <Settings viewMode={viewMode} />;
};

// Only a signed-in workspace can offer the mobile conversation. Keep the
// capability request out of the desktop path and out of assisted sessions.
const WorkspaceGate: React.FC<React.PropsWithChildren> = ({ children }) => {
  const { user } = useAuth();
  const { context, isLoading, isActive } = useMarketSupport();
  const owner = !context && !isActive && !isLoading && user?.organization_id
    && (user.role === 'BUYER' || user.role === 'SUPPLIER')
    ? JSON.stringify([user.id, user.organization_id, user.role]) : undefined;
  return <MobileDesktopGate deskOwner={owner}>{children}</MobileDesktopGate>;
};

const SupportRestrictedRoute: React.FC<{ children: React.ReactElement }> = ({ children }) => {
  const { isActive } = useMarketSupport();
  return isActive ? <Navigate to="/app/home" replace /> : children;
};

const AdminRoute: React.FC = () => {
  const { user } = useAuth();
  const { isActive } = useMarketSupport();
  // Server abilities decide when they are known; the role check is the fallback.
  const canUseAdmin = useAnyAbilityAllowed(ADMIN_ABILITY_IDS) ?? user?.role === 'ADMIN';
  if (!canUseAdmin) return <Navigate to="/app/home" replace />;
  if (isActive) return <Navigate to="/app/home" replace />;
  return <AdminDashboard />;
};

const FuelCoverageRoute: React.FC = () => {
  const { sector } = useParams<{ sector?: string }>();
  if (sector && !['maritime', 'aviation', 'land'].includes(sector)) return <NotFoundPage />;
  return <FuelCoveragePage />;
};

const EducationArticleRoute: React.FC = () => {
  const { slug } = useParams<{ slug?: string }>();
  if (!slug || !EDUCATION_SLUGS.includes(slug as (typeof EDUCATION_SLUGS)[number])) return <NotFoundPage />;
  return <EducationArticlePage />;
};

// Exported for route-level tests: everything inside the router, without
// the BrowserRouter/provider shell.
interface AppProps {
  initialPublicPage?: PreparedPublicPage;
}

export const AppRoutes: React.FC<AppProps> = ({ initialPublicPage }) => {
  const { pathname } = useLocation();
  const InitialPublicPage = initialPublicPage?.pathname === pathname ? initialPublicPage.Component : undefined;
  const publicPage = (fallback: React.ReactElement) => InitialPublicPage ? <InitialPublicPage /> : fallback;
  return (
                <Suspense fallback={<LazySkeleton name="publicPage" />}>
                <Routes>
                    {/* Auth routes */}
                    <Route path="/login" element={<BackendRequiredRoute><LoginPage /></BackendRequiredRoute>} />
                    <Route path="/register" element={<BackendRequiredRoute><RegisterPage /></BackendRequiredRoute>} />
                    <Route path="/invite/:code" element={<BackendRequiredRoute><InvitePage /></BackendRequiredRoute>} />
                    <Route path="/invite" element={<Navigate to="/register" replace />} />
                    <Route path="/verify-email" element={<BackendRequiredRoute><VerifyEmailPage /></BackendRequiredRoute>} />
                    <Route path="/forgot-password" element={<BackendRequiredRoute><ForgotPasswordPage /></BackendRequiredRoute>} />
                    <Route path="/reset-password" element={<BackendRequiredRoute><ResetPasswordPage /></BackendRequiredRoute>} />
                    <Route path="/accept-invite" element={<BackendRequiredRoute><AcceptInvitationPage /></BackendRequiredRoute>} />
                    <Route path="/thank-you" element={<ThankYouPage />} />

                    {/* Root → detect language → redirect */}
                    <Route path="/" element={<LanguageRedirect />} />

                    {/* Public pages under /:lang */}
                    <Route path="/:lang" element={<PublicLanguageWrapper invalidLanguageElement={<NotFoundPage />} />}>
                      <Route element={<PublicLayout />}>
                        <Route index element={publicPage(<LandingPage />)} />
                        <Route path="how-it-works" element={publicPage(<HowItWorksPage />)} />
                        <Route path="fuels" element={publicPage(<FuelCoverageRoute />)} />
                        <Route path="fuels/:sector" element={publicPage(<FuelCoverageRoute />)} />
                        <Route path="compliance" element={publicPage(<ComplianceInfoPage />)} />
                        <Route path="for-producers" element={publicPage(<ProducerUseCasePage />)} />
                        <Route path="for-buyers" element={publicPage(<BuyerUseCasePage />)} />
                        <Route path="for-traders" element={publicPage(<TraderUseCasePage />)} />
                        <Route path="for-financiers" element={publicPage(<FinancierUseCasePage />)} />
                        <Route path="governance" element={publicPage(<GovernancePage />)} />
                        <Route path="pilot" element={publicPage(<PilotPage />)} />
                        <Route path="partners" element={publicPage(<PartnersPage />)} />
                        <Route path="partners/:slug" element={<PartnerLandingPage />} />
                        <Route path="education" element={publicPage(<EducationPage />)} />
                        <Route path="education/:slug" element={publicPage(<EducationArticleRoute />)} />
                        <Route path="roadmap" element={publicPage(<RoadmapPage />)} />
                        <Route path="tools/energy-calculator" element={publicPage(<EnergyCalculatorPage />)} />
                        <Route path="map/producers" element={publicPage(<ProducerMapPage />)} />
                        <Route path="privacy" element={publicPage(<PrivacyPage />)} />
                        <Route path="terms" element={publicPage(<TermsPage />)} />
                        <Route path="*" element={<NotFoundPage />} />
                      </Route>
                    </Route>

                    {/* Legacy redirects for old un-prefixed URLs */}
                    <Route path="/how-it-works" element={<LegacyRedirect />} />
                    <Route path="/fuels/*" element={<LegacyRedirect />} />
                    <Route path="/compliance" element={<LegacyRedirect />} />
                    <Route path="/for-producers" element={<LegacyRedirect />} />
                    <Route path="/for-buyers" element={<LegacyRedirect />} />
                    <Route path="/for-traders" element={<LegacyRedirect />} />
                    <Route path="/for-financiers" element={<LegacyRedirect />} />
                    <Route path="/governance" element={<LegacyRedirect />} />
                    <Route path="/pilot" element={<LegacyRedirect />} />
                    <Route path="/partners/*" element={<LegacyRedirect />} />
                    <Route path="/education/*" element={<LegacyRedirect />} />
                    <Route path="/roadmap" element={<LegacyRedirect />} />
                    <Route path="/tools/*" element={<LegacyRedirect />} />
                    <Route path="/map/*" element={<LegacyRedirect />} />
                    <Route path="/privacy" element={<LegacyRedirect />} />
                    <Route path="/terms" element={<LegacyRedirect />} />

                    {/* partners-preview remains unprefixed (special showcase) */}
                    <Route path="/partners-preview" element={<PartnerShowcasePage />} />

                    {/* Authenticated routes */}
                    <Route path="/onboarding" element={
                        <ProtectedRoute>
                            <OnboardingGuard>
                                <OnboardingPage />
                            </OnboardingGuard>
                        </ProtectedRoute>
                    } />

                    <Route path="/create-organization" element={<BackendRequiredRoute><CreateOrganizationPage /></BackendRequiredRoute>} />

                    <Route path="/kyc" element={
                        <ProtectedRoute>
                            <KycPage />
                        </ProtectedRoute>
                    } />

                    {/* The Desk service worker controls `/m/` only, so a bare `/m` (and the
                        `/m/` root) go to the Desk tab inside that scope. `/map/*` is a separate route. */}
                    <Route path="/m" element={<Navigate to="/m/desk" replace />} />
                    {/* The mobile Desk is built for phones, so the desktop-only gate does not wrap it. */}
                    <Route path="/m/*" element={
                        <ProtectedRoute>
                            <RequireOrganization>
                                <RequireProfile>
                                    <SupportRestrictedRoute>
                                        <AccountDraftScope><MobileDeskShell /></AccountDraftScope>
                                    </SupportRestrictedRoute>
                                </RequireProfile>
                            </RequireOrganization>
                        </ProtectedRoute>
                    } />

                    <Route path="/app" element={
                        <ProtectedRoute>
                            <RequireOrganization>
                                <RequireProfile>
                                    <AccountDraftScope>
                                        <WorkspaceGate>
                                            <Suspense fallback={<LazySkeleton name="page" />}>
                                                <DashboardQueryProvider><DashboardRoute /></DashboardQueryProvider>
                                            </Suspense>
                                        </WorkspaceGate>
                                    </AccountDraftScope>
                                </RequireProfile>
                            </RequireOrganization>
                        </ProtectedRoute>
                    }>
                        <Route index element={<DashboardIndexRedirect />} />
                        <Route path="home" element={<HomeRoute />} />
                        <Route path="map" element={<></>} />
                        <Route path="marketplace" element={<MarketplaceRoute />} />
                        <Route path="m/:product/:port/:window" element={<MarketplaceRoute />} />
                        <Route path="curve" element={<CurveRoute />} />
                        <Route path="watchlist" element={<SupportRestrictedRoute><WatchlistPage /></SupportRestrictedRoute>} />
                        <Route path="analytics" element={<AnalyticsRoute />} />
                        <Route path="trades" element={<SupportRestrictedRoute><TradeHistoryPage /></SupportRestrictedRoute>} />
                        <Route path="quotes" element={<QuotesRoute />} />
                        <Route path="compliance" element={<ComplianceRoute />} />
                        <Route path="training" element={<TrainingRoute />} />
                        <Route path="settings" element={<SettingsRoute />} />
                        <Route path="admin/*" element={<AdminRoute />} />
                        <Route path="*" element={<NotFoundPage />} />
                    </Route>
                    <Route path="/admin/*" element={<Navigate to="/app/admin" replace />} />

                    {/* Fallback */}
                    <Route element={<PublicLayout />}>
                      <Route path="*" element={<NotFoundPage />} />
                    </Route>
                </Routes>
                </Suspense>
  );
};

const App: React.FC<AppProps> = ({ initialPublicPage }) => {
  return (
    <ErrorBoundary>
    <ThemeProvider>
      <AuthProvider>
        <AbilitiesProvider>
        <MarketSupportProvider>
        <ToastProvider>
        <NotificationProvider>
            <TutorialProvider>
            <BrowserRouter>
                <AnalyticsProvider>
                <RouteMetadata />
                <PublicMarketSync />
                <SignedInTradeNotifier />
                <WindowScroll />
                <DeploymentUpdateNotice />
                <AppRoutes initialPublicPage={initialPublicPage} />
                </AnalyticsProvider>
            </BrowserRouter>
        </TutorialProvider>
        </NotificationProvider>
        </ToastProvider>
        </MarketSupportProvider>
        </AbilitiesProvider>
      </AuthProvider>
    </ThemeProvider>
    </ErrorBoundary>
  );
};

export default App;
