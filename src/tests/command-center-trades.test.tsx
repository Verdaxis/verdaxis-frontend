import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';

const controls = vi.hoisted(() => ({
    summary: vi.fn(),
    myTradesPaged: vi.fn(),
    confirm: vi.fn(),
    useSSE: vi.fn(),
    refreshWatchlist: vi.fn(),
    scopeKey: 'real-account',
    OutcomeUnknown: class extends Error {},
}));

// Use the real ApiError and isKycRequiredError so the KYC branch is reached
// through the same detection the app uses; the outcome-unknown class stays a
// controllable stub.
vi.mock('../services/api', async importOriginal => {
    const actual = await importOriginal<typeof import('../services/api')>();
    return {
        ApiError: actual.ApiError,
        isKycRequiredError: actual.isKycRequiredError,
        ApiOutcomeUnknownError: controls.OutcomeUnknown,
        api: { trades: controls },
    };
});
vi.mock('../hooks/useWatchlist', () => ({
    useWatchlist: () => ({ radar: null, events: [], loading: false, error: null, refresh: controls.refreshWatchlist }),
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: controls.useSSE }));
vi.mock('../context/AuthContext', () => ({
    useAuth: () => ({ user: { id: 'user-1', organization_id: 'buyer-1' }, isAuthenticated: true }),
}));
vi.mock('../context/MarketSupportContext', () => ({
    useMarketSupport: () => ({
        isActive: controls.scopeKey !== 'real-account',
        context: controls.scopeKey === 'real-account' ? null : { id: controls.scopeKey },
    }),
}));
vi.mock('../components/OrderPlaceModal', () => ({ OrderPlaceModal: () => null }));
vi.mock('../components/watchlist/MarketRadarPanel', () => ({ MarketRadarPanel: () => null }));
vi.mock('../components/SupplierDemandFeed', () => ({ SupplierDemandFeed: () => null }));

import { CommandCenter } from '../components/CommandCenter';
import { renderWithProviders } from './test-utils';
import { setAccessToken } from '../services/authToken';
import { clearOwnTradeActions, isOwnTradeAction } from '../services/ownTradeActions';

const trade = (id = 'trade-1', initiatedBy: 'BUYER' | 'SELLER' = 'SELLER') => ({
    id,
    buyer_id: 'buyer-1',
    seller_id: 'seller-1',
    buyer_name: 'Buyer Org',
    seller_name: 'Seller Org',
    initiated_by: initiatedBy,
    is_anonymous: false,
    quantity_mt: 100,
    price_per_mt_usd: 700,
    status: 'PENDING_CONFIRMATION' as const,
    commission_rate_pct: 1,
    created_at: '2026-09-07T00:00:00Z',
    fuel_type: 'Methanol',
    region: 'Singapore',
});

const summary = (overrides: Partial<Record<string, number>> = {}) => ({
    total_count: 27,
    action_required_count: 4,
    awaiting_counterparty_count: 3,
    confirmed_count: 20,
    ...overrides,
});

describe('Command Center trade summaries and action queue', () => {
    beforeEach(() => {
        controls.scopeKey = 'real-account';
        setAccessToken('command-center-session-a');
        controls.summary.mockReset().mockResolvedValue(summary());
        controls.myTradesPaged.mockReset().mockResolvedValue({ items: [trade()], total: 4, skip: 0, limit: 8 });
        controls.confirm.mockReset().mockResolvedValue(undefined);
        controls.useSSE.mockReset();
        controls.refreshWatchlist.mockReset().mockResolvedValue(undefined);
        clearOwnTradeActions();
    });

    afterEach(() => cleanup());

    it('uses server totals beyond the bounded action page and requests only actions', async () => {
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        expect(await screen.findByText('20')).toBeTruthy();
        expect(screen.getAllByText(/27 total/).length).toBeGreaterThan(0);
        expect(controls.summary).toHaveBeenCalledTimes(1);
        expect(controls.myTradesPaged).toHaveBeenCalledWith({ skip: 0, limit: 8, action_required: true });
        expect(screen.queryByText('Order Matches')).toBeNull();
    });

    it('shows a retry error and never claims the queue is clear after a load failure', async () => {
        controls.summary.mockRejectedValueOnce(new Error('summary unavailable'));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByText('All caught up!')).toBeNull();
        expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    });

    it('shows incoming trade actions without leaving the dashboard and refreshes related reads', async () => {
        controls.summary.mockResolvedValueOnce(summary({ action_required_count: 0 }));
        controls.myTradesPaged.mockResolvedValueOnce({ items: [], total: 0, skip: 0, limit: 8 });
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        expect(await screen.findByText('All caught up!')).toBeTruthy();

        const [channel, handleEvent, enabled, scope] = controls.useSSE.mock.calls.at(-1)!;
        expect([channel, enabled, scope]).toEqual(['trades', true, 'user-1:buyer-1:direct']);
        act(() => handleEvent('trade_created', { id: 'trade-1' }));

        expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
        expect(controls.summary).toHaveBeenLastCalledWith({ force: true });
        expect(controls.myTradesPaged).toHaveBeenLastCalledWith(
            { skip: 0, limit: 8, action_required: true }, { force: true },
        );
        expect(controls.refreshWatchlist).toHaveBeenCalledOnce();
    });

    it('does not reload trades or the watchlist for private order events', async () => {
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        await screen.findByRole('button', { name: 'Confirm' });
        const handleEvent = controls.useSSE.mock.calls.at(-1)![1];
        controls.summary.mockClear();
        controls.myTradesPaged.mockClear();

        act(() => {
            for (const event of ['order_created', 'order_updated', 'order_cancelled', 'orders_matched', 'order_expired']) {
                handleEvent(event, { id: 'order-1' });
            }
        });

        expect(controls.summary).not.toHaveBeenCalled();
        expect(controls.myTradesPaged).not.toHaveBeenCalled();
        expect(controls.refreshWatchlist).not.toHaveBeenCalled();
    });

    it('records the confirm event before the request is answered and keeps it after success', async () => {
        let answer!: (value: undefined) => void;
        controls.confirm.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);

        await waitFor(() => expect(controls.confirm).toHaveBeenCalledTimes(1));
        expect(isOwnTradeAction('trade-1', 'trade_confirmed')).toBe(true);
        await act(async () => { answer(undefined); });
        await screen.findByRole('heading', { name: 'Trade Confirmed' });
        expect(isOwnTradeAction('trade-1', 'trade_confirmed')).toBe(true);
    });

    it('withdraws the record when the confirm fails for certain', async () => {
        controls.confirm.mockRejectedValueOnce(new Error('Trade is no longer pending'));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);

        await waitFor(() => expect(controls.confirm).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(isOwnTradeAction('trade-1', 'trade_confirmed')).toBe(false));
    });

    it('keeps the record while the confirm outcome is unknown', async () => {
        controls.confirm.mockRejectedValueOnce(new controls.OutcomeUnknown('Outcome unknown'));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        await screen.findByRole('button', { name: /retry safely with the same request/i });

        expect(isOwnTradeAction('trade-1', 'trade_confirmed')).toBe(true);
    });

    it('keeps action ownership aligned for buyer and supplier views', async () => {
        const buyerNavigate = vi.fn();
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={buyerNavigate} />);
        expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
        cleanup();

        controls.myTradesPaged.mockResolvedValue({ items: [trade('trade-2', 'BUYER')], total: 4, skip: 0, limit: 8 });
        const supplierNavigate = vi.fn();
        renderWithProviders(<CommandCenter viewMode="SUPPLIER" onNavigate={supplierNavigate} />);
        expect(await screen.findByRole('button', { name: 'Confirm' })).toBeTruthy();
    });

    it('refreshes summary and actions after confirmation', async () => {
        controls.summary
            .mockResolvedValueOnce(summary({ action_required_count: 1, confirmed_count: 20 }))
            .mockResolvedValueOnce(summary({ action_required_count: 0, confirmed_count: 21 }));
        const navigate = vi.fn();
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={navigate} />);

        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        const confirmButtons = screen.getAllByRole('button', { name: 'Confirm' });
        fireEvent.click(confirmButtons[confirmButtons.length - 1]);

        await screen.findByRole('heading', { name: 'Trade Confirmed' });
        await waitFor(() => expect(controls.summary).toHaveBeenCalledTimes(2));
        expect(controls.myTradesPaged).toHaveBeenCalledTimes(2);
        expect(screen.getByText('21')).toBeTruthy();
    });

    it('keeps the page and the dialog while the list reloads after a confirmation', async () => {
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        const opener = await screen.findByRole('button', { name: 'Confirm' });
        opener.focus();
        fireEvent.click(opener);
        let answer!: (value: { items: never[]; total: number; skip: number; limit: number }) => void;
        controls.summary.mockResolvedValueOnce(summary({ action_required_count: 0 }));
        controls.myTradesPaged.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        await waitFor(() => expect(controls.myTradesPaged).toHaveBeenCalledTimes(2));
        expect(screen.getByRole('heading', { name: 'Command Center' })).toBeTruthy();
        expect((within(screen.getByRole('dialog')).getByRole('button', { name: /processing/i }) as HTMLButtonElement).disabled).toBe(true);

        await act(async () => answer({ items: [], total: 0, skip: 0, limit: 8 }));
        const dialog = await screen.findByRole('dialog', { name: 'Trade Confirmed' });
        const close = within(dialog).getByRole('button', { name: 'Close' });
        expect(document.activeElement).toBe(close);
        fireEvent.click(close);
        expect(document.activeElement?.textContent).toBe('Action Required');
    });

    it('keeps the queue when a refresh fails, and says that it is old', async () => {
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        await screen.findByRole('button', { name: 'Confirm' });
        controls.summary.mockRejectedValueOnce(new Error('offline'));
        await act(async () => controls.useSSE.mock.calls.at(-1)![1]('trade_created', {}));
        expect(screen.getByRole('alert').textContent).toContain('This list was not refreshed');
        expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
        expect(screen.getByText('20')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('scrolls to a requested order, but not on Back or Forward', async () => {
        const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
        const Page = () => {
            const navigate = useNavigate();
            const { key } = useLocation();
            return (
                <>
                    <output data-testid="visit">{key}</output>
                    <button onClick={() => navigate('/app/home')}>Go</button>
                    <button onClick={() => navigate(-1)}>Back</button>
                    <button onClick={() => navigate(1)}>Forward</button>
                    <CommandCenter viewMode="BUYER" onNavigate={vi.fn()} openOrderId="trade-1" />
                </>
            );
        };
        const visit = () => screen.getByTestId('visit').textContent;
        const move = async (button: string) => {
            const before = visit();
            await act(async () => { fireEvent.click(screen.getByText(button)); });
            expect(visit()).not.toBe(before);
            return visit();
        };
        try {
            renderWithProviders(<Page />);
            await screen.findByRole('button', { name: 'Confirm' });
            expect(scrollIntoView).not.toHaveBeenCalled();

            // Two requests for the same visible row are distinct visits.
            const first = await move('Go');
            expect(scrollIntoView).toHaveBeenCalledTimes(1);
            expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('order-trade-1'));
            const second = await move('Go');
            expect(scrollIntoView).toHaveBeenCalledTimes(2);
            expect(await move('Back')).toBe(first);
            expect(await move('Forward')).toBe(second);
            expect(scrollIntoView).toHaveBeenCalledTimes(2);
            cleanup();
            scrollIntoView.mockClear();

            // Commit the navigation before allowing the action page to arrive.
            let release!: () => void;
            const pending = new Promise<void>(resolve => { release = resolve; });
            controls.myTradesPaged.mockReturnValueOnce(pending.then(() => ({ items: [trade()], total: 1, skip: 0, limit: 8 })));
            renderWithProviders(<Page />);
            await move('Go');
            expect(scrollIntoView).not.toHaveBeenCalled();
            await act(async () => release());
            await screen.findByRole('button', { name: 'Confirm' });
            expect(scrollIntoView).toHaveBeenCalledTimes(1);
        } finally {
            scrollIntoView.mockRestore();
        }
    });

    it('shows the KYC reason and the /kyc link when a confirmation is blocked', async () => {
        const { ApiError } = await import('../services/api');
        controls.confirm.mockRejectedValueOnce(new ApiError('Complete KYC verification to trade.', 403, 'KYC_REQUIRED'));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);

        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('heading', { name: 'KYC verification required' })).toBeTruthy();
        // The /kyc link lives inside the confirmation dialog, not only the page banner.
        expect(within(dialog).getByRole('link', { name: 'Complete KYC' }).getAttribute('href')).toBe('/kyc');
    });

    it('keeps the confirmation modal open and retries with the same key', async () => {
        controls.confirm.mockRejectedValueOnce(new controls.OutcomeUnknown('Outcome unknown')).mockResolvedValueOnce({ ...trade(), status: 'CONFIRMED' });
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        fireEvent.click(await screen.findByRole('button', { name: /retry safely with the same request/i }));
        await waitFor(() => expect(controls.confirm).toHaveBeenCalledTimes(2));
        expect(controls.confirm.mock.calls[1]).toEqual(controls.confirm.mock.calls[0]);
        expect(controls.confirm.mock.calls[0][1]).toEqual(expect.any(String));
    });

    it('stops a retained confirmation after the auth generation changes', async () => {
        controls.confirm.mockRejectedValueOnce(new controls.OutcomeUnknown('Outcome unknown'));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        const retry = await screen.findByRole('button', { name: /retry safely with the same request/i });
        setAccessToken('command-center-session-b');
        fireEvent.click(retry);
        expect(controls.confirm).toHaveBeenCalledTimes(1);
        expect(await screen.findByRole('heading', { name: /retry stopped/i })).toBeTruthy();
    });

    it('discards an in-flight confirmation that settles after an auth change', async () => {
        let rejectConfirmation!: (reason?: unknown) => void;
        controls.confirm.mockReturnValueOnce(new Promise((_, reject) => { rejectConfirmation = reject; }));
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        setAccessToken('command-center-session-b');
        await act(async () => rejectConfirmation(new controls.OutcomeUnknown('Outcome unknown')));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.queryByRole('button', { name: /retry safely with the same request/i })).toBeNull();
    });

    it('closes the confirmation modal after auth changes during the refresh', async () => {
        renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

        let resolveOldSummary!: (value: ReturnType<typeof summary>) => void;
        let resolveOldActions!: (value: { items: never[]; total: number; skip: number; limit: number }) => void;
        controls.summary.mockImplementationOnce(() => new Promise(resolve => { resolveOldSummary = resolve; }));
        controls.myTradesPaged.mockImplementationOnce(() => new Promise(resolve => { resolveOldActions = resolve; }));

        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        await waitFor(() => expect(controls.summary).toHaveBeenCalledTimes(2));
        setAccessToken('command-center-session-b');

        await act(async () => {
            resolveOldSummary(summary({ action_required_count: 0, confirmed_count: 21 }));
            resolveOldActions({ items: [], total: 0, skip: 0, limit: 8 });
        });

        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.queryByRole('heading', { name: 'Trade Confirmed' })).toBeNull();
    });

    it('does not restore a success modal after scope changes during the refresh', async () => {
        const view = renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
        let resolveOldSummary!: (value: ReturnType<typeof summary>) => void;
        let resolveOldActions!: (value: { items: never[]; total: number; skip: number; limit: number }) => void;
        controls.summary
            .mockImplementationOnce(() => new Promise(resolve => { resolveOldSummary = resolve; }))
            .mockResolvedValueOnce(summary({ total_count: 2, action_required_count: 0 }));
        controls.myTradesPaged
            .mockImplementationOnce(() => new Promise(resolve => { resolveOldActions = resolve; }))
            .mockResolvedValueOnce({ items: [], total: 0, skip: 0, limit: 8 });
        fireEvent.click(screen.getAllByRole('button', { name: 'Confirm' }).at(-1)!);
        await waitFor(() => expect(controls.summary).toHaveBeenCalledTimes(2));
        controls.scopeKey = 'support-organization-2';
        view.rerender(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        await waitFor(() => expect(controls.summary).toHaveBeenCalledTimes(3));
        await act(async () => {
            resolveOldSummary(summary({ action_required_count: 0, confirmed_count: 21 }));
            resolveOldActions({ items: [], total: 0, skip: 0, limit: 8 });
        });
        expect(screen.queryByRole('heading', { name: 'Trade Confirmed' })).toBeNull();
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('ignores a stale response when the organization scope changes during reload', async () => {
        let resolveOldSummary!: (value: ReturnType<typeof summary>) => void;
        let resolveOldActions!: (value: { items: never[]; total: number; skip: number; limit: number }) => void;
        const oldSummary = new Promise<ReturnType<typeof summary>>(resolve => { resolveOldSummary = resolve; });
        const oldActions = new Promise<{ items: never[]; total: number; skip: number; limit: number }>(resolve => { resolveOldActions = resolve; });
        controls.summary.mockReset()
            .mockReturnValueOnce(oldSummary)
            .mockResolvedValueOnce(summary({ total_count: 2, action_required_count: 0, confirmed_count: 1 }));
        controls.myTradesPaged.mockReset()
            .mockReturnValueOnce(oldActions)
            .mockResolvedValueOnce({ items: [], total: 0, skip: 0, limit: 8 });

        const view = renderWithProviders(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);
        controls.scopeKey = 'support-organization-2';
        view.rerender(<CommandCenter viewMode="BUYER" onNavigate={vi.fn()} />);

        expect((await screen.findAllByText(/2 total/)).length).toBeGreaterThan(0);
        await act(async () => {
            resolveOldSummary(summary({ total_count: 99, confirmed_count: 98 }));
            resolveOldActions({ items: [], total: 0, skip: 0, limit: 8 });
        });
        expect(screen.queryByText(/99 total/)).toBeNull();
    });
});
