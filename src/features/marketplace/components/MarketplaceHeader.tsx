import React from 'react';
import { RefreshCw, Plus, Star } from 'lucide-react';
import { MarketProduct } from '../../../types';


import type { TFunction } from 'i18next';
import type { MarketplaceRolePresentation } from './Marketplace';
import { AbilityDenialNote } from '../../../components/ui/AbilityDenialNote';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { AbilityDenial } from '../../../types/abilities';

// Added only while the server denies the action, so an allowed button keeps its markup.

interface MarketplaceHeaderProps {
    t: TFunction;
    configBase: MarketplaceRolePresentation;
    setOrderModalSide: (side: 'ASK' | 'BID') => void;
    /** Why the primary action is denied for this account, or null. */
    primaryActionDenial: AbilityDenial | null;
    marketTab: 'market' | 'orderbook' | 'my_orders';
    loadCatalogProducts: (force?: boolean) => Promise<void>;
    fetchProductCounts: (force?: boolean) => Promise<void>;
    fetchListings: (silent?: boolean, skip?: number, force?: boolean) => Promise<void>;
    currentSkip: number;
    fetchMyOrders: (force?: boolean) => Promise<void>;
    refreshing: boolean;
    isMarketSupportActive: boolean;
    currentSliceTarget: { marketProductCode: MarketProduct; deliveryPointId: string; availabilityWindowCode: string } | null;
    toggleSlice: (slice: { marketProductCode: MarketProduct; deliveryPointId: string; availabilityWindowCode: string }) => Promise<unknown>;
    isCurrentSliceTracked: boolean;
    /** Always in view, below the part that scrolls on a low window. */
    tabs: React.ReactNode;
    children: React.ReactNode;
}

export function MarketplaceHeader({ t, configBase, setOrderModalSide, primaryActionDenial, marketTab, loadCatalogProducts, fetchProductCounts, fetchListings, currentSkip, fetchMyOrders, refreshing, isMarketSupportActive, currentSliceTarget, toggleSlice, isCurrentSliceTracked, tabs, children }: MarketplaceHeaderProps) {
    return <>
            {/* Header */}
            <div className="flex-none flex flex-col relative z-[80] max-h-[50%]">
            <div className="min-h-0 overflow-y-auto overscroll-contain px-4 lg:px-10 pt-3 lg:pt-4">
                <div className="max-w-7xl mx-auto">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                        <div>
                            <div className="flex items-center gap-1">
                                <h1 className="text-2xl lg:text-3xl v-heading">{t('marketplace.title')}</h1>
                                <InfoTip about={t('marketplace.title')}>{t(configBase.subtitleKey)}</InfoTip>
                            </div>
                            {primaryActionDenial && (
                                <AbilityDenialNote denial={primaryActionDenial} id="marketplace-primary-action-denial" className="mt-1" />
                            )}
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                            <button
                                type="button"
                                data-tour="marketplace-primary-action"
                                onClick={() => setOrderModalSide(configBase.primaryAction.side)}
                                title={primaryActionDenial?.message}
                                aria-describedby={primaryActionDenial ? 'marketplace-primary-action-denial' : undefined}
                                className={`flex items-center gap-1.5 px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-white font-bold text-sm rounded-lg transition-colors shadow-sm hover:shadow`}
                            >
                                <Plus size={16} />
                                <span>{t(configBase.primaryAction.labelKey)}</span>
                            </button>
                            {marketTab !== 'orderbook' && <button
                                type="button"
                                onClick={() => {
                                    void loadCatalogProducts(true);
                                    void fetchProductCounts(true);
                                    if (marketTab === 'market') void fetchListings(true, currentSkip, true);
                                    else void fetchMyOrders(true);
                                }}
                                className="flex items-center gap-1.5 text-sm font-medium text-slate-500 hover:text-emerald-500 transition-colors"
                            >
                                <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
                                <span className="hidden sm:inline">{t('marketplace.btn.refresh')}</span>
                            </button>}
                            {!isMarketSupportActive && <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    onClick={async () => {
                                        if (!currentSliceTarget) return;
                                        await toggleSlice(currentSliceTarget);
                                    }}
                                    disabled={!currentSliceTarget}
                                    aria-describedby={currentSliceTarget ? undefined : 'marketplace-watch-hint'}
                                    aria-pressed={isCurrentSliceTracked}
                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${currentSliceTarget ? (isCurrentSliceTracked ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300' : 'border-slate-200 text-slate-600 hover:border-amber-200 hover:text-amber-700 dark:border-slate-700 dark:text-slate-200') : 'cursor-not-allowed border-slate-200 text-slate-300 dark:border-slate-800 dark:text-slate-600'}`}
                                >
                                    <Star size={15} fill={isCurrentSliceTracked ? 'currentColor' : 'none'} />
                                    <span>{isCurrentSliceTracked ? t('marketplace.btn.watchingMarket') : t('marketplace.btn.watchMarket')}</span>
                                </button>
                                {/* The place stays when the tip goes, so the buttons do not move. */}
                                <span className="inline-flex h-6 w-6">
                                    {!currentSliceTarget && <InfoTip id="marketplace-watch-hint" about={t('marketplace.btn.watchMarket')}>{t('marketplace.watchHint')}</InfoTip>}
                                </span>
                            </div>}
                        </div>
                    </div>
                    {children}

                </div>
            </div>
            <div className="flex-none px-4 lg:px-10"><div className="max-w-7xl mx-auto">{tabs}</div></div>
            </div>


    </>;
}
