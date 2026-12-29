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
    'buyer-listings': '2a90c4a10ac732929ea1143203b3677bc5a068ec8a3c5c478af88d537f1d7556',
    'advanced-filters': 'dd658df667876eb50da96336ce85cf62e3cbaaff1a4faf8e70decbd62a1e7ba1',
    'supplier-listings': 'e17edea2e8b1b90df7b3d7b995e65ba810fcf08b75f6b7a4939cc767f51768e0',
    'loading': '0d60295482de7757d200880f8f10867afb7293138f3aca9d220f0715cdcbbaf2',
    'error': '78a17a8e64fdf009656722287684464c6b51244502b7b6578ee7e07ac88dee1d',
    'empty': 'b6c9492e852aa31e9557865de987c2c7b92068ca2bb2460e9e6a9610ef8886da',
    'depth-gate': 'a86f39f494520cbd7b0e5eb8a5f1c12a195b45fafca4443186b526fd0a77c0fe',
    'my-orders': '0cab1f1d07039683cb15d7b037948ce1d2213733a86f9fa2a53dd6531767be34',
    'cancellation': '1b0bd71752e819ce7a11e9aa4f9c93e9a5be1e64dbad3c29815191af410993f1',
    'lng-paired-rows': 'c430a4a69e5a4f67ad1728049c9ec55512f90efb523b511eafe1f929cc9085d3',
    'refresh-warning': '0bba6ff43a76712a7065cee12bf7b9bc4857e9cad8dfccf9595382e6021caed8',
    'take-confirming': '8596e61d075df5baf39d87c114cc2e05838aaf0d6ceab304799d5ab912501e4d',
    'take-reviewing': '77323c2a0768d96433e16775350d99317761ed1e747bbaf511418b8c70f936f5',
    'take-success': 'ec81d863422f46b16078331e87c90a7f4a08718012fa468c623274efac05eca2',
    'take-error': 'b3b85cf9b8f147d55c6b4f1988d0925453fbbfa904ed73437d6d16c5b9f2e42d',
    'take-unknown': '8622f2afb7766a64f3d605fa48e4d8d34b1e6a893557d34956f8d800b51cc5be',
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
