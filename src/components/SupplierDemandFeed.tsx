import React, { useState, useEffect, useCallback } from 'react';
import { Loader2, Handshake, ArrowRight, TrendingUp } from 'lucide-react';
import { OrderBookOrder, Page } from '../types';
import { api } from '../services/api';
import type { MarketSlice } from '../utils/sliceUrl';
import { useNamespace } from '../hooks/useNamespace';
import { formatMarketProduct } from '../utils/marketProduct';
import { formatAvailabilityWindow } from '../utils/availabilityWindow';
import { describeMarketActivity, isDemoMarketActivity } from '../utils/marketActivity';
import { DemoBadge } from './ui/DemoBadge';
import i18n from '../i18n';

interface SupplierDemandFeedProps {
    onNavigate: (page: Page) => void;
    onOpenSlice?: (slice: MarketSlice) => void;
}

export const SupplierDemandFeed: React.FC<SupplierDemandFeedProps> = ({ onNavigate, onOpenSlice }) => {
    const { t, ready } = useNamespace('trading');
    const [bids, setBids] = useState<OrderBookOrder[]>([]);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);

    // Slice-aware handoff when the bid pins down a full slice; otherwise
    // fall back to the generic Marketplace view.
    const openBid = (bid: OrderBookOrder) => {
        if (onOpenSlice && bid.market_product && bid.delivery_point_name && bid.availability_window) {
            onOpenSlice({
                product: bid.market_product,
                port: bid.delivery_point_name,
                window: bid.availability_window,
            });
            return;
        }
        onNavigate('MARKETPLACE');
    };

    const fetchBids = useCallback(async () => {
        try {
            const page = await api.orderbook.listBidsPaged({ skip: 0, limit: 5 });
            setBids(page.items);
            setFailed(false);
        } catch {
            // Demand that is already shown stays until the next poll.
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchBids();
        const interval = setInterval(fetchBids, 30_000);
        return () => clearInterval(interval);
    }, [fetchBids]);

    if (!ready) return null;
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';

    if (loading) {
        return (
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6">
                <h3 className="text-sm font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-4">{t('supplierDemand.title')}</h3>
                <div className="flex justify-center py-4">
                    <Loader2 size={20} className="animate-spin text-emerald-500" />
                </div>
            </div>
        );
    }

    return (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-6">
            <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{t('supplierDemand.title')}</h3>
                {bids.length > 0 && (
                    <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                        <TrendingUp size={12} />
                        {t('supplierDemand.activeBids', { count: bids.length })}
                    </span>
                )}
            </div>

            {failed && bids.length === 0 ? (
                <div role="alert" className="text-center py-6">
                    <p className="text-sm text-slate-600 dark:text-slate-300">{t('supplierDemand.error')}</p>
                    <button
                        type="button"
                        onClick={() => {
                            setLoading(true);
                            void fetchBids();
                        }}
                        className="mt-3 text-sm font-bold text-emerald-600 underline dark:text-emerald-400"
                    >
                        {t('myTrades.btn.tryAgain')}
                    </button>
                </div>
            ) : bids.length === 0 ? (
                <div className="text-center py-6">
                    <Handshake className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600 mb-2" />
                    <p className="text-sm text-slate-400 dark:text-slate-500">
                        {t('supplierDemand.empty')}
                    </p>
                    <button
                        type="button"
                        onClick={() => onNavigate('MARKETPLACE')}
                        className="mt-3 text-xs text-emerald-600 dark:text-emerald-400 font-medium hover:underline"
                    >
                        {t('supplierDemand.viewAll')}
                    </button>
                </div>
            ) : (
                <div className="space-y-2">
                    {bids.map(bid => (
                        <button
                            key={bid.id}
                            onClick={() => openBid(bid)}
                            className="w-full flex items-center justify-between p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50 hover:bg-emerald-50 dark:hover:bg-emerald-900/10 border border-slate-100 dark:border-slate-700/50 transition-colors group text-left"
                        >
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-0.5">
                                    <span className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase">{bid.market_product ? formatMarketProduct(bid.market_product) : bid.fuel_type}</span>
                                    {bid.fuel_grade && bid.fuel_grade !== 'Conventional' && bid.fuel_grade !== bid.market_product && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-medium">
                                            {t(`grade.${bid.fuel_grade.toLowerCase()}`, { defaultValue: t('grade.other') })}
                                        </span>
                                    )}
                                    {isDemoMarketActivity(bid)
                                        ? <DemoBadge small>{t('marketActivity.demo.short')}</DemoBadge>
                                        : describeMarketActivity(bid, t).tone === 'mixed' && <DemoBadge small>{t('marketActivity.mixed.short')}</DemoBadge>}
                                </div>
                                <div className="text-sm text-slate-700 dark:text-slate-300">
                                    <span className="font-medium">{bid.quantity_mt.toLocaleString()} MT</span>
                                    <span className="text-slate-400 mx-1.5">{t('supplierDemand.at')}</span>
                                    <span className="font-bold text-emerald-600 dark:text-emerald-400">${bid.price_per_mt_usd.toFixed(0)}/MT</span>
                                </div>
                                <div className="text-xs text-slate-400 mt-0.5">{bid.region} • {formatAvailabilityWindow(bid.availability_window, locale)}</div>
                            </div>
                            <ArrowRight size={16} className="text-slate-300 group-hover:text-emerald-500 transition-colors flex-shrink-0 ml-2" />
                        </button>
                    ))}
                    {bids.length >= 5 && (
                        <button
                            onClick={() => onNavigate('MARKETPLACE')}
                            className="w-full text-center text-xs text-emerald-600 dark:text-emerald-400 font-medium py-2 hover:underline"
                        >
                            {t('supplierDemand.viewAll')}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};
