import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Activity, Clock3, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import type { TradeTapeEntry } from '../types';
import { useNamespace } from '../hooks/useNamespace';
import { formatMarketProduct } from '../utils/marketProduct';
import { describeMarketActivity } from '../utils/marketActivity';
import { MarketActivityBadge } from './trading/MarketActivityBadge';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import { usePublicMarketRefresh } from '../hooks/usePublicMarketRefresh';

const FUEL_DOT_COLORS: Record<string, string> = {
    BIO_METHANOL: 'bg-violet-500',
    E_METHANOL: 'bg-cyan-500',
    BIO_ETHANOL: 'bg-orange-500',
    SYNTHETIC_ETHANOL: 'bg-amber-500',
    B30: 'bg-emerald-500',
    B100: 'bg-lime-500',
    UCOME_B100: 'bg-emerald-500',
    BIO_LNG: 'bg-sky-500',
    methanol: 'bg-violet-500',
    ethanol: 'bg-orange-500',
    fame: 'bg-emerald-500',
    lng: 'bg-sky-500',
};

function getDotColor(entry: TradeTapeEntry): string {
    if (entry.market_product && FUEL_DOT_COLORS[entry.market_product]) return FUEL_DOT_COLORS[entry.market_product];
    return FUEL_DOT_COLORS[entry.fuel_type.toLowerCase()] ?? 'bg-slate-400';
}

function shortFuel(fuelType: string): string {
    const map: Record<string, string> = {
        methanol: 'Methanol',
        ethanol: 'Ethanol',
        fame: 'FAME',
    };
    return map[fuelType.toLowerCase()] ?? fuelType;
}

function gradeTag(grade: string | undefined, t: TFunction): string {
    if (!grade) return '';
    const g = grade.toLowerCase();
    if (g === 'green') return t('grade.greenShort');
    if (g === 'bio') return t('grade.bioShort');
    if (g === 'conventional') return t('grade.conventionalShort');
    return t('grade.other');
}

function shouldShowActivityBadge(entry: TradeTapeEntry, t: TFunction): boolean {
    const descriptor = describeMarketActivity(entry, t);
    return descriptor.tone !== 'live' && descriptor.tone !== 'empty';
}

function relativeTime(dateStr: string, t: TFunction): string {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return t('tradeTape.now');
    if (mins < 60) return t('tradeTape.relative.minutes', { count: mins });
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return t('tradeTape.relative.hours', { count: hrs });
    const days = Math.floor(hrs / 24);
    return t('tradeTape.relative.days', { count: days });
}

interface TradeTapeProps {
    fuelType?: string;
    marketProduct?: string;
    availability?: string;
    region?: string;
    deliveryPointId?: string;
}

export const TradeTape: React.FC<TradeTapeProps> = ({ fuelType, marketProduct, availability, region, deliveryPointId }) => {
    const { t, ready } = useNamespace('trading');
    const [trades, setTrades] = useState<TradeTapeEntry[]>([]);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const requestGeneration = useRef(0);
    const latestRequest = useRef(0);
    const requestsInFlight = useRef(new Map<string, symbol>());
    const needsInitialLoad = useRef(true);
    const requestScope = JSON.stringify([fuelType, marketProduct, availability, region, deliveryPointId]);
    const currentRequestScope = useRef(requestScope);
    currentRequestScope.current = requestScope;

    const fetchData = useCallback(async (silent = false, force = false) => {
        if (!force && requestsInFlight.current.has(requestScope)) return;
        const requestToken = Symbol(requestScope);
        requestsInFlight.current.set(requestScope, requestToken);
        const generation = requestGeneration.current;
        const requestId = ++latestRequest.current;
        if (!silent) setLoading(true);
        try {
            const params = {
                fuel_type: fuelType && fuelType !== 'All' ? fuelType : undefined,
                market_product: marketProduct,
                delivery_point_id: deliveryPointId || undefined,
                region: deliveryPointId ? undefined : region || undefined,
                availability_window: availability || undefined,
                limit: 20,
            };
            const data = await (force
                ? api.tradeTape.list(params, { force: true })
                : api.tradeTape.list(params));
            if (generation !== requestGeneration.current || requestId !== latestRequest.current || requestScope !== currentRequestScope.current) return;
            // Handle both response shapes
            const items: TradeTapeEntry[] = data.items ?? [];
            setTrades(Array.isArray(items) ? items : []);
            setTotal(data.total ?? items.length ?? 0);
            setFailed(false);
        } catch {
            // A failed refresh keeps the last rows; only a failed first load has nothing to show.
            if ((!silent || needsInitialLoad.current) && generation === requestGeneration.current && requestId === latestRequest.current && requestScope === currentRequestScope.current) {
                setTrades([]);
                setTotal(0);
                setFailed(true);
            }
        } finally {
            if (requestsInFlight.current.get(requestScope) === requestToken) requestsInFlight.current.delete(requestScope);
            if (generation === requestGeneration.current && requestId === latestRequest.current && requestScope === currentRequestScope.current) {
                needsInitialLoad.current = false;
                setLoading(false);
            }
        }
    }, [availability, deliveryPointId, fuelType, marketProduct, region, requestScope]);

    useEffect(() => {
        requestGeneration.current += 1;
        needsInitialLoad.current = true;
        setLoading(true);
        setFailed(false);
        if (!document.hidden) void fetchData(false);
        return () => {
            requestGeneration.current += 1;
            requestsInFlight.current.delete(requestScope);
        };
    }, [fetchData, requestScope]);

    // Refresh only while visible, including an immediate refresh when the page resumes.
    useEffect(() => {
        const refreshWhenVisible = () => {
            if (!document.hidden) void fetchData(!needsInitialLoad.current);
        };
        const interval = window.setInterval(refreshWhenVisible, 30_000);
        document.addEventListener('visibilitychange', refreshWhenVisible);
        return () => {
            window.clearInterval(interval);
            document.removeEventListener('visibilitychange', refreshWhenVisible);
        };
    }, [fetchData]);

    const refreshFromPublicEvent = useCallback(() => {
        if (document.hidden) return Promise.resolve();
        return fetchData(true, true);
    }, [fetchData]);
    usePublicMarketRefresh(refreshFromPublicEvent);

    if (!ready) return null;
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';

    // A retry keeps the panel, so its button keeps the focus.
    if (loading && !failed) {
        return (
            <div className="v-glass px-4 py-2 mb-0 flex items-center gap-2 text-slate-400 text-xs">
                <Loader2 size={14} className="animate-spin" />
                {t('tradeTape.loading')}
            </div>
        );
    }

    return (
        <div className="v-glass mb-0 overflow-hidden h-full flex flex-col" data-tour="trade-tape">
            {/* Header bar */}
            <div className="flex items-center justify-between px-4 py-2 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50">
                <div className="flex items-center gap-2">
                    <Activity size={14} className="text-slate-400" />
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200 uppercase tracking-wide">
                        {t('tradeTape.title')}
                    </span>
                    {!failed && <span className="text-[10px] text-slate-400 font-medium">
                        {t('tradeTape.count', { count: total })}
                    </span>}
                </div>
                <div className="flex items-center gap-1.5">
                    <Clock3 size={11} className="text-slate-400" aria-hidden="true" />
                    <span className="text-[10px] text-slate-400 font-medium">
                        {deliveryPointId ? t('tradeTape.status.deliveryPointHistory') : t('tradeTape.status.regionHistory')}
                    </span>
                </div>
            </div>

            {/* Trade entries */}
            {failed ? (
                <div className="px-4 py-3 text-center text-xs text-slate-500 dark:text-slate-400">
                    <p role="status">{t('tradeTape.error')}</p>
                    <button type="button" onClick={() => { void fetchData(false); }} className="mt-1 font-bold underline">
                        {t(loading ? 'tradeTape.loading' : 'orderBook.retry')}
                    </button>
                </div>
            ) : trades.length === 0 ? (
                <div className="px-4 py-3 text-center text-xs text-slate-400">
                    {t('tradeTape.empty')}
                </div>
            ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-700/50 flex-1 overflow-y-auto">
                    {trades.map(t2 => (
                        <div key={t2.id} className="flex items-center justify-between px-4 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/30 transition-colors">
                            <div className="flex items-center gap-2 min-w-0">
                                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${getDotColor(t2)}`} />
                                <span className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                                    {t2.market_product ? formatMarketProduct(t2.market_product) : shortFuel(t2.fuel_type)}
                                    {t2.fuel_grade && t2.market_product !== 'UCOME_B100' && t2.fuel_grade !== t2.market_product && (
                                        <span className="ml-1 text-slate-400 text-[10px]">{gradeTag(t2.fuel_grade, t)}</span>
                                    )}
                                    {shouldShowActivityBadge(t2, t) && <MarketActivityBadge activity={t2} className="ml-1" />}
                                </span>
                            </div>
                            <div className="flex items-center gap-3 flex-shrink-0">
                                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                                    {t2.quantity_mt.toLocaleString(locale, { maximumFractionDigits: 2 })} MT
                                </span>
                                <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">
                                    ${t2.price_per_mt_usd.toLocaleString(locale, { maximumFractionDigits: 2 })}/MT
                                </span>
                                <span className="min-w-8 whitespace-nowrap text-right text-[10px] text-slate-400">
                                    {relativeTime(t2.confirmed_at, t)}
                                </span>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};
