import { LazySkeleton } from './skeleton/LazySkeleton';
import React, { useMemo, useState } from 'react';
import { BellDot, Pin, Star, Trash2 } from 'lucide-react';

import { useWatchlist } from '../hooks/useWatchlist';
import { formatWatchlistSliceLabel, describeWatchlistEvent, getLatestEventForSlice, getLatestEventForTarget, getWatchlistEventActivity } from '../utils/watchlist';
import { MarketActivityBadge } from './trading/MarketActivityBadge';
import { useNamespace } from '../hooks/useNamespace';
import { useDashboardContentReady } from '../hooks/useDashboardContentReady';
import { formatAvailabilityWindow } from '../utils/availabilityWindow';
import i18n from '../i18n';
import { foldAway } from './motion/effects';
import { Odometer } from './motion/Odometer';

export const WatchlistPage: React.FC = () => {
    const { t, ready } = useNamespace('trading');
    const locale = i18n.resolvedLanguage ?? i18n.language ?? 'en';
    const [pendingRemovalIds, setPendingRemovalIds] = useState<ReadonlySet<string>>(new Set());
    const {
        radar,
        events,
        loading,
        error,
        nextCursor,
        loadMoreEvents,
        markEventRead,
        removeTarget,
    } = useWatchlist();

    useDashboardContentReady('WATCHLISTS', ready && !loading && !error);

    const targetLabels = useMemo(() => {
        const labels = new Map<string, string>();
        for (const slice of radar?.slices ?? []) {
            labels.set(slice.id, formatWatchlistSliceLabel(slice, t, locale));
            for (const pin of slice.pins) {
                labels.set(pin.id, pin.snapshot_market_product || formatWatchlistSliceLabel(slice, t, locale));
            }
        }
        return labels;
    }, [locale, radar, t, ready]);

    const handleRemoveTarget = async (button: HTMLElement, targetId: string, label: string) => {
        if (!window.confirm(t('watchlist.confirmRemove', { label }))) return;
        const card = button.closest('[data-watchlist-target]');
        setPendingRemovalIds((current) => new Set(current).add(targetId));
        try {
            await removeTarget(targetId, (drop) => foldAway(card, drop));
        } finally {
            setPendingRemovalIds((current) => new Set([...current].filter((id) => id !== targetId)));
        }
    };

    if (!ready || loading) return <LazySkeleton name="watchlist" />;

    return (
        <div className="h-full overflow-y-auto px-4 pb-8 pt-4 lg:px-10 lg:pt-8">
            <div className="mx-auto max-w-6xl space-y-6">
                <header className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.22em] text-emerald-600 dark:text-emerald-400">
                        <Star size={14} />
                        {t('watchlist.title')}
                    </div>
                    <div>
                        <h1 className="motion-reveal text-3xl font-black text-slate-900 dark:text-white">{t('watchlist.hero')}</h1>
                        <p className="mt-2 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
                            {t('watchlist.description')}
                        </p>
                    </div>
                    {radar && (
                        <div className="grid gap-3 sm:grid-cols-3">
                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
                                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">{t('watchlist.metrics.slices')}</div>
                                <div className="mt-2 text-2xl font-black text-slate-900 dark:text-white"><Odometer value={radar.total_slice_count} /></div>
                            </div>
                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
                                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">{t('watchlist.metrics.unread')}</div>
                                <div className="mt-2 text-2xl font-black text-emerald-600 dark:text-emerald-400"><Odometer value={radar.unread_event_count} /></div>
                            </div>
                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/40">
                                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400">{t('watchlist.metrics.pins')}</div>
                                <div className="mt-2 text-2xl font-black text-slate-900 dark:text-white"><Odometer value={radar.slices.reduce((count, slice) => count + slice.pins.length, 0)} /></div>
                            </div>
                        </div>
                    )}
                    {radar?.has_more_slices && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                            {t('watchlist.truncated', { visible: radar.slices.length, total: radar.total_slice_count })}
                        </div>
                    )}
                </header>

                {error && (
                    <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                        {locale.startsWith('zh') ? t('watchlist.error') : error}
                    </div>
                )}

                <section className="grid gap-4 lg:grid-cols-2">
                    {(radar?.slices ?? []).map((slice) => {
                        const latestEvent = getLatestEventForSlice(slice, events);
                        return (
                            <article key={slice.id} data-watchlist-target className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                                <div className="flex items-start justify-between gap-4">
                                    <div>
                                        <h2 className="text-lg font-black text-slate-900 dark:text-white">{formatWatchlistSliceLabel(slice, t, locale)}</h2>
                                        <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500 dark:text-slate-400">
                                            <span className="rounded-full bg-slate-100 px-2 py-1 dark:bg-slate-800">{t('watchlist.count.liveOrders', { count: slice.active_order_count })}</span>
                                            <span className="rounded-full bg-slate-100 px-2 py-1 dark:bg-slate-800">{t('watchlist.count.pins', { count: slice.pins.length })}</span>
                                            {slice.unread_event_count > 0 && (
                                                <span className="rounded-full bg-emerald-500/10 px-2 py-1 font-bold text-emerald-700 dark:text-emerald-300">
                                                    {t('watchlist.count.unread', { count: slice.unread_event_count })}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    <button
                                        onClick={(event) => handleRemoveTarget(event.currentTarget, slice.id, formatWatchlistSliceLabel(slice, t, locale))}
                                        disabled={pendingRemovalIds.has(slice.id)}
                                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600 dark:text-slate-400"
                                    >
                                        <Trash2 size={14} />
                                        {pendingRemovalIds.has(slice.id) ? t('watchlist.removing') : t('watchlist.untrack')}
                                    </button>
                                </div>

                                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-300">
                                    {latestEvent ? (
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span>{describeWatchlistEvent(latestEvent, t, locale)}</span>
                                            <MarketActivityBadge activity={getWatchlistEventActivity(latestEvent)} />
                                        </div>
                                    ) : t('watchlist.noSliceSignals')}
                                </div>

                                <div className="mt-4 space-y-2">
                                    {slice.pins.length === 0 ? (
                                        <div className="rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                                            {t('watchlist.noPins')}
                                        </div>
                                    ) : (
                                        slice.pins.map((pinTarget) => {
                                            const pinEvent = getLatestEventForTarget(pinTarget, events);
                                            return (
                                                <div key={pinTarget.id} data-watchlist-target className="rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-800">
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div>
                                                            <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                                                                <Pin size={14} className="text-emerald-500" />
                                                                {pinTarget.snapshot_market_product || t('watchlist.pinnedOrder')}
                                                            </div>
                                                            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                                                                {pinTarget.snapshot_delivery_point_name || slice.delivery_point_name} · {formatAvailabilityWindow(pinTarget.snapshot_availability_window || slice.availability_window_code, locale)}
                                                            </div>
                                                            <div className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                                                                {t('watchlist.pinTerms', {
                                                                    // The backend types both snapshots as floats, so the
                                                                    // boundary has already made them numbers.
                                                                    price: (pinTarget.snapshot_price_per_mt_usd ?? 0).toLocaleString(locale),
                                                                    quantity: (pinTarget.snapshot_remaining_quantity_mt ?? 0).toLocaleString(locale),
                                                                })}
                                                            </div>
                                                        </div>
                                                        <button
                                                            onClick={(event) => handleRemoveTarget(event.currentTarget, pinTarget.id, pinTarget.snapshot_market_product || t('watchlist.pinnedOrder').toLowerCase())}
                                                            disabled={pendingRemovalIds.has(pinTarget.id)}
                                                            className="-m-2 p-2 text-xs font-semibold text-slate-500 transition-colors hover:text-red-600"
                                                        >
                                                            {pendingRemovalIds.has(pinTarget.id) ? t('watchlist.removing') : t('watchlist.unpin')}
                                                        </button>
                                                    </div>
                                                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                                        <span>{pinEvent ? describeWatchlistEvent(pinEvent, t, locale) : t('watchlist.noPinChanges')}</span>
                                                        {pinEvent && <MarketActivityBadge activity={getWatchlistEventActivity(pinEvent)} />}
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </article>
                        );
                    })}
                </section>

                <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                    <div className="mb-4 flex items-center gap-2 text-lg font-black text-slate-900 dark:text-white">
                        <BellDot size={18} className="text-emerald-500" />
                        {t('watchlist.eventFeed')}
                    </div>
                    <div className="space-y-3">
                        {events.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
                                {t('watchlist.noActivity')}
                            </div>
                        ) : (
                            events.map((event) => (
                                <div key={event.id} className={`rounded-xl border px-4 py-3 ${event.is_read ? 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/40' : 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/60 dark:bg-emerald-950/20'}`}>
                                    <div className="flex items-start justify-between gap-4">
                                        <div>
                                            <div className="text-xs font-bold uppercase tracking-[0.16em] text-slate-400">
                                                {targetLabels.get(event.watchlist_target_id) || t(`watchlist.target.${event.target_type.toLowerCase()}`, { defaultValue: t('watchlist.target.unknown') })}
                                            </div>
                                            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                                                <span>{describeWatchlistEvent(event, t, locale)}</span>
                                                <MarketActivityBadge activity={getWatchlistEventActivity(event)} />
                                            </div>
                                            <div className="mt-2 text-[11px] text-slate-400">{new Date(event.created_at).toLocaleString(locale)}</div>
                                        </div>
                                        {!event.is_read && (
                                            <button
                                                onClick={() => markEventRead(event.id)}
                                                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:text-slate-300"
                                            >
                                                {t('watchlist.markRead')}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))
                        )}
                    </div>
                    {nextCursor && (
                        <div className="mt-4 flex justify-center">
                            <button
                                onClick={loadMoreEvents}
                                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:border-emerald-300 hover:text-emerald-700 dark:border-slate-700 dark:text-slate-200"
                            >
                                {t('watchlist.loadMore')}
                            </button>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
};
