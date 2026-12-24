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
    'buyer-listings': '8ed9e442520a750928c2953bfa73804e83124cf2d482c470277f0eb5300d5c2a',
    'advanced-filters': '31ee957bf0ea6013be0c8d590d612b89d1c794e16f86962b4f9b8782caec6511',
    'supplier-listings': '72ab8506a129c7f70826ddd1bfe0f66d93bd6549f372609f6c9beb30a14aa8f3',
    'loading': '9e85777efe1acd91a862fb5b2dab4a095a1b97a5454b077aec9da53e5fcda35f',
    'error': '50db3fb82dce6cd5d4ca2c90945dab04ea86745f4a01227ff88444a38c720e3f',
    'empty': '24b31d7d82d9b84ad452b3bd960ac9ec175f8c478f0c939b792de3169e8aeeb8',
    'depth-gate': 'dd599ea9f0df71f05a73f92d02c68e0e759ff392c3dc876a8813bf32a29bcef1',
    'my-orders': '04a4429c12e73a175310655ab970ac5a39849bd3a3c13a39183def0b826b68a5',
    'cancellation': '8e5bac08a04d955a995100827ad4e2bb394f3b805e43132a8961b18124e20737',
    'lng-paired-rows': 'bd6ab154ce1cb5db7abd6c135b01e95e0fbaccb480b8ea7b59674390a3c7db1f',
    'refresh-warning': '0680b312566126e90d22f0da21ec10992843b609e5c2f331764885fc80c99059',
    'take-confirming': '7f7953ca8d223427ffb63bef99ff2219d97eaa7c4787f892171fa2eb0e443ee2',
    'take-reviewing': '7dee8ac3844c2a133899ab9c92899724663123283aeeafbba2980423a5cb71c0',
    'take-success': '653e674b2580ead60909aa4229de26c8cdc4df34bd89d7d41ac9682571c80931',
    'take-error': '66cf3b099b1ae063fe19cae6893ab47db5878c37dc047bf787d5982db2e54ceb',
    'take-unknown': '8c602032b635c645b173481e8abe423ce609bda634ea153531998d2d465733d8',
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
