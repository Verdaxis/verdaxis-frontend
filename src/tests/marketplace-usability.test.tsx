import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useNavigate, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Marketplace } from '../components/Marketplace';
import { ApiError, ApiOutcomeUnknownError } from '../services/api';
import { MARKETPLACE_SELECTION_STORAGE_KEYS as keys } from '../utils/marketplaceSelection';
import { renderWithProviders } from './test-utils';
import i18n, { loadNamespace } from '../i18n';

const mocks = vi.hoisted(() => ({
    role: 'BUYER', asks: vi.fn(), bids: vi.fn(), myOrders: vi.fn(), cancel: vi.fn(), denial: vi.fn(), orderModal: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'viewer', organization_id: 'org', role: mocks.role } }) }));
vi.mock('../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ isActive: false }) }));
vi.mock('../hooks/useAbilityDenial', () => ({ useAbilityGate: () => mocks.denial, useAbilityDenial: () => null }));
vi.mock('../hooks/useWatchlist', () => ({ useWatchlist: () => ({ trackedSliceKeys: new Set(), pinnedOrderIds: new Set(), toggleSlice: vi.fn(), togglePin: vi.fn() }) }));
vi.mock('../components/OrderPlaceModal', () => ({ OrderPlaceModal: (props: { isOpen: boolean; side: string }) => { mocks.orderModal(props); return null; } }));
vi.mock('../components/OrderBook', () => ({
    OrderBook: ({ onLevelClick }: { onLevelClick: (order: { id: string }) => void }) => <button onClick={() => onLevelClick({ id: 'ask-1' })}>level</button>,
}));
vi.mock('../components/TradeTape', () => ({ TradeTape: () => null }));
vi.mock('../services/api', async importOriginal => ({
    ...await importOriginal<typeof import('../services/api')>(),
    api: {
        catalog: {
            products: vi.fn(async () => [{ id: 'b30', market_product: 'B30', execution_mode: 'ORDERBOOK', is_active: true }]),
            deliveryPoints: vi.fn(async () => [{ id: 'dp-sg', name: 'Singapore', is_active: true }]),
        },
        orderbook: { listAsksPaged: mocks.asks, listBidsPaged: mocks.bids, productCounts: vi.fn(async () => ({ counts: {} })), myOrders: mocks.myOrders, cancel: mocks.cancel },
        compliance: { pricingOverlay: vi.fn(async () => ({ overlays: {}, assumptions: null })) },
    },
}));

const order = {
    id: 'ask-1', side: 'ASK', market_product: 'B30', product_name: 'B30', fuel_type: 'Biofuel',
    delivery_point_id: 'dp-sg', delivery_point_name: 'Singapore', region: 'Singapore', quantity_mt: 1000,
    remaining_quantity_mt: 500, price_per_mt_usd: 915, availability_window: 'SPOT', certifications: [], status: 'OPEN', etag: '"v1"',
};
const empty = { items: [], total: 0, skip: 0, limit: 8 };
const mine = '/app/marketplace?view=my_orders';
const button = (name: string | RegExp) => screen.getByRole('button', { name });

// Every test has its own address, so none finds the page or sort another one left.
let visit = 0;
const open = (route: string) => renderWithProviders(<Marketplace />, { route: route.replace('/app/marketplace', `/app/marketplace-${visit += 1}`) });
const storeSlice = () => {
    localStorage.setItem(keys.product, 'B30');
    localStorage.setItem(keys.port, 'Singapore');
    localStorage.setItem(keys.availabilityWindow, 'SPOT');
};

beforeEach(async () => {
    await loadNamespace('trading');
    await loadNamespace('rfq');
    await i18n.changeLanguage('en');
    localStorage.clear();
    mocks.role = 'BUYER';
    mocks.orderModal.mockReset();
    mocks.denial.mockReset().mockReturnValue(null);
    mocks.cancel.mockReset().mockResolvedValue(undefined);
    mocks.myOrders.mockReset().mockResolvedValue([order]);
    mocks.asks.mockReset().mockImplementation(async ({ skip }) => ({ items: [order], total: 20, skip, limit: 8 }));
    mocks.bids.mockReset().mockResolvedValue(empty);
});

describe('Cancel listing dialog', () => {
    const openDialog = async () => {
        open(mine);
        const cancel = await screen.findByRole('button', { name: 'Cancel' });
        cancel.focus();
        fireEvent.click(cancel);
        return screen.getByRole('dialog', { name: 'Cancel listing?' });
    };

    it('names the listing, says what the reason needs, and keeps the listing on the way out', async () => {
        const dialog = within(await openDialog());
        expect(dialog.getByText('ASK · B30 · 500 MT remaining · $915.00/MT')).toBeTruthy();
        fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'no' } });
        const confirm = dialog.getByRole('button', { name: 'Cancel listing' }) as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);
        expect(document.getElementById(confirm.getAttribute('aria-describedby')!)?.textContent).toBe('Write a reason of at least 3 characters.');
        fireEvent.click(dialog.getByRole('button', { name: 'Keep listing' }));
        expect(document.activeElement).toBe(button('Cancel'));
        expect(mocks.cancel).not.toHaveBeenCalled();
    });

    it('shows a refusal in the dialog and clears it for the next listing', async () => {
        mocks.cancel.mockRejectedValueOnce(new ApiError('Order is being matched', 409));
        const dialog = within(await openDialog());
        fireEvent.click(dialog.getByRole('button', { name: 'Cancel listing' }));
        expect((await dialog.findByRole('alert')).textContent).toBe('The cancellation did not go through. Refresh My Listings to see the current status, then try again. Reason: Order is being matched');
        fireEvent.click(dialog.getByRole('button', { name: 'Keep listing' }));
        fireEvent.click(button('Cancel'));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('does not call a refused retry a failure, because the first request may have completed', async () => {
        mocks.cancel.mockRejectedValueOnce(new ApiOutcomeUnknownError('timeout')).mockRejectedValueOnce(new ApiError('[{"loc":1}]', 422));
        const dialog = within(await openDialog());
        fireEvent.click(dialog.getByRole('button', { name: 'Cancel listing' }));
        const retry = await dialog.findByRole('button', { name: /retry safely/i });
        expect(dialog.getByRole('button', { name: 'Close' })).toBeTruthy();
        expect(dialog.queryByRole('alert')).toBeNull();
        fireEvent.click(retry);
        expect((await dialog.findByRole('alert')).textContent).toBe('The retry was refused, so the result of the first request is still unknown. Refresh My Listings to see the current status.');
        // Still unknown, so the way out is not "Keep listing" and the repeat is the same request.
        expect(dialog.getByRole('button', { name: 'Close' })).toBeTruthy();
        fireEvent.click(dialog.getByRole('button', { name: /retry safely/i }));
        await waitFor(() => expect(mocks.cancel).toHaveBeenCalledTimes(3));
        expect(mocks.cancel.mock.calls[2]).toEqual(mocks.cancel.mock.calls[0]);
    });

    it('moves the focus to My Listings when the cancelled row is gone', async () => {
        fireEvent.click(within(await openDialog()).getByRole('button', { name: 'Cancel listing' }));
        await screen.findByText('No active listings');
        await waitFor(() => expect(document.activeElement).toBe(button('My Listings')));
    });
});

describe('My Listings', () => {
    it('keeps the rows while either Refresh reads them again', async () => {
        open(mine);
        const row = await screen.findByText('$915.00');
        for (const index of [0, 1]) {
            let finish!: (orders: unknown[]) => void;
            mocks.myOrders.mockClear().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
            fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[index]);
            await waitFor(() => expect(mocks.myOrders).toHaveBeenCalledTimes(1));
            expect(row.isConnected).toBe(true);
            expect(screen.getAllByRole('button', { name: 'Refresh' })[1]).toHaveProperty('disabled', true);
            await act(async () => finish([order]));
            await waitFor(() => expect(screen.getAllByRole('button', { name: 'Refresh' })[1]).toHaveProperty('disabled', false));
        }
    });

    it('offers Try Again over a loaded list after a failed read', async () => {
        open(mine);
        await screen.findByText('$915.00');
        mocks.myOrders.mockRejectedValueOnce(new Error('raw'));
        fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[1]);
        expect((await screen.findByRole('alert')).textContent).toContain('Your listings could not be loaded.');
        expect(screen.getByText('$915.00')).toBeTruthy();
        fireEvent.click(button('Try Again'));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('shows why Cancel is off', async () => {
        mocks.denial.mockImplementation((ability: string) => (ability === 'cancel_order' ? { message: 'Ask an administrator.' } : null));
        open(mine);
        const cancel = await screen.findByRole('button', { name: 'Cancel' });
        expect(cancel).toHaveProperty('disabled', true);
        expect(document.getElementById(cancel.getAttribute('aria-describedby')!)?.textContent).toBe('Ask an administrator.');
    });
});

describe('Filters and empty states', () => {
    it('shows a stored filter while the panel is closed, and clears it', async () => {
        storeSlice();
        open('/app/marketplace');
        const clear = await screen.findByRole('button', { name: 'Clear filters' });
        expect(clear.parentElement?.textContent).toContain('B30 · Singapore · Spot');
        fireEvent.click(clear);
        expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
        expect(document.activeElement).toBe(button('More Filters'));
        await waitFor(() => expect(mocks.asks).toHaveBeenLastCalledWith(expect.objectContaining({ market_product: undefined, availability: undefined }), expect.anything()));
    });

    it('does not tell a supplier that there is no demand when a filter hides it', async () => {
        mocks.role = 'SUPPLIER';
        localStorage.setItem(keys.product, 'B30');
        open('/app/marketplace');
        const text = await screen.findByText('No orders match B30 · All ports · Any window.');
        expect(screen.queryByText(/No open buyer requests/)).toBeNull();
        fireEvent.click(within(text.closest('td')!).getByRole('button', { name: 'Clear filters' }));
        const unfiltered = await screen.findByText(/No open buyer requests/);
        fireEvent.click(within(unfiltered.closest('td')!).getByRole('button', { name: 'Place Ask' }));
        await waitFor(() => expect(mocks.orderModal).toHaveBeenLastCalledWith(expect.objectContaining({ isOpen: true, side: 'ASK' })));
    });

    it('shows words, not text codes, when the page opens before its translations', async () => {
        i18n.removeResourceBundle('en', 'trading');
        const view = open('/app/marketplace');
        expect(await screen.findByText('All products · All ports · Any window')).toBeTruthy();
        expect(view.container.textContent).not.toContain('marketplace.filter.');
    });

    it('shows the number of orders only on the tabs where it is known', async () => {
        open('/app/marketplace');
        expect(await screen.findByText('20 orders · All products · All ports · Any window')).toBeTruthy();
        fireEvent.click(button('Orderbook'));
        expect(await screen.findByText('All products · All ports · Any window')).toBeTruthy();
        fireEvent.click(button('My Listings'));
        expect(await screen.findByText('1 order · All products · All ports · Any window')).toBeTruthy();
    });

    it('opens the port and window filters from the empty Orderbook', async () => {
        open('/app/marketplace?view=orderbook');
        fireEvent.click(await screen.findByRole('button', { name: 'Choose port and window' }));
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Port' })));
    });

    it('says what Watch Market needs until it can be used', async () => {
        const view = open('/app/marketplace');
        await screen.findByText('B30', { selector: 'td span' });
        const watch = button('Watch Market');
        expect(document.getElementById(watch.getAttribute('aria-describedby')!)?.textContent).toContain('choose one product, port and window');
        view.unmount();
        storeSlice();
        open('/app/marketplace');
        await waitFor(() => expect(button('Watch Market')).toHaveProperty('disabled', false));
        expect(button('Watch Market').hasAttribute('aria-describedby')).toBe(false);
    });
});

describe('Keeping the place', () => {
    it('scrolls to the chosen order once, not again on a refresh', async () => {
        storeSlice();
        const scroll = vi.fn();
        HTMLElement.prototype.scrollIntoView = scroll;
        open('/app/marketplace?view=orderbook');
        fireEvent.click(await screen.findByRole('button', { name: 'level' }));
        await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
        mocks.asks.mockResolvedValue({ items: [{ ...order, price_per_mt_usd: 920 }], total: 20, skip: 0, limit: 8 });
        fireEvent.click(button('Refresh'));
        await screen.findByText(/920/);
        await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
        expect(scroll).toHaveBeenCalledTimes(1);
        fireEvent.click(button('Orderbook'));
        fireEvent.click(await screen.findByRole('button', { name: 'level' }));
        await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    });

    it('comes back to the same page, sort and scroll place', async () => {
        const Site = () => {
            const navigate = useNavigate();
            const away = useLocation().pathname === '/away';
            return <>
                <button onClick={() => navigate('/away')}>leave</button>
                <button onClick={() => navigate(-1)}>back</button>
                {!away && <Marketplace />}
            </>;
        };
        renderWithProviders(<Site />, { route: '/app/marketplace-return' });
        await screen.findByRole('button', { name: 'Next page' });
        fireEvent.click(button('More Filters'));
        fireEvent.click(screen.getByRole('combobox', { name: 'Sort By' }));
        fireEvent.click(await screen.findByRole('option', { name: 'Newest First' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
        const last = expect.objectContaining({ skip: 8, sort_by: 'newest' });
        await waitFor(() => expect(mocks.asks).toHaveBeenLastCalledWith(last, expect.anything()));
        const scroller = (await screen.findByRole('table')).parentElement!;
        scroller.scrollTop = 240;
        fireEvent.scroll(scroller);
        fireEvent.click(screen.getByText('leave'));
        mocks.asks.mockClear();
        fireEvent.click(screen.getByText('back'));
        await waitFor(() => expect(mocks.asks).toHaveBeenCalled());
        expect(mocks.asks.mock.calls.every(([params]) => params.skip === 8 && params.sort_by === 'newest')).toBe(true);
        expect(screen.getByRole('table').parentElement!.scrollTop).toBe(240);
    });
});
