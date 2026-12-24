import { LazySkeleton } from './skeleton/LazySkeleton';
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigationType } from 'react-router-dom';
import { ArrowRight, FileText, Gavel, HandCoins, Search, SlidersHorizontal, X } from 'lucide-react';
import { Trade, Page, ViewMode } from '../types';
import { ApiOutcomeUnknownError, api, isKycRequiredError } from '../services/api';
import { getAuthGeneration } from '../services/authToken';
import { getMarketSupportContextId } from '../services/marketSupportContextStore';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import type { TradeSummary } from '../services/api';
import type { MarketSlice } from '../utils/sliceUrl';
import { ConfirmModal } from './ui/ConfirmModal';
import { KycRequiredNotice } from './kyc/KycRequiredNotice';
import { NeedsAttentionFeed } from './NeedsAttentionFeed';
import { useNamespace } from '../hooks/useNamespace';
import { useDashboardContentReady } from '../hooks/useDashboardContentReady';
import { useWatchlist } from '../hooks/useWatchlist';
import { MarketRadarPanel } from './watchlist/MarketRadarPanel';
import { SupplierDemandFeed } from './SupplierDemandFeed';
import { useMarketSupport } from '../context/MarketSupportContext';
import { useAuth } from '../context/AuthContext';
import { useAbilityDenial } from '../hooks/useAbilityDenial';
import { AbilityDenialNote } from './ui/AbilityDenialNote';
import { PLACE_ORDER_ABILITY } from '../types/abilities';
import { useSSE } from '../hooks/useSSE';
import { useDashboardLayout } from '../hooks/useDashboardLayout';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { DashboardCanvas } from './dashboard/DashboardCanvas';
import { Odometer } from './motion/Odometer';
import {
    ForwardCurveWidget,
    MyTradesWidget,
    OrderBookWidget,
    TradeTapeWidget,
} from './dashboard/widgets';
import type { DashboardWidgetType } from '../utils/dashboardLayout';
import { isPrivateOrderEvent } from '../services/orderStreamEvents';
import { forgetOwnTradeAction, recordOwnTradeAction } from '../services/ownTradeActions';
import { lazyWithRetry } from '../utils/lazyWithRetry';

// The order form loads when the user first opens it, so it is not part of the Command Center first load.
const OrderPlaceModal = lazyWithRetry(() => import('./OrderPlaceModal')
    .then((module) => ({ default: module.OrderPlaceModal })));

// Same breakpoint as the desktop gate: editing is offered from `md` up.
const DESKTOP_QUERY = '(min-width: 768px)';

interface CommandCenterProps {
    viewMode: ViewMode;
    onNavigate: (page: Page) => void;
    onOpenSlice?: (slice: MarketSlice) => void;
    openOrderId?: string;
}

const ACTIONABLE_LIMIT = 8;
const EMPTY_SUMMARY: TradeSummary = {
    total_count: 0,
    action_required_count: 0,
    awaiting_counterparty_count: 0,
    confirmed_count: 0,
};

interface FrozenConfirmRequest {
    tradeId: string;
    idempotencyKey: string;
    authGeneration: number;
    supportContextId: string | null;
}

const CTA_CONFIG = {
    BUYER: {
        primary: { icon: Gavel, labelKey: 'common:commandCenter.actions.postBid', descKey: 'common:commandCenter.actions.postBidDescription', side: 'BID' as const },
        secondary: { icon: Search, labelKey: 'common:commandCenter.actions.browseSupply', descKey: 'common:commandCenter.actions.browseSupplyDescription' },
    },
    SUPPLIER: {
        primary: { icon: HandCoins, labelKey: 'common:commandCenter.actions.postSupply', descKey: 'common:commandCenter.actions.postSupplyDescription', side: 'ASK' as const },
        secondary: { icon: Search, labelKey: 'common:commandCenter.actions.browseDemand', descKey: 'common:commandCenter.actions.browseDemandDescription' },
    },
};

export const CommandCenter: React.FC<CommandCenterProps> = ({ viewMode, onNavigate, onOpenSlice, openOrderId }) => {
    const { user, isAuthenticated } = useAuth();
    const { t, ready } = useNamespace('dashboard');
    const [trades, setTrades] = useState<Trade[]>([]);
    const [summary, setSummary] = useState<TradeSummary>(EMPTY_SUMMARY);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [processing, setProcessing] = useState(false);
    const [orderModalOpen, setOrderModalOpen] = useState(false);
    const [orderModalLoaded, setOrderModalLoaded] = useState(false);
    const openOrderModal = () => {
        setOrderModalLoaded(true);
        setOrderModalOpen(true);
    };
    const [editingLayout, setEditingLayout] = useState(false);
    const dashboardLayout = useDashboardLayout(viewMode);
    const isDesktop = useMediaQuery(DESKTOP_QUERY);
    const { radar, events, loading: radarLoading, error: radarError, refresh: refreshWatchlist } = useWatchlist();
    const { context, isActive: isMarketSupportActive } = useMarketSupport();
    const placeOrderDenial = useAbilityDenial(PLACE_ORDER_ABILITY[CTA_CONFIG[viewMode].primary.side]);
    const navigationType = useNavigationType();
    const loadGeneration = useRef(0);
    const queueHeadingRef = useRef<HTMLHeadingElement>(null);
    const confirmWasOpen = useRef(false);
    // The title comes back after each full reload; it is revealed only the first time.
    const titleRevealed = useRef(false);
    const confirmRequestRef = useRef<FrozenConfirmRequest | null>(null);
    const scopeKey = `${user?.id ?? ''}:${user?.organization_id ?? ''}:${context?.id ?? 'direct'}`;
    const confirmScopeRef = useRef(scopeKey);
    const confirmEpochRef = useRef(0);
    if (confirmScopeRef.current !== scopeKey) {
        confirmScopeRef.current = scopeKey;
        confirmEpochRef.current += 1;
    }

    useDashboardContentReady('DASHBOARD', ready && !loading && !dashboardLayout.loading && !loadError
        && (isMarketSupportActive || (!radarLoading && !radarError)));

    const [confirmState, setConfirmState] = useState<{
        isOpen: boolean;
        type: 'CONFIRM' | 'RETRY' | 'ERROR' | 'KYC_ERROR' | 'SUCCESS' | null;
        title: string;
        message: string;
        tradeId?: string;
        variant?: 'info' | 'success' | 'danger' | 'warning';
    }>({ isOpen: false, type: null, title: '', message: '' });

    useEffect(() => {
        // A confirmed trade leaves the queue, and with it the button that opened the dialog.
        if (confirmWasOpen.current && !confirmState.isOpen && document.activeElement === document.body) {
            queueHeadingRef.current?.focus({ preventScroll: true });
        }
        confirmWasOpen.current = confirmState.isOpen;
    }, [confirmState.isOpen]);

    useEffect(() => {
        confirmRequestRef.current = null;
        setProcessing(false);
        setConfirmState(prev => ({ ...prev, isOpen: false }));
    }, [scopeKey]);

    const closeConfirm = () => {
        if (processing) return;
        confirmRequestRef.current = null;
        setConfirmState(prev => ({ ...prev, isOpen: false }));
    };

    const loadDashboardData = useCallback(async (force = false) => {
        const generation = ++loadGeneration.current;
        if (!force) {
            setLoading(true);
            setLoadError(false);
            setSummary(EMPTY_SUMMARY);
            setTrades([]);
        }
        try {
            const summaryRequest = force ? api.trades.summary({ force: true }) : api.trades.summary();
            const params = {
                skip: 0,
                limit: ACTIONABLE_LIMIT,
                action_required: true,
            };
            const actionableRequest = force
                ? api.trades.myTradesPaged(params, { force: true })
                : api.trades.myTradesPaged(params);
            const [nextSummary, actionable] = await Promise.all([summaryRequest, actionableRequest]);
            if (generation !== loadGeneration.current) return;
            setSummary({
                total_count: Number(nextSummary.total_count ?? 0),
                action_required_count: Number(nextSummary.action_required_count ?? 0),
                awaiting_counterparty_count: Number(nextSummary.awaiting_counterparty_count ?? 0),
                confirmed_count: Number(nextSummary.confirmed_count ?? 0),
            });
            setTrades((actionable.items ?? []) as Trade[]);
            setLoadError(false);
        } catch (error) {
            if (generation !== loadGeneration.current) return;
            console.error('Error loading Command Center trade data', error);
            // What an earlier load brought stays on screen.
            setLoadError(true);
        } finally {
            if (generation === loadGeneration.current) setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadDashboardData();
        return () => {
            loadGeneration.current += 1;
        };
    }, [loadDashboardData, scopeKey]);

    const refreshTradeData = useCallback((event: string) => {
        // Order events change order lists only, not trades or the watchlist radar.
        if (isPrivateOrderEvent(event)) return;
        void loadDashboardData(true);
        void refreshWatchlist();
    }, [loadDashboardData, refreshWatchlist]);
    useSSE('trades', refreshTradeData, isAuthenticated && ready && !isMarketSupportActive, scopeKey);

    useEffect(() => {
        // Back and Forward return to the place the user left instead.
        if (!loading && !dashboardLayout.loading && openOrderId && navigationType !== 'POP') {
            const el = document.getElementById(`order-${openOrderId}`);
            if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el.classList.add('ring-2', 'ring-emerald-500', 'ring-offset-2');
                setTimeout(() => el.classList.remove('ring-2', 'ring-emerald-500', 'ring-offset-2'), 3000);
            }
        }
    }, [loading, dashboardLayout.loading, openOrderId]);

    const handleConfirmTrade = useCallback((tradeId: string) => {
        confirmRequestRef.current = null;
        const prefix = viewMode === 'BUYER' ? 'buyerDashboard' : 'supplierDashboard';
        setConfirmState({
            isOpen: true,
            type: 'CONFIRM',
            title: t(`${prefix}.modal.${viewMode === 'BUYER' ? 'confirmTitle' : 'acceptTitle'}`),
            message: t(`${prefix}.modal.${viewMode === 'BUYER' ? 'confirmMessage' : 'acceptMessage'}`),
            tradeId,
            variant: 'info',
        });
    }, [t, viewMode]);

    const handleConfirmAction = async () => {
        if ((confirmState.type === 'CONFIRM' || confirmState.type === 'RETRY') && confirmState.tradeId) {
            setProcessing(true);
            const prefix = viewMode === 'BUYER' ? 'buyerDashboard' : 'supplierDashboard';
            const retainedRequest = confirmState.type === 'RETRY' ? confirmRequestRef.current : null;
            if (retainedRequest && (
                retainedRequest.authGeneration !== getAuthGeneration()
                || retainedRequest.supportContextId !== getMarketSupportContextId()
            )) {
                confirmRequestRef.current = null;
                setConfirmState({ isOpen: true, type: 'ERROR', title: t('common:commandCenter.confirmRetry.contextChangedTitle'), message: t('common:commandCenter.confirmRetry.contextChangedMessage'), variant: 'warning' });
                setProcessing(false);
                return;
            }
            const request = retainedRequest ?? {
                tradeId: confirmState.tradeId,
                idempotencyKey: createIdempotencyKey('trade-confirm'),
                authGeneration: getAuthGeneration(),
                supportContextId: getMarketSupportContextId(),
            };
            const executionEpoch = confirmEpochRef.current;
            const executionIsCurrent = () => (
                executionEpoch === confirmEpochRef.current
                && request.authGeneration === getAuthGeneration()
                && request.supportContextId === getMarketSupportContextId()
            );
            // The trade event this confirm causes must not play the alert tone for
            // the user who clicked. Record it before the request: the stream
            // event can arrive before the response.
            recordOwnTradeAction(request.tradeId, 'trade_confirmed');
            try {
                const updatedTrade = await api.trades.confirm(request.tradeId, request.idempotencyKey) as Trade;
                if (!executionIsCurrent()) {
                    if (executionEpoch === confirmEpochRef.current) {
                        confirmRequestRef.current = null;
                        setConfirmState(prev => ({ ...prev, isOpen: false }));
                    }
                    return;
                }
                if (updatedTrade?.id) setTrades(current => current.map(trade => trade.id === updatedTrade.id ? updatedTrade : trade));
                confirmRequestRef.current = null;
                await loadDashboardData(true);
                if (!executionIsCurrent()) {
                    if (executionEpoch === confirmEpochRef.current) {
                        confirmRequestRef.current = null;
                        setConfirmState(prev => ({ ...prev, isOpen: false }));
                    }
                    return;
                }
                setConfirmState({
                    isOpen: true,
                    type: 'SUCCESS',
                    title: viewMode === 'BUYER'
                        ? t('buyerDashboard.modal.successTitle')
                        : t('common:commandCenter.supplier.acceptOrder.successTitle'),
                    message: viewMode === 'BUYER'
                        ? t('buyerDashboard.modal.successMessage')
                        : t('common:commandCenter.supplier.acceptOrder.successMessage'),
                    variant: 'success',
                });
            } catch (error) {
                // A confirm that certainly failed causes no event; an unknown outcome keeps the record.
                if (!(error instanceof ApiOutcomeUnknownError)) forgetOwnTradeAction(request.tradeId, 'trade_confirmed');
                if (!executionIsCurrent()) {
                    if (executionEpoch === confirmEpochRef.current) {
                        confirmRequestRef.current = null;
                        setConfirmState(prev => ({ ...prev, isOpen: false }));
                    }
                    return;
                }
                console.error('Failed to confirm trade', error);
                if (error instanceof ApiOutcomeUnknownError) {
                    confirmRequestRef.current = request;
                    setConfirmState({ isOpen: true, type: 'RETRY', title: t('common:commandCenter.confirmRetry.title'), message: t('common:commandCenter.confirmRetry.message'), tradeId: request.tradeId, variant: 'warning' });
                    return;
                }
                confirmRequestRef.current = null;
                if (isKycRequiredError(error)) {
                    // A distinct state so the dialog can render the KYC notice
                    // and its /kyc link, not just a dismiss-only message.
                    setConfirmState({
                        isOpen: true,
                        type: 'KYC_ERROR',
                        title: t('common:kycGate.blocked.title'),
                        message: t('common:kycGate.blocked.message'),
                        variant: 'warning',
                    });
                    return;
                }
                setConfirmState({
                    isOpen: true,
                    type: 'ERROR',
                    title: t(`${prefix}.modal.errorTitle`),
                    message: viewMode === 'BUYER'
                        ? t('common:commandCenter.buyer.confirmTrade.errorMessage')
                        : t('supplierDashboard.modal.errorMessage'),
                    variant: 'danger',
                });
            } finally {
                if (executionEpoch === confirmEpochRef.current) setProcessing(false);
            }
        } else {
            closeConfirm();
        }
    };

    if (!ready || loading || dashboardLayout.loading) {
        return <LazySkeleton name="commandCenter" />;
    }

    const cta = CTA_CONFIG[viewMode];
    // Terminal result dialogs (and the KYC block) only offer a way to dismiss.
    const isDismissOnlyState = confirmState.type === 'ERROR'
        || confirmState.type === 'SUCCESS'
        || confirmState.type === 'KYC_ERROR';

    const isWidgetAvailable = (type: DashboardWidgetType): boolean => {
        if (type === 'supplier_demand') return viewMode === 'SUPPLIER';
        if (type === 'market_radar' || type === 'my_trades') return !isMarketSupportActive;
        return true;
    };

    const renderWidget = (type: DashboardWidgetType): React.ReactNode => {
        switch (type) {
            case 'quick_actions':
                return (
                    <div>
                        <div className="flex flex-col md:flex-row md:items-stretch gap-2 rounded-[14px] border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2">
                            <button
                                data-tour="command-center-primary-action"
                                onClick={openOrderModal}
                                title={placeOrderDenial?.message}
                                aria-describedby={placeOrderDenial ? 'command-center-place-order-denial' : undefined}
                                className="flex flex-1 items-center gap-3 rounded-md bg-emerald-600 px-4 py-3 text-left text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                            >
                                <cta.primary.icon className="h-5 w-5 shrink-0" />
                                <span className="min-w-0">
                                    <span className="block text-sm font-semibold">{t(cta.primary.labelKey)}</span>
                                    <span className="block text-xs text-emerald-50">{t(cta.primary.descKey)}</span>
                                </span>
                                <ArrowRight className="ml-auto h-4 w-4 shrink-0" />
                            </button>
                            <button
                                onClick={() => onNavigate('MARKETPLACE')}
                                className="flex flex-1 items-center gap-3 rounded-md border border-slate-200 dark:border-slate-700 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
                            >
                                <cta.secondary.icon className="h-5 w-5 shrink-0 text-sky-600 dark:text-sky-400" />
                                <span className="min-w-0">
                                    <span className="block text-sm font-semibold text-slate-800 dark:text-white">{t(cta.secondary.labelKey)}</span>
                                    <span className="block text-xs text-slate-500 dark:text-slate-400">{t(cta.secondary.descKey)}</span>
                                </span>
                                <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-slate-400" />
                            </button>
                            {!isMarketSupportActive && <button
                                onClick={() => onNavigate('TRADES')}
                                className="flex flex-1 items-center gap-3 rounded-md border border-slate-200 dark:border-slate-700 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2"
                            >
                                <FileText className="h-5 w-5 shrink-0 text-slate-500" />
                                <span className="min-w-0">
                                    <span className="block text-sm font-semibold text-slate-800 dark:text-white">{t('common:commandCenter.actions.viewDeals')}</span>
                                    <span className="block text-xs text-slate-500 dark:text-slate-400">{t('common:commandCenter.actions.viewDealsDescription')}</span>
                                </span>
                                <ArrowRight className="ml-auto h-4 w-4 shrink-0 text-slate-400" />
                            </button>}
                        </div>
                        {placeOrderDenial && (
                            <AbilityDenialNote denial={placeOrderDenial} id="command-center-place-order-denial" className="mt-2" />
                        )}
                    </div>
                );
            case 'trade_summary':
                return (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3" aria-label={t('commandCenter.metrics.scope', { count: summary.total_count })}>
                        {[
                            ['commandCenter.metrics.awaitingYourConfirmation', summary.action_required_count, 'text-amber-600 dark:text-amber-400'],
                            ['commandCenter.metrics.awaitingCounterparty', summary.awaiting_counterparty_count, 'text-sky-600 dark:text-sky-400'],
                            ['commandCenter.metrics.confirmedTrades', summary.confirmed_count, 'text-emerald-600 dark:text-emerald-400'],
                        ].map(([labelKey, value, color]) => (
                            <div key={labelKey} className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3">
                                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{t(String(labelKey))}</div>
                                <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}><Odometer value={value} /></div>
                                <div className="mt-1 text-xs text-slate-400 dark:text-slate-500">{t('commandCenter.metrics.scope', { count: summary.total_count })}</div>
                            </div>
                        ))}
                    </div>
                );
            case 'needs_attention':
                return (
                    <div>
                        <div className="mb-3 flex items-end justify-between gap-4">
                            <div>
                                <h2 ref={queueHeadingRef} tabIndex={-1} className="text-lg font-bold text-slate-800 dark:text-white">{t('supplierDashboard.table.actionRequired')}</h2>
                                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('commandCenter.metrics.queueScope', { limit: ACTIONABLE_LIMIT })}</p>
                            </div>
                            <button onClick={() => onNavigate('TRADES')} className="text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2">
                                {t('commandCenter.metrics.viewAll')}
                            </button>
                        </div>
                        <NeedsAttentionFeed
                            trades={trades}
                            viewMode={viewMode}
                            onNavigate={onNavigate}
                            onConfirmTrade={isMarketSupportActive ? undefined : handleConfirmTrade}
                            onPostOrder={openOrderModal}
                            loading={loading}
                            error={loadError ? t(trades.length > 0 ? 'commandCenter.metrics.refreshError' : 'commandCenter.metrics.loadError') : undefined}
                            onRetry={() => void loadDashboardData(true)}
                            total={summary.action_required_count}
                        />
                    </div>
                );
            case 'market_radar':
                return (
                    <MarketRadarPanel
                        radar={radar}
                        events={events}
                        loading={radarLoading}
                        error={radarError}
                        onOpenRadar={() => onNavigate('WATCHLISTS')}
                    />
                );
            case 'supplier_demand':
                return <SupplierDemandFeed onNavigate={onNavigate} onOpenSlice={onOpenSlice} />;
            case 'forward_curve':
                return <ForwardCurveWidget onNavigate={onNavigate} onOpenSlice={onOpenSlice} />;
            case 'order_book':
                return <OrderBookWidget onNavigate={onNavigate} />;
            case 'trade_tape':
                return <TradeTapeWidget onNavigate={onNavigate} />;
            case 'my_trades':
                return <MyTradesWidget />;
        }
    };

    const layoutNoticeKey = dashboardLayout.notice === 'read-failed'
        ? 'commandCenter.customize.notice.readFailed'
        : 'commandCenter.customize.notice.saveFailed';

    return (
        <div className="p-6 max-w-7xl mx-auto">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h1
                        className={`${titleRevealed.current ? '' : 'motion-reveal '}text-3xl font-bold text-slate-800 dark:text-white mb-2`}
                        onAnimationEnd={() => { titleRevealed.current = true; }}
                    >
                        {t('commandCenter.title')}
                    </h1>
                    <p className="text-slate-500 dark:text-slate-400 mb-4">{t('commandCenter.subtitle')}</p>
                </div>
                {dashboardLayout.canCustomize && isDesktop && !editingLayout && (
                    <button
                        type="button"
                        onClick={() => setEditingLayout(true)}
                        className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                        <SlidersHorizontal className="h-4 w-4" aria-hidden />
                        {t('commandCenter.customize.button')}
                    </button>
                )}
            </div>

            {dashboardLayout.notice && (
                <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    <span>{t(layoutNoticeKey)}</span>
                    <button
                        type="button"
                        onClick={dashboardLayout.dismissNotice}
                        aria-label={t('commandCenter.customize.notice.dismiss')}
                        className="shrink-0 rounded p-0.5 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:hover:bg-amber-900/40"
                    >
                        <X className="h-4 w-4" aria-hidden />
                    </button>
                </div>
            )}

            <DashboardCanvas
                layout={dashboardLayout.layout}
                defaultLayout={dashboardLayout.defaultLayout}
                editing={editingLayout && isDesktop}
                onEditingChange={setEditingLayout}
                isAvailable={isWidgetAvailable}
                renderWidget={renderWidget}
                onSave={dashboardLayout.save}
            />

            {orderModalLoaded && (
                <Suspense fallback={null}>
                    <OrderPlaceModal
                        isOpen={orderModalOpen}
                        onClose={() => setOrderModalOpen(false)}
                        side={cta.primary.side}
                    />
                </Suspense>
            )}

            <ConfirmModal
                // A new dialog, so that focus moves to the result.
                key={confirmState.type === 'SUCCESS' ? 'result' : 'question'}
                isOpen={confirmState.isOpen}
                onClose={closeConfirm}
                onConfirm={handleConfirmAction}
                title={confirmState.title}
                message={confirmState.message}
                variant={confirmState.variant}
                isLoading={processing}
                cancelText={isDismissOnlyState ? '' : t('common:btn.cancel')}
                confirmText={confirmState.type === 'RETRY'
                    ? t('common:commandCenter.confirmRetry.action')
                    : isDismissOnlyState
                        ? t('common:btn.close')
                        : t('common:btn.confirm')}
            >
                {confirmState.type === 'KYC_ERROR' && <KycRequiredNotice className="mt-4" />}
            </ConfirmModal>
        </div>
    );
};

export const BuyerDashboard: React.FC<Omit<CommandCenterProps, 'viewMode'>> = (props) => (
    <CommandCenter viewMode="BUYER" {...props} />
);

export const SupplierDashboard: React.FC<Omit<CommandCenterProps, 'viewMode'>> = (props) => (
    <CommandCenter viewMode="SUPPLIER" {...props} />
);
