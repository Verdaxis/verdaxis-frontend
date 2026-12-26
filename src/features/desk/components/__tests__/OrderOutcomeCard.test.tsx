import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskActions, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskProposal, ProposalStatus } from '../../api/deskTypes';
import { deskLiveStore } from '../../liveUpdates';
import { createExecutionActions, DeskActionsProvider } from '../DeskActionsContext';
import { OrderProposalCard } from '../artifacts/OrderProposalCard';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
});

const draft = orderProposal();
const pending: DeskProposal = {
  ...proposalRow(draft.proposal_id), event_id: 'original', total_value_usd: draft.total_value_usd, executable_market: true,
};
const receipt = { ...pending, status: 'confirmed' as const, order_id: 'one-order' };

function open(reads: Array<DeskProposal | Error>, failure: Error = new TypeError('lost response')) {
  const writes: string[] = [];
  const path = '/desk/proposals/' + draft.proposal_id;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      writes.push(url);
      if (writes.length === 1) throw failure;
      return { proposal: receipt, order: { id: receipt.order_id }, receipt: null };
    }
    if (url !== path || !reads.length) throw new Error('Unexpected GET ' + url);
    const answer = reads.shift();
    if (answer instanceof Error) throw answer;
    return { proposal: answer };
  });
  const api = createDeskApi(request as Parameters<typeof createDeskApi>[0]);
  const actions = deskActions(createExecutionActions({ api, hasPasskey: false }));
  const mount = () => render(<DeskActionsProvider value={actions}><OrderProposalCard artifact={draft} /></DeskActionsProvider>);
  const initial = mount();
  return { writes, initial, mount, path, request };
}

// Simulate a fresh browser process. No confirmation claim or receipt survives.
function restore(answer: DeskProposal, status: ProposalStatus = 'pending', refusal?: DeskApiError) {
  const request = vi.fn().mockResolvedValueOnce({ proposal: answer });
  if (refusal) request.mockRejectedValueOnce(refusal);
  else request.mockResolvedValueOnce({ proposal: receipt });
  const api = createDeskApi(request);
  const actions = deskActions(createExecutionActions({ api, hasPasskey: false }));
  const event = deskEvent({ id: 'original', thread_id: pending.thread_id });
  render(<DeskActionsProvider value={actions}>
    <OrderProposalCard artifact={orderProposal({ order_recovery_required: true, status })} event={event} />
  </DeskActionsProvider>);
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toMatch(/uses this draft/i);
  expect(screen.queryByTestId('proposal-resting-note')).toBeNull();
  return request;
}

const unlinked = { ...pending, order_recovery_required: true };

const button = (name: string) => screen.getByRole('button', { name });
function confirm() {
  fireEvent.click(button('Review and confirm'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Place live order' }));
}

it('restores an unlinked order after reload and permits only an explicit same-proposal review', async () => {
  const request = restore(unlinked);
  expect(button('Review existing order')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  fireEvent.click(button('Refresh status'));
  await waitFor(() => expect(button('Review existing order')).toHaveProperty('disabled', false));
  expect(request).toHaveBeenCalledExactlyOnceWith('/desk/proposals/proposal-1', {
    cache: 'no-store', signal: expect.any(AbortSignal),
  });
  expect(button('Discard')).toHaveProperty('disabled', true);
  fireEvent.click(button('Review existing order'));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('$1,870,000.00')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(dialog.getByRole('button', { name: 'Verify and link' }));
  await screen.findByText('Order ID: one-order');
  expect(request).toHaveBeenLastCalledWith('/desk/proposals/proposal-1/confirm', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ reconcile_terms_digest: unlinked.terms_digest }),
  }));
  expect(screen.queryByRole('status')).toBeNull();
});

it('does not treat another pending read as proof that same-key order terms match', async () => {
  const request = restore(unlinked, 'pending', new DeskApiError('Mismatch', 409, 'PROPOSAL_ORDER_MISMATCH'));
  fireEvent.click(button('Refresh status'));
  await waitFor(() => expect(button('Review existing order')).toHaveProperty('disabled', false));
  fireEvent.click(button('Review existing order'));
  fireEvent.click(button('Verify and link'));
  await screen.findByText(/terms differ/i);
  expect(screen.getByRole('link', { name: 'My Listings' })).toHaveProperty('search', '?view=my_orders');
  request.mockResolvedValueOnce({ proposal: unlinked });
  fireEvent.click(button('Refresh status'));
  await screen.findByText(/terms differ/i);
  expect(button('Review existing order')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([
  [409, 'PROPOSAL_ORDER_NOT_FOUND', /couldn’t find the existing order/i],
  [422, 'INVALID_REQUEST', /couldn’t verify the existing order/i],
  [403, 'FORBIDDEN', /couldn’t verify the existing order/i],
] as const)('never drops verification after a %s refusal', async (status, code, message) => {
  const request = restore(unlinked, 'pending', new DeskApiError('Refused', status, code));
  fireEvent.click(button('Refresh status'));
  await waitFor(() => expect(button('Review existing order')).toHaveProperty('disabled', false));
  fireEvent.click(button('Review existing order'));
  fireEvent.click(button('Verify and link'));
  await screen.findByText(message);
  expect(button('Review existing order')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ reconcile_terms_digest: unlinked.terms_digest });

  // A response from an older service still cannot enable ordinary placement.
  request.mockResolvedValueOnce({ proposal: pending });
  fireEvent.click(button('Refresh status'));
  await screen.findByText(message);
  expect(button('Review existing order')).toHaveProperty('disabled', true);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2][1].method).toBeUndefined();
});

it.each(['expired', 'rejected'] as const)('keeps %s drafts with an unresolved order read-only', async status => {
  const request = restore(receipt, status);
  expect(screen.getByRole('link', { name: 'My Listings' })).toHaveProperty('pathname', '/app/marketplace');
  expect(screen.queryByRole('button', { name: 'Review existing order' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Order ID: one-order');
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps the new expiry visible if the server reports it during recovery', async () => {
  const request = restore({ ...unlinked, status: 'expired' });
  fireEvent.click(button('Refresh status'));
  await screen.findByText('Expired');
  expect(screen.queryByRole('button', { name: 'Review existing order' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Trade History' })).toHaveProperty('pathname', '/app/trades');
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  pending, { ...unlinked, terms_digest: '' }, { ...unlinked, event_id: 'other' }, { ...unlinked, thread_id: 'other' },
  { ...unlinked, accepts_orders: false }, { ...unlinked, quantity_mt: '9' },
])('keeps recovery read-only for a mismatched or closed market read (#$#)', async answer => {
  const request = restore(answer);
  fireEvent.click(button('Refresh status'));
  await waitFor(() => expect(button('Refresh status')).toHaveProperty('disabled', false));
  expect(button('Review existing order')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(request).toHaveBeenCalledTimes(1);
});

it('recovers the receipt by reading once without submitting the order again', async () => {
  const { writes, request, path } = open([receipt]);
  confirm();
  expect(await screen.findByText('Order ID: one-order')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  expect(writes).toEqual([path + '/confirm']);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps uncertain placement visible across a remount until refresh finds the receipt', async () => {
  const { initial, mount, writes, path } = open([new TypeError('offline'), receipt]);
  confirm();
  await screen.findByRole('button', { name: 'Refresh status' });
  initial.unmount();
  mount();
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  fireEvent.click(button('Refresh status'));
  expect(await screen.findByText('Order ID: one-order')).toBeTruthy();
  expect(writes).toEqual([path + '/confirm']);
});

it('requires another review and explicit confirmation of the same proposal after a pending read', async () => {
  const { writes, path } = open([pending]);
  confirm();
  await screen.findByRole('button', { name: 'Refresh status' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(button('Discard')).toHaveProperty('disabled', true);
  fireEvent.click(button('Review and confirm'));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('$1,870,000.00')).toBeTruthy();
  expect(dialog.getByText(/already been placed/i)).toBeTruthy();
  expect(writes).toEqual([path + '/confirm']);
  fireEvent.click(dialog.getByRole('button', { name: 'Place live order' }));
  expect(await screen.findByText('Order ID: one-order')).toBeTruthy();
  expect(writes).toEqual([path + '/confirm', path + '/confirm']);
});

it('will not authorize a retry against a changed quantity', async () => {
  const { writes } = open([{ ...pending, quantity_mt: '2500.000001' }]);
  confirm();
  await screen.findByText(i18n.t('desk:errors.orderTermsChanged'));
  expect(button('Review and confirm')).toHaveProperty('disabled', true);
  expect(button('Discard')).toHaveProperty('disabled', true);
  expect(writes).toHaveLength(1);
});

it('distinguishes a failed discard from an order already under its key', async () => {
  const { writes, path } = open([pending, receipt], new DeskApiError('Has order', 409, 'PROPOSAL_HAS_ORDER'));
  fireEvent.click(button('Discard'));
  expect(writes).toHaveLength(0);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(button('Discard')).toHaveProperty('disabled', true));
  await screen.findByText(/already has an order/i);
  expect(writes).toEqual([path + '/discard']);
  expect(screen.queryByRole('dialog')).toBeNull();
});
