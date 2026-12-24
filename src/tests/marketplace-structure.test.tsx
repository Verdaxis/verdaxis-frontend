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
    'buyer-listings': 'dae116284b51dc799e7ad936c0f153f210cde08d1294df065272c77424c4cd2c',
    'advanced-filters': '4450ea4249d3977beb9eeae0991a181af44ea58b56d385f16a420c868a833783',
    'supplier-listings': 'bb35f04426d9bca0d2ae8b033a8a7fedd8db5afced719579c98033661b2d8656',
    'loading': 'de20c8ad081e89937d7409e861a10ed47efcb3ef2aa6d7243c5a8073fa4ed5d9',
    'error': '83ba2d99ff299910dc7fb69e97e743a0240aa4907846e84601ce794b4798e6fe',
    'empty': '7eee0b901a0d8227995294f9afb1298f9c321f3a08d1e341dc15a619324a9321',
    'depth-gate': 'fe6623b7b748206dd1cf352739fa3fbb7d7b60c1be0a28194268710dd985d8dc',
    'my-orders': '9e82693e28dedfedf139e98d9ceb2fcf947a92cfebc343f74ea718713d2e3776',
    'cancellation': 'a1a9bda8c186b22542f2b17fe891e5bb2e0495d2c72ae16bf6e5bd6e9f2a0c6d',
    'lng-paired-rows': '80ef7c75d75a429eef4963b3c127be0ad452583fac9d28914a0918ca781648c0',
    'refresh-warning': 'bb1fd64f6ae18feb13d6c8e96759149f3c2e7830ced9cbfcdf5bea79667fd4d1',
    'take-confirming': '1b67d774a2323047055d9a3d543d4e5d991f3803afbc5934b705b6830c1967da',
    'take-reviewing': 'ff15cb8667a1841a8132127457d1035968c244d0645c79effb3feb81f90140c3',
    'take-success': '86b35970fd44e6f8dc179572b3cb88f8f9b1ef5827ef7c82548af8063993cf57',
    'take-error': '29730d6e1f51dab3f395b0bec826e6e791462fb8be7373012138d893f6e3437f',
    'take-unknown': 'e8c797465786fe87eb3c89d69aafd832c297905fd8c1382490823d3111f87b83',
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
