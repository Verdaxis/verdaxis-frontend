import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    ArrowLeftRight,
    TrendingUp,
    Bell,
    Package,
    DollarSign,
    BarChart3,
    Loader2,
    Plus,
    Trash2,
    AlertTriangle,
    CheckCircle2,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../services/api';
import { subscribeToPriceAlertTriggers } from '../services/priceAlertEvents';
import { Trade, Product, DeliveryPoint, PriceAlert } from '../types';
import { useToast } from './Toast';
import { MyTrades } from './MyTrades';
import { buildTradePerformanceModel, tradeSliceKey } from '../utils/tradeAnalytics';
import { normalizeAvailabilityWindow } from '../utils/availabilityWindow';
import { getProductDisplayName, getProductDisplayNameFromReference } from '../utils/marketProduct';
import { useNamespace } from '../hooks/useNamespace';
import i18n from '../i18n';
import { foldAway } from './motion/effects';
import { Odometer } from './motion/Odometer';

// ─── Types ───────────────────────────────────────────────────────
type TabId = 'blotter' | 'performance' | 'alerts';

const TABS: { id: TabId; labelKey: string; icon: React.ElementType }[] = [
    { id: 'blotter', labelKey: 'tradeHistory.tab.blotter', icon: ArrowLeftRight },
    { id: 'performance', labelKey: 'tradeHistory.tab.performance', icon: TrendingUp },
    { id: 'alerts', labelKey: 'tradeHistory.tab.alerts', icon: Bell },
];

const FIELD_CLASS = 'w-full px-3 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-600 rounded-lg text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:border-[#5DADE2]';
const LABEL_CLASS = 'block text-xs font-bold text-slate-500 dark:text-slate-400 uppercase mb-1.5';
const FIELD_ERROR_CLASS = 'mt-1 text-xs text-red-600 dark:text-red-400';
const CREATE_CLASS = 'inline-flex items-center gap-1.5 px-4 py-2 bg-[#5DADE2] hover:bg-[#4394C8] text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

// ─── Performance Tab ─────────────────────────────────────────────
const PerformanceTab: React.FC = () => {
    const { t, ready } = useNamespace('trading');
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
    const [trades, setTrades] = useState<Trade[]>([]);
    const [referenceBySlice, setReferenceBySlice] = useState<Record<string, number>>({});
    const [referenceDates, setReferenceDates] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const [tradeReadFailed, setTradeReadFailed] = useState(false);
    const [readAttempt, setReadAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;

        (async () => {
            try {
                const data = await api.trades.myTrades(readAttempt > 0 ? { force: true } : undefined);
                if (cancelled) return;
                setTrades(data);

                const slices = new Map<string, { product_id: string; delivery_point_id: string; availability_window: string }>();
                for (const trade of data) {
                    const key = tradeSliceKey(trade);
                    if (!key || !trade.product_id || !trade.delivery_point_id) {
                        continue;
                    }
                    slices.set(key, {
                        product_id: trade.product_id,
                        delivery_point_id: trade.delivery_point_id,
                        availability_window: normalizeAvailabilityWindow(trade.availability_window),
                    });
                }

                const entries = await Promise.all(
                    Array.from(slices.entries()).map(async ([key, slice]) => {
                        try {
                            const response = await api.prices.getReference({
                                product_id: slice.product_id,
                                delivery_point_id: slice.delivery_point_id,
                                availability_window: slice.availability_window,
                                visibility: 'internal',
                            });
                            // The API sorts daily references newest first. Never borrow another slice's price.
                            const reference = response.prices.find((price) => tradeSliceKey(price) === key);
                            // The reference boundary converts `vwap_usd` to a number.
                            const vwap = reference?.vwap_usd ?? 0;
                            return { key, value: Number.isFinite(vwap) && vwap > 0 ? vwap : 0, date: reference?.date };
                        } catch {
                            return { key, value: 0, date: undefined };
                        }
                    })
                );

                if (!cancelled) {
                    const references = entries.filter(({ value }) => value > 0);
                    setReferenceBySlice(Object.fromEntries(references.map(({ key, value }) => [key, value])));
                    setReferenceDates(references.flatMap(({ date }) => date ? [date] : []).sort());
                }
            } catch {
                if (!cancelled) {
                    setTradeReadFailed(true);
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [readAttempt]);

    const model = useMemo(
        () => buildTradePerformanceModel(trades, referenceBySlice, {
            locale,
            unknownFuelLabel: t('tradeHistory.unknownFuel'),
        }),
        [locale, referenceBySlice, t, trades]
    );

    const maxVolume = model.volumeByFuel.length > 0
        ? Math.max(...model.volumeByFuel.map((entry) => entry.volumeMt))
        : 1;
    const maxMonthly = model.monthlyTradeCounts.length > 0
        ? Math.max(...model.monthlyTradeCounts.map((entry) => entry.count), 1)
        : 1;

    if (!ready) return null;

    if (loading) {
        return (
            <div className="flex items-center justify-center py-24">
                <Loader2 className="animate-spin text-slate-400" size={32} />
                <span className="ml-3 text-slate-500 dark:text-slate-400">{t('tradeHistory.performance.loading')}</span>
            </div>
        );
    }

    if (tradeReadFailed) {
        return (
            <div className="v-card p-12 text-center">
                <div role="alert">
                    <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30 mb-4">
                        <AlertTriangle size={28} className="text-red-500" aria-hidden="true" />
                    </div>
                    <h2 className="text-lg font-bold text-slate-700 dark:text-white mb-2">{t('myTrades.error.title')}</h2>
                </div>
                <button
                    type="button"
                    onClick={() => {
                        setTradeReadFailed(false);
                        setLoading(true);
                        setReadAttempt(attempt => attempt + 1);
                    }}
                    className="mt-4 px-4 py-2 bg-verdaxis text-slate-900 font-bold text-sm rounded-lg transition-colors hover:bg-verdaxis/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-verdaxis focus-visible:ring-offset-2"
                >
                    {t('myTrades.btn.tryAgain')}
                </button>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            <p className="text-sm text-slate-500 dark:text-slate-400">{t('tradeHistory.performance.scope')}</p>
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
                {[
                    { label: t('tradeHistory.performance.totalTrades'), value: model.totalTrades, icon: ArrowLeftRight, color: 'text-blue-500', bg: 'bg-blue-50 dark:bg-blue-900/20' },
                    { label: t('tradeHistory.performance.totalVolume'), value: model.totalVolumeMt.toLocaleString(locale), unit: ' MT', icon: Package, color: 'text-emerald-500', bg: 'bg-emerald-50 dark:bg-emerald-900/20' },
                    { label: t('tradeHistory.performance.weightedPrice'), value: `$${model.weightedAveragePriceUsd.toFixed(2)}`, icon: DollarSign, color: 'text-amber-500', bg: 'bg-amber-50 dark:bg-amber-900/20' },
                    { label: t('tradeHistory.performance.grossNotional'), value: `$${model.grossNotionalUsd.toLocaleString(locale, { maximumFractionDigits: 0 })}`, icon: BarChart3, color: 'text-violet-500', bg: 'bg-violet-50 dark:bg-violet-900/20' },
                ].map((kpi) => (
                    <div key={kpi.label} className="v-card p-4 lg:p-5">
                        <div className="flex items-center gap-3 mb-2">
                            <div className={`w-9 h-9 rounded-lg ${kpi.bg} flex items-center justify-center`}>
                                <kpi.icon size={18} className={kpi.color} />
                            </div>
                            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">{kpi.label}</span>
                        </div>
                        <p className="text-xl lg:text-2xl font-bold text-slate-800 dark:text-white font-['Montserrat']"><Odometer value={kpi.value} />{kpi.unit}</p>
                    </div>
                ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="v-card p-5">
                    <h3 className="text-sm font-bold text-slate-700 dark:text-white mb-4 uppercase tracking-wider">{t('tradeHistory.performance.volumeByFuel')}</h3>
                    {model.volumeByFuel.length === 0 ? (
                        <p className="text-sm text-slate-400 py-8 text-center">{t('tradeHistory.performance.noVolume')}</p>
                    ) : (
                        <div className="space-y-3">
                            {model.volumeByFuel.map((entry) => (
                                <div key={entry.fuel}>
                                    <div className="flex justify-between text-xs mb-1">
                                        <span className="font-bold text-slate-600 dark:text-slate-300">{entry.fuel}</span>
                                        <span className="text-slate-500 dark:text-slate-400">{entry.volumeMt.toLocaleString(locale)} MT</span>
                                    </div>
                                    <div className="h-3 bg-slate-100 dark:bg-slate-700 rounded-full overflow-hidden">
                                        <div
                                            className="h-full bg-gradient-to-r from-[#5DADE2] to-[#48C9B0] rounded-full transition-all duration-500"
                                            style={{ width: `${(entry.volumeMt / maxVolume) * 100}%` }}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="v-card p-5">
                    <h3 className="text-sm font-bold text-slate-700 dark:text-white mb-4 uppercase tracking-wider">{t('tradeHistory.performance.monthlyCount')}</h3>
                    <div className="flex items-end gap-4 h-40">
                        {model.monthlyTradeCounts.map((entry) => (
                            <div key={entry.label} className="flex-1 flex flex-col items-center">
                                <span className="text-sm font-bold text-slate-700 dark:text-white mb-1">{entry.count}</span>
                                <div className="w-full bg-slate-100 dark:bg-slate-700 rounded-t-lg overflow-hidden" style={{ height: '120px' }}>
                                    <div
                                        className="w-full bg-gradient-to-t from-[#5DADE2] to-[#85D4F2] rounded-t-lg transition-all duration-500"
                                        style={{
                                            height: `${maxMonthly > 0 ? (entry.count / maxMonthly) * 100 : 0}%`,
                                            marginTop: `${maxMonthly > 0 ? (1 - entry.count / maxMonthly) * 100 : 100}%`,
                                        }}
                                    />
                                </div>
                                <span className="text-xs text-slate-500 dark:text-slate-400 mt-2 font-medium">{entry.label}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>

            <div className="v-card p-5">
                <h3 className="text-sm font-bold text-slate-700 dark:text-white mb-4 uppercase tracking-wider">{t('tradeHistory.performance.executionVsReference')}</h3>
                {referenceDates.length > 0 && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                        {t('tradeHistory.performance.referenceDates', {
                            dates: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
                                new Date(referenceDates[0]), new Date(referenceDates[referenceDates.length - 1]),
                            ),
                        })}
                    </p>
                )}
                {model.fuelComparisons.length === 0 ? (
                    <p className="text-sm text-slate-400 py-8 text-center">{t('tradeHistory.performance.noReference')}</p>
                ) : (
                    <div className="overflow-x-auto fade-edges-x">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-xs text-slate-500 dark:text-slate-400 uppercase border-b border-slate-100 dark:border-slate-700">
                                    <th className="text-left py-2 font-bold">{t('tradeHistory.col.fuel')}</th>
                                    <th className="text-right py-2 font-bold">{t('tradeHistory.col.avgExecution')}</th>
                                    <th className="text-right py-2 font-bold">{t('tradeHistory.col.internalReference')}</th>
                                    <th className="text-right py-2 font-bold">{t('tradeHistory.col.difference')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50 dark:divide-slate-700/50">
                                {model.fuelComparisons.map((row) => (
                                    <tr key={row.fuel} className="hover:bg-slate-50 dark:hover:bg-slate-700/30">
                                        <td className="py-3 font-bold text-slate-700 dark:text-slate-200">{row.fuel}</td>
                                        <td className="py-3 text-right font-medium text-slate-600 dark:text-slate-300">${row.weightedExecutionUsd.toFixed(2)}</td>
                                        <td className="py-3 text-right font-medium text-slate-500 dark:text-slate-400">${row.weightedBenchmarkUsd.toFixed(2)}</td>
                                        <td className={`py-3 text-right font-bold ${row.differenceUsd <= 0 ? 'text-emerald-500' : 'text-amber-500'}`}>
                                            {row.differenceUsd < 0 ? '-' : '+'}{Math.abs(row.differenceUsd).toFixed(2)} ({row.differencePct.toFixed(1)}%)
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};

// ─── Alerts Tab ──────────────────────────────────────────────────
const AlertsTab: React.FC = () => {
    const { addToast } = useToast();
    const { t, ready } = useNamespace('trading');
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
    const [alerts, setAlerts] = useState<PriceAlert[]>([]);
    const [products, setProducts] = useState<Product[]>([]);
    const [deliveryPoints, setDeliveryPoints] = useState<DeliveryPoint[]>([]);
    const [loading, setLoading] = useState(true);
    const [alertsFailed, setAlertsFailed] = useState(false);
    const [catalogState, setCatalogState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const catalogFailed = catalogState === 'failed';
    const latestRead = useRef(0);
    const [showForm, setShowForm] = useState(false);
    const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set());
    const [creating, setCreating] = useState(false);

    // Form state
    const [formProductId, setFormProductId] = useState('');
    const [formDpId, setFormDpId] = useState('');
    const [formDirection, setFormDirection] = useState<'above' | 'below'>('above');
    const [formThreshold, setFormThreshold] = useState<number>(0);
    const [showMissing, setShowMissing] = useState(false);
    const fuelMissing = showMissing && !formProductId;
    const priceMissing = showMissing && formThreshold <= 0;
    const fuelRef = useRef<HTMLSelectElement>(null);
    const priceRef = useRef<HTMLInputElement>(null);
    const createRef = useRef<HTMLButtonElement>(null);
    const formWasOpen = useRef(false);

    // The button that opened the form is not on the page while the form is.
    useEffect(() => {
        if (showForm) fuelRef.current?.focus();
        else if (formWasOpen.current) createRef.current?.focus();
        formWasOpen.current = showForm;
    }, [showForm]);

    const closeForm = () => {
        setShowForm(false);
        setShowMissing(false);
    };

    const fetchAlerts = useCallback(async () => {
        const read = ++latestRead.current;
        try {
            const data = await api.alerts.list();
            if (read !== latestRead.current) return;
            setAlerts(data);
            setAlertsFailed(false);
        } catch {
            if (read === latestRead.current) setAlertsFailed(true);
        } finally {
            if (read === latestRead.current) setLoading(false);
        }
    }, []);

    const fetchCatalog = useCallback(async () => {
        try {
            const [productsData, points] = await Promise.all([api.catalog.products(), api.catalog.deliveryPoints()]);
            setProducts(productsData);
            setDeliveryPoints(points);
            setCatalogState('ready');
        } catch {
            setCatalogState('failed');
        }
    }, []);

    useEffect(() => {
        void fetchCatalog();
        void fetchAlerts();
        const unsubscribe = subscribeToPriceAlertTriggers(() => { void fetchAlerts(); });
        return () => {
            latestRead.current += 1;
            unsubscribe();
        };
    }, [fetchAlerts, fetchCatalog]);

    const handleCreate = async () => {
        if (!formProductId || formThreshold <= 0) {
            setShowMissing(true);
            (formProductId ? priceRef : fuelRef).current?.focus();
            return;
        }
        setCreating(true);
        try {
            await api.alerts.create({
                product_id: formProductId,
                delivery_point_id: formDpId || undefined,
                direction: formDirection,
                threshold_usd: formThreshold,
            });
            addToast({ type: 'success', title: t('tradeHistory.alert.createdTitle'), message: t('tradeHistory.alert.createdMessage') });
            closeForm();
            setFormProductId('');
            setFormDpId('');
            setFormDirection('above');
            setFormThreshold(0);
            await fetchAlerts();
        } catch (error) {
            const refused = error instanceof ApiError;
            addToast({
                type: 'warning',
                title: t(refused ? 'tradeHistory.alert.failedTitle' : 'tradeHistory.alert.createUnknownTitle'),
                message: t(refused ? 'tradeHistory.alert.createFailed' : 'tradeHistory.alert.createUnknown'),
            });
            // The alert may exist, and the message sends the user to the list.
            if (!refused) void fetchAlerts();
        } finally {
            setCreating(false);
        }
    };

    const handleDelete = async (button: HTMLElement, id: string) => {
        const row = button.closest('tr');
        setDeleting((current) => new Set(current).add(id));
        try {
            await api.alerts.delete(id);
            addToast({ type: 'info', title: t('tradeHistory.alert.deletedTitle'), message: t('tradeHistory.alert.deletedMessage') });
            await foldAway(row, () => setAlerts((current) => current.filter((alert) => alert.id !== id)));
            await fetchAlerts();
        } catch {
            // This request does not tell a refusal from a lost answer, so the list decides.
            addToast({ type: 'warning', title: t('tradeHistory.alert.deleteFailedTitle'), message: t('tradeHistory.alert.deleteFailed') });
            void fetchAlerts();
        } finally {
            setDeleting((current) => new Set([...current].filter((entry) => entry !== id)));
        }
    };

    const getProductName = (alert: PriceAlert) =>
        alert.product_name
            || (alert.market_product ? getProductDisplayNameFromReference(alert.market_product, products) : '')
            || getProductDisplayNameFromReference(alert.product_id, products);
    const getDpName = (id?: string) => id ? (deliveryPoints.find(d => d.id === id)?.name || id) : t('tradeHistory.alert.anyPort');

    if (!ready) return null;

    if (loading) {
        return (
            <div className="flex items-center justify-center py-24">
                <Loader2 className="animate-spin text-slate-400" size={32} />
                <span className="ml-3 text-slate-500 dark:text-slate-400">{t('tradeHistory.alert.loading')}</span>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {(alertsFailed || catalogFailed) && (
                <div role="alert" className="v-card flex items-center justify-between gap-3 p-4">
                    <div>
                        {alertsFailed && <p>{t('tradeHistory.alert.readFailed')}</p>}
                        {catalogFailed && <p id="alert-catalog-state">{t('tradeHistory.alert.catalogFailed')}</p>}
                    </div>
                    <button type="button" className="font-bold underline" onClick={() => {
                        if (alertsFailed) void fetchAlerts();
                        if (catalogFailed) void fetchCatalog();
                    }}>{t('myTrades.btn.tryAgain')}</button>
                </div>
            )}
            {/* Header */}
            <div className="flex items-center justify-between gap-4">
                <p className="text-sm text-slate-500 dark:text-slate-400">
                    {t('tradeHistory.alert.description')}
                </p>
                {!showForm && (
                    <div className="flex shrink-0 items-center gap-3">
                        {catalogState === 'loading' && (
                            <span id="alert-catalog-state" className="text-xs text-slate-500 dark:text-slate-400">{t('tradeHistory.alert.catalogLoading')}</span>
                        )}
                        <button
                            ref={createRef}
                            type="button"
                            disabled={catalogState !== 'ready'}
                            aria-describedby={catalogState !== 'ready' ? 'alert-catalog-state' : undefined}
                            onClick={() => setShowForm(true)}
                            className={CREATE_CLASS}
                        >
                            <Plus size={14} />
                            {t('tradeHistory.alert.create')}
                        </button>
                    </div>
                )}
            </div>

            {/* Inline Create Form */}
            {showForm && (
                <div className="v-card p-5 border-2 border-[#5DADE2]/30">
                    <h3 className="text-sm font-bold text-slate-700 dark:text-white mb-4 uppercase tracking-wider">{t('tradeHistory.alert.new')}</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label htmlFor="alert-fuel" className={LABEL_CLASS}>{t('tradeHistory.col.fuel')}</label>
                            <select
                                id="alert-fuel"
                                ref={fuelRef}
                                value={formProductId}
                                onChange={(event) => setFormProductId(event.target.value)}
                                aria-invalid={fuelMissing || undefined}
                                aria-describedby={fuelMissing ? 'alert-fuel-error' : undefined}
                                className={FIELD_CLASS}
                            >
                                <option value="">{t('tradeHistory.alert.selectFuel')}</option>
                                {products
                                        .filter((product) => product.is_active)
                                        .map((product) => (
                                            <option key={product.id} value={product.id}>{getProductDisplayName(product)}</option>
                                        ))}
                            </select>
                            {fuelMissing && <p id="alert-fuel-error" className={FIELD_ERROR_CLASS}>{t('tradeHistory.alert.fuelMissing')}</p>}
                        </div>
                        <div>
                            <label htmlFor="alert-port" className={LABEL_CLASS}>{t('tradeHistory.col.port')}</label>
                            <select
                                id="alert-port"
                                value={formDpId}
                                onChange={(event) => setFormDpId(event.target.value)}
                                className={FIELD_CLASS}
                            >
                                <option value="">{t('tradeHistory.alert.anyPort')}</option>
                                {deliveryPoints.map((dp) => (
                                    <option key={dp.id} value={dp.id}>{dp.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label htmlFor="alert-direction" className={LABEL_CLASS}>{t('tradeHistory.col.direction')}</label>
                            <select
                                id="alert-direction"
                                value={formDirection}
                                onChange={(event) => setFormDirection(event.target.value as 'above' | 'below')}
                                className={FIELD_CLASS}
                            >
                                <option value="above">{t('tradeHistory.alert.above')}</option>
                                <option value="below">{t('tradeHistory.alert.below')}</option>
                            </select>
                        </div>
                        <div>
                            <label htmlFor="alert-price" className={LABEL_CLASS}>{t('tradeHistory.alert.targetPrice')}</label>
                            <input
                                id="alert-price"
                                ref={priceRef}
                                type="number"
                                value={formThreshold || ''}
                                onChange={e => setFormThreshold(parseFloat(e.target.value) || 0)}
                                min={0}
                                step={1}
                                placeholder={t('tradeHistory.alert.pricePlaceholder')}
                                aria-invalid={priceMissing || undefined}
                                aria-describedby={priceMissing ? 'alert-price-error' : undefined}
                                className={FIELD_CLASS}
                            />
                            {priceMissing && <p id="alert-price-error" className={FIELD_ERROR_CLASS}>{t('tradeHistory.alert.priceMissing')}</p>}
                        </div>
                    </div>
                    <div className="mt-4 flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={closeForm}
                            disabled={creating}
                            className="px-4 py-2 text-sm font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors disabled:opacity-50"
                        >
                            {t('common.cancel')}
                        </button>
                        <button
                            type="button"
                            onClick={handleCreate}
                            disabled={creating}
                            className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-bold rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
                        >
                            {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                            {t(creating ? 'tradeHistory.alert.setting' : 'tradeHistory.alert.set')}
                        </button>
                    </div>
                </div>
            )}

            {/* Alerts List */}
            {alerts.length === 0 ? !alertsFailed && (
                <div className="v-card p-12 text-center border-dashed">
                    <Bell className="mx-auto h-12 w-12 text-slate-300 dark:text-slate-600 mb-4" />
                    <h3 className="text-lg font-bold text-slate-500 dark:text-slate-400">{t('tradeHistory.alert.emptyTitle')}</h3>
                    <p className="text-slate-400 dark:text-slate-500 mt-1 text-sm">{t('tradeHistory.alert.emptyBody')}</p>
                    {!showForm && (
                        <button
                            type="button"
                            disabled={catalogState !== 'ready'}
                            aria-describedby={catalogState !== 'ready' ? 'alert-catalog-state' : undefined}
                            onClick={() => setShowForm(true)}
                            className={`mt-4 ${CREATE_CLASS}`}
                        >
                            <Plus size={14} />
                            {t('tradeHistory.alert.create')}
                        </button>
                    )}
                </div>
            ) : (
                <div className="v-card overflow-hidden">
                    <div className="overflow-x-auto fade-edges-x">
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr className="bg-slate-50 dark:bg-slate-900/50 text-xs uppercase text-slate-500 dark:text-slate-400 font-bold tracking-wider">
                                    <th className="px-4 lg:px-6 py-3">{t('tradeHistory.col.fuel')}</th>
                                    <th className="px-4 lg:px-6 py-3">{t('tradeHistory.col.port')}</th>
                                    <th className="px-4 lg:px-6 py-3">{t('tradeHistory.col.direction')}</th>
                                    <th className="px-4 lg:px-6 py-3 text-right">{t('tradeHistory.col.targetPrice')}</th>
                                    <th className="px-4 lg:px-6 py-3">{t('tradeHistory.col.status')}</th>
                                    <th className="px-4 lg:px-6 py-3"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                                {alerts.map(alert => (
                                    <tr key={alert.id} className="hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors">
                                        <td className="px-4 lg:px-6 py-3">
                                            <span className="inline-block px-2 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-bold rounded border border-blue-100 dark:border-blue-800">
                                                {getProductName(alert)}
                                            </span>
                                        </td>
                                        <td className="px-4 lg:px-6 py-3 text-slate-600 dark:text-slate-300 font-medium">
                                            {getDpName(alert.delivery_point_id)}
                                        </td>
                                        <td className="px-4 lg:px-6 py-3">
                                            <span className={`inline-flex items-center gap-1 text-xs font-bold ${
                                                alert.direction === 'above' ? 'text-red-500' : 'text-emerald-500'
                                            }`}>
                                                {alert.direction === 'above' ? <TrendingUp size={12} /> : <TrendingUp size={12} className="rotate-180" />}
                                                {t(alert.direction === 'above' ? 'tradeHistory.alert.above' : 'tradeHistory.alert.below')}
                                            </span>
                                        </td>
                                        <td className="px-4 lg:px-6 py-3 text-right font-bold text-slate-700 dark:text-slate-200">
                                            ${alert.threshold_usd.toLocaleString(locale)}
                                        </td>
                                        <td className="px-4 lg:px-6 py-3">
                                            {alert.triggered_at ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 text-xs font-bold rounded-full border border-amber-200 dark:border-amber-800">
                                                    <AlertTriangle size={10} />
                                                    {t('tradeHistory.alert.triggered')}
                                                </span>
                                            ) : alert.is_active ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 text-xs font-bold rounded-full border border-emerald-200 dark:border-emerald-800">
                                                    <CheckCircle2 size={10} />
                                                    {t('tradeHistory.alert.active')}
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold rounded-full border border-slate-200 dark:border-slate-700">
                                                    {t('tradeHistory.alert.inactive')}
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-4 lg:px-6 py-3">
                                            <button
                                                onClick={(event) => handleDelete(event.currentTarget, alert.id)}
                                                disabled={deleting.has(alert.id)}
                                                aria-label={t('tradeHistory.alert.delete')}
                                                className="-m-[3px] p-[9px] text-slate-400 hover:text-red-500 transition-colors disabled:opacity-50"
                                                title={t('tradeHistory.alert.delete')}
                                            >
                                                {deleting.has(alert.id) ? (
                                                    <Loader2 size={14} className="animate-spin" />
                                                ) : (
                                                    <Trash2 size={14} />
                                                )}
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

// ─── Main TradeHistoryPage ───────────────────────────────────────
export const TradeHistoryPage: React.FC = () => {
    const { t, ready } = useNamespace('trading');
    // A price alert notification opens the page with `?tab=alerts`.
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedTab = searchParams.get('tab');
    const activeTab = TABS.find((tab) => tab.id === requestedTab)?.id ?? 'blotter';

    if (!ready) return null;

    return (
        <div className="max-w-7xl mx-auto p-4 lg:p-10 pb-24">
            {/* Header */}
            <div className="mb-6 lg:mb-8">
                <h1 className="text-2xl lg:text-3xl v-heading">{t('tradeHistory.title')}</h1>
                <p className="text-slate-500 dark:text-slate-400 mt-1 lg:mt-2 text-sm lg:text-base">
                    {t('tradeHistory.subtitle')}
                </p>
            </div>

            {/* Tab Switcher — sliding glass indicator matching Marketplace */}
            <div className="relative flex mb-6 bg-white/30 dark:bg-slate-800/30 rounded-lg p-0.5 backdrop-blur-sm border border-white/20 dark:border-slate-700/40 w-fit">
                {/* Sliding glass indicator */}
                <div
                    className="absolute top-0.5 bottom-0.5 rounded-md bg-white/90 dark:bg-slate-700/90 shadow-md backdrop-blur-sm border border-white/30 dark:border-slate-600/30 transition-all duration-300 ease-in-out"
                    style={{
                        left: activeTab === 'blotter'
                            ? '2px'
                            : activeTab === 'performance'
                                ? 'calc(33.33%)'
                                : 'calc(66.66%)',
                        width: 'calc(33.33% - 2px)',
                    }}
                />
                {TABS.map(tab => (
                    <button
                        key={tab.id}
                        aria-pressed={activeTab === tab.id}
                        onClick={() => setSearchParams({ tab: tab.id }, { replace: true })}
                        className={`relative z-10 px-5 py-1.5 text-xs font-bold rounded-md transition-colors duration-200 w-28 flex items-center justify-center gap-1.5 ${
                            activeTab === tab.id
                                ? 'text-slate-900 dark:text-white'
                                : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'
                        }`}
                    >
                        <tab.icon size={13} />
                        {t(tab.labelKey)}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            {activeTab === 'blotter' && <MyTrades embedded />}
            {activeTab === 'performance' && <PerformanceTab />}
            {activeTab === 'alerts' && <AlertsTab />}
        </div>
    );
};
