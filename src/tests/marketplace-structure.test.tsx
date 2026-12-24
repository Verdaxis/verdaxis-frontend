import React from 'react';
import { createHash } from 'node:crypto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { Marketplace } from '../components/Marketplace';
import { renderWithProviders } from './test-utils';
import i18n, { loadNamespace } from '../i18n';

const mocks = vi.hoisted(() => ({
    role: 'BUYER', products: vi.fn(), deliveryPoints: vi.fn(), asks: vi.fn(), bids: vi.fn(),
    counts: vi.fn(), myOrders: vi.fn(), initiate: vi.fn(), cancel: vi.fn(), overlay: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'viewer', organization_id: 'org', role: mocks.role } }) }));
vi.mock('../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ isActive: false }) }));
vi.mock('../hooks/useWatchlist', () => ({ useWatchlist: () => ({ trackedSliceKeys: new Set(), pinnedOrderIds: new Set(), toggleSlice: vi.fn(), togglePin: vi.fn() }) }));
vi.mock('../components/OrderPlaceModal', () => ({ OrderPlaceModal: () => null }));
vi.mock('../components/OrderBook', () => ({ OrderBook: () => <div data-testid="depth-child" /> }));
vi.mock('../components/TradeTape', () => ({ TradeTape: () => <div data-testid="tape-child" /> }));
vi.mock('../services/api', async importOriginal => {
    const original = await importOriginal<typeof import('../services/api')>();
    return { ...original, api: {
        catalog: { products: mocks.products, deliveryPoints: mocks.deliveryPoints },
        orderbook: { listAsksPaged: mocks.asks, listBidsPaged: mocks.bids, productCounts: mocks.counts, myOrders: mocks.myOrders, cancel: mocks.cancel },
        trades: { initiate: mocks.initiate }, compliance: { pricingOverlay: mocks.overlay },
    } };
});

const ask = {
    id: 'ask-1', side: 'ASK', market_product: 'B30', product_id: 'b30', product_name: 'B30',
    fuel_type: 'Biofuel', fuel_grade: 'B30', delivery_point_id: 'dp-sg', delivery_point_name: 'Singapore',
    region: 'Singapore', quantity_mt: 1000, remaining_quantity_mt: 500, price_per_mt_usd: 915,
    availability_window: 'SPOT', certifications: ['ISCC EU'], certification_declared: true,
    is_verdaxis_verified: true, is_demo_listing: false, off_spec: false, status: 'OPEN',
    version: 1, terms_digest: 'digest', created_at: '2026-10-18T04:00:00Z',
};

// Hash the complete DOM tree, including text, attributes, classes, SVGs and portals.
// Only React-generated ids are normalized. No presentation field is discarded.
function contractTree(node: Node): unknown {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element)) return null;
    return [node.tagName, [...node.attributes].map(({ name, value }) => [name, value.replace(/_[rR]_[^\s]+?_/g, '_react_id_')]).sort(), [...node.childNodes].map(contractTree)];
}
function expectTree(name: string) {
    const digest = createHash('sha256').update(JSON.stringify(contractTree(document.body))).digest('hex');
    console.info(`DOM_CONTRACT ${name} ${digest}`);
    expect(contracts[name], `Missing pre-move contract: ${name}`).toBeDefined();
    expect(digest).toBe(contracts[name]);
}
const contracts: Record<string, string> = {
    'buyer-listings': '1846c7e8bf487de96f08a66c1558d4fd02ca0136ea75b59e1701d60504e3bc8b',
    'advanced-filters': '83e23e4ec60dd873f99ae8ac752a15cf9ccaab2dc8764c7258f32f083bcb917f',
    'supplier-listings': '9a43f83d1b8af71dda97aa816a032bea1b15ff1724a7826e47ffba2edff95c00',
    'loading': '589c9f4c1dba98e1f59bd02fd2af49f13d92bf495a5bfc238bc401820ccfd4b4',
    'error': '42dd4f2c71a177b5ae52972dbfb7658d80d3f61be2630c97f3782ffb65a1de86',
    'empty': '40b9422eff4dc52763e17dfb7f261372a43f1a2f5b5b8cfcca0492d8e285bc15',
    'depth-gate': 'd5f88733b8f0861d832333b78520cc4a9435c75470618af9b142394d50573752',
    'my-orders': '04601a90986297b7327a529119892fafc0efd3e0822beb5dcf1cc08240f88973',
    'cancellation': '3ce50e1578a1ba24150253e5a93c8bfe9f8422beb3f5bb38e06ad4195189d1e4',
    'lng-paired-rows': 'adb851ad18b7d419500108577888555a3d604b98aa0e8b2e582fdccb0cbffd4b',
    'refresh-warning': '50f2ed407e0ed8021d2e7a000f825de7b59eab532b6b752a11ca1dc4bb1b6eef',
    'take-confirming': '8048eb3af55e4def981d6fbe867029bf57a013e02f8190d7bbd79e7ee7b0ced1',
    'take-reviewing': 'ae09c982b7a47e40d4b8e95fc7152d3d90c8f3a70ed6831902d8e878e2eafe88',
    'take-success': '34b97aa075fb2252c977a08684cf2c98544866189896cb2eef1593d10cc3a818',
    'take-error': '32877fd3805b157c8e716ed6f7b6c093ffa9b9050ac78c19f38744ae91598738',
    'take-unknown': 'd27182dd7435f4286706d2d8547ec191289d1ad46f4f8b50839fc40c6d94a2c2',
};

beforeEach(async () => {
    await loadNamespace('trading');
    await loadNamespace('rfq');
    await i18n.changeLanguage('en');
    vi.resetAllMocks();
    mocks.role = 'BUYER';
    localStorage.clear();
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-10-18T12:00:00Z').getTime());
    mocks.products.mockResolvedValue([{ id: 'b30', market_product: 'B30', execution_mode: 'ORDERBOOK', is_active: true }]);
    mocks.deliveryPoints.mockResolvedValue([{ id: 'dp-sg', name: 'Singapore', is_active: true }]);
    mocks.asks.mockResolvedValue({ items: [ask], total: 9, skip: 0, limit: 8 });
    mocks.bids.mockResolvedValue({ items: [{ ...ask, id: 'bid-1', side: 'BID', market_product: 'BIO_LNG', fuel_type: 'LNG' }], total: 1, skip: 0, limit: 8 });
    mocks.counts.mockResolvedValue({ counts: { B30: 9 }, total: 9 });
    mocks.myOrders.mockResolvedValue([ask]);
    mocks.overlay.mockResolvedValue({ overlays: {}, assumptions: null });
    mocks.initiate.mockResolvedValue({ ...ask, status: 'PENDING_CONFIRMATION' });
    mocks.cancel.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

async function loaded(route = '/app/marketplace') {
    renderWithProviders(<Marketplace />, { route });
    await screen.findByRole('button', { name: 'Lift Ask' });
    await waitFor(() => expect(mocks.overlay).toHaveBeenCalled());
}
async function openReview() {
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Lift Ask' }));
    expectTree('take-confirming');
    fireEvent.click(screen.getByRole('button', { name: 'Submit Trade' }));
    await screen.findByRole('button', { name: 'Confirm Trade' });
    expectTree('take-reviewing');
}

describe('Marketplace DOM contract before presentation extraction', () => {
    it('preserves buyer rows, sticky cells, pagination, expanded filters and keyboard focus', async () => {
        await loaded();
        expectTree('buyer-listings');
        const toggle = screen.getByRole('button', { name: 'More Filters' });
        toggle.focus();
        fireEvent.click(toggle);
        expect(document.activeElement).toBe(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById('marketplace-advanced-filters')).not.toBeNull();
        expectTree('advanced-filters');
    });
    it('preserves supplier columns and actions', async () => {
        mocks.role = 'SUPPLIER';
        mocks.products.mockResolvedValue([{ id: 'lng', market_product: 'BIO_LNG', execution_mode: 'ORDERBOOK', is_active: true }]);
        renderWithProviders(<Marketplace />);
        await screen.findByRole('button', { name: 'Hit Bid' });
        expectTree('supplier-listings');
    });
    it('preserves skeleton rows', async () => {
        mocks.asks.mockReturnValue(new Promise(() => undefined));
        renderWithProviders(<Marketplace />);
        await waitFor(() => expect(mocks.counts).toHaveBeenCalled());
        expect(document.querySelectorAll('tbody tr')).toHaveLength(4);
        await waitFor(() => expectTree('loading'));
    });
    it('preserves first-load error', async () => {
        mocks.asks.mockRejectedValue(new Error('Market unavailable'));
        renderWithProviders(<Marketplace />);
        await screen.findByRole('alert');
        expectTree('error');
    });
    it('preserves empty listings', async () => {
        mocks.asks.mockResolvedValue({ items: [], total: 0, skip: 0, limit: 8 });
        renderWithProviders(<Marketplace />);
        await waitFor(() => expect(document.querySelector('tbody .h-12')).not.toBeNull());
        expectTree('empty');
    });
    it('preserves the exact-slice depth gate and tab DOM', async () => {
        renderWithProviders(<Marketplace />, { route: '/app/marketplace?view=orderbook' });
        await waitFor(() => expect(mocks.counts).toHaveBeenCalled());
        await waitFor(() => expectTree('depth-gate'));
    });
    it('preserves my orders and cancellation portal, focus and reason input', async () => {
        renderWithProviders(<Marketplace />, { route: '/app/marketplace?view=my_orders' });
        const cancel = await screen.findByRole('button', { name: 'Cancel' });
        expectTree('my-orders');
        fireEvent.click(cancel);
        await screen.findByRole('dialog');
        expect(document.activeElement).toBe(screen.getByRole('textbox'));
        expectTree('cancellation');
    });
    it('preserves Bio-LNG paired rows and disclosed terms', async () => {
        mocks.asks.mockResolvedValue({ items: [{ ...ask, market_product: 'BIO_LNG', fuel_type: 'LNG', lng_terms: {
            side: 'ASK', sustainability_scheme: 'ISCC_EU', chain_of_custody: 'MASS_BALANCE',
            union_database_registered: true, bio_share_pct: 95, feedstock: 'MANURE', feedstock_detail: null,
            production_country: 'NL', wtt_ghg_gco2e_mj: -110, specification_standard: 'ISO 23306:2020',
            min_methane_number: 80, delivery_method: 'SHIP_TO_SHIP', seller_is_physical_supplier: false,
            pos_timing: 'WITH_DELIVERY', reseller: true, fueleu_recognition: 'UNION_DATABASE',
        } }], total: 1, skip: 0, limit: 8 });
        renderWithProviders(<Marketplace />);
        await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(2));
        expectTree('lng-paired-rows');
    });
    it('preserves last-good rows with a refresh warning', async () => {
        await loaded();
        mocks.asks.mockRejectedValue(new Error('Refresh unavailable'));
        fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
        await screen.findByRole('alert');
        expectTree('refresh-warning');
    });
    it('preserves take review and success', async () => {
        await openReview();
        fireEvent.click(screen.getByRole('button', { name: 'Confirm Trade' }));
        await waitFor(() => expect(document.querySelector('[data-tour="trade-modal"]')?.textContent).toContain('Status: Pending'));
        expectTree('take-success');
    });
    it('preserves take failure', async () => {
        const { ApiError } = await import('../services/api');
        mocks.initiate.mockRejectedValue(new ApiError('Trade unavailable', 409));
        await openReview();
        fireEvent.click(screen.getByRole('button', { name: 'Confirm Trade' }));
        await screen.findByText('The trade was not created. Refresh the listing and try again. Reason: Trade unavailable');
        expectTree('take-error');
    });
    it('preserves unknown-outcome retry', async () => {
        const { ApiOutcomeUnknownError } = await import('../services/api');
        mocks.initiate.mockRejectedValue(new ApiOutcomeUnknownError(new Error('timeout')));
        await openReview();
        fireEvent.click(screen.getByRole('button', { name: 'Confirm Trade' }));
        await screen.findByRole('button', { name: 'Retry safely with the same request' });
        expectTree('take-unknown');
    });
});
