import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskApi } from '../../api/deskApi';
import type { DeskMandate, DeskProposal, ProposalStatus } from '../../api/deskTypes';
import { capabilities, ladderProposal, proposalRow } from '../../__tests__/fixtures';
import { deskLadderStatus } from '../../ladderStatus';
import { deskLiveStore } from '../../liveUpdates';
import { OrdersMandatesPanel } from '../OrdersMandatesPanel';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => deskLiveStore.clear());

const mandate: DeskMandate = {
  id: 'mandate-1',
  kind: 'buyer_mandate',
  label: 'Singapore B30 top-up',
  rules: {},
  max_order_qty_mt: '500',
  max_daily_qty_mt: '1000',
  max_price_usd: '760.00',
  spread_over_index_usd: null,
  status: 'active',
  expires_at: '2027-01-31T00:00:00Z',
  created_at: '2026-12-01T00:00:00Z',
};

/** A stored proposal for a market that takes orders and has live liquidity now. */
const liveProposal = (id: string): DeskProposal => ({ ...proposalRow(id), accepts_orders: true, executable_market: true });

/** A Desk API whose stored proposals change when a proposal is confirmed or discarded. */
function fakeApi(initial: DeskProposal[] = [liveProposal('p-1')]) {
  let stored = initial;
  const setStatus = (id: string, status: ProposalStatus) => {
    stored = stored.map((proposal) => (proposal.id === id ? { ...proposal, status } : proposal));
    return stored.find((proposal) => proposal.id === id) as DeskProposal;
  };
  const listProposals = vi.fn(async () => stored);
  const listMandates = vi.fn(async () => [mandate]);
  const api = {
    proposals: {
      list: listProposals,
      confirm: vi.fn(async (id: string) => ({
        proposal: setStatus(id, 'confirmed'),
        order: { id: 'order-1', status: 'OPEN' },
        receipt: null,
      })),
      discard: vi.fn(async (id: string) => ({ proposal: setStatus(id, 'rejected') })),
    },
    ladders: { confirmAll: vi.fn() },
    mandates: { list: listMandates },
    webauthn: { stepUpStart: vi.fn() },
  };
  return { api: api as unknown as DeskApi, listProposals, listMandates };
}

/** Records a ladder whose confirm-all outcome is unknown, as a Desk card does. */
function recordUnknownLadder() {
  deskLadderStatus.beginConfirm('ladder-1', ladderProposal().rows)
    ?.finish({ rows: ladderProposal().rows, statusUnknown: true });
}

const pendingSection = () => screen.getByRole('region', { name: 'Waiting for your confirmation' });

describe('OrdersMandatesPanel', () => {
  it('does not ask for mandates while proactive features are off', async () => {
    const { api, listMandates } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: false })} />);

    await screen.findByTestId('artifact-order-proposal');
    expect(listMandates).not.toHaveBeenCalled();
    const mandates = screen.getByRole('region', { name: 'Mandates' });
    expect(within(mandates).getByText('Mandates are not available yet.')).toBeTruthy();
    expect(within(mandates).queryByRole('alert')).toBeNull();
    expect(within(mandates).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('lists mandates when proactive features are on', async () => {
    const { api, listMandates } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);

    expect(await screen.findByTestId('desk-mandate')).toBeTruthy();
    expect(listMandates).toHaveBeenCalledTimes(1);
  });

  it('moves a discarded proposal out of Pending at once', async () => {
    const { api, listProposals } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);

    fireEvent.click(await within(pendingSection()).findByRole('button', { name: 'Discard' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(within(pendingSection()).getByText(/^No proposals are waiting/)).toBeTruthy());
    expect(listProposals).toHaveBeenCalledTimes(2);
    const recent = screen.getByRole('region', { name: 'Recent proposals' });
    expect(within(recent).getByTestId('artifact-order-proposal')).toBeTruthy();
  });

  it('moves a confirmed proposal out of Pending at once', async () => {
    const { api, listProposals } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);

    fireEvent.click(await within(pendingSection()).findByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(within(pendingSection()).getByText(/^No proposals are waiting/)).toBeTruthy());
    expect(listProposals).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('region', { name: 'Recent proposals' })).toBeTruthy();
  });

  describe('whether a stored proposal can be confirmed', () => {
    const renderProposal = async (proposal: DeskProposal) => {
      const { api } = fakeApi([proposal]);
      render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);
      const card = await within(pendingSection()).findByTestId('artifact-order-proposal');
      return { card, confirm: within(card).getByRole('button', { name: 'Review and confirm' }) as HTMLButtonElement };
    };

    it('keeps Confirm disabled for a demo-only market', async () => {
      const { card, confirm } = await renderProposal({
        ...proposalRow('p-demo'),
        accepts_orders: false,
        executable_market: false,
      });

      expect(confirm.disabled).toBe(true);
      expect(within(card).getByText(/does not accept orders now/)).toBeTruthy();
    });

    it('lets the user confirm an order that will rest on an empty book', async () => {
      const { card, confirm } = await renderProposal({
        ...proposalRow('p-empty'),
        accepts_orders: true,
        executable_market: false,
      });

      expect(confirm.disabled).toBe(false);
      expect(within(card).getByTestId('proposal-resting-note')).toBeTruthy();
    });

    it('lets the user confirm a live market from an older server that sends only executable_market', async () => {
      const { card, confirm } = await renderProposal({ ...proposalRow('p-legacy'), executable_market: true });

      expect(confirm.disabled).toBe(false);
      expect(within(card).queryByText(/does not accept orders now/)).toBeNull();
      expect(within(card).queryByTestId('proposal-resting-note')).toBeNull();
    });

    it('keeps Confirm disabled when the server does not say whether the market takes orders', async () => {
      const { card, confirm } = await renderProposal(proposalRow('p-unknown'));

      expect(confirm.disabled).toBe(true);
      expect(within(card).queryByTestId('proposal-resting-note')).toBeNull();
      expect(within(card).getByText(/does not accept orders now/)).toBeTruthy();
    });
  });

  it('settles an unknown ladder status from the proposals it loads', async () => {
    recordUnknownLadder();
    const ladderRow = (id: string, status: ProposalStatus) => ({
      ...proposalRow(id),
      ladder_group_id: 'ladder-1',
      status,
    });
    const { api, listProposals } = fakeApi([
      ladderRow('ladder-row-1', 'confirmed'),
      ladderRow('ladder-row-2', 'pending'),
      ladderRow('ladder-row-3', 'pending'),
    ]);
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: false })} />);

    await waitFor(() => expect(deskLadderStatus.get('ladder-1')?.statusUnknown).toBe(false));
    expect(listProposals).toHaveBeenCalledTimes(1);
    expect(deskLadderStatus.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['confirmed', 'pending', 'pending']);
    deskLadderStatus.clear();
  });

  it('does not settle an unknown ladder status from a list that started before the status became unknown', async () => {
    const ladderRow = (id: string) => ({ ...proposalRow(id), ladder_group_id: 'ladder-1' });
    const { api, listProposals } = fakeApi();
    let settleList: (proposals: DeskProposal[]) => void = () => {};
    listProposals.mockImplementationOnce(() => new Promise((resolve) => {
      settleList = resolve;
    }));
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: false })} />);
    await waitFor(() => expect(listProposals).toHaveBeenCalledTimes(1));

    // A confirm-all ends with an unknown outcome while the list request is open.
    recordUnknownLadder();
    settleList([ladderRow('ladder-row-1'), ladderRow('ladder-row-2'), ladderRow('ladder-row-3')]);

    await screen.findAllByTestId('artifact-order-proposal');
    expect(deskLadderStatus.get('ladder-1')?.statusUnknown).toBe(true);
    expect(deskLadderStatus.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'pending', 'pending']);
    deskLadderStatus.clear();
  });

  it('reloads the proposals when the live feed reports a change', async () => {
    const { api, listProposals } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);
    await screen.findByTestId('artifact-order-proposal');
    expect(listProposals).toHaveBeenCalledTimes(1);

    act(() => deskLiveStore.invalidate('proposals'));

    await waitFor(() => expect(listProposals).toHaveBeenCalledTimes(2));
  });
});

