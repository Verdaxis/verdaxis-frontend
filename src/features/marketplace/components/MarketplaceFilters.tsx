import React from 'react';
import { ChevronDown } from 'lucide-react';
import { MarketProduct, ORDERBOOK_MARKET_PRODUCTS } from '../../../types';
import { SPOT_WINDOW } from '../../../utils/availabilityWindow';
import { formatMarketProduct } from '../../../utils/marketProduct';
import { InfoTip } from '../../../components/ui/InfoTip';
import { VerdaxisSelect } from '../../../components/ui/VerdaxisSelect';


import type { TFunction } from 'i18next';
import type { ComponentProps } from 'react';
const ALL_MARKET_PRODUCTS = 'All';
const MARKET_PRODUCT_FILTERS: Array<'All' | MarketProduct> = ['All', ...ORDERBOOK_MARKET_PRODUCTS];

// On a wide screen the label stands beside its list, so the open filters stay low.
const FILTER_CLASS = 'min-w-0 xl:flex xl:items-center xl:gap-3';

interface MarketplaceFiltersProps {
    t: TFunction;
    marketProduct: 'All' | MarketProduct;
    marketProductCounts: Record<string, number>;
    handleProductChipClick: (product: 'All' | MarketProduct) => void;
    filtersExpanded: boolean;
    setFiltersExpanded: React.Dispatch<React.SetStateAction<boolean>>;
    portInput: string;
    handlePortChange: (value: string) => void;
    portOptions: ComponentProps<typeof VerdaxisSelect>['options'];
    availability: string;
    setAvailability: (value: string) => void;
    availabilityOptions: { value: string; label: string }[];
    sortBy: string;
    handleSortChange: (value: string) => void;
    /** Orders in the tab on screen, or null while they are not known. */
    currentSliceCount: number | null;
    sliceSummary: string;
    hasActiveSliceFilters: boolean;
    clearMarketFilters: () => void;
}

export function MarketplaceFilters({ t, marketProduct, marketProductCounts, handleProductChipClick, filtersExpanded, setFiltersExpanded, portInput, handlePortChange, portOptions, availability, setAvailability, availabilityOptions, sortBy, handleSortChange, currentSliceCount, sliceSummary, hasActiveSliceFilters, clearMarketFilters }: MarketplaceFiltersProps) {
    return <>
                    {/* Unified filter rail */}
                    <div className="v-glass p-3 mb-3 relative z-[90]">
                        <div className="flex flex-col gap-3">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                <div className="mr-auto flex items-center gap-1">
                                    <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">{t('marketplace.ucomeRfq.products')}</span>
                                    <InfoTip about={t('marketplace.ucomeRfq.products')} className="-my-1">{t('marketplace.b100.productsHint')}</InfoTip>
                                </div>
                                <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                    <span>
                                        {currentSliceCount !== null && `${t('marketplace.sliceCount', { count: currentSliceCount })} · `}{sliceSummary}
                                    </span>
                                </div>
                                {hasActiveSliceFilters && <button
                                    type="button"
                                    onClick={clearMarketFilters}
                                    className="text-xs font-bold text-slate-600 underline underline-offset-2 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                                >
                                    {t('marketplace.btn.clear')}
                                </button>}
                                <button
                                    type="button"
                                    data-tour="marketplace-filter-toggle"
                                    aria-expanded={filtersExpanded}
                                    aria-controls="marketplace-advanced-filters"
                                    onClick={() => setFiltersExpanded((expanded) => !expanded)}
                                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:border-slate-300 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-slate-100"
                                >
                                    <span>{filtersExpanded ? t('marketplace.filter.hide') : t('marketplace.filter.more')}</span>
                                    <ChevronDown size={14} className={`transition-transform ${filtersExpanded ? 'rotate-180' : ''}`} />
                                </button>
                            </div>
                            <div className="flex flex-wrap gap-1.5 2xl:gap-2" data-tour="marketplace-product-filters">
                                {MARKET_PRODUCT_FILTERS.map((productCode) => {
                                    const isActive = marketProduct === productCode;
                                    const count = productCode === ALL_MARKET_PRODUCTS ? 0 : (marketProductCounts[productCode] || 0);
                                    const label = productCode === ALL_MARKET_PRODUCTS ? t('marketplace.filter.allProducts') : formatMarketProduct(productCode);
                                    return (
                                        <button
                                            type="button"
                                            key={productCode}
                                            data-tour={productCode === ORDERBOOK_MARKET_PRODUCTS[0] ? 'marketplace-product-sample' : undefined}
                                            data-market-product={productCode}
                                            aria-pressed={isActive}
                                            onClick={() => handleProductChipClick(productCode)}
                                            className={`rounded-full px-2.5 py-1.5 text-sm font-medium transition-all whitespace-nowrap xl:max-2xl:px-2 xl:max-2xl:text-[13px] 2xl:px-3 ${
                                                isActive
                                                    ? 'bg-slate-900 text-white shadow-md dark:bg-white dark:text-slate-900'
                                                    : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                                            }`}
                                        >
                                            {label}{count > 0 ? ` (${count})` : ''}
                                        </button>
                                    );
                                })}
                            </div>

                            {filtersExpanded && (
                                <div id="marketplace-advanced-filters" data-tour="marketplace-advanced-filters" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    <div className={FILTER_CLASS}>
                                        <label className="v-label mb-1 xl:mb-0">{t('marketplace.filter.port')}</label>
                                        <VerdaxisSelect
                                            className="xl:min-w-0 xl:flex-1"
                                            ariaLabel={t('marketplace.filter.port')}
                                            value={portInput}
                                            onChange={handlePortChange}
                                            options={portOptions}
                                            triggerTourId="marketplace-port-select"
                                            triggerClassName="v-input min-h-[42px] py-2.5"
                                        />
                                    </div>
                                    <div className={FILTER_CLASS}>
                                        <label className="v-label mb-1 xl:mb-0">{t('marketplace.filter.window')}</label>
                                        <VerdaxisSelect
                                            className="xl:min-w-0 xl:flex-1"
                                            ariaLabel={t('marketplace.filter.window')}
                                            value={availability}
                                            onChange={(value) => setAvailability(value)}
                                            options={[
                                                { value: '', label: t('marketplace.filter.anyWindow') },
                                                ...availabilityOptions.map(option => ({
                                                    value: option.value,
                                                    label: option.label,
                                                    tourId: option.value === SPOT_WINDOW ? 'marketplace-window-option-spot' : undefined,
                                                })),
                                            ]}
                                            triggerTourId="marketplace-window-select"
                                            triggerClassName="v-input min-h-[42px] py-2.5"
                                        />
                                    </div>
                                    <div className={FILTER_CLASS}>
                                        <label className="v-label mb-1 xl:mb-0">{t('marketplace.filter.sortBy')}</label>
                                        <VerdaxisSelect
                                            className="xl:min-w-0 xl:flex-1"
                                            ariaLabel={t('marketplace.filter.sortBy')}
                                            value={sortBy}
                                            onChange={handleSortChange}
                                            options={[
                                                { value: 'price_asc', label: t('marketplace.sort.priceAsc') },
                                                { value: 'price_desc', label: t('marketplace.sort.priceDesc') },
                                                { value: 'quantity_desc', label: t('marketplace.sort.largestQty') },
                                                { value: 'newest', label: t('marketplace.sort.newest') },
                                            ]}
                                            triggerClassName="v-input min-h-[42px] py-2.5"
                                        />
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>


    </>;
}
