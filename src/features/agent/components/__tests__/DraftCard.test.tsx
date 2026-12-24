import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadNamespace } from '../../../../i18n';
import { api } from '../../../../services/api';
import type { OwnedOrderBookOrder } from '../../../../types';
import { DraftRefusedError, type AgentDraft, type DraftRefusalCode } from '../../api/agentTypes';
import { AgentMessageList } from '../AgentMessageList';

const draft: AgentDraft = {
    id: 'first', conversationId: 'chat', marketProduct: 'B30', side: 'BID', deliveryPoint: 'Singapore',
    availabilityWindow: 'Spot', quantityMt: 2000, limitPriceUsd: 1234.5, expiresAt: '2020-01-01T00:00:00Z',
    status: 'draft', createdAt: '', updatedAt: '', termsDigest: '', sourceText: '<script>example</script>',
    orderId: null,
};
beforeEach(async () => {
    vi.restoreAllMocks();
    await loadNamespace('agent');
    vi.spyOn(api.agent, 'draft').mockResolvedValue(draft);
    vi.spyOn(api.orderbook, 'myOrders').mockResolvedValue([]);
});
function savedTurn(draftIds: string[]) {
    return { assistantSeq: 2, reply: 'Saved', draftIds, stopped: null, question: null };
}
function show(ids = ['first']) {
    const client = new QueryClient();
    const content = () => (
        <MemoryRouter>
            <QueryClientProvider client={client}>
                <AgentMessageList scope={[1, 'buyer', null, null]} pending={false} hint={null} retry={vi.fn()} rows={[
                    { role: 'assistant', turn: savedTurn(ids) },
                ]} />
            </QueryClientProvider>
        </MemoryRouter>
    );
    const view = render(content());
    return () => view.rerender(content());
}
it('shows every term, server status, and the source as literal text with focus return', async () => {
    show();
    await screen.findByText('Draft bid: not on the order book');
    const expiry = 'Jan 1, 2020, 12:00:00 AM UTC';
    for (const value of ['Bid', 'B30', 'Singapore', 'Spot', '2,000', '1,234.50', expiry, 'Draft']) {
        expect(screen.getByText(value)).toBeTruthy();
    }
    const opener = screen.getByRole('button', { name: 'View source text' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(draft.sourceText).classList.contains('whitespace-pre-wrap')).toBe(true);
    expect(dialog.querySelector('script')).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
});
it.each(['expired', 'confirmed', 'rejected'] as const)('reports %s and hides Discard', async status => {
    vi.mocked(api.agent.draft).mockResolvedValue({ ...draft, status, expiresAt: null, limitPriceUsd: null });
    show();
    await screen.findByText('No limit stated');
    expect(screen.getByText('No limit stated').classList.contains('text-amber-700')).toBe(true);
    expect(screen.getByText('No expiry')).toBeTruthy();
    const label = { expired: 'Expired', confirmed: 'Confirmed', rejected: 'Discarded' }[status];
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
});
it('keeps equal terms in id order and fetches each id only once', async () => {
    vi.mocked(api.agent.draft).mockImplementation(async id => ({ ...draft, id, sourceText: id }));
    const rerender = show(['second', 'first']);
    const sourceButtons = () => screen.getAllByRole('button', { name: 'View source text' });
    await waitFor(() => expect(sourceButtons()).toHaveLength(2));
    rerender();
    expect(vi.mocked(api.agent.draft).mock.calls).toEqual([['second'], ['first']]);
    fireEvent.click(sourceButtons()[0]);
    expect(within(screen.getByRole('dialog')).getByText('second')).toBeTruthy();
});
it('recovers an unavailable draft without replacing the message', async () => {
    vi.mocked(api.agent.draft).mockRejectedValueOnce(new Error());
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('Singapore');
    expect(screen.getByText('Saved')).toBeTruthy();
});
it('discards only after confirmation and uses the returned draft', async () => {
    const discarded: AgentDraft = { ...draft, status: 'rejected', quantityMt: 42 };
    const discard = vi.spyOn(api.agent, 'discardDraft').mockResolvedValue(discarded);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(discard).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    await screen.findByText('Discarded');
    expect(screen.getByText('42')).toBeTruthy();
    expect(discard).toHaveBeenCalledWith('first');
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
});
it('titles an ASK draft as an offer', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue({ ...draft, side: 'ASK' });
    show();
    await screen.findByText('Draft offer: not on the order book');
    expect(screen.queryByText('Draft bid: not on the order book')).toBeNull();
});

const placeable: AgentDraft = { ...draft, quantityMt: 500, limitPriceUsd: 1080 };
const confirmedDraft: AgentDraft = { ...placeable, status: 'confirmed', orderId: 'order-1' };

function openOrder(changes: Partial<OwnedOrderBookOrder>): OwnedOrderBookOrder {
    const order = {
        id: 'open-1', side: 'BID', market_product: 'B30', delivery_point_name: 'Singapore',
        availability_window: 'Spot', remaining_quantity_mt: 500, quantity_mt: 500,
        price_per_mt_usd: 1080, status: 'OPEN',
    };
    return { ...order, ...changes } as OwnedOrderBookOrder;
}
async function openConfirmDialog() {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    return screen.getByRole('dialog');
}
const placeOrderButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Place order' });

// The same rule as the order form and the final confirmation: date and time in UTC.
it('shows the expiry in UTC like the other order screens, not the raw timestamp', async () => {
    show();
    await screen.findByText('Jan 1, 2020, 12:00:00 AM UTC');
    expect(screen.queryByText(draft.expiresAt!)).toBeNull();
});

it('shows the same expiry text in the dialog', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    const dialog = await openConfirmDialog();
    expect(within(dialog).getByText('Jan 1, 2020, 12:00:00 AM UTC')).toBeTruthy();
});

// Binary floats put 0.29 x 1,080.50 = 313.345 just below the half cent; the total must round the exact value.
it.each([
    [0.29, 1080.5, '313.35'],
    [3.3, 1090.05, '3,597.17'],
    [6.1, 29.15, '177.82'],
    [0.07, 29.15, '2.04'],
    [1234.56, 1090.05, '1,345,732.13'],
])('shows the exact total for %f MT at %f', async (quantityMt, limitPriceUsd, total) => {
    vi.mocked(api.agent.draft).mockResolvedValue({ ...placeable, quantityMt, limitPriceUsd });
    const dialog = await openConfirmDialog();
    expect(within(dialog).getByText(total)).toBeTruthy();
});

it('no longer shows the passkey line', async () => {
    show();
    await screen.findByText('Singapore');
    expect(screen.queryByText(/passkey/)).toBeNull();
});

it('shows every term, the total and the live order warning in the dialog', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    const dialog = await openConfirmDialog();
    for (const value of ['Bid', 'B30', 'Singapore', 'Spot', '500', '1,080.00', '540,000.00']) {
        expect(within(dialog).getByText(value)).toBeTruthy();
    }
    expect(within(dialog).getByText('This places a live order.')).toBeTruthy();
});

it('shows an open order of the user on the same market in the dialog', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    vi.mocked(api.orderbook.myOrders).mockResolvedValue([
        openOrder({}),
        openOrder({ id: 'other-port', delivery_point_name: 'Rotterdam', remaining_quantity_mt: 900 }),
        openOrder({ id: 'filled', status: 'FILLED', remaining_quantity_mt: 700 }),
    ]);
    const dialog = await openConfirmDialog();
    await within(dialog).findByText('You have an open bid here: 500 MT at 1,080.00');
    expect(within(dialog).queryByText(/900 MT/)).toBeNull();
    expect(within(dialog).queryByText(/700 MT/)).toBeNull();
});

it('sends one request for two clicks while the confirm runs', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    const confirm = vi.spyOn(api.agent, 'confirmDraft').mockImplementation(() => new Promise(() => {}));
    const button = placeOrderButton(await openConfirmDialog());
    fireEvent.click(button);
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith('first');
});

it('shows the placed order and hides Confirm and Discard after success', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    vi.spyOn(api.agent, 'confirmDraft').mockResolvedValue({ draft: confirmedDraft, orderId: 'order-1' });
    const dialog = await openConfirmDialog();
    fireEvent.click(placeOrderButton(dialog));
    await screen.findByText('Order placed');
    expect(screen.getByText('Confirmed')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'View in My orders' });
    expect(link.getAttribute('href')).toBe('/app/marketplace?product=B30&view=my_orders');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
});

it('puts Confirm last in its row, with Discard apart from it', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    show();
    const confirm = await screen.findByRole('button', { name: 'Confirm' });
    const names = Array.from(confirm.parentElement!.children).map(button => button.textContent);
    expect(names[0]).toBe('Discard');
    expect(names[names.length - 1]).toBe('Confirm');
});

it('disables Confirm and says why when the draft has no limit price', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue({ ...draft, limitPriceUsd: null });
    show();
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Confirm' });
    expect(button.disabled).toBe(true);
    const reason = screen.getByText(/^No limit price\. Tell the assistant your limit price/);
    expect(button.getAttribute('aria-describedby')).toBe(reason.id);
});

it.each([
    ['DRAFT_DEMO_MARKET', 'This market has demo data only; an order is not possible.'],
    ['DRAFT_NOT_OPEN', 'This draft is no longer open; an order is not possible. Ask the assistant for a new draft.'],
    ['DRAFT_NO_LIMIT_PRICE', 'This draft has no limit price; an order is not possible. Ask the assistant for a new draft.'],
    ['DRAFT_SIDE_NOT_SUPPORTED', 'Only a bid draft can be confirmed in this release.'],
    ['DRAFT_CHANGED', 'The draft terms have changed. Ask the assistant for a new draft.'],
    ['DRAFT_ORDER_MISMATCH', 'An order for this draft exists with different terms. No new order was placed.'],
    ['ORDER_UNAVAILABLE', 'The order service did not answer. Click Confirm again; this cannot place a second order.'],
] as const)('shows the line for %s', async (code: DraftRefusalCode, line) => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    vi.spyOn(api.agent, 'confirmDraft').mockRejectedValue(new DraftRefusedError(code, null));
    fireEvent.click(placeOrderButton(await openConfirmDialog()));
    expect((await screen.findByRole('alert')).textContent).toBe(line);
    expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows the order command message when the order is refused', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    const refusal = new DraftRefusedError('ORDER_REFUSED', 'Complete KYC before you trade.');
    vi.spyOn(api.agent, 'confirmDraft').mockRejectedValue(refusal);
    fireEvent.click(placeOrderButton(await openConfirmDialog()));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('The order was refused: Complete KYC before you trade.');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
});

it('shows a retry line when the confirm fails for another reason', async () => {
    vi.mocked(api.agent.draft).mockResolvedValue(placeable);
    vi.spyOn(api.agent, 'confirmDraft').mockRejectedValue(new Error('network'));
    fireEvent.click(placeOrderButton(await openConfirmDialog()));
    const alert = await screen.findByRole('alert');
    const line = 'We could not tell if this order was placed. Click Confirm again; this cannot place a second order.';
    expect(alert.textContent).toBe(line);
});
