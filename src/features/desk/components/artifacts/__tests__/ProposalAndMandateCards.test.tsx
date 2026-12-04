import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { DeskArtifact } from '../../../api/deskTypes';
import { PasskeyError } from '../../../api/webauthn';
import { deskLiveStore } from '../../../liveUpdates';
import { ConfirmNotSentError, DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { deskActions, mandateProposal, orderProposal, proposalRow } from '../../../__tests__/fixtures';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  deskLiveStore.clear();
});

function renderArtifact(artifact: DeskArtifact, actions: DeskActions = deskActions()) {
  render(
    <DeskActionsProvider value={actions}>
      <ArtifactRenderer artifact={artifact} />
    </DeskActionsProvider>,
  );
  return actions;
}

const confirmButton = () => screen.getByRole('button', { name: 'Review and confirm' });

describe('OrderProposalCard and accepts_orders', () => {
  it('keeps Confirm enabled for an empty book and says the order will rest', async () => {
    const actions = renderArtifact(orderProposal({ executable_market: false, accepts_orders: true }));

    const note = screen.getByTestId('proposal-resting-note');
    expect(note.textContent).toContain('No live liquidity yet — resting order.');
    expect(screen.queryByText(/does not accept orders now/)).toBeNull();
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(confirmButton());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('proposal-resting-note')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(actions.confirmProposal).toHaveBeenCalledWith('proposal-1'));
  });

  it('keeps Confirm disabled for a demo-only market', () => {
    renderArtifact(orderProposal({ executable_market: false, accepts_orders: false }));

    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/does not accept orders now/)).toBeTruthy();
    expect(screen.queryByTestId('proposal-resting-note')).toBeNull();
  });

  it('keeps Confirm disabled when accepts_orders is false, even with live liquidity', () => {
    renderArtifact(orderProposal({ executable_market: true, accepts_orders: false }));

    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    [true, false],
    [false, true],
  ])('falls back to executable_market=%s when accepts_orders is missing', (executable, disabled) => {
    renderArtifact(orderProposal({ executable_market: executable }));

    expect((confirmButton() as HTMLButtonElement).disabled).toBe(disabled);
    expect(screen.queryByTestId('proposal-resting-note')).toBeNull();
  });

  it('shows a status change that the live feed reported', () => {
    renderArtifact(orderProposal());

    act(() => {
      deskLiveStore.applyProposal({ ...proposalRow('proposal-1'), status: 'auto_executed', order_id: 'live-order-7' });
    });

    const card = screen.getByTestId('artifact-order-proposal');
    expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('auto_executed');
    expect(within(card).getByText('Order ID: live-order-7')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Review and confirm' })).toBeNull();
  });
});

describe('MandateProposalCard', () => {
  it('activates a proposed mandate only from the confirmation dialog', async () => {
    const actions = renderArtifact(mandateProposal());
    const card = screen.getByTestId('artifact-mandate-proposal');
    expect(within(card).getByText('B30')).toBeTruthy();
    expect(within(card).getByText('Singapore')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Activate mandate' }));
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('This lets the Desk buy for you')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(actions.activateMandateProposal).toHaveBeenCalledTimes(1);
    const [artifact, clientRequestId] = vi.mocked(actions.activateMandateProposal).mock.calls[0];
    expect(artifact.artifact_id).toBe('artifact-mandate-1');
    expect(typeof clientRequestId).toBe('string');
    expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('active');
    expect(within(card).queryByRole('button', { name: 'Activate mandate' })).toBeNull();
  });

  it('reuses one request ID when the user tries the same activation again', async () => {
    const actions = deskActions({
      activateMandateProposal: vi.fn()
        .mockRejectedValueOnce(new ConfirmNotSentError(new PasskeyError('cancelled', 'closed')))
        .mockImplementation(async () => ({
          id: 'mandate-new',
          kind: 'buyer_mandate' as const,
          label: 'Singapore B30 top-up',
          rules: {},
          max_order_qty_mt: '500',
          max_daily_qty_mt: '1000',
          expires_at: '2027-01-31T23:59:59Z',
          status: 'active' as const,
          created_at: '2026-12-04T00:00:00Z',
        })),
    });
    renderArtifact(mandateProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
    expect(await within(dialog).findByText('The passkey prompt was closed.')).toBeTruthy();

    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const calls = vi.mocked(actions.activateMandateProposal).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBe(calls[1][1]);
  });

  it('discards an unstored proposal without a request result', async () => {
    const actions = renderArtifact(mandateProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(actions.discardMandateProposal).toHaveBeenCalledTimes(1));
    const card = screen.getByTestId('artifact-mandate-proposal');
    await waitFor(() => expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('rejected'));
    expect(within(card).queryByRole('button', { name: 'Activate mandate' })).toBeNull();
  });

  it('revokes a stored proposal when it is discarded', async () => {
    const actions = renderArtifact(mandateProposal({ mandate_id: 'mandate-9' }));

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    const card = screen.getByTestId('artifact-mandate-proposal');
    await waitFor(() => expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('revoked'));
    expect(vi.mocked(actions.discardMandateProposal).mock.calls[0][0].mandate_id).toBe('mandate-9');
  });

  it('offers no actions for a mandate that is already active', () => {
    renderArtifact(mandateProposal({ status: 'active', mandate_id: 'mandate-9' }));

    expect(screen.queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });
});
