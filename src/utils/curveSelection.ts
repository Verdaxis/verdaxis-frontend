import type { MarketSlice } from './sliceUrl';

// Only publish mounted, resolved selections. A saved preference or pending
// navigation may refer to an entirely different market.
// The map allows independent product and port filters. Empty means all.
export type MapSelection = { product: MarketSlice['product'] | ''; port: string; window: 'SPOT' };
type Active = { curve: MarketSlice; marketplace: MarketSlice; map: MapSelection };
const active: Partial<Active> = {};
const listeners = new Set<() => void>();

export const readMapSelection = () => active.map ?? null;
export const readCurveSelection = () => active.curve ?? null;
export const readMarketplaceSelection = () => active.marketplace ?? null;

// "All windows" is a valid marketplace filter. The curve needs a starting
// column, but voice must never describe that default as a user selection.
export function readMarketplaceCurveTarget() {
    const slice = active.marketplace;
    return slice ? { ...slice, window: slice.window || 'SPOT' } : null;
}

export function subscribeCurveSelection(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function publish<K extends keyof Active>(source: K, slice: Active[K]) {
    active[source] = slice;
    listeners.forEach(listener => listener());
    return () => {
        if (active[source] !== slice) return;
        delete active[source];
        listeners.forEach(listener => listener());
    };
}

export const publishMapSelection = (slice: MapSelection) => publish('map', slice);
export const publishCurveSelection = (slice: MarketSlice) => publish('curve', slice);
export const publishMarketplaceSelection = (slice: MarketSlice) => publish('marketplace', slice);
