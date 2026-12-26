import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { announceTradeChange } from '../../../../../services/orderStreamEvents';
import { deskActions, deskEvent, orderProposal, proposalRow } from '../../../__tests__/fixtures';
import { bidExecution } from '../../../api/bidExecution';
import type { BidExecution, DeskProposal, OrderProposalArtifact } from '../../../api/deskTypes';
import { DeskReloadOwner } from '../../../hooks/pendingTurn';
import { deskLiveStore } from '../../../liveUpdates';
import { type DeskActions, DeskActionsProvider } from '../../DeskActionsContext';
import { OrderProposalCard } from '../OrderProposalCard';

const card = orderProposal({
  order_id: 'order-1', status: 'confirmed', market_product: 'BIO_METHANOL',
  availability_window: 'SPOT', quantity_mt: '500', limit_price_usd: '905.25', total_value_usd: '452625.00',
});
const execution: BidExecution = {
  order_id: 'order-1', order_status: 'FILLED', order_version: 3, as_of: '2026-12-26T08:00:00Z',
  trade_count: 2, matched_quantity_mt: '500', matched_value_usd: '447575.00', average_price_usd_per_mt: '895.15',
  below_limit_usd: '5050.00', remaining_quantity_mt: '0', pending_quantity_mt: '0',
};
const row: DeskProposal = { ...proposalRow('proposal-1'), ...card, status: 'confirmed', event_id: 'event-1', execution };
const reserved: BidExecution = {
  ...execution, trade_count: 0, matched_quantity_mt: '0', matched_value_usd: '0.00',
  average_price_usd_per_mt: null, below_limit_usd: null, pending_quantity_mt: '500',
};
const read = () => vi.fn<NonNullable<DeskActions['readBid']>>().mockResolvedValue(row);
function show(readBid = read(), overrides: Partial<OrderProposalArtifact> = {}, active = true) {
  const actions = deskActions({ readBid });
  const current = { ...card, ...overrides };
  const rendered = render(
    <DeskReloadOwner.Provider value={{ id: 'buyer-1', active }}>
      <DeskActionsProvider value={actions}>
        <OrderProposalCard artifact={current} event={deskEvent({ artifacts: [current] })} foldWhenSettled />
      </DeskActionsProvider>
    </DeskReloadOwner.Provider>,
  );
  const element = screen.getByTestId('artifact-order-proposal');
  const reveal = () => fireEvent.click(element.querySelector('summary')!);
  return { ...rendered, actions, element, reveal };
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  deskLiveStore.clear();
  vi.unstubAllGlobals();
});

it('shows the original bid and the value of the actual fills, including after a refresh failure', async () => {
  const readBid = read().mockResolvedValueOnce(row).mockRejectedValueOnce(new Error('Offline'));
  const { actions, element, reveal } = show(readBid);
  expect(element.textContent).toContain('Limit $905.25/MT');
  reveal();
  const proof = await screen.findByTestId('bid-execution');
  expect(readBid).toHaveBeenCalledWith('proposal-1', 'thread-1', 'event-1', expect.any(AbortSignal));
  expect(proof.textContent).toContain('500 MT matched at $895.15/MT on average');
  expect(proof.textContent).toContain('$447,575.00');
  expect(proof.textContent).toContain('$5,050.00 below your limit');
  expect(proof.textContent).not.toContain('$452,625.00');
  expect(element.textContent).toContain('Value at limit');
  expect(element.textContent).toContain('$452,625.00');
  expect(proof.querySelector('time')?.dateTime).toBe(execution.as_of);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fills' }));
  await screen.findByText('Couldn’t update fills.');
  expect(element.textContent).toContain('$447,575.00');
  expect(actions.confirmProposal).not.toHaveBeenCalled();
});

it('never equates a fully reserved order with confirmed matches and can update at the same version', async () => {
  const readBid = read().mockResolvedValueOnce({ ...row, execution: reserved });
  const { reveal, actions } = show(readBid);
  reveal();
  const proof = await screen.findByTestId('bid-execution');
  expect(proof.textContent).toContain('500 MT awaiting confirmation');
  expect(proof.textContent).not.toContain('matched');
  expect(proof.textContent).not.toContain('still open');
  act(() => {
    announceTradeChange('trade_created');
    announceTradeChange('trade_confirmed');
    announceTradeChange('trade_delivered');
  });
  await waitFor(() => expect(proof.textContent).toContain('$447,575.00'));
  expect(proof.textContent).not.toContain('awaiting');
  expect(readBid).toHaveBeenCalledTimes(2);
  expect(actions.confirmProposal).not.toHaveBeenCalled();
});

it('skips a transient layout shift but still refreshes returning and invalidated receipts', async () => {
  let intersect!: (visible: boolean, time: number) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      intersect = (isIntersecting, time) => callback([{ isIntersecting, time }]);
    }
    observe() {}
    disconnect() {}
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const clock = vi.spyOn(Date, 'now');
  try {
    const api = read();
    show(api);
    const start = Date.now();
    clock.mockReturnValue(start);
    await act(async () => intersect(true, 1));
    expect(api).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(start + 5_000);
    await act(async () => { intersect(false, 4_600); intersect(true, 5_000); });
    expect(api).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(start + 7_000);
    await act(async () => { intersect(false, 5_100); intersect(true, 7_000); });
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => { intersect(false, 7_050); announceTradeChange('trade_confirmed'); });
    // Dispatch the coalesced stream event while the receipt is off screen.
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(api).toHaveBeenCalledTimes(2);
    await act(async () => intersect(true, 7_800));
    expect(api).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    vi.useRealTimers();
  }
});

it('reports the matched portion, pending portion and open balance separately', async () => {
  const partial: BidExecution = {
    ...execution, order_status: 'PARTIALLY_FILLED', matched_quantity_mt: '200', trade_count: 1,
    matched_value_usd: '176000.00', average_price_usd_per_mt: '880.00', pending_quantity_mt: '25', remaining_quantity_mt: '275',
  };
  const api = read().mockResolvedValueOnce({ ...row, execution: partial })
    .mockResolvedValueOnce({ ...row, execution: { ...partial, order_status: 'CANCELLED' } });
  show(api).reveal();
  const proof = await screen.findByTestId('bid-execution');
  expect(proof.textContent).toContain('200 MT matched at $880.00/MT');
  expect(proof.textContent).toContain('$176,000.00');
  expect(proof.textContent).toContain('25 MT awaiting confirmation');
  expect(proof.textContent).toContain('275 MT still open');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fills' }));
  await within(proof).findByText('Order cancelled');
  expect(proof.textContent).not.toContain('still open');
});

it('ignores regressive snapshots and removes totals if the server withdraws the evidence', async () => {
  const api = read().mockResolvedValueOnce(row)
    .mockResolvedValueOnce({ ...row, execution: { ...reserved, as_of: '2026-12-26T07:59:59Z' } })
    .mockResolvedValueOnce({ ...row, execution: undefined });
  show(api).reveal();
  const proof = await screen.findByTestId('bid-execution');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fills' }));
  await screen.findByText('Couldn’t update fills.');
  expect(proof.textContent).toContain('$447,575.00');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh fills' }));
  await waitFor(() => expect(screen.queryByTestId('bid-execution')).toBeNull());
  expect(screen.getByTestId('artifact-order-proposal').textContent).toContain('Limit $905.25/MT');
});

it('does not read the whole history on mount or allow an unmounted receipt to receive a delayed read', async () => {
  const api = read().mockImplementationOnce(() => new Promise(() => {}));
  const { reveal, unmount } = show(api);
  await act(async () => {});
  expect(api).not.toHaveBeenCalled();
  reveal();
  await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
  const signal = api.mock.calls[0][3];
  unmount();
  expect(signal?.aborted).toBe(true);
});

it.each([
  ['a supplier order', { side: 'ASK' as const }, true],
  ['a discarded draft', { status: 'rejected' as const, order_id: null }, true],
  ['a paused identity', {}, false],
  ['a mandate', { status: 'auto_executed' as const }, true],
])('does not request fills on %s', async (_, overrides, active) => {
  const api = read();
  show(api, overrides, active).reveal();
  await act(async () => {});
  expect(api).not.toHaveBeenCalled();
});

it.each([
  { status: 'pending' as const }, { order_id: 'order-2' }, { id: 'proposal-2' },
  { delivery_point: 'Rotterdam' }, { quantity_mt: '200' }, { limit_price_usd: '1000.00' },
  { ladder_row_index: 0 }, { ladder_group_id: 'ladder-1' }, { order_recovery_required: true }, { execution: undefined },
])('disallows another order, changed terms and older responses (%o)', change => {
  expect(bidExecution(card, 'order-1', { ...row, ...change })).toBeUndefined();
});

it.each([
  { order_id: 'order-2' }, { as_of: '2026-02-30T07:00:00Z' }, { trade_count: 0 }, { trade_count: 0.5 },
  { order_version: 0 }, { remaining_quantity_mt: '10' }, { pending_quantity_mt: '-1' },
  { average_price_usd_per_mt: '905.25' }, { matched_value_usd: '452625.00' },
  { matched_quantity_mt: '5e2' }, { matched_quantity_mt: '0'.repeat(18000) },
  { below_limit_usd: '5050.00001' }, { below_limit_usd: '5050.01' }, { order_status: 'OPEN' as const },
])('rejects incomplete or contradictory execution evidence (case %#)', change => {
  expect(bidExecution(card, 'order-1', { ...row, execution: { ...execution, ...change } })).toBeUndefined();
});

it('keeps exact subcent totals even at the half-cent rounding boundary', () => {
  const terms = { quantity_mt: '0.02', limit_price_usd: '100.01', total_value_usd: '2.00' };
  const exact = { ...execution, matched_quantity_mt: '0.02', matched_value_usd: '2.0001',
    average_price_usd_per_mt: '100.01', below_limit_usd: '0.0001' };
  expect(bidExecution({ ...card, ...terms }, 'order-1', { ...row, ...terms, execution: exact })).toBe(exact);
});
