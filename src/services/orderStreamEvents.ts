// Order lifecycle events on the private `trades:{org}` stream (backend
// docs/market-event-dispatch.md). They say that one of the organization's own
// orders changed: a teammate placed, edited or cancelled it, it matched, or it
// expired. They carry an order id and plain order fields, not a trade, so they
// refresh order views, including visible receipts. They never raise a toast, a notification entry, a
// sound or a trade-list refetch.
//
// `order_outbid` is not listed: the backend defines the builder but never
// emits that event.

export const PRIVATE_ORDER_EVENTS = [
    'order_created',
    'order_updated',
    'order_cancelled',
    'orders_matched',
    'order_expired',
] as const;

const privateOrderEvents: ReadonlySet<string> = new Set(PRIVATE_ORDER_EVENTS);

export const isPrivateOrderEvent = (event: string | undefined): boolean => (
    event !== undefined && privateOrderEvents.has(event)
);

// Stream events that mean "the organization's own orders may have changed":
// the order events, and the two signals that follow a gap in the stream.
export const eventChangesOwnOrders = (event: string): boolean => (
    isPrivateOrderEvent(event) || event === 'reset' || event === 'reconnect'
);

// One matching run can send several events within milliseconds (a new order
// and its matches, a replay after a reconnect). Views reload once per burst.
export const OWN_ORDERS_REFRESH_DEBOUNCE_MS = 500;

type Listener = () => void;

const listeners = new Set<Listener>();
const receipts = new Set<Listener>();
let ordersChanged = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

// A matching run can publish both a trade and an order update. Start one
// timer on the first event so continued traffic never postpones the read.
function scheduleRefresh() {
    if (refreshTimer !== null) return;
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        const batch = ordersChanged ? new Set([...listeners, ...receipts]) : new Set(receipts);
        ordersChanged = false;
        for (const listener of batch) {
            try {
                listener();
            } catch {
                // One failing view must not stop the others.
            }
        }
    }, OWN_ORDERS_REFRESH_DEBOUNCE_MS);
}

export function subscribeToOwnOrderChanges(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function announceOwnOrdersChanged() {
    ordersChanged = true;
    scheduleRefresh();
}

// A trade can gain or lose confirmation without an order version change.
// Only signal a receipt read. Never use the notification itself as a fill.
export function subscribeToExecutionChanges(listener: Listener) {
    receipts.add(listener);
    return () => { receipts.delete(listener); };
}

export function announceTradeChange(event: string) {
    if (receipts.size && ['trade_created', 'trade_auto_matched', 'trade_confirmed',
        'trade_declined', 'trade_delivered', 'trade_paid'].includes(event)) scheduleRefresh();
}
