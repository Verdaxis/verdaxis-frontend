import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskApi } from '../../api/deskApi';
import type { DeskMandate, DeskProposal, ProposalStatus } from '../../api/deskTypes';
import { capabilities, ladderProposal, proposalRow } from '../../__tests__/fixtures';
import { deskLadderStatus } from '../../ladderStatus';
import { deskLiveStore } from '../../liveUpdates';
import { StartInChatContext } from '../StartInChat';
import { OrdersMandatesPanel } from '../OrdersMandatesPanel';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  deskLadderStatus.clear();
});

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
    const order_id = status === 'confirmed' ? 'order-1' : null;
    stored = stored.map((proposal) => (proposal.id === id ? { ...proposal, status, order_id } : proposal));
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
  it.each([
    ['BUYER', 'bid', 'mandate'],
    ['SUPPLIER', 'offer', 'rule'],
  ] as const)('starts %s drafts in chat and keeps the manual editor available', async (role, order, recurring) => {
    const { api } = fakeApi([]);
    const start = vi.fn();
    const panel = (proactive_enabled: boolean, paused = false) => (
      <StartInChatContext.Provider value={start}>
        <OrdersMandatesPanel api={api} capabilities={capabilities({ role, proactive_enabled, paused })} />
      </StartInChatContext.Provider>
    );
    const { rerender } = render(panel(false));
    await screen.findByText(i18n.t('desk:orders.pendingEmpty'));
    const draft = () => screen.getByRole('button', { name: i18n.t(`desk:orderChat.${order}`) });
    fireEvent.click(draft());
    expect(start).toHaveBeenCalledWith(i18n.t(`desk:orderChat.${order}Prompt`));
    expect(screen.queryByTestId('start-mandate-chat')).toBeNull();
    rerender(panel(true));
    fireEvent.click(await screen.findByRole('button', { name: i18n.t(`desk:orderChat.${recurring}`) }));
    expect(start).toHaveBeenLastCalledWith(i18n.t(`desk:orderChat.${recurring}Prompt`));
    expect(screen.queryByRole('form')).toBeNull();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
    expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Use a form' }));
    expect(screen.getByRole('form')).toBeTruthy();
    expect(screen.queryByTestId('start-order-chat')).toBeNull();
    expect(screen.queryByTestId('start-mandate-chat')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(draft()).toBeTruthy();
    rerender(panel(true, true));
    expect(screen.queryByTestId('start-order-chat')).toBeNull();
    expect(screen.queryByTestId('start-mandate-chat')).toBeNull();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('loads existing mandates on demand while proactive features are off', async () => {
    const { api, listMandates } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: false })} />);

    await screen.findByTestId('artifact-order-proposal');
    expect(listMandates).not.toHaveBeenCalled();
    const mandates = screen.getByRole('region', { name: 'Mandates' });
    expect(within(mandates).getByText(i18n.t('desk:orders.mandatesUnavailable'))).toBeTruthy();
    expect(within(mandates).queryByRole('alert')).toBeNull();
    expect(within(mandates).queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(within(mandates).getByRole('button', { name: i18n.t('desk:orders.manageExisting') }));
    expect(await within(mandates).findByRole('button', { name: 'Pause' })).toBeTruthy();
    expect(within(mandates).getByRole('button', { name: 'Revoke' })).toBeTruthy();
    expect(within(mandates).queryByRole('button', { name: 'New buyer mandate' })).toBeNull();
    expect(listMandates).toHaveBeenCalledTimes(1);
  });

  it('jumps past proposals to the mandate controls without a second read', async () => {
    const { api, listMandates } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);

    expect(await screen.findByTestId('desk-mandate')).toBeTruthy();
    const name = i18n.t('desk:orders.mandatesTitle');
    const title = screen.getByRole('heading', { name });
    title.scrollIntoView = vi.fn();
    fireEvent.click(await screen.findByRole('button', { name }));
    expect(document.activeElement).toBe(title);
    expect(title.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    expect(listMandates).toHaveBeenCalledTimes(1);
  });

  it('moves a discarded proposal out of Pending at once', async () => {
    const { api, listProposals } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);

    fireEvent.click(await within(pendingSection()).findByRole('button', { name: 'Discard' }));
    expect(api.proposals.discard).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(within(pendingSection()).getByText(i18n.t('desk:orders.pendingEmpty'))).toBeTruthy());
    expect(listProposals).toHaveBeenCalledTimes(2);
    const recent = screen.getByRole('region', { name: 'Recent proposals' });
    expect(within(recent).getByTestId('artifact-order-proposal')).toBeTruthy();
  });

  it('prevents a passkey challenge on pause while still allowing discard', async () => {
    const { api } = fakeApi();
    const panel = (paused: boolean) => (
      <OrdersMandatesPanel api={api} capabilities={capabilities({ paused, has_passkey: true })} />
    );
    const { rerender } = render(panel(false));
    fireEvent.click(await within(pendingSection()).findByRole('button', { name: 'Review and confirm' }));
    rerender(panel(true));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Place live order' });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(confirm);
    expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(pendingSection()).getByRole('button', { name: 'Discard' }));
    expect(api.proposals.discard).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Discarded')).toBeTruthy();
    expect(api.proposals.discard).toHaveBeenCalledWith('p-1');
  });

  it('moves a confirmed proposal out of Pending at once', async () => {
    const { api, listProposals } = fakeApi();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);

    fireEvent.click(await within(pendingSection()).findByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(within(pendingSection()).getByText(i18n.t('desk:orders.pendingEmpty'))).toBeTruthy());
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

    it('carries the quoted value, supplier profile and original request into Orders', async () => {
      const { card, confirm } = await renderProposal({
        ...liveProposal('p-stored'),
        total_value_usd: '1870000.00',
        compliance_profile_label: 'Singapore B30',
        source_text: 'Prepare a B30 offer',
      });
      expect(within(card).getByText('$1,870,000.00')).toBeTruthy();
      expect(within(card).getByText(/Singapore B30/)).toBeTruthy();
      expect(within(card).getByText('Prepare a B30 offer')).toBeTruthy();
      fireEvent.click(confirm);
      expect(within(screen.getByRole('dialog')).getByText('$1,870,000.00')).toBeTruthy();
    });

    it('keeps Confirm disabled for a demo-only market', async () => {
      const { card, confirm } = await renderProposal({
        ...proposalRow('p-demo'),
        accepts_orders: false,
        executable_market: false,
      });

      expect(confirm.disabled).toBe(true);
      expect(within(card).getByText(i18n.t('desk:proposal.notExecutable'))).toBeTruthy();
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
      expect(within(card).queryByText(i18n.t('desk:proposal.notExecutable'))).toBeNull();
      expect(within(card).queryByTestId('proposal-resting-note')).toBeNull();
    });

    it('keeps Confirm disabled when the server does not say whether the market takes orders', async () => {
      const { card, confirm } = await renderProposal(proposalRow('p-unknown'));

      expect(confirm.disabled).toBe(true);
      expect(within(card).queryByTestId('proposal-resting-note')).toBeNull();
      expect(within(card).getByText(i18n.t('desk:proposal.marketUnknown'))).toBeTruthy();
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


describe('the Rust proposal list omits market claims', () => {
  const stored = { ...proposalRow('listed'), event_id: 'event', total_value_usd: '1870000.00' };
  const matching = { ...stored, accepts_orders: true, executable_market: false };
  const setup = async () => {
    const { api } = fakeApi([stored, { ...stored, id: 'unrelated' }]);
    const read = vi.fn<DeskApi['proposals']['getForEvent']>().mockResolvedValue(matching);
    api.proposals.getForEvent = read;
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);
    const [card] = await screen.findAllByTestId('artifact-order-proposal');
    const review = within(card).getByRole('button', { name: 'Review and confirm' });
    return { api, read, card, review };
  };

  it('checks only the selected order and waits for explicit placement even on an empty book', async () => {
    const { api, read, review, card } = await setup();
    expect(read).not.toHaveBeenCalled();
    expect(within(card).queryByText(i18n.t('desk:proposal.notExecutable'))).toBeNull();
    fireEvent.click(review);
    expect(read).toHaveBeenCalledExactlyOnceWith(stored.id, stored.thread_id, stored.event_id);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('$1,870,000.00')).toBeTruthy();
    expect(dialog.getByTestId('proposal-resting-note')).toBeTruthy();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Place live order' }));
    await waitFor(() => expect(api.proposals.confirm).toHaveBeenCalledExactlyOnceWith('listed'));
  });

  it.each([
    [{ quantity_mt: '2500.01' }, 'orderTermsChanged'],
    [{ terms_digest: 'other' }, 'orderTermsChanged'],
    [{ compliance_profile_id: 'new' }, 'orderTermsChanged'],
    [{ executable_market: undefined, accepts_orders: undefined }, 'orderStatus'],
  ] as const)('blocks a changed or incomplete read %o and lets the user recheck', async (changes, message) => {
    const { api, read, review, card } = await setup();
    read.mockResolvedValueOnce({ ...matching, ...changes });
    fireEvent.click(review);
    await within(card).findByText(i18n.t(`desk:errors.${message}`));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
    fireEvent.click(review);
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('shows a real market refusal after the read, and no placement dialog', async () => {
    const { read, review, card } = await setup();
    read.mockResolvedValueOnce({ ...matching, accepts_orders: false });
    fireEvent.click(review);
    expect(read).toHaveBeenCalledTimes(1);
    await within(card).findByText(i18n.t('desk:proposal.notExecutable'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never treats a group member as a standalone order when its market is missing', async () => {
    const { api } = fakeApi([{ ...stored, kind: 'order_ladder', ladder_group_id: 'ladder', ladder_row_index: 1 }]);
    api.proposals.getForEvent = vi.fn();
    render(<OrdersMandatesPanel api={api} capabilities={capabilities()} />);
    await screen.findByText(i18n.t('desk:proposal.reviewLadder'));
    expect(screen.getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', true);
    expect(api.proposals.getForEvent).not.toHaveBeenCalled();
  });

  it('moves the row to Recent if it settled before review', async () => {
    const { read, review, api } = await setup();
    read.mockResolvedValueOnce({ ...stored, status: 'confirmed', order_id: 'placed' });
    fireEvent.click(review);
    const recent = await screen.findByRole('region', { name: 'Recent proposals' });
    expect(within(recent).getByText('Order ID: placed')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
  });
});
