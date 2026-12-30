import { LazySkeleton } from './skeleton/LazySkeleton';
import { useNavigate } from 'react-router-dom';
import React, { useId, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { PanelRightOpen, TrendingUp, History, BarChart3, Anchor, Layers, Shield, Fuel, LocateFixed } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Port, Page, AggregatedOrderbook, MapCompactMarket, Product, DeliveryPoint } from '../types';
import { DemoBadge } from './ui/DemoBadge';
import { InfoTip } from './ui/InfoTip';
import { Tooltip } from './ui/Tooltip';
import { IntelligencePanel } from './map/IntelligencePanel';
import { MarketWatchTicker } from './map/MarketWatchTicker';
import { api } from '../services/api';
import { VerdaxisSelect } from './ui/VerdaxisSelect';
import { MapLegend } from './map/MapLegend';
import { useNamespace } from '../hooks/useNamespace';
import { useTheme } from '../context/ThemeContext';
import { computePortMarketData, EMPTY_PORT_MARKET, getMarketProductMapPorts, marketSource, PortMarketData } from '../utils/buyerMapMarket';
import { resolveApprovedMapPorts } from '../utils/marketPorts';
import { PORTS as APPROVED_MAP_PORTS } from '../data';
import { ACTIVE_MARKETPLACE_PRODUCT_OPTIONS } from '../utils/marketProducts';
import { publishMapSelection } from '../utils/curveSelection';
import { sliceToPath } from '../utils/sliceUrl';
import { isOrderbookMarketProduct } from '../utils/marketProduct';
import { getBiofuelSpecification } from '../utils/biofuelSpecification';
import { useDashboardContentReady } from '../hooks/useDashboardContentReady';
import { usePublicMarketRefresh } from '../hooks/usePublicMarketRefresh';
import { loadEcaLayers, type EcaLayersModule } from '../map/loadEcaLayers';
import { isWebGLUnavailableError } from '../map/webglSupport';
import { WebGLHelp } from './map/WebGLHelp';
import type {
    BasicInitialView,
    BasicMapCamera,
    BasicPortMarker,
    BasicVesselMarker,
    LngLatCorners,
} from './map/BasicMarketMap';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { loadEcaZoneCollection, type EcaZoneFeatureCollection } from '../data/secaZones';
import {
    calculateHeading,
    getPortRadius,
    getSpreadColor,
    portPopupHtml,
    portTooltipHtml,
    vesselColor,
    vesselTooltipHtml,
} from './map/mapMarkup';

// Leaflet loads only for the basic map (no WebGL), so it never weighs on
// the full map's first load.
const BasicMarketMap = lazyWithRetry(() => import('./map/BasicMarketMap').then(module => ({ default: module.BasicMarketMap })));

function boundsOf(visiblePorts: Port[]): LngLatCorners | undefined {
    if (!visiblePorts.length) return undefined;
    return [
        [Math.min(...visiblePorts.map(port => port.location.lng)), Math.min(...visiblePorts.map(port => port.location.lat))],
        [Math.max(...visiblePorts.map(port => port.location.lng)), Math.max(...visiblePorts.map(port => port.location.lat))],
    ];
}

interface BuyerMapProps {
    active?: boolean;
    /** True while the side Vela panel shares the screen with the map. */
    besideVela?: boolean;
    mapRequest?: { key: string; product?: string; port?: string };
    onPortSelect: (port: Port) => void;
    onNavigate: (page: Page) => void;
    onOrderClick?: (port: Port) => void;
}

// Camera moves shared by the full map and the basic map (Mapbox zoom levels).
const PORT_FIT_MAX_ZOOM = 3.6;
const CAMERA_MOVE_MS = 700;
const EUROPE_ECA_BOUNDS: LngLatCorners = [[-11, 29], [37, 67]];
const EUROPE_ECA_MOVE_MS = 850;

const normalizeMarketLocation = (value?: string | null) => (value ?? '').trim().toLowerCase();
const resolveApprovedPortName = (
    approvedLocations: Map<string, string>,
    deliveryPointId?: string | null,
    deliveryPointName?: string | null,
) => [deliveryPointId, deliveryPointName]
    .map(value => approvedLocations.get(normalizeMarketLocation(value)))
    .find((value): value is string => Boolean(value));
const MAP_UI_LOCALES = {
    en: {
        'AttributionControl.ToggleAttribution': 'Toggle attribution',
        'AttributionControl.MapFeedback': 'Map feedback',
        'NavigationControl.ZoomIn': 'Zoom in',
        'NavigationControl.ZoomOut': 'Zoom out',
        'NavigationControl.ResetBearing': 'Reset north',
    },
    zh: {
        'AttributionControl.ToggleAttribution': '切换地图版权信息',
        'AttributionControl.MapFeedback': '地图反馈',
        'NavigationControl.ZoomIn': '放大',
        'NavigationControl.ZoomOut': '缩小',
        'NavigationControl.ResetBearing': '恢复正北方向',
    },
} as const;

interface LayerSwitchProps {
    checked: boolean;
    description: string;
    label: string;
    onChange: () => void;
    children: React.ReactNode;
}

const LayerSwitch: React.FC<LayerSwitchProps> = ({ checked, description, label, onChange, children }) => {
    const tipId = useId();
    return <div className="flex items-center gap-1">
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-describedby={tipId}
            onClick={onChange}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-700"
        >
            <span className="text-slate-400">{children}</span>
            <span className="min-w-0 flex-1 text-xs font-bold text-slate-700 dark:text-slate-200">{label}</span>
            <span
                aria-hidden="true"
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                    checked ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                }`}
            >
                <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
                        checked ? 'translate-x-[18px]' : 'translate-x-0.5'
                    }`}
                />
            </span>
        </button>
        <InfoTip about={label} id={tipId}>{description}</InfoTip>
    </div>;
};

type MapRecentAsk = Awaited<ReturnType<typeof api.orderbook.compactMapSummary>>['recent_asks'][number];

export const BuyerMap: React.FC<BuyerMapProps> = ({ active = true, besideVela = false, mapRequest, onPortSelect, onNavigate, onOrderClick }) => {
    const navigate = useNavigate();
    const { t, ready } = useNamespace('dashboard');
    const { i18n } = useTranslation();
    const mapLanguage = (i18n.resolvedLanguage || i18n.language).toLowerCase().split('-')[0] === 'zh' ? 'zh' : 'en';
    const mapLocale = MAP_UI_LOCALES[mapLanguage];
    const translateRef = useRef(t);
    translateRef.current = t;
    const { theme } = useTheme();
    const [ports, setPorts] = useState<Port[]>(() => resolveApprovedMapPorts(APPROVED_MAP_PORTS, [], []));
    const [portsReady, setPortsReady] = useState(false);
    const [appliedKey, setAppliedKey] = useState<string>();
    const [unavailable, setUnavailable] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [selectedPortId, setSelectedPortId] = useState<string | null>(null);
    // The insights panel folds away while Vela shares the screen with the map.
    // Each layout keeps the user's own choice.
    const [panelOpenIn, setPanelOpenIn] = useState({ alone: true, besideVela: false });
    const layout = besideVela ? 'besideVela' : 'alone';
    const isPanelOpen = panelOpenIn[layout];
    // Map listeners outlive React renders. Read the current layout.
    const layoutRef = useRef<keyof typeof panelOpenIn>(layout);
    layoutRef.current = layout;
    const setIsPanelOpen = useCallback((open: boolean) => {
        const changedLayout = layoutRef.current;
        setPanelOpenIn(current => ({ ...current, [changedLayout]: open }));
    }, []);
    const showInsightsButton = useRef<HTMLButtonElement>(null);
    // Only the panel's own close button moves focus. An automatic fold must not
    // take the focus from Vela's message box.
    const closedByUser = useRef(false);
    useEffect(() => {
        if (!isPanelOpen && closedByUser.current) showInsightsButton.current?.focus();
        closedByUser.current = false;
    }, [isPanelOpen]);
    const closePanel = () => {
        closedByUser.current = true;
        setIsPanelOpen(false);
    };
    const [showMarketWatch, setShowMarketWatch] = useState(true);
    const [showMarketWidgets, setShowMarketWidgets] = useState(true);
    const [showSecaZones, setShowSecaZones] = useState(true);
    const [isLayersMenuOpen, setIsLayersMenuOpen] = useState(false);
    const [recentAsks, setRecentAsks] = useState<MapRecentAsk[]>([]);
    const [compactMarkets, setCompactMarkets] = useState<MapCompactMarket[]>([]);
    const [demoGroups, setDemoGroups] = useState<AggregatedOrderbook[]>([]);
    const [selectedProduct, setSelectedProduct] = useState<string | undefined>(undefined);
    const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
    const [catalogPoints, setCatalogPoints] = useState<DeliveryPoint[]>([]);
    const visiblePorts = useMemo(
        () => getMarketProductMapPorts(selectedProduct, catalogProducts, catalogPoints, ports),
        [selectedProduct, catalogProducts, catalogPoints, ports],
    );
    const selectedProductRef = useRef(selectedProduct);
    selectedProductRef.current = selectedProduct;

    const [mapStyleLoaded, setMapStyleLoaded] = useState(false);
    const [mapCreated, setMapCreated] = useState(false);
    const [marketSummaryReady, setMarketSummaryReady] = useState(false);
    const [marketDataError, setMarketDataError] = useState(false);
    const [ecaOverlayError, setEcaOverlayError] = useState(false);
    const [webglUnavailable, setWebglUnavailable] = useState(false);
    // Without WebGL the map runs in basic mode (Leaflet); these feed it.
    const basicCameraRef = useRef<BasicMapCamera | null>(null);
    const [basicEcaZones, setBasicEcaZones] = useState<EcaZoneFeatureCollection | null>(null);
    const [basicVessels, setBasicVessels] = useState<BasicVesselMarker[]>([]);
    const [showWebglHelp, setShowWebglHelp] = useState(false);

    const mapContainer = useRef<HTMLDivElement>(null);
    // The map's area; the full map and the basic map both fill it.
    const mapAreaRef = useRef<HTMLDivElement>(null);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const mapRef = useRef<mapboxgl.Map | null>(null);
    const popupRef = useRef<mapboxgl.Popup | null>(null);
    const layersMenuRef = useRef<HTMLDivElement>(null);
    const isDark = theme === 'dark' || (theme === 'system' && document.documentElement.classList.contains('dark'));

    const portHandlersInstalledRef = useRef(false);
    const vesselHandlersInstalledRef = useRef(false);
    const currentStyleRef = useRef<string | null>(null);
    const currentLanguageRef = useRef<string | null>(null);
    const languageIdleHandlerRef = useRef<(() => void) | null>(null);
    const ecaLayersRef = useRef<EcaLayersModule | null>(null);
    const marketLifecycleEpochRef = useRef(0);
    const latestStartedMarketRequestRef = useRef(0);
    const latestAppliedMarketRequestRef = useRef(0);
    const hasActivatedRef = useRef(false);
    const portsRef = useRef(ports);
    portsRef.current = ports;
    const isDarkRef = useRef(isDark);
    isDarkRef.current = isDark;
    const showSecaZonesRef = useRef(showSecaZones);
    showSecaZonesRef.current = showSecaZones;

    useDashboardContentReady('MAP', active && mapStyleLoaded && marketSummaryReady);

    // Approved fallback ports let the map render while live reference data loads.
    const portsRequestRef = useRef(0);
    const referenceDataRef = useRef<{ ports: Port[]; points: DeliveryPoint[]; products: Product[] }>({ ports: [], points: [], products: [] });
    const fetchPorts = useCallback(async () => {
        const requestId = ++portsRequestRef.current;
        setLoadError(false);
        try {
            const [portsResult, pointsResult, productsResult] = await Promise.allSettled([
                api.ports.list(),
                api.catalog.deliveryPoints(),
                api.catalog.products(),
            ]);
            if (requestId !== portsRequestRef.current) return;
            // A retry keeps what an earlier request already loaded.
            const loaded = referenceDataRef.current;
            if (portsResult.status === 'fulfilled') loaded.ports = portsResult.value;
            if (pointsResult.status === 'fulfilled') loaded.points = pointsResult.value;
            if (productsResult.status === 'fulfilled') loaded.products = productsResult.value;
            setPorts(resolveApprovedMapPorts(APPROVED_MAP_PORTS, loaded.ports, loaded.points));
            setCatalogPoints(loaded.points);
            setCatalogProducts(loaded.products);
            if ([portsResult, pointsResult, productsResult].some(result => result.status === 'rejected')) {
                setLoadError(true);
            }
        } catch (e) {
            console.error("Failed to load map data", e);
            if (requestId === portsRequestRef.current) setLoadError(true);
        } finally {
            if (requestId === portsRequestRef.current) setPortsReady(true);
        }
    }, []);

    useEffect(() => {
        void fetchPorts();
        return () => { portsRequestRef.current += 1; };
    }, [fetchPorts]);

    const refreshMarketSummary = useCallback(async (force = false) => {
        const lifecycleEpoch = marketLifecycleEpochRef.current;
        const requestId = ++latestStartedMarketRequestRef.current;
        try {
            const summary = await api.orderbook.compactMapSummary({ force });
            if (
                lifecycleEpoch !== marketLifecycleEpochRef.current
                || requestId < latestAppliedMarketRequestRef.current
            ) return;

            const nextCompactMarkets = summary.markets.filter(market => isOrderbookMarketProduct(market.market_product));
            const nextDemoGroups = summary.demo_groups.filter(group => isOrderbookMarketProduct(group.market_product));
            const nextRecentAsks = summary.recent_asks.filter(ask => isOrderbookMarketProduct(ask.market_product));
            latestAppliedMarketRequestRef.current = requestId;
            setCompactMarkets(nextCompactMarkets);
            setDemoGroups(nextDemoGroups);
            setRecentAsks(nextRecentAsks);
            setMarketSummaryReady(true);
            setMarketDataError(false);
        } catch (error) {
            if (
                lifecycleEpoch !== marketLifecycleEpochRef.current
                || requestId !== latestStartedMarketRequestRef.current
            ) return;
            console.warn('Map market summary unavailable', error);
            setMarketDataError(true);
        }
    }, []);

    useEffect(() => {
        if (!active) {
            marketLifecycleEpochRef.current += 1;
            return;
        }
        const force = hasActivatedRef.current;
        hasActivatedRef.current = true;
        void refreshMarketSummary(force);
        return () => { marketLifecycleEpochRef.current += 1; };
    }, [active, refreshMarketSummary]);

    const refreshFromPublicEvent = useCallback(() => {
        if (!active || document.hidden) return Promise.resolve();
        return refreshMarketSummary(true);
    }, [active, refreshMarketSummary]);
    usePublicMarketRefresh(refreshFromPublicEvent, active);

    useEffect(() => {
        if (!active) return;
        const refreshWhenVisible = () => {
            if (!document.hidden) void refreshMarketSummary(true);
        };
        document.addEventListener('visibilitychange', refreshWhenVisible);
        return () => document.removeEventListener('visibilitychange', refreshWhenVisible);
    }, [active, refreshMarketSummary]);

    const approvedListingLocationMap = useMemo(() => {
        const map = new Map<string, string>();
        ports.forEach((port) => {
            [
                port.id,
                port.catalogDeliveryPointId,
                port.name,
            ].forEach((value) => {
                const normalized = normalizeMarketLocation(value);
                if (normalized) map.set(normalized, port.name);
            });
        });
        return map;
    }, [ports]);

    const approvedDemoGroups = useMemo(() => demoGroups.filter(group => resolveApprovedPortName(
        approvedListingLocationMap,
        group.delivery_point_id,
        group.delivery_point_name,
    )), [approvedListingLocationMap, demoGroups]);

    const portBounds = useMemo(() => boundsOf(visiblePorts), [visiblePorts]);
    const mapPadding = useCallback((panelOpen = isPanelOpen) => {
        const mapRect = (mapAreaRef.current ?? mapContainer.current)?.getBoundingClientRect();
        const toolbarRect = toolbarRef.current?.getBoundingClientRect();
        const width = mapRect?.width || window.innerWidth;
        const height = mapRect?.height || window.innerHeight;
        // Reserve the 320px insights panel and toolbar. On short windows, leave
        // at least 20% of the map height available for camera fitting.
        return {
            top: Math.min(Math.max(180, (toolbarRect?.bottom ?? 0) - (mapRect?.top ?? 0) + 24), height * 0.45),
            bottom: Math.min(showMarketWidgets && window.innerWidth >= 1024 ? 320 : 32, height * 0.35),
            left: 24,
            right: Math.min(panelOpen ? 344 : 64, width * 0.75),
        };
    }, [isPanelOpen, showMarketWidgets]);

    const focusAllPorts = useCallback((bounds = portBounds) => {
        if (!bounds) return;
        popupRef.current?.remove();
        setSelectedPortId(null);
        basicCameraRef.current?.closePopup();
        basicCameraRef.current?.fitBounds(bounds, {
            padding: mapPadding(),
            maxZoom: PORT_FIT_MAX_ZOOM,
            durationMs: CAMERA_MOVE_MS,
        });
        mapRef.current?.fitBounds(bounds, {
            padding: mapPadding(),
            retainPadding: false,
            duration: CAMERA_MOVE_MS,
            maxZoom: PORT_FIT_MAX_ZOOM,
        });
    }, [mapPadding, portBounds]);

    const focusMapPort = useCallback((port: Port, options: { flyTo?: boolean; openPanel?: boolean } = {}) => {
        const { openPanel = true } = options;
        setSelectedPortId(port.id);
        if (openPanel) setIsPanelOpen(true);
        if (options.flyTo) {
            basicCameraRef.current?.flyTo(port.location.lng, port.location.lat, {
                padding: mapPadding(openPanel || isPanelOpen),
                minZoom: PORT_FIT_MAX_ZOOM,
                durationMs: CAMERA_MOVE_MS,
            });
            mapRef.current?.flyTo({
                center: [port.location.lng, port.location.lat],
                zoom: Math.max(mapRef.current.getZoom(), PORT_FIT_MAX_ZOOM),
                padding: mapPadding(openPanel || isPanelOpen),
                retainPadding: false,
                duration: CAMERA_MOVE_MS,
            });
        }
    }, [isPanelOpen, mapPadding, setIsPanelOpen]);

    const handlePanelPortSelect = useCallback((port: Port, openPanel = true) => {
        focusMapPort(port, { flyTo: true, openPanel });
        basicCameraRef.current?.closePopup();
        if (popupRef.current) {
            popupRef.current.remove();
            popupRef.current = null;
        }
    }, [focusMapPort]);

    const focusEuropeanEcaZones = useCallback(() => {
        setShowSecaZones(true);
        setIsLayersMenuOpen(false);
        basicCameraRef.current?.fitBounds(EUROPE_ECA_BOUNDS, { padding: mapPadding(), durationMs: EUROPE_ECA_MOVE_MS });
        const map = mapRef.current;
        if (!map) return;
        map.fitBounds(EUROPE_ECA_BOUNDS, {
            padding: mapPadding(),
            retainPadding: false,
            duration: EUROPE_ECA_MOVE_MS,
        });
    }, [mapPadding]);

    useEffect(() => {
        if (!isLayersMenuOpen) return;

        const closeOnOutsideClick = (event: MouseEvent) => {
            const target = event.target as Element;
            // An open explanation belongs to the menu, but is drawn on the page body.
            if (!layersMenuRef.current?.contains(target) && !target.closest?.('[data-info-tip-text]')) {
                setIsLayersMenuOpen(false);
            }
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsLayersMenuOpen(false);
        };

        document.addEventListener('mousedown', closeOnOutsideClick);
        document.addEventListener('keydown', closeOnEscape);
        return () => {
            document.removeEventListener('mousedown', closeOnOutsideClick);
            document.removeEventListener('keydown', closeOnEscape);
        };
    }, [isLayersMenuOpen]);

    // Pre-compute market data for each port
    const portMarketMap = useMemo(() => {
        const map: Record<string, PortMarketData> = {};
        ports.forEach(port => {
            map[port.id] = computePortMarketData(compactMarkets, port, selectedProduct);
        });
        return map;
    }, [ports, compactMarkets, selectedProduct]);

    // Map listeners outlive React renders. Read the current product's market data.
    const portMarketRef = useRef(portMarketMap);
    portMarketRef.current = portMarketMap;

    useEffect(() => {
        popupRef.current?.remove();
        popupRef.current = null;
    }, [selectedProduct]);

    const selectedPort = useMemo(() => {
        const port = ports.find(item => item.id === selectedPortId);
        if (!port) return undefined;
        const reference = portMarketMap[port.id]?.reference;
        const hideMethanolIntelligence = Boolean(selectedProduct || getBiofuelSpecification(reference?.productLabel));
        return {
            ...port,
            priceMethanol: reference?.price ?? 0,
            priceTrend: undefined,
            // Legacy port intelligence is methanol-specific, not a B100 price history.
            methanolSupply: hideMethanolIntelligence ? 'Unknown' as const : port.methanolSupply,
            details: hideMethanolIntelligence && port.details ? {
                ...port.details,
                forecastSupply: 'Unknown' as const,
                priceHistory: [],
                plattsPrice: undefined,
                swapPrice: undefined,
            } : port.details,
        };
    }, [portMarketMap, ports, selectedPortId, selectedProduct]);

    const availableProducts = ACTIVE_MARKETPLACE_PRODUCT_OPTIONS;

    const selectProduct = (product: string | undefined) => {
        setSelectedProduct(product);
        const productPorts = getMarketProductMapPorts(product, catalogProducts, catalogPoints, ports);
        if (productPorts.length === 1) {
            focusMapPort(productPorts[0], { flyTo: true });
        } else if (selectedPortId && !productPorts.some(port => port.id === selectedPortId)) {
            setSelectedPortId(null);
        }
    };

    // The map remains mounted between pages. Apply a navigation once, after
    // either camera is ready, so refreshes never undo manual selections.
    const pending = mapRequest && mapRequest.key !== appliedKey;
    useEffect(() => {
        if (!active || !mapRequest || !pending || !portsReady || !mapStyleLoaded) return;
        const { product, port } = mapRequest;
        const candidates = getMarketProductMapPorts(product, catalogProducts, catalogPoints, ports);
        const target = candidates.find(item => normalizeMarketLocation(item.name) === normalizeMarketLocation(port));
        setAppliedKey(mapRequest.key);
        if ((product != null && !isOrderbookMarketProduct(product)) || !candidates.length || (port != null && !target)) {
            setUnavailable(true);
            return;
        }
        setUnavailable(false);
        setSelectedProduct(product);
        // Beside Vela, a requested port keeps the panel as the user left it.
        if (target) handlePanelPortSelect(target, !besideVela);
        else focusAllPorts(boundsOf(candidates));
    }, [active, besideVela, mapRequest, pending, portsReady, mapStyleLoaded, catalogProducts, catalogPoints, ports, handlePanelPortSelect, focusAllPorts]);

    const selectedName = selectedPort?.name;
    React.useLayoutEffect(() => {
        if (!active || pending || (!selectedProduct && !selectedName)) return;
        return publishMapSelection({
            product: isOrderbookMarketProduct(selectedProduct) ? selectedProduct : '',
            port: selectedName ?? '',
            window: 'SPOT',
        });
    }, [active, pending, selectedProduct, selectedName]);

    // Max volume across all ports (for radius scaling)
    const maxVolume = useMemo(() => {
        return Math.max(1, ...Object.values(portMarketMap).map(d => d.totalVolume));
    }, [portMarketMap]);

    // ---- basic mode (no WebGL) ----------------------------------------------

    const basicPortMarkers = useMemo<BasicPortMarker[]>(() => {
        if (!webglUnavailable) return [];
        return visiblePorts.map(port => {
            const market = portMarketMap[port.id] || EMPTY_PORT_MARKET;
            return {
                port,
                radius: getPortRadius(market.totalVolume, maxVolume),
                color: getSpreadColor(market.spreadPct),
                selected: port.id === selectedPortId,
                tooltipHtml: portTooltipHtml({
                    name: port.name,
                    referencePrice: market.reference?.price ?? 0,
                    referenceProduct: market.reference?.productLabel ?? '',
                    referenceSource: market.reference?.source,
                    totalVolume: market.totalVolume,
                    volumeSource: market.source,
                }, t),
            };
        });
    }, [webglUnavailable, visiblePorts, portMarketMap, maxVolume, selectedPortId, t]);

    const handleBasicPortClick = useCallback((port: Port) => {
        setSelectedPortId(port.id);
        setIsPanelOpen(true);
        return portPopupHtml({
            port,
            market: portMarketRef.current[port.id] || EMPTY_PORT_MARKET,
            isDark: isDarkRef.current,
            selectedProduct: selectedProductRef.current,
            translate: translateRef.current,
        });
    }, [setIsPanelOpen]);

    const getBasicInitialView = useCallback((): BasicInitialView | undefined => (
        portBounds ? { bounds: portBounds as LngLatCorners, padding: mapPadding(), maxZoom: PORT_FIT_MAX_ZOOM } : undefined
    ), [portBounds, mapPadding]);

    const basicMapLabels = useMemo(() => ({
        zoomIn: mapLocale['NavigationControl.ZoomIn'],
        zoomOut: mapLocale['NavigationControl.ZoomOut'],
        resetBearing: mapLocale['NavigationControl.ResetBearing'],
        closePopup: t('buyerMap.popup.close'),
    }), [mapLocale, t]);

    useEffect(() => {
        if (!webglUnavailable) return;
        let cancelled = false;
        setEcaOverlayError(false);
        loadEcaZoneCollection()
            .then(collection => { if (!cancelled) setBasicEcaZones(collection); })
            .catch(() => { if (!cancelled) setEcaOverlayError(true); });
        return () => { cancelled = true; };
    }, [webglUnavailable]);

    useEffect(() => {
        if (!webglUnavailable) return;
        let cancelled = false;
        api.vessels.list()
            .then((vessels: any[]) => {
                if (cancelled) return;
                setBasicVessels(vessels.filter(v => v.location).map(v => ({
                    id: String(v.id ?? v.name),
                    lat: v.location.lat,
                    lng: v.location.lng,
                    heading: calculateHeading(v.previousLocation, v.location),
                    color: vesselColor(v.vesselType),
                    tooltipHtml: vesselTooltipHtml({ name: v.name, vesselType: v.vesselType, ciiGrade: v.ciiGrade }, translateRef.current),
                })));
            })
            .catch(() => { /* Vessels are an optional layer; the map works without them. */ });
        return () => { cancelled = true; };
    }, [webglUnavailable]);

    // Aggregate all eligible ASK volume by exact approved delivery point.
    const availsByRegion = useMemo(() => {
        const regionMap: Record<string, MapCompactMarket[]> = {};
        compactMarkets.forEach(market => {
            if (market.ask_order_count <= 0 || (selectedProduct && market.market_product !== selectedProduct)) return;
            const portName = resolveApprovedPortName(
                approvedListingLocationMap,
                market.delivery_point_id,
                market.delivery_point_name,
            );
            if (!portName) return;
            (regionMap[portName] ??= []).push(market);
        });

        return Object.entries(regionMap)
            .map(([region, markets]) => ({
                region,
                qty: markets.reduce((sum, market) => sum + market.ask_total_quantity, 0),
                source: marketSource(markets),
            }))
            .sort((a, b) => b.qty - a.qty)
            .slice(0, 6);
    }, [approvedListingLocationMap, compactMarkets, selectedProduct]);

    const maxAvailQty = availsByRegion.length > 0 ? availsByRegion[0].qty : 1;

    // Recent listing indications come from the compact, eligible ASK summary.
    const recentListingsByRegion = useMemo(() => {
        const regionMap: Record<string, { price: number; qty: number; date: string; fuel: string; source: ReturnType<typeof marketSource> }> = {};
        recentAsks.forEach(ask => {
            if (selectedProduct && ask.market_product !== selectedProduct) return;
            const region = resolveApprovedPortName(
                approvedListingLocationMap,
                ask.delivery_point_id,
                ask.delivery_point_name,
            );
            if (region && (!regionMap[region] || ask.created_at > regionMap[region].date)) {
                regionMap[region] = {
                    price: ask.price_per_mt_usd,
                    qty: ask.remaining_quantity_mt,
                    date: ask.created_at,
                    fuel: ask.fuel_type,
                    source: marketSource([ask]),
                };
            }
        });

        return Object.entries(regionMap)
            .map(([region, data]) => ({ region, ...data }))
            .slice(0, 6);
    }, [approvedListingLocationMap, recentAsks, selectedProduct]);

    // Map initialization
    useEffect(() => {
        if (!active || !ready || !mapContainer.current || mapRef.current) return;

        const style = isDark ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11';

        let map: mapboxgl.Map;
        try {
            map = new mapboxgl.Map({
                container: mapContainer.current,
                accessToken: import.meta.env.VITE_MAPBOX_PUBLIC_TOKEN,
                style,
                projection: 'mercator',
                language: mapLanguage === 'zh' ? 'zh-Hans' : 'en',
                bounds: portBounds,
                fitBoundsOptions: { padding: mapPadding(), maxZoom: PORT_FIT_MAX_ZOOM, duration: 0, retainPadding: false },
                attributionControl: false,
                locale: mapLocale,
            });
        } catch (error) {
            if (!isWebGLUnavailableError(error)) throw error;
            setWebglUnavailable(true);
            return;
        }

        map.addControl(new mapboxgl.NavigationControl(), 'top-right');
        const handleStyleLoad = () => setMapStyleLoaded(true);
        map.on('style.load', handleStyleLoad);
        mapRef.current = map;
        currentStyleRef.current = style;
        currentLanguageRef.current = mapLanguage;
        setMapCreated(true);

        // Creation is intentionally separate from unmount cleanup. Namespace
        // and visibility transitions must never destroy the retained map.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, ready]);

    useEffect(() => () => {
        const map = mapRef.current;
        if (!map) return;
        if (languageIdleHandlerRef.current) {
            map.off('idle', languageIdleHandlerRef.current);
            languageIdleHandlerRef.current = null;
        }
        map.remove();
        mapRef.current = null;
        currentStyleRef.current = null;
        currentLanguageRef.current = null;
        portHandlersInstalledRef.current = false;
        vesselHandlersInstalledRef.current = false;
    }, []);

    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;
        if (!active) {
            map.stop();
            return;
        }

        const resizeFrame = requestAnimationFrame(() => map.resize());
        const style = isDark ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11';
        if (currentLanguageRef.current !== mapLanguage) {
            if (languageIdleHandlerRef.current) {
                map.off('idle', languageIdleHandlerRef.current);
            }
            setMapStyleLoaded(false);
            currentLanguageRef.current = mapLanguage;
            const handleLanguageIdle = () => {
                languageIdleHandlerRef.current = null;
                setMapStyleLoaded(true);
            };
            // The map outlives route visibility. Keep this readiness listener
            // until Mapbox becomes idle or the map instance is destroyed.
            languageIdleHandlerRef.current = handleLanguageIdle;
            map.once('idle', handleLanguageIdle);
            map.setLanguage(mapLanguage === 'zh' ? 'zh-Hans' : 'en');
        }
        if (currentStyleRef.current !== style) {
            setMapStyleLoaded(false);
            currentStyleRef.current = style;
            map.setStyle(style);
        }

        const labels: Array<[string, string]> = [
            ['.mapboxgl-ctrl-zoom-in', mapLocale['NavigationControl.ZoomIn']],
            ['.mapboxgl-ctrl-zoom-out', mapLocale['NavigationControl.ZoomOut']],
            ['.mapboxgl-ctrl-compass', mapLocale['NavigationControl.ResetBearing']],
            ['.mapboxgl-ctrl-attrib-button', mapLocale['AttributionControl.ToggleAttribution']],
        ];
        labels.forEach(([selector, label]) => {
            const control = mapContainer.current?.querySelector<HTMLElement>(selector);
            control?.setAttribute('aria-label', label);
            control?.setAttribute('title', label);
        });

        return () => {
            cancelAnimationFrame(resizeFrame);
        };
    }, [active, isDark, mapLanguage, mapLocale]);

    // Keep native navigation below the toolbar when filters wrap or the ticker closes.
    // Both map engines read the offset from the map area.
    useEffect(() => {
        const container = mapAreaRef.current;
        const toolbar = toolbarRef.current;
        if (!container || !toolbar) return;
        const positionControls = () => {
            const top = toolbar.getBoundingClientRect().bottom - container.getBoundingClientRect().top + 16;
            container.style.setProperty('--verdaxis-map-controls-top', `${top}px`);
        };
        const observer = new ResizeObserver(positionControls);
        observer.observe(container);
        observer.observe(toolbar);
        positionControls();
        return () => observer.disconnect();
    }, [ready, showMarketWatch]);

    // Mapbox follows only the window's size. Vela and the sidebar change the page's
    // width without a window resize, so the map must also follow its own container.
    useEffect(() => {
        const container = mapContainer.current;
        if (!mapCreated || !container) return;
        const observer = new ResizeObserver(() => mapRef.current?.resize());
        observer.observe(container);
        return () => observer.disconnect();
    }, [mapCreated]);

    // Port markers layer
    useEffect(() => {
        const map = mapRef.current;
        if (!map || ports.length === 0) return;

        const addPortLayers = () => {

            // Build GeoJSON for ports
            const portFeatures = visiblePorts.map(port => {
                const mkt = portMarketMap[port.id] || EMPTY_PORT_MARKET;
                const radius = getPortRadius(mkt.totalVolume, maxVolume);
                const spreadColor = getSpreadColor(mkt.spreadPct);
                return {
                    type: 'Feature' as const,
                    geometry: { type: 'Point' as const, coordinates: [port.location.lng, port.location.lat] },
                    properties: {
                        id: port.id,
                        name: port.name,
                        country: port.country,
                        radius,
                        color: spreadColor,
                        referencePrice: mkt.reference?.price ?? 0,
                        referenceProduct: mkt.reference?.productLabel ?? '',
                        referenceSource: mkt.reference?.source ?? '',
                        totalVolume: mkt.totalVolume,
                        volumeSource: mkt.source,
                        selected: port.id === selectedPortId,
                    },
                };
            });

            const geojson = { type: 'FeatureCollection' as const, features: portFeatures };

            if (map.getSource('ports')) {
                (map.getSource('ports') as mapboxgl.GeoJSONSource).setData(geojson);
            } else {
                map.addSource('ports', { type: 'geojson', data: geojson });

                // Port fill circles
                map.addLayer({
                    id: 'port-fills',
                    type: 'circle',
                    source: 'ports',
                    paint: {
                        'circle-radius': ['get', 'radius'],
                        'circle-color': isDarkRef.current ? '#1E293B' : '#FFFFFF',
                        'circle-opacity': 0.85,
                        'circle-stroke-width': ['case', ['get', 'selected'], 4, 2],
                        'circle-stroke-color': ['get', 'color'],
                    },
                });

                if (portHandlersInstalledRef.current) return;
                portHandlersInstalledRef.current = true;

                // Hover tooltip popup
                const hoverPopup = new mapboxgl.Popup({
                    closeButton: false,
                    closeOnClick: false,
                    offset: 10,
                    className: 'verdaxis-port-popup',
                });

                map.on('mouseenter', 'port-fills', (e) => {
                    map.getCanvas().style.cursor = 'pointer';
                    if (!e.features?.length) return;
                    const translate = translateRef.current;
                    const f = e.features[0];
                    // Mapbox types feature properties as nullable; rendered features always carry them.
                    const props = f.properties;
                    if (!props) return;
                    const coords = (f.geometry as any).coordinates.slice();
                    const tooltipHtml = portTooltipHtml({
                        name: props.name,
                        referencePrice: props.referencePrice,
                        referenceProduct: props.referenceProduct,
                        referenceSource: props.referenceSource,
                        totalVolume: props.totalVolume,
                        volumeSource: props.volumeSource,
                    }, translate);
                    hoverPopup.setLngLat(coords).setHTML(tooltipHtml).addTo(map);
                });

                map.on('mouseleave', 'port-fills', () => {
                    map.getCanvas().style.cursor = '';
                    hoverPopup.remove();
                });

                // Click handler for port popups
                map.on('click', 'port-fills', (e) => {
                    if (!e.features?.length) return;
                    const translate = translateRef.current;
                    const f = e.features[0];
                    // A feature without properties behaves like an unknown port, which already returns below.
                    if (!f.properties) return;
                    const portId = f.properties.id;
                    const port = portsRef.current.find(item => item.id === portId);
                    if (!port) return;
                    setSelectedPortId(port.id);
                    setIsPanelOpen(true);

                    // Show popup
                    if (popupRef.current) popupRef.current.remove();

                    const mkt = portMarketRef.current[portId] || EMPTY_PORT_MARKET;
                    const html = portPopupHtml({
                        port,
                        market: mkt,
                        isDark: isDarkRef.current,
                        selectedProduct: selectedProductRef.current,
                        translate,
                    });

                    const coords = (f.geometry as any).coordinates.slice();
                    popupRef.current = new mapboxgl.Popup({ closeButton: true, maxWidth: '280px', className: 'verdaxis-port-popup' })
                        .setLngLat(coords)
                        .setHTML(html)
                        .addTo(map);
                    popupRef.current.getElement()?.querySelector('.mapboxgl-popup-close-button')?.setAttribute('aria-label', translate('buyerMap.popup.close'));
                });
            }
        };

        map.on('style.load', addPortLayers);
        if (map.getSource('ports') || map.loaded()) {
            addPortLayers();
        }
        return () => { map.off('style.load', addPortLayers); };
    }, [mapCreated, ready, visiblePorts, portMarketMap, maxVolume, selectedPortId, mapLanguage]);

    // Wait for the initial Mapbox style before loading the large ECA geometry.
    useEffect(() => {
        const map = mapRef.current;
        if (!active || !map) return;

        let cancelled = false;
        let styleGeneration = 0;
        let installedGeneration = -1;
        let handleStyleLoad: (() => void) | null = null;
        setEcaOverlayError(false);

        const startEcaLoad = () => {
            map.off('style.load', startEcaLoad);
            void loadEcaLayers().then((ecaLayers) => {
                if (cancelled || mapRef.current !== map) return;
                ecaLayersRef.current = ecaLayers;

                const install = () => {
                    if (cancelled || mapRef.current !== map || installedGeneration === styleGeneration) return;
                    try {
                        ecaLayers.addEcaLayers(map, {
                            isDark: isDarkRef.current,
                            visible: showSecaZonesRef.current,
                        });
                        installedGeneration = styleGeneration;
                        setEcaOverlayError(false);
                    } catch (error) {
                        console.error('Failed to install ECA map overlay', error);
                        setEcaOverlayError(true);
                    }
                };

                handleStyleLoad = () => {
                    styleGeneration += 1;
                    install();
                };
                map.on('style.load', handleStyleLoad);
                // The style has loaded before this load starts. Do not gate on
                // isStyleLoaded(): it stays false while basemap tiles stream in,
                // and no later 'style.load' would retry the install.
                install();
            }).catch((error) => {
                if (cancelled || mapRef.current !== map) return;
                console.error('Failed to load ECA map overlay', error);
                setEcaOverlayError(true);
            });
        };

        if (map.isStyleLoaded()) startEcaLoad();
        else map.on('style.load', startEcaLoad);

        return () => {
            cancelled = true;
            map.off('style.load', startEcaLoad);
            if (handleStyleLoad) map.off('style.load', handleStyleLoad);
        };
    }, [active, ready]);

    useEffect(() => {
        const map = mapRef.current;
        if (!map || !ecaLayersRef.current) return;
        ecaLayersRef.current.setEcaLayersVisible(map, showSecaZones);
    }, [showSecaZones]);

    // Vessel markers layer
    useEffect(() => {
        const map = mapRef.current;
        if (!map) return;

        let cancelled = false;
        let installVessels: (() => void) | null = null;
        const addVessels = async () => {
            try {
                const vessels = await api.vessels.list();
                if (cancelled) return;

                installVessels = () => {

                    const features = vessels.filter((v: any) => v.location).map((v: any) => {
                        const heading = calculateHeading(v.previousLocation, v.location);
                        const color = vesselColor(v.vesselType);
                        return {
                            type: 'Feature' as const,
                            geometry: { type: 'Point' as const, coordinates: [v.location.lng, v.location.lat] },
                            properties: { name: v.name, heading, color, vesselType: v.vesselType, ciiGrade: v.ciiGrade || '' },
                        };
                    });

                    if (map.getSource('vessels')) {
                        (map.getSource('vessels') as mapboxgl.GeoJSONSource).setData({ type: 'FeatureCollection', features });
                    } else {
                        map.addSource('vessels', { type: 'geojson', data: { type: 'FeatureCollection', features } });

                        // Vessel chevron arrows via SDF image
                        if (!map.hasImage('vessel-arrow')) {
                            const sz = 64;
                            const c = document.createElement('canvas');
                            c.width = sz; c.height = sz;
                            const x = c.getContext('2d')!;
                            // White filled chevron pointing up — will be tinted by icon-color
                            x.fillStyle = '#ffffff';
                            x.beginPath();
                            x.moveTo(sz * 0.5, sz * 0.1);   // top center
                            x.lineTo(sz * 0.85, sz * 0.8);  // bottom right
                            x.lineTo(sz * 0.5, sz * 0.6);   // notch center
                            x.lineTo(sz * 0.15, sz * 0.8);  // bottom left
                            x.closePath();
                            x.fill();
                            map.addImage('vessel-arrow', c.getContext('2d')!.getImageData(0, 0, sz, sz), { sdf: true });
                        }

                        if (!map.getLayer('vessels-layer')) {
                            map.addLayer({
                                id: 'vessels-layer',
                                type: 'symbol',
                                source: 'vessels',
                                layout: {
                                    'icon-image': 'vessel-arrow',
                                    'icon-size': ['interpolate', ['linear'], ['zoom'], 2, 0.3, 5, 0.45, 8, 0.65],
                                    'icon-rotate': ['get', 'heading'],
                                    'icon-allow-overlap': true,
                                    'icon-rotation-alignment': 'map',
                                    'icon-pitch-alignment': 'map',
                                },
                                paint: {
                                    'icon-color': ['get', 'color'],
                                    'icon-halo-color': 'rgba(0,0,0,0.6)',
                                    'icon-halo-width': 1,
                                },
                            });

                            if (vesselHandlersInstalledRef.current) return;
                            vesselHandlersInstalledRef.current = true;

                            // Vessel hover tooltip
                            const vesselPopup = new mapboxgl.Popup({ closeButton: false, closeOnClick: false, offset: 8, className: 'verdaxis-vessel-tooltip' });
                            map.on('mouseenter', 'vessels-layer', (e) => {
                                map.getCanvas().style.cursor = 'pointer';
                                if (!e.features?.length) return;
                                const translate = translateRef.current;
                                const p = e.features[0].properties;
                                if (!p) return;
                                const coords = (e.features[0].geometry as any).coordinates.slice();
                                const html = vesselTooltipHtml({ name: p.name, vesselType: p.vesselType, ciiGrade: p.ciiGrade }, translate);
                                vesselPopup.setLngLat(coords).setHTML(html).addTo(map);
                            });
                            map.on('mouseleave', 'vessels-layer', () => {
                                map.getCanvas().style.cursor = '';
                                vesselPopup.remove();
                            });
                        }
                    }
                };

                map.on('style.load', installVessels);
                if (map.loaded()) installVessels();
            } catch (e) {
                console.error('Failed to load vessels', e);
            }
        };

        addVessels();
        return () => {
            cancelled = true;
            if (installVessels) map.off('style.load', installVessels);
        };
    }, [mapCreated, ready]);

    const openMarketplaceAtPort = useCallback((port: Port) => {
        if (selectedProduct && isOrderbookMarketProduct(selectedProduct)) {
            navigate(sliceToPath({ product: selectedProduct, port: port.name, window: 'SPOT' }));
        } else if (onOrderClick) onOrderClick(port);
        else onPortSelect(port);
    }, [navigate, selectedProduct, onOrderClick, onPortSelect]);

    // Window trade-at handler for popup button
    useEffect(() => {
        (window as any).__verdaxisTradeAt = (portId: string) => {
            const port = ports.find(p => p.id === portId);
            if (port) openMarketplaceAtPort(port);
        };
        return () => { delete (window as any).__verdaxisTradeAt; };
    }, [ports, openMarketplaceAtPort]);

    if (!ready) {
        return (
            <div className="relative flex h-full w-full overflow-hidden">
                <div className="relative z-0 flex-1">
                    <div ref={mapContainer} className="verdaxis-buyer-map h-full w-full" />
                    <div className="absolute inset-0 z-10 bg-slate-50 dark:bg-slate-900">
                        <LazySkeleton name="buyerMap" />
                    </div>
                </div>
            </div>
        );
    }

    const mapChromeStyle = {
        '--verdaxis-map-rail-offset': isPanelOpen ? '344px' : '24px',
        // The top row also leaves room for the button that opens the panel.
        '--verdaxis-map-top-row-offset': isPanelOpen ? '344px' : '72px',
    } as React.CSSProperties;
    const mapNotes = [
        marketDataError && {
            text: t(marketSummaryReady ? 'buyerMap.pricesNotUpdated' : 'buyerMap.pricesNotLoaded'),
            action: t('buyerMap.retry'),
            onClick: () => { setMarketDataError(false); void refreshMarketSummary(true); },
        },
        unavailable && { text: t('buyerMap.unavailableSelection'), action: t('buyerMap.dismiss'), onClick: () => setUnavailable(false) },
        loadError && { text: t('buyerMap.portsError'), action: t('buyerMap.retry'), onClick: () => { void fetchPorts(); } },
        ecaOverlayError && { text: t('buyerMap.ecaOverlayError'), action: t('buyerMap.ecaOverlayRetry'), onClick: () => window.location.reload() },
    ].filter(note => note !== false);
    const activeLayerCount = [showMarketWatch, showMarketWidgets, showSecaZones].filter(Boolean).length;

    return (
        <div className="relative w-full h-full flex overflow-hidden" style={mapChromeStyle}>
            {/* The Map */}
            <div ref={mapAreaRef} className="flex-1 relative z-0">
                {webglUnavailable ? (
                    <React.Suspense fallback={<LazySkeleton name="buyerMap" />}>
                        <BasicMarketMap
                            isDark={isDark}
                            ports={basicPortMarkers}
                            vessels={basicVessels}
                            ecaZones={basicEcaZones}
                            showEcaZones={showSecaZones}
                            getInitialView={getBasicInitialView}
                            onPortClick={handleBasicPortClick}
                            cameraRef={basicCameraRef}
                            onReady={() => setMapStyleLoaded(true)}
                            ariaLabel={t('buyerMap.mapLabel')}
                            labels={basicMapLabels}
                        />
                    </React.Suspense>
                ) : (
                    <div ref={mapContainer} className="verdaxis-buyer-map" role="region" aria-label={t('buyerMap.mapLabel')} style={{ width: '100%', height: '100%' }} />
                )}
                {webglUnavailable && (
                    <div className="absolute bottom-4 left-1/2 z-[25] w-[min(92%,34rem)] -translate-x-1/2 rounded-lg border border-amber-200 bg-white/95 px-4 py-2 text-xs text-slate-700 shadow-lg backdrop-blur-sm dark:border-amber-800 dark:bg-slate-900/95 dark:text-slate-200" role="status">
                        <div className="flex items-center justify-between gap-3">
                            <span>{t('buyerMap.webgl.basicMode')}</span>
                            <button
                                type="button"
                                onClick={() => setShowWebglHelp(open => !open)}
                                aria-expanded={showWebglHelp}
                                className="shrink-0 rounded border border-amber-300 px-2 py-1 font-bold text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-900/30"
                            >
                                {t(showWebglHelp ? 'buyerMap.webgl.hideHow' : 'buyerMap.webgl.how')}
                            </button>
                        </div>
                        {showWebglHelp && (
                            <div className="mt-2 space-y-1">
                                <p>{t('buyerMap.webgl.basicLimits')}</p>
                                <WebGLHelp />
                            </div>
                        )}
                    </div>
                )}

                {/* --- OVERLAY CONTROLS CONTAINER --- */}
                {showMarketWidgets && (
                    <div className={`absolute bottom-6 left-6 z-[8] flex flex-col gap-3 transition-all duration-300 pointer-events-none ${isPanelOpen ? 'right-80 mr-6' : 'right-6'}`}>

                        {/* Top Row: Widgets */}
                        <div className="flex justify-between items-end flex-wrap-reverse gap-4">
                            {/* 1. Fuel Availability from Marketplace Data */}
                            <div className="pointer-events-auto w-64 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 p-4 hidden lg:block">
                                <div className="flex items-center space-x-2 mb-3 border-b border-slate-100 dark:border-slate-800 pb-2">
                                    <BarChart3 size={16} className="text-emerald-600" />
                                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">{t('buyerMap.marketAvails')}</span>
                                </div>
                                <div className="space-y-3">
                                    {availsByRegion.length > 0 ? (
                                        availsByRegion.map((item) => (
                                            <div key={item.region}>
                                                <div className="flex items-center justify-between text-[10px] mb-1 font-bold text-slate-500 dark:text-slate-400">
                                                    <span className="flex items-center gap-1.5">
                                                        {item.region}
                                                        {item.source !== 'MARKET' && (
                                                            <DemoBadge small>{t(item.source === 'DEMO' ? 'buyerMap.demoTag' : 'buyerMap.mixedTag')}</DemoBadge>
                                                        )}
                                                    </span>
                                                    <span className="font-mono">{item.qty.toLocaleString()} MT</span>
                                                </div>
                                                <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-1.5">
                                                    <div
                                                        className="h-1.5 rounded-full bg-emerald-500 transition-all duration-500"
                                                        style={{ width: `${Math.max(10, (item.qty / maxAvailQty) * 100)}%` }}
                                                    ></div>
                                                </div>
                                            </div>
                                        ))
                                    ) : (
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                            {t('buyerMap.noOpenAsks')}
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* 2. Recent Listings Widget (Right) */}
                            <div className="pointer-events-auto w-48 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 p-2.5 hidden lg:block ml-auto">
                                <div className="flex items-center space-x-1.5 mb-2 border-b border-slate-100 dark:border-slate-800 pb-1.5">
                                    <History size={12} className="text-slate-500 dark:text-slate-400" />
                                    <span className="text-[10px] font-bold text-slate-700 dark:text-slate-200">{t('buyerMap.lastDone')}</span>
                                </div>
                                <div className="space-y-1">
                                    {recentListingsByRegion.length > 0 ? (
                                        recentListingsByRegion.map((item) => (
                                            <div key={item.region} className="flex justify-between items-center text-[11px] px-1 py-0.5">
                                                <div className="flex items-center gap-1.5">
                                                    <div className="w-1 h-1 rounded-full bg-emerald-500"></div>
                                                    <span className="font-bold text-slate-700 dark:text-slate-300">{item.region}</span>
                                                    {item.source !== 'MARKET' && (
                                                    <DemoBadge small>{t(item.source === 'DEMO' ? 'buyerMap.demoTag' : 'buyerMap.mixedTag')}</DemoBadge>
                                                )}
                                                </div>
                                                <span className="font-mono text-emerald-600 text-[11px]">${item.price.toFixed(0)}</span>
                                            </div>
                                        ))
                                    ) : (
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                            {t('buyerMap.noOpenListingIndications')}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {showMarketWatch && (
                    <div className="pointer-events-auto absolute left-6 right-[var(--verdaxis-map-top-row-offset)] top-6 z-[30] transition-all duration-300">
                        <MarketWatchTicker
                            active={active}
                            isPanelOpen={isPanelOpen}
                            onOpenPanel={() => setIsPanelOpen(true)}
                            ports={ports}
                            catalogProducts={catalogProducts}
                            aggregatedData={approvedDemoGroups}
                        />
                    </div>
                )}

                {/* Layer controls + fuel filter (Top-left) */}
                <div ref={toolbarRef} className={`absolute ${showMarketWatch ? 'top-20 right-[var(--verdaxis-map-rail-offset)]' : 'top-6 right-[var(--verdaxis-map-top-row-offset)]'} left-6 z-[20] flex flex-wrap items-center gap-2`}>
                    {/* In the toolbar's flow, so no control can cover a message or its button. */}
                    {mapNotes.length > 0 && (
                        <div className="flex w-full flex-col items-start gap-2">
                            {mapNotes.map(note => (
                                <div key={note.text} className="flex items-center gap-3 rounded-lg border border-amber-200 bg-white/95 px-4 py-2 text-xs text-slate-600 shadow-lg backdrop-blur-sm dark:border-amber-800 dark:bg-slate-900/95 dark:text-slate-300" role="alert">
                                    <span>{note.text}</span>
                                    <button
                                        type="button"
                                        onClick={note.onClick}
                                        className="shrink-0 rounded border border-amber-300 px-2 py-1 font-bold text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-900/30"
                                    >
                                        {note.action}
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                    <div ref={layersMenuRef} className="relative">
                        <button
                            type="button"
                            aria-haspopup="dialog"
                            aria-expanded={isLayersMenuOpen}
                            onClick={() => setIsLayersMenuOpen(current => !current)}
                            className={`flex items-center gap-2 rounded-lg border bg-white/90 px-3 py-2.5 text-xs font-bold shadow-lg backdrop-blur-sm transition-colors dark:bg-slate-900/90 ${
                                isLayersMenuOpen
                                    ? 'border-emerald-400 text-emerald-700 dark:border-emerald-500/60 dark:text-emerald-300'
                                    : 'border-slate-200 text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
                            }`}
                        >
                            <Layers size={16} />
                            <span>{t('buyerMap.layers.button')}</span>
                            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-100 px-1.5 font-mono text-[10px] text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                                {activeLayerCount}
                            </span>
                        </button>

                        {isLayersMenuOpen && (
                            <div
                                role="dialog"
                                aria-label={t('buyerMap.layers.dialogLabel')}
                                className="absolute left-0 top-full z-[40] mt-2 w-72 rounded-[14px] border border-slate-200 bg-white/95 p-2 shadow-xl backdrop-blur-md dark:border-slate-700 dark:bg-verdaxis-float"
                            >
                                <div className="px-2 pb-1 pt-1 text-[10px] font-bold text-slate-500 dark:text-slate-300">
                                    {t('buyerMap.layers.section')}
                                </div>
                                <LayerSwitch
                                    checked={showMarketWatch}
                                    label={t('buyerMap.layers.marketWatch')}
                                    description={t('buyerMap.layers.marketWatchDescription')}
                                    onChange={() => setShowMarketWatch(current => !current)}
                                >
                                    <TrendingUp size={16} />
                                </LayerSwitch>
                                <LayerSwitch
                                    checked={showMarketWidgets}
                                    label={t('buyerMap.layers.marketActivity')}
                                    description={t('buyerMap.layers.marketActivityDescription')}
                                    onChange={() => setShowMarketWidgets(current => !current)}
                                >
                                    <BarChart3 size={16} />
                                </LayerSwitch>
                                <LayerSwitch
                                    checked={showSecaZones}
                                    label={t('buyerMap.layers.ecaZones')}
                                    description={t('buyerMap.layers.ecaZonesDescription')}
                                    onChange={() => setShowSecaZones(current => !current)}
                                >
                                    <Shield size={16} />
                                </LayerSwitch>

                                <div className="mx-2 mb-2 flex items-center gap-3 pl-7 text-[9px] font-semibold text-slate-500 dark:text-slate-300">
                                    <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-sky-400" />{t('buyerMap.layers.active')}</span>
                                    <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-400" />{t('buyerMap.layers.transition')}</span>
                                    <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-violet-500" />{t('buyerMap.layers.adopted')}</span>
                                </div>

                                <div className="border-t border-slate-100 px-2 pt-2 dark:border-slate-700">
                                    <button
                                        type="button"
                                        onClick={focusEuropeanEcaZones}
                                        className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 transition-colors hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 dark:border-slate-700 dark:text-slate-300 dark:hover:border-sky-500/40 dark:hover:bg-sky-500/10 dark:hover:text-sky-300"
                                    >
                                        <LocateFixed size={14} />
                                        {t('buyerMap.layers.focusEurope')}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Product filter — controls which product's spread colors the port circles */}
                    {availableProducts.length > 0 && (
                        <div className="bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 p-1.5 flex flex-wrap items-center gap-1">
                            <Fuel size={14} className="text-slate-400 ml-1" />
                            <button
                                aria-pressed={!selectedProduct}
                                onClick={() => selectProduct(undefined)}
                                className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${
                                    !selectedProduct
                                        ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                                        : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                                }`}
                            >
                                {t('buyerMap.allProducts')}
                            </button>
                            {availableProducts.map(product => (
                                <button
                                    key={product.value}
                                    aria-pressed={selectedProduct === product.value}
                                    onClick={() => selectProduct(product.value)}
                                    className={`px-2 py-1 rounded text-[10px] font-bold transition-colors ${
                                        selectedProduct === product.value
                                            ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                                            : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                                    }`}
                                >
                                    {product.label}
                                </button>
                            ))}
                        </div>
                    )}
                    <div className="relative flex w-full flex-wrap items-center gap-2">
                        <VerdaxisSelect
                            value={selectedPortId ?? ''}
                            ariaLabel={t('buyerMap.navigation.choosePort')}
                            placeholder={t('buyerMap.navigation.choosePort')}
                            options={visiblePorts.map(port => ({ value: port.id, label: port.name }))}
                            onChange={portId => {
                                const port = ports.find(item => item.id === portId);
                                if (port) handlePanelPortSelect(port);
                            }}
                            className="w-48"
                            triggerClassName="min-h-11 bg-white/95 dark:bg-slate-900/95 shadow-sm"
                        />
                        <button type="button" onClick={() => focusAllPorts()} className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-3 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-200 dark:hover:bg-slate-800">
                            <LocateFixed size={16} />
                            {t('buyerMap.navigation.allPorts')}
                        </button>
                        <MapLegend />
                    </div>
                </div>
            </div>

            {/* Toggle Button (Visible when panel is closed) */}
            {!isPanelOpen && (
                <button
                    onClick={() => setIsPanelOpen(true)}
                    ref={showInsightsButton}
                    aria-label={t('buyerMap.showInsights')}
                    className="absolute top-4 right-4 z-[20] bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm p-2 rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-emerald-500 transition-colors"
                >
                    <Tooltip content={t('buyerMap.showInsights')} position="left">
                         <PanelRightOpen size={24} />
                    </Tooltip>
                </button>
            )}

            <IntelligencePanel
                active={active}
                isOpen={isPanelOpen}
                onClose={closePanel}
                selectedPort={selectedPort}
                portOptions={visiblePorts}
                selectedProduct={selectedProduct}
                priceSource={selectedPort ? portMarketMap[selectedPort.id]?.reference?.source : undefined}
                onMapPortSelect={port => handlePanelPortSelect(port)}
                onPortSelect={openMarketplaceAtPort}
            />
        </div>
    );
};
