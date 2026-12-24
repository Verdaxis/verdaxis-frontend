import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { DeskArtifact, LadderConfirmResult } from '../../../api/deskTypes';
import { DeskApiError } from '../../../api/deskApi';
import { PasskeyError } from '../../../api/webauthn';
import { ConfirmNotSentError, DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { formatUsdDecimal } from '../../../format';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { applyFeedMessage } from '../../../hooks/useDeskFeedStream';
import { createDeskLiveStore, deskLiveStore } from '../../../liveUpdates';
import {
  clarification,
  compliantCost,
  deskActions,
  ladderProposal,
  offerTable,
  orderProposal,
  proposalRow,
  spreadSnapshot,
} from '../../../__tests__/fixtures';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => deskLiveStore.clear());

function renderArtifact(artifact: DeskArtifact, actions: DeskActions = deskActions()) {
  render(
    <DeskActionsProvider value={actions}>
      <ArtifactRenderer artifact={artifact} />
    </DeskActionsProvider>,
  );
  return actions;
}

describe('OfferTableCard', () => {
  it('labels every row with its provenance and highlights the cheapest offer', () => {
    renderArtifact(offerTable());

    const card = screen.getByTestId('artifact-offer-table');
    const provenance = Array.from(card.querySelectorAll('[data-provenance]')).map((badge) => badge.textContent);
    expect(provenance).toEqual(['Live', 'Benchmark', 'Demo']);

    const cheapest = card.querySelector('tr[data-cheapest="true"]') as HTMLElement;
    expect(within(cheapest).getByText('Rotterdam')).toBeTruthy();
    expect(within(cheapest).getByText('Cheapest')).toBeTruthy();
    expect(card.querySelectorAll('tr[data-cheapest="true"]')).toHaveLength(1);
  });

  it('shows the exact decimal strings, grouped but not rounded', () => {
    renderArtifact(offerTable());

    expect(screen.getByText('$748.00')).toBeTruthy();
    expect(screen.getByText('12,000.5')).toBeTruthy();
    expect(screen.getByText('Certified only')).toBeTruthy();
    expect(screen.getByText(/Region searched as ARA/)).toBeTruthy();
  });
});

describe('OrderProposalCard', () => {
  it.each([
    ['BID', 'Buy order (BID)'],
    ['ASK', 'Sell order (ASK)'],
  ] as const)('titles a %s proposal "%s"', (side, title) => {
    renderArtifact(orderProposal({ side }));

    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
  });

  it('places the order only after the live-order dialog is confirmed', async () => {
    const actions = renderArtifact(orderProposal({ compliance_profile_label: 'ISCC Malaysia' }));

    expect(screen.getByText('Compliance profile: ISCC Malaysia')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    const dialog = screen.getByRole('dialog', { name: 'This places a live order' });
    expect(actions.confirmProposal).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(actions.confirmProposal).toHaveBeenCalledWith('proposal-1');
    expect(screen.getByText('Confirmed')).toBeTruthy();
    expect(screen.getByText('Order ID: order-9')).toBeTruthy();
  });

  it('cancels the dialog without placing anything', () => {
    const actions = renderArtifact(orderProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.confirmProposal).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    const actions = deskActions({
      confirmProposal: vi.fn(async () => {
        throw new DeskApiError('Desk paused', 423, 'DESK_PAUSED');
      }),
    });
    renderArtifact(orderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place live order' }));

    expect(await screen.findByText('The Desk is paused. Try again later.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
  });

  it('discards a proposal', async () => {
    const actions = renderArtifact(orderProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard this order proposal?' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(actions.discardProposal).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));

    expect(await screen.findByText('Discarded')).toBeTruthy();
    expect(actions.discardProposal).toHaveBeenCalledWith('proposal-1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
  });

  it.each([
    ['the order command refuses', new DeskApiError('The order was refused.', 422, 'ORDER_REFUSED'),
      'The order was refused and nothing was placed. Check its terms, or ask Vela for a new proposal.'],
    ['the order service does not answer', new DeskApiError('Unavailable', 503, 'ORDER_UNAVAILABLE'),
      'We could not tell if this order was placed. Check its status in Orders & Mandates before you try again.'],
    ['the connection drops', new TypeError('Failed to fetch'),
      'We could not tell if this order was placed. Check its status in Orders & Mandates before you try again.'],
  ])('says only what is known when %s', async (_name, error, text) => {
    renderArtifact(orderProposal(), deskActions({ confirmProposal: vi.fn(async () => { throw error; }) }));

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place live order' }));

    expect(await within(screen.getByRole('dialog')).findByText(text)).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
  });

  it('does not offer confirmation when the market cannot take orders', () => {
    renderArtifact(orderProposal({ executable_market: false }));

    const confirm = screen.getByRole('button', { name: 'Review and confirm' });
    expect(confirm).toHaveProperty('disabled', true);
    const reason = document.getElementById(confirm.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toContain('does not accept orders now');
  });
});

describe('LadderProposalCard', () => {
  it('confirms all rows and shows each row\'s partial success or failure', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => ({
        ladder_group_id: 'ladder-1',
        confirmed_count: 2,
        failed_count: 1,
        rows: [
          { proposal_id: 'ladder-row-1', status: 'confirmed' as const, order_id: 'order-1' },
          {
            proposal_id: 'ladder-row-2',
            status: 'failed' as const,
            order_id: null,
            error_code: 'ORDER_UNAVAILABLE',
            error_message: 'Price outside the market band',
          },
          { proposal_id: 'ladder-row-3', status: 'confirmed' as const, order_id: 'order-3' },
        ],
        artifact: ladderProposal(),
      })),
    });
    renderArtifact(ladderProposal(), actions);

    expect(screen.getByRole('heading', { name: 'Sell ladder (ASK)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    const dialog = screen.getByRole('dialog', { name: 'This places 3 live orders' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText('2 confirmed, 1 not confirmed.')).toBeTruthy();
    expect(actions.confirmLadder).toHaveBeenCalledWith('ladder-1');
    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    // The order service did not answer, so the order can exist. The raw server text stays hidden.
    expect(screen.getByText('We could not tell if this order was placed. Check its status in Orders & Mandates before you confirm again.')).toBeTruthy();
    expect(screen.queryByText('Price outside the market band')).toBeNull();
    // The failed row can be retried.
    expect(screen.getByRole('button', { name: 'Confirm all (1)' })).toBeTruthy();
  });

  it('asks to confirm only the pending rows when it retries after a partial success', async () => {
    const ladder = ladderProposal();
    ladder.rows[1] = { ...ladder.rows[1], quantity_mt: '0.1', value_usd: '1102500.10' };
    ladder.rows[2] = { ...ladder.rows[2], quantity_mt: '0.2', value_usd: '1105000.20' };
    const afterConfirm = ladderProposal();
    afterConfirm.rows = ladder.rows.map((row, index) => (
      index === 0 ? { ...row, status: 'confirmed' as const, order_id: 'order-1' } : row
    ));
    const actions = deskActions({
      confirmLadder: vi.fn(async () => ({
        ladder_group_id: 'ladder-1',
        confirmed_count: 1,
        failed_count: 2,
        rows: [
          { proposal_id: 'ladder-row-1', status: 'confirmed' as const, order_id: 'order-1' },
          { proposal_id: 'ladder-row-2', status: 'failed' as const, error_message: 'Price outside the market band' },
          { proposal_id: 'ladder-row-3', status: 'failed' as const, error_message: 'Price outside the market band' },
        ],
        artifact: afterConfirm,
      })),
    });
    renderArtifact(ladder, actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('1 confirmed, 2 not confirmed.');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (2)' }));

    const dialog = screen.getByRole('dialog', { name: 'This places 2 live orders' });
    const terms = within(dialog);
    expect(terms.getByText('Orders to place').nextSibling?.textContent).toBe('2');
    expect(terms.getByText('Quantity to place').nextSibling?.textContent).toBe('0.3 MT');
    expect(terms.getByText('Value to place').nextSibling?.textContent).toBe('$2,207,500.30');
    // The whole ladder's totals are not offered again.
    expect(terms.queryByText('3,000 MT')).toBeNull();
    expect(terms.queryByText('$3,307,500.00')).toBeNull();
    const windows = terms.getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02', '2027-03']);
  });

  it('shows a row confirmed on another device on a ladder card that was never confirmed here', async () => {
    const actions = deskActions();
    renderArtifact(ladderProposal(), actions);
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toBeTruthy();

    // The live feed reports that another device confirmed the first row.
    act(() => applyFeedMessage(
      {
        type: 'proposal_updated',
        proposal: { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed', order_id: 'order-7' },
      },
      createDeskLiveStore(),
      actions.ladderStatus,
    ));

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'pending']);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (2)' }));
    const dialog = within(screen.getByRole('dialog', { name: 'This places 2 live orders' }));
    expect(dialog.getByText('Orders to place').nextSibling?.textContent).toBe('2');
    expect(dialog.getByText('Quantity to place').nextSibling?.textContent).toBe('2,000 MT');
    expect(dialog.getByText('Value to place').nextSibling?.textContent).toBe('$2,207,500.00');
    expect(dialog.getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent))
      .toEqual(['2027-02', '2027-03']);
  });

  it('applies the refreshed ladder, so a row confirmed elsewhere is not retried', async () => {
    const afterConfirm = ladderProposal();
    afterConfirm.rows = afterConfirm.rows.map((row) => (
      row.proposal_id === 'ladder-row-2' ? row : { ...row, status: 'confirmed' as const }
    ));
    const actions = deskActions({
      confirmLadder: vi.fn(async () => ({
        ladder_group_id: 'ladder-1',
        confirmed_count: 1,
        failed_count: 1,
        // Row 3 was confirmed by another session, so this confirm-all has no outcome for it.
        rows: [
          { proposal_id: 'ladder-row-1', status: 'confirmed' as const, order_id: 'order-1' },
          { proposal_id: 'ladder-row-2', status: 'failed' as const, error_code: 'ORDER_REFUSED', error_message: 'Refused' },
        ],
        artifact: afterConfirm,
      })),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('1 confirmed, 1 not confirmed.');

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    expect(screen.getByText('Not placed. Check its terms, or ask Vela for a new proposal.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (1)' }));
    const dialog = screen.getByRole('dialog', { name: 'This places 1 live orders' });
    const windows = within(dialog).getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02']);
  });

  it('reads the ladder again after a failed confirm-all and retries only the rows still pending', async () => {
    // The connection drops after the server placed rows 1 and 3.
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      refreshLadder: vi.fn(async () => [
        { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' as const, order_id: 'order-1' },
        { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
        { ...proposalRow('ladder-row-3'), ladder_group_id: 'ladder-1', status: 'confirmed' as const, order_id: 'order-3' },
      ]),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    const retry = await screen.findByRole('button', { name: 'Confirm all (1)' });
    expect(actions.refreshLadder).toHaveBeenCalledWith('ladder-1');
    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    expect(screen.getByRole('alert').textContent).toBeTruthy();

    fireEvent.click(retry);
    const dialog = screen.getByRole('dialog', { name: 'This places 1 live orders' });
    const windows = within(dialog).getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02']);
    expect(within(dialog).getByText('Value to place').nextSibling?.textContent).toBe('$1,102,500.00');
  });

  it('blocks a retry when the ladder cannot be read again after a failed confirm-all', async () => {
    const refreshLadder = vi.fn<DeskActions['refreshLadder']>(async () => {
      throw new DeskApiError('Bad gateway', 502, null);
    });
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      refreshLadder,
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText('Refresh the order status before you try again.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // The stale terms of all three rows are not offered again.
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', true);

    // A refresh that succeeds allows the retry with the rows still pending.
    refreshLadder.mockResolvedValueOnce([
      { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' as const },
      { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
      { ...proposalRow('ladder-row-3'), ladder_group_id: 'ladder-1' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    const retry = await screen.findByRole('button', { name: 'Confirm all (2)' });
    expect(retry).toHaveProperty('disabled', false);
    expect(screen.queryByText('Refresh the order status before you try again.')).toBeNull();
  });

  it('blocks a retry when the refreshed ladder does not include every row', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      // Row 3 is older than the newest page of proposals, so its status is unknown.
      refreshLadder: vi.fn(async () => [
        { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' as const },
        { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
      ]),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText('Refresh the order status before you try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', true);
  });

  it('keeps a retry blocked after the card is mounted again, until a refresh succeeds', async () => {
    const refreshLadder = vi.fn<DeskActions['refreshLadder']>(async () => {
      throw new DeskApiError('Bad gateway', 502, null);
    });
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      refreshLadder,
    });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(await screen.findByText('Refresh the order status before you try again.')).toBeTruthy();

    // A tab switch unmounts the card; the thread then renders it again from the same artifact.
    firstMount.unmount();
    render(ladder);

    expect(screen.getByText('Refresh the order status before you try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).toHaveBeenCalledTimes(1);

    refreshLadder.mockResolvedValueOnce([
      { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' as const },
      { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
      { ...proposalRow('ladder-row-3'), ladder_group_id: 'ladder-1' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    const retry = await screen.findByRole('button', { name: 'Confirm all (2)' });
    expect(retry).toHaveProperty('disabled', false);
    expect(screen.queryByText('Refresh the order status before you try again.')).toBeNull();
  });

  it('keeps the reconciled row status after the card is mounted again', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      refreshLadder: vi.fn(async () => [
        { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' as const, order_id: 'order-1' },
        { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
        { ...proposalRow('ladder-row-3'), ladder_group_id: 'ladder-1' },
      ]),
    });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByRole('button', { name: 'Confirm all (2)' });

    firstMount.unmount();
    render(ladder);

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'pending']);
    expect(screen.getByRole('button', { name: 'Confirm all (2)' })).toHaveProperty('disabled', false);
  });

  it('keeps Confirm all locked on a card mounted again while the confirm-all is still running', async () => {
    let settleConfirm: (result: LadderConfirmResult) => void = () => {};
    const confirmLadder = vi.fn<DeskActions['confirmLadder']>(() => new Promise((resolve) => {
      settleConfirm = resolve;
    }));
    const actions = deskActions({ confirmLadder });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(confirmLadder).toHaveBeenCalledTimes(1);

    // A tab switch unmounts the card before the confirm-all settles; the thread renders it again.
    firstMount.unmount();
    render(ladder);

    const confirmAll = screen.getByRole('button', { name: 'Confirm all (3)' });
    expect(confirmAll).toHaveProperty('disabled', true);
    expect(screen.getByText('Placing the orders…')).toBeTruthy();
    fireEvent.click(confirmAll);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirmLadder).toHaveBeenCalledTimes(1);

    const placed = ladderProposal();
    placed.rows = placed.rows.map((row) => ({ ...row, status: 'confirmed' as const }));
    settleConfirm({
      ladder_group_id: 'ladder-1',
      confirmed_count: 3,
      failed_count: 0,
      rows: placed.rows.map((row) => ({ proposal_id: row.proposal_id, status: 'confirmed' as const })),
      artifact: placed,
    });

    await waitFor(() => {
      const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
      expect(statuses).toEqual(['confirmed', 'confirmed', 'confirmed']);
    });
    expect(screen.queryByText('Placing the orders…')).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirm all/ })).toBeNull();
    expect(confirmLadder).toHaveBeenCalledTimes(1);
  });

  it('lets a card mounted again confirm after the running confirm-all was not sent', async () => {
    let failConfirm: (error: unknown) => void = () => {};
    const confirmLadder = vi.fn<DeskActions['confirmLadder']>(() => new Promise((_resolve, reject) => {
      failConfirm = reject;
    }));
    const actions = deskActions({ confirmLadder });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    firstMount.unmount();
    render(ladder);
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', true);

    failConfirm(new ConfirmNotSentError(new PasskeyError('cancelled', 'The passkey prompt was dismissed.')));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', false));
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(screen.queryByText('Placing the orders…')).toBeNull();
  });

  it('does not ask for a status refresh when the passkey prompt is closed before the request is sent', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new ConfirmNotSentError(new PasskeyError('cancelled', 'The passkey prompt was dismissed.'));
      }),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm all (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(screen.queryByText('Refresh the order status before you try again.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh status' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm all (3)' })).toHaveProperty('disabled', false);
  });

  it('never shows more than 24 rows', () => {
    const ladder = ladderProposal();
    ladder.rows = Array.from({ length: 30 }, (_, index) => ({ ...ladder.rows[0], proposal_id: `row-${index}` }));
    renderArtifact(ladder);

    expect(screen.getAllByTestId('ladder-row')).toHaveLength(24);
  });
});

describe('ClarificationCard', () => {
  it('sends the chosen option into the thread and locks the other options', async () => {
    const actions = renderArtifact(clarification());

    fireEvent.click(screen.getByRole('button', { name: 'February 2027' }));

    await waitFor(() => expect(actions.sendText).toHaveBeenCalledWith('February 2027'));
    expect(screen.getByRole('button', { name: 'February 2027' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'January 2027' })).toHaveProperty('disabled', true);
  });

  it('lets the user choose again when sending fails', async () => {
    const actions = deskActions({ sendText: vi.fn(async () => false) });
    renderArtifact(clarification(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'January 2027' }));

    const otherOption = screen.getByRole('button', { name: 'February 2027' });
    await waitFor(() => expect(otherOption).toHaveProperty('disabled', false));
  });
});

describe('SpreadCard', () => {
  it('shows both slices with the server\'s exact differences', () => {
    renderArtifact(spreadSnapshot());

    const bestBid = document.querySelector('tr[data-level="best_bid_usd_per_mt"]') as HTMLElement;
    expect(within(bestBid).getByText('$740.00')).toBeTruthy();
    expect(within(bestBid).getByText('$731.50')).toBeTruthy();
    expect(within(bestBid).getByText('+$8.50')).toBeTruthy();
    const benchmark = document.querySelector('tr[data-level="benchmark_usd_per_mt"]') as HTMLElement;
    expect(within(benchmark).getByText('+$3.10')).toBeTruthy();
    expect(screen.getByText('No ask level is available for one of the slices.')).toBeTruthy();
  });
});

describe('CompliantCostCard', () => {
  it('shows the cost breakdown and asks the Desk to recalculate with edited assumptions', async () => {
    const actions = renderArtifact(compliantCost());

    expect(screen.getByText('-$5.10')).toBeTruthy();
    expect(screen.getByText('$755.30')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit assumptions' }));
    fireEvent.change(screen.getByLabelText('EU ETS price (EUR/t)'), { target: { value: '85.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Recalculate' }));

    await waitFor(() => expect(actions.sendText).toHaveBeenCalledTimes(1));
    const message = vi.mocked(actions.sendText).mock.calls[0][0];
    expect(message).toContain('EUR 85.50 per tonne');
    expect(message).toContain('Singapore to Rotterdam');
    expect(message).toContain('MV Example');
  });

  it('shows a partial-coverage badge when an offer has less volume than requested', () => {
    const base = compliantCost();
    base.options = [
      {
        ...base.options[0],
        available_quantity_mt: '300',
        covers_requested_quantity: false,
      },
    ];
    renderArtifact(base);

    expect(screen.getByText('Available 300 MT (below 2,000 MT requested)')).toBeTruthy();
    // The total prices the full request, which this offer cannot supply.
    expect(screen.queryByText(formatUsdDecimal(base.options[0].total_voyage_compliant_usd))).toBeNull();
  });
});

describe('TradeDigestCard', () => {
  it('shows total USD value when provided on the digest artifact', () => {
    renderArtifact({
      artifact_type: 'trade_digest',
      artifact_id: 'digest-1',
      period: 'this_week',
      period_start: '2026-11-30T00:00:00Z',
      period_end: '2026-12-05T10:00:00Z',
      trade_count: 1,
      total_quantity_mt: '500',
      total_value_usd: '377750.00',
      trades: [
        {
          market_product: 'B30',
          delivery_point: 'Singapore',
          availability_window: '2026-12',
          price_usd_per_mt: '755.50',
          quantity_mt: '500',
          value_usd: '377750.00',
          traded_at: '2026-12-04T09:00:00Z',
          is_yours: false,
        },
      ],
    });

    expect(screen.getByText('Trades: 1 · Total 500 MT · Total value $377,750.00')).toBeTruthy();
  });
});

it('renders nothing for an artifact type it does not know', () => {
  const { container } = render(
    <DeskActionsProvider value={deskActions()}>
      <ArtifactRenderer artifact={{ artifact_type: 'future_card', artifact_id: 'x' } as unknown as DeskArtifact} />
    </DeskActionsProvider>,
  );

  expect(container.innerHTML).toBe('');
});
