import { LazySkeleton } from './skeleton/LazySkeleton';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
    ArrowUpRight,
    ArrowDownRight,
    Loader2,
    RefreshCw,
    Package,
    CheckCircle2,
    XCircle,
    Clock,
    AlertTriangle,
    EyeOff,
} from 'lucide-react';
import { ApiError, ApiOutcomeUnknownError, api, isKycRequiredError } from '../services/api';
import { Trade } from '../types';
import { getAuthGeneration } from '../services/authToken';
import { getMarketSupportContextId } from '../services/marketSupportContextStore';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import { useAuth } from '../context/AuthContext';
import { useMarketSupport } from '../context/MarketSupportContext';
import { useAbilityDenial } from '../hooks/useAbilityDenial';
import { AbilityDenialNote } from './ui/AbilityDenialNote';
import { useSSE } from '../hooks/useSSE';
import { useToast } from './Toast';
import { useNamespace } from '../hooks/useNamespace';
import { useDashboardContentReady } from '../hooks/useDashboardContentReady';
import { useEntryState } from '../hooks/useScrollMemory';
import { ConfirmModal } from './ui/ConfirmModal';
import { Pagination } from './ui/Pagination';
import {
    isConfirmedLikeTrade,
    normalizeTradeLifecycleStatus,
    tradeDisplayPricePerMt,
    tradeDisplayQuantityMt,
    tradeGrossNotionalUsd,
} from '../utils/tradeAnalytics';
import { refusalReason } from '../utils/refusalReason';
import i18n from '../i18n';
import { formatAvailabilityWindow } from '../utils/availabilityWindow';
import { FameOrderTermsDetails } from './fame/FameOrderTermsDetails';
import { KycRequiredNotice } from './kyc/KycRequiredNotice';
import { LngOrderTermsDetails } from './lng/LngOrderTermsDetails';
import { isPrivateOrderEvent } from '../services/orderStreamEvents';
import { forgetOwnTradeAction, recordOwnTradeAction, type OwnTradeActionEvent } from '../services/ownTradeActions';

type FilterTab = 'ALL' | 'ACTIVE' | 'COMPLETED';
type StatusGroup = Lowercase<FilterTab>;

const PAGE_SIZE = 20;
const emptyActionClass = 'mt-4 inline-block px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 transition-colors font-medium text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2';

type TradeCommand = 'confirm' | 'decline';

interface FrozenTradeCommand {
    operation: TradeCommand;
    tradeId: string;
    idempotencyKey: string;
    authGeneration: number;
    supportContextId: string | null;
}

export const MyTrades: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
    const { user, isAuthenticated } = useAuth();
    const { context: marketSupportContext, isActive: isMarketSupportActive } = useMarketSupport();
    const { addToast } = useToast();
    const { t, ready } = useNamespace('trading');
    const { ready: fuelTermsReady } = useNamespace('rfq');
    const userRole = user?.role;
    const confirmTradeDenial = useAbilityDenial('confirm_trade');
    const [trades, setTrades] = useState<Trade[]>([]);
    const [hasError, setHasError] = useState(false);
    const [filterTab, setFilterTab] = useEntryState<FilterTab>('my-trades-filter', 'ALL');
    const [currentSkip, setCurrentSkip] = useEntryState('my-trades-skip', 0);
    const [totalCount, setTotalCount] = useState(0);
    const [isRefreshing, setIsRefreshing] = useState(false);
    /** The account, filter and page that the rows on screen belong to. */
    const [loaded, setLoaded] = useState<{ scope: string; tab: FilterTab; skip: number } | null>(null);
    const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
    const activeCommandRef = useRef<symbol | null>(null);
    const [retryRequest, setRetryRequest] = useState<FrozenTradeCommand | null>(null);
    const [kycBlocked, setKycBlocked] = useState(false);
    const [declining, setDeclining] = useState<Trade | null>(null);
    const tabsRef = useRef<HTMLDivElement>(null);
    const requestGeneration = useRef(0);
    const requestScope = `${user?.id ?? ''}:${user?.organization_id ?? ''}`;
    const hasLoaded = loaded?.scope === requestScope;
    const viewLoaded = hasLoaded && loaded?.tab === filterTab && loaded?.skip === currentSkip;
    /** Another filter or page is loading over the rows of the previous one. */
    const isChangingView = hasLoaded && !viewLoaded && !hasError;
    useDashboardContentReady('TRADES', ready && viewLoaded);
    const commandScope = `${requestScope}:${marketSupportContext?.id ?? 'direct'}`;
    const commandScopeRef = useRef(commandScope);
    const commandEpochRef = useRef(0);
    if (commandScopeRef.current !== commandScope) {
        commandScopeRef.current = commandScope;
        commandEpochRef.current += 1;
    }

    useEffect(() => {
        activeCommandRef.current = null;
        setRetryRequest(null);
        setActionLoadingId(null);
        setDeclining(null);
    }, [user?.id, user?.organization_id, marketSupportContext?.id]);

    // A declined trade loses its buttons, so the focus cannot go back to them.
    useEffect(() => {
        if (!declining) return undefined;
        return () => {
            if (document.activeElement !== document.body) return;
            tabsRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
        };
    }, [declining]);

    const fetchTrades = useCallback(async (force = false) => {
        if (!ready) return;
        const generation = ++requestGeneration.current;
        try {
            setIsRefreshing(true);
            setHasError(false);
            const statusGroup = filterTab.toLowerCase() as StatusGroup;
            const params = {
                skip: currentSkip,
                limit: PAGE_SIZE,
                status_group: statusGroup,
            };
            const data = force
                ? await api.trades.myTradesPaged(params, { force: true })
                : await api.trades.myTradesPaged(params);
            if (generation !== requestGeneration.current) return;
            setTrades(data.items as Trade[]);
            setTotalCount(Number(data.total ?? 0));
            setLoaded({ scope: requestScope, tab: filterTab, skip: currentSkip });
        } catch {
            if (generation === requestGeneration.current) setHasError(true);
        } finally {
            if (generation === requestGeneration.current) setIsRefreshing(false);
        }
    }, [currentSkip, filterTab, ready, requestScope]);
    // A command can finish after the user has moved to another filter or page.
    const fetchTradesRef = useRef(fetchTrades);
    fetchTradesRef.current = fetchTrades;

    useEffect(() => {
        void fetchTrades();
        return () => {
            requestGeneration.current += 1;
        };
    }, [fetchTrades]);

    useEffect(() => {
        if (!viewLoaded) return;
        if (totalCount === 0 && currentSkip !== 0) {
            setCurrentSkip(0);
            return;
        }
        if (totalCount > 0 && currentSkip >= totalCount) {
            setCurrentSkip(Math.floor((totalCount - 1) / PAGE_SIZE) * PAGE_SIZE);
        }
    }, [currentSkip, totalCount, viewLoaded]);

    const handleTradeEvent = useCallback((event: string) => {
        // Order events change order lists only, not trades.
        if (isPrivateOrderEvent(event)) return;
        void fetchTrades(true);
    }, [fetchTrades]);

    const streamScope = `${user?.id ?? ''}:${user?.organization_id ?? ''}:${marketSupportContext?.id ?? ''}`;
    useSSE('trades', handleTradeEvent, isAuthenticated && ready && !isMarketSupportActive, streamScope);

    const getUserSide = (trade: Trade): 'BUYER' | 'SELLER' | null => {
        if (!user) return null;
        if (trade.buyer_id === user.organization_id) return 'BUYER';
        if (trade.seller_id === user.organization_id) return 'SELLER';
        return null;
    };

    const runTradeCommand = async (operation: TradeCommand, tradeId: string) => {
        if (activeCommandRef.current) {
            addToast({ type: 'warning', title: t('myTrades.toast.retryPending.title'), message: t('myTrades.toast.retryPending.message') });
            return;
        }
        if (retryRequest && (
            retryRequest.authGeneration !== getAuthGeneration()
            || retryRequest.supportContextId !== getMarketSupportContextId()
        )) {
            setRetryRequest(null);
            addToast({ type: 'warning', title: t('myTrades.toast.contextChanged.title'), message: t('myTrades.toast.contextChanged.message') });
            return;
        }
        const retainedRequest = retryRequest?.operation === operation && retryRequest.tradeId === tradeId
            ? retryRequest
            : null;
        if (retryRequest && !retainedRequest) {
            addToast({ type: 'warning', title: t('myTrades.toast.retryPending.title'), message: t('myTrades.toast.retryPending.message') });
            return;
        }
        if (!retainedRequest && trades.some(trade => trade.id === tradeId && trade.is_frozen)) {
            addToast({ type: 'warning', title: t('myTrades.freeze.title'), message: t('myTrades.freeze.refusal') });
            return;
        }
        const request = retainedRequest ?? {
            operation,
            tradeId,
            idempotencyKey: createIdempotencyKey('trade-command'),
            authGeneration: getAuthGeneration(),
            supportContextId: getMarketSupportContextId(),
        };
        const executionEpoch = commandEpochRef.current;
        const commandToken = Symbol(`${operation}:${tradeId}`);
        const executionIsCurrent = () => (
            executionEpoch === commandEpochRef.current
            && request.authGeneration === getAuthGeneration()
            && request.supportContextId === getMarketSupportContextId()
        );
        activeCommandRef.current = commandToken;
        setActionLoadingId(tradeId);
        setKycBlocked(false);
        // The trade event this command causes must not play the alert tone for
        // the user who clicked. Record it before the request: the stream event
        // can arrive before the response.
        const ownEvent: OwnTradeActionEvent = operation === 'confirm' ? 'trade_confirmed' : 'trade_declined';
        recordOwnTradeAction(request.tradeId, ownEvent);
        try {
            const updatedTrade = operation === 'confirm'
                ? await api.trades.confirm(request.tradeId, request.idempotencyKey) as Trade
                : await api.trades.decline(request.tradeId, request.idempotencyKey) as Trade;
            if (!executionIsCurrent()) {
                if (executionEpoch === commandEpochRef.current) setRetryRequest(null);
                return;
            }
            if (updatedTrade?.id) setTrades(current => current.map(trade => trade.id === updatedTrade.id ? updatedTrade : trade));
            setRetryRequest(null);
            addToast(operation === 'confirm'
                ? { type: 'success', title: t('myTrades.toast.confirmed.title'), message: t('myTrades.toast.confirmed.message') }
                : { type: 'info', title: t('myTrades.toast.declined.title'), message: t('myTrades.toast.declined.message') });
            void fetchTradesRef.current(true);
        } catch (err: any) {
            // A command that certainly failed causes no event; keep the alert
            // for any later event on this trade. An unknown outcome keeps the record.
            if (!(err instanceof ApiOutcomeUnknownError)) forgetOwnTradeAction(request.tradeId, ownEvent);
            if (!executionIsCurrent()) {
                if (executionEpoch === commandEpochRef.current) setRetryRequest(null);
                return;
            }
            if (err instanceof ApiOutcomeUnknownError) {
                setRetryRequest(request);
                addToast({ type: 'warning', title: t('myTrades.toast.outcomeUnknown.title'), message: t('myTrades.toast.outcomeUnknown.message') });
                return;
            }
            if (err instanceof ApiError && err.status === 409 && err.code === 'TRADE_FROZEN') {
                setRetryRequest(null);
                setTrades(current => current.map(trade => trade.id === tradeId ? { ...trade, is_frozen: true } : trade));
                addToast({ type: 'warning', title: t('myTrades.freeze.title'), message: t('myTrades.freeze.refusal') });
                void fetchTradesRef.current(true);
                return;
            }
            if (isKycRequiredError(err)) {
                // Confirming is gated by KYC; decline and the other cleanup
                // commands are not. Show the reason and the /kyc link instead of
                // a generic failure toast.
                setRetryRequest(null);
                setKycBlocked(true);
                return;
            }
            setRetryRequest(null);
            // A refused retry says nothing about the first request, which may have completed.
            const failure = retainedRequest ? 'myTrades.toast.retryRefused'
                : operation === 'confirm' ? 'myTrades.toast.confirmFailed' : 'myTrades.toast.declineFailed';
            const reason = refusalReason(err);
            addToast({ type: 'warning', title: t(`${failure}.title`),
                message: t(`${failure}.message`) + (reason && ` ${t('refusal.reason', { reason })}`) });
        } finally {
            if (activeCommandRef.current === commandToken) {
                activeCommandRef.current = null;
                if (executionEpoch === commandEpochRef.current) setActionLoadingId(null);
            }
        }
    };

    const handleConfirm = (tradeId: string) => runTradeCommand('confirm', tradeId);
    const handleDecline = async (trade: Trade) => {
        await runTradeCommand('decline', trade.id);
        setDeclining(current => (current === trade ? null : current));
    };
    const showTab = (tab: FilterTab) => {
        setFilterTab(tab);
        setCurrentSkip(0);
    };

    // The API applies the selected status group before pagination. Keeping the
    // page intact here prevents a second, page-local filter from hiding rows.
    const filteredTrades = trades;

    if (!ready) return null;
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
    const containerClass = embedded ? 'min-w-0' : 'max-w-7xl mx-auto p-4 lg:p-10 pb-24';
    const pageHeading = !embedded && (
        <div className="mb-6 lg:mb-8">
            <h1 className="text-2xl lg:text-3xl v-heading">{t('myTrades.title')}</h1>
            <p className="text-slate-500 dark:text-slate-400 mt-1 lg:mt-2 text-sm lg:text-base">{t('myTrades.subtitle')}</p>
        </div>
    );

    // Statuses come from the backend, so an unknown value must still fall back to CANCELLED.
    const STATUS_CONFIG: Record<string, { label: string; tone: string }> = {
        PENDING_CONFIRMATION: {
            label: t('myTrades.status.pending'),
            tone: 'text-amber-700 dark:text-amber-400 bg-amber-100 dark:bg-amber-900/30 border-amber-200 dark:border-amber-800',
        },
        CONFIRMED: {
            label: t('myTrades.status.confirmed'),
            tone: 'text-blue-700 dark:text-blue-400 bg-blue-100 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800',
        },
        CANCELLED: {
            label: t('myTrades.status.cancelled'),
            tone: 'text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700',
        },
        DECLINED: {
            label: t('myTrades.status.declined'),
            tone: 'text-red-700 dark:text-red-400 bg-red-100 dark:bg-red-900/30 border-red-200 dark:border-red-800',
        },
    };

    const freezeReasons: Record<string, string> = {
        PAYMENT_DISPUTE: t('myTrades.freeze.reason.paymentDispute'),
        DELIVERY_DISPUTE: t('myTrades.freeze.reason.deliveryDispute'),
        TERMS_DISPUTE: t('myTrades.freeze.reason.termsDispute'),
        COMPLIANCE_REVIEW: t('myTrades.freeze.reason.complianceReview'),
        FRAUD_REVIEW: t('myTrades.freeze.reason.fraudReview'),
        COURT_ORDER: t('myTrades.freeze.reason.courtOrder'),
        OTHER: t('myTrades.freeze.reason.other'),
    };

    const renderFreeze = (trade: Trade) => {
        if (!trade.is_frozen) return null;
        const setAt = trade.freeze?.set_at;
        const hasValidTime = setAt && Number.isFinite(new Date(setAt).getTime());
        return (
            <div className="mt-2 min-w-44 space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <p className="flex items-center gap-1 font-bold"><AlertTriangle size={14} />{t('myTrades.freeze.title')}</p>
                <p>{freezeReasons[trade.freeze?.reason_code ?? ''] ?? t('myTrades.freeze.reason.unavailable')}</p>
                {hasValidTime && <p>{t('myTrades.freeze.setAt')} <time dateTime={setAt}>{new Date(setAt).toLocaleString(locale)}</time></p>}
            </div>
        );
    };

    // The other party started the trade, so this user is the one who can confirm it.
    const isCounterparty = (trade: Trade): boolean => {
        const userSide = getUserSide(trade);
        return (trade.initiated_by === 'BUYER' && userSide === 'SELLER')
            || (trade.initiated_by === 'SELLER' && userSide === 'BUYER');
    };

    const renderActions = (trade: Trade) => {
        const normalizedStatus = normalizeTradeLifecycleStatus(trade.status);

        if (normalizedStatus === 'PENDING_CONFIRMATION') {
            if (retryRequest) {
                return <span className="text-xs text-amber-600 dark:text-amber-400">{t('myTrades.retryPending')}</span>;
            }

            if (!isCounterparty(trade)) {
                return (
                    <span className="text-xs text-amber-600 dark:text-amber-400 italic flex items-center gap-1">
                        <Clock size={12} />
                        {t('myTrades.awaiting.counterparty')}
                    </span>
                );
            }

            return (
                <div className="space-y-2">
                    {trade.is_frozen && <p id={`trade-freeze-${trade.id}`} className="max-w-64 text-xs text-amber-700 dark:text-amber-300">{t('myTrades.freeze.blocked')}</p>}
                    <div className="flex items-center gap-4">
                        <button
                            onClick={() => setDeclining(trade)}
                            aria-describedby={trade.is_frozen ? `trade-freeze-${trade.id}` : undefined}
                            disabled={Boolean(trade.is_frozen) || actionLoadingId !== null || isChangingView}
                            className="px-3 py-1.5 border border-red-300 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40 text-xs font-bold rounded-lg transition-colors flex items-center gap-1 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2"
                        >
                            <XCircle size={12} />
                            {t('myTrades.btn.decline')}
                        </button>
                        <button
                            onClick={() => handleConfirm(trade.id)}
                            aria-describedby={trade.is_frozen ? `trade-freeze-${trade.id}` : undefined}
                            disabled={Boolean(trade.is_frozen) || actionLoadingId !== null || isChangingView || confirmTradeDenial !== null || Boolean(trade.fame_terms_snapshot && !fuelTermsReady)}
                            title={confirmTradeDenial?.message}
                            className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-bold rounded-lg transition-colors flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                        >
                            {actionLoadingId === trade.id && !declining ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                            {t('myTrades.btn.confirm')}
                        </button>
                    </div>
                </div>
            );
        }

        if (isConfirmedLikeTrade(trade.status)) {
            if (trade.is_frozen) {
                return <span className="text-xs text-amber-700 dark:text-amber-300">{t(trade.status === 'DELIVERED' ? 'myTrades.freeze.paymentBlocked' : 'myTrades.freeze.settlementBlocked')}</span>;
            }
            return (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                    {t('myTrades.note.offPlatform')}
                </span>
            );
        }

        return <span className="text-xs text-slate-400 dark:text-slate-500 italic">{t('myTrades.noActions')}</span>;
    };

    const loadError = (
        <div role="alert" className="v-card p-12 text-center">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30 mb-4">
                <AlertTriangle size={28} className="text-red-500" />
            </div>
            <h2 className="text-lg font-bold text-slate-700 dark:text-white mb-2">{t('myTrades.error.title')}</h2>
            <p className="text-slate-500 dark:text-slate-400 text-sm">{t('myTrades.error.message')}</p>
            <button
                onClick={() => fetchTrades(true)}
                className="mt-4 px-4 py-2 bg-[#5DADE2] hover:bg-[#4394C8] text-white font-bold text-sm rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5DADE2] focus-visible:ring-offset-2"
            >
                {t('myTrades.btn.tryAgain')}
            </button>
        </div>
    );

    if (!hasLoaded) {
        return (
            <div className={containerClass}>
                {pageHeading}
                {hasError ? loadError : <LazySkeleton name="myTrades" />}
            </div>
        );
    }

    return (
        <div className={containerClass}>
            <div className={embedded ? 'mb-3 flex justify-end' : 'mb-6 lg:mb-8 flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4'}>
                {!embedded && <div>
                    <h1 className="text-2xl lg:text-3xl v-heading">{t('myTrades.title')}</h1>
                    <p className="text-slate-500 dark:text-slate-400 mt-1 lg:mt-2 text-sm lg:text-base">{t('myTrades.subtitle.full')}</p>
                </div>}
                <button
                    onClick={() => fetchTrades(true)}
                    disabled={isRefreshing}
                    className="flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-[#5DADE2] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5DADE2] focus-visible:ring-offset-2"
                >
                    <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
                    {t('myTrades.btn.refresh')}
                </button>
            </div>

            <div ref={tabsRef} className="flex items-center gap-1 mb-6 bg-slate-100 dark:bg-slate-800 rounded-lg p-1 w-fit">
                {(['ALL', 'ACTIVE', 'COMPLETED'] as FilterTab[]).map((tab) => (
                    <button
                        key={tab}
                        aria-pressed={filterTab === tab}
                        onClick={() => showTab(tab)}
                        className={`px-4 py-2 text-sm font-bold rounded transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5DADE2] focus-visible:ring-offset-2 ${
                            filterTab === tab
                                ? 'bg-white dark:bg-slate-700 text-slate-800 dark:text-white shadow-sm'
                                : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                        }`}
                    >
                        {tab === 'ALL' ? t('myTrades.tab.all') : tab === 'ACTIVE' ? t('myTrades.tab.active') : t('myTrades.tab.completed')}
                    </button>
                ))}
            </div>

            {confirmTradeDenial && trades.some(trade => (
                normalizeTradeLifecycleStatus(trade.status) === 'PENDING_CONFIRMATION' && isCounterparty(trade)
            )) && (
                <AbilityDenialNote denial={confirmTradeDenial} className="mb-4" />
            )}

            {retryRequest && (
                <div role="status" className="mb-6 flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
                    <span>{t('myTrades.retryBanner')}</span>
                    <button
                        type="button"
                        onClick={() => runTradeCommand(retryRequest.operation, retryRequest.tradeId)}
                        disabled={actionLoadingId !== null}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-500 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                    >
                        {actionLoadingId !== null ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                        {t('myTrades.btn.retrySafely')}
                    </button>
                </div>
            )}

            {kycBlocked && <KycRequiredNotice className="mb-6" />}

            {hasError && viewLoaded && (
                <div role="alert" className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                    <span className="flex items-center gap-2">
                        <AlertTriangle size={16} />
                        {t('myTrades.error.message')}
                    </span>
                    <button
                        type="button"
                        onClick={() => fetchTrades(true)}
                        className="font-bold underline underline-offset-2"
                    >
                        {t('myTrades.btn.tryAgain')}
                    </button>
                </div>
            )}

            {hasError && !viewLoaded ? loadError : isChangingView && filteredTrades.length === 0 ? (
                <div role="status" className="v-card p-12 text-center text-sm text-slate-500 dark:text-slate-400">{t('myTrades.loading')}</div>
            ) : filteredTrades.length === 0 ? (
                <div className="v-card p-12 text-center border-dashed">
                    <Package className="mx-auto h-12 w-12 text-slate-300 dark:text-slate-600 mb-4" />
                    <h3 className="text-lg font-bold text-slate-500 dark:text-slate-400">{t('myTrades.empty.title')}</h3>
                    <p className="text-slate-400 dark:text-slate-500 mt-1 text-sm">
                        {filterTab === 'ALL'
                            ? t('myTrades.empty.all')
                            : filterTab === 'ACTIVE'
                                ? t('myTrades.empty.active')
                                : t('myTrades.empty.completed')}
                    </p>
                    {filterTab === 'ALL' ? (
                        <Link to="/app/marketplace" className={emptyActionClass}>{t('matchSuggestions.openMarketplace')}</Link>
                    ) : (
                        <button
                            type="button"
                            onClick={() => {
                                showTab('ALL');
                                tabsRef.current?.querySelector('button')?.focus();
                            }}
                            className={emptyActionClass}
                        >
                            {t('myTrades.empty.showAll')}
                        </button>
                    )}
                </div>
            ) : (
                <div aria-busy={isChangingView} className={`v-card overflow-hidden ${isChangingView ? 'opacity-60' : ''}`}>
                    <div className="overflow-x-auto fade-edges-x">
                        <table className="w-full text-left">
                            <thead>
                                <tr className="bg-slate-50 dark:bg-slate-900/50 text-xs uppercase text-slate-500 dark:text-slate-400 font-bold tracking-wider">
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.date')}</th>
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.fuel')}</th>
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.region')}</th>
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.side')}</th>
                                    <th className="px-4 lg:px-6 py-4 text-right">{t('myTrades.col.qty')}</th>
                                    {userRole !== 'BUYER' && (
                                        <>
                                            <th className="px-4 lg:px-6 py-4 text-right">{t('myTrades.col.price')}</th>
                                            <th className="px-4 lg:px-6 py-4 text-right">{t('myTrades.col.total')}</th>
                                        </>
                                    )}
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.counterparty')}</th>
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.status')}</th>
                                    <th className="px-4 lg:px-6 py-4">{t('myTrades.col.actions')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-700 text-sm">
                                {filteredTrades.map((trade) => {
                                    const userSide = getUserSide(trade);
                                    const normalizedStatus = normalizeTradeLifecycleStatus(trade.status);
                                    const displaySide = userSide === 'BUYER'
                                        ? t('myTrades.side.buy')
                                        : userSide === 'SELLER'
                                            ? t('myTrades.side.sell')
                                            : '—';
                                    const quantity = tradeDisplayQuantityMt(trade);
                                    const price = tradeDisplayPricePerMt(trade);
                                    const total = tradeGrossNotionalUsd(trade);
                                    const statusCfg = STATUS_CONFIG[normalizedStatus] || STATUS_CONFIG.CANCELLED;
                                    const counterpartyIsHidden = trade.is_anonymous && normalizedStatus === 'PENDING_CONFIRMATION';
                                    const counterpartyName = userSide === 'BUYER'
                                        ? (trade.seller_name || t('myTrades.counterparty.seller'))
                                        : (trade.buyer_name || t('myTrades.counterparty.buyer'));

                                    return (
                                        <React.Fragment key={trade.id}>
                                        <tr className="hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors">
                                            <td className="px-4 lg:px-6 py-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                {new Date(trade.created_at).toLocaleDateString(locale, { timeZone: 'UTC' })}
                                            </td>
                                            <td className="px-4 lg:px-6 py-4">
                                                <span className="inline-block px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-bold rounded border border-blue-100 dark:border-blue-800">
                                                    {trade.product_name || trade.fuel_type}
                                                </span>
                                                {trade.availability_window && (
                                                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                        {formatAvailabilityWindow(trade.availability_window, locale)}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="px-4 lg:px-6 py-4 text-slate-600 dark:text-slate-300 font-medium">
                                                {trade.delivery_point_name || trade.region}
                                            </td>
                                            <td className="px-4 lg:px-6 py-4">
                                                <span className={`inline-flex items-center gap-1.5 text-xs font-bold ${userSide === 'BUYER' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                                                    {userSide === 'BUYER' ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                                                    {displaySide}
                                                </span>
                                            </td>
                                            <td className="px-4 lg:px-6 py-4 text-right font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                                {quantity.toLocaleString(locale)}
                                            </td>
                                            {userRole !== 'BUYER' && (
                                                <>
                                                    <td className="px-4 lg:px-6 py-4 text-right font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                                                        ${price.toLocaleString(locale)}
                                                    </td>
                                                    <td className="px-4 lg:px-6 py-4 text-right font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                                        ${total.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                    </td>
                                                </>
                                            )}
                                            <td className="px-4 lg:px-6 py-4">
                                                {counterpartyIsHidden ? (
                                                    <span className="inline-flex items-center gap-1 text-xs text-slate-400 dark:text-slate-500 italic">
                                                        <EyeOff size={12} />
                                                        {t('myTrades.anonymous')}
                                                    </span>
                                                ) : (
                                                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                                        {counterpartyName}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="px-4 lg:px-6 py-4">
                                                <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border ${statusCfg.tone}`}>
                                                    {statusCfg.label}
                                                </span>
                                                {renderFreeze(trade)}
                                            </td>
                                            <td className="px-4 lg:px-6 py-4">
                                                {renderActions(trade)}
                                            </td>
                                        </tr>
                                        {trade.fame_terms_snapshot && <tr className="bg-slate-50/70 dark:bg-slate-900/40">
                                            <td colSpan={userRole === 'BUYER' ? 8 : 10} className="px-4 py-3 lg:px-6">
                                                <details open={normalizedStatus === 'PENDING_CONFIRMATION'}>
                                                    <summary className="cursor-pointer text-sm font-semibold text-slate-700 dark:text-slate-200">{t('myTrades.fameTerms.title')}</summary>
                                                    <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t('myTrades.fameTerms.notice')}</p>
                                                    <div className="mt-4 space-y-5">
                                                        <FameOrderTermsDetails terms={trade.fame_terms_snapshot.bid} />
                                                        <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                                                            <h3 className="mb-3 text-sm font-semibold text-slate-800 dark:text-slate-100">{t('myTrades.fameTerms.supplier')}</h3>
                                                            <FameOrderTermsDetails terms={trade.fame_terms_snapshot.ask} />
                                                        </div>
                                                    </div>
                                                </details>
                                            </td>
                                        </tr>}
                                        {trade.lng_terms_snapshot && <tr className="bg-sky-50/60 dark:bg-sky-950/20">
                                            <td colSpan={userRole === 'BUYER' ? 8 : 10} className="px-4 py-3 lg:px-6">
                                                <details open={normalizedStatus === 'PENDING_CONFIRMATION'}>
                                                    <summary className="cursor-pointer text-sm font-semibold text-slate-700 dark:text-slate-200">{t('myTrades.lngTerms.title')}</summary>
                                                    <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{t('myTrades.lngTerms.notice')}</p>
                                                    <div className="mt-4 space-y-5">
                                                        <LngOrderTermsDetails terms={trade.lng_terms_snapshot.bid} />
                                                        <div className="border-t border-slate-200 pt-4 dark:border-slate-700">
                                                            <h3 className="mb-3 text-sm font-semibold text-slate-800 dark:text-slate-100">{t('myTrades.lngTerms.supplier')}</h3>
                                                            <LngOrderTermsDetails terms={trade.lng_terms_snapshot.ask} />
                                                        </div>
                                                    </div>
                                                </details>
                                            </td>
                                        </tr>}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            {totalCount > 0 && (isChangingView || loaded?.tab === filterTab) && (
                <div className="v-card border-t border-slate-200 dark:border-slate-700 px-4 bg-white dark:bg-slate-900">
                    <Pagination
                        total={totalCount}
                        skip={currentSkip}
                        limit={PAGE_SIZE}
                        onPageChange={setCurrentSkip}
                    />
                </div>
            )}
            <ConfirmModal
                isOpen={declining !== null}
                onClose={() => setDeclining(null)}
                onConfirm={() => { if (declining) void handleDecline(declining); }}
                title={t('myTrades.decline.title')}
                message={t('myTrades.decline.message')}
                confirmText={t('myTrades.decline.confirm')}
                cancelText={t('myTrades.decline.keep')}
                variant="danger"
                isLoading={declining !== null && actionLoadingId === declining.id}
            >
                {declining && (
                    <p className="mt-4 text-sm font-semibold text-slate-800 dark:text-slate-100">
                        {[
                            declining.product_name || declining.fuel_type,
                            declining.delivery_point_name || declining.region,
                            `${tradeDisplayQuantityMt(declining).toLocaleString(locale)} MT`,
                            // The table does not show prices to buyers either.
                            userRole !== 'BUYER' && `$${tradeDisplayPricePerMt(declining).toLocaleString(locale)}/MT`,
                        ].filter(Boolean).join(' · ')}
                    </p>
                )}
            </ConfirmModal>
        </div>
    );
};
