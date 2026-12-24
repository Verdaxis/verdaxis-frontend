import { createHash } from 'node:crypto';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { DeskApi } from '../../../api/deskApi';
import type { DeskArtifact, DeskMandateInput } from '../../../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../../../api/webauthn';
import { deskLiveStore } from '../../../liveUpdates';
import { ConfirmNotSentError, DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { createMandateActions } from '../../mandateActions';
import { deskActions, mandate, mandateProposal, orderProposal, proposalRow } from '../../../__tests__/fixtures';

vi.mock('../../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;

/** A Desk API for the real mandate actions; the first create can lose its response. */
function mandateApi() {
  const mandates = {
    create: vi.fn(async (input: DeskMandateInput) => mandate({ id: 'mandate-new', label: input.label })),
    setStatus: vi.fn(async (id: string) => mandate({ id, status: 'active' })),
    revoke: vi.fn(async (id: string) => mandate({ id, status: 'revoked' })),
  };
  const webauthn = { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge-1', options: {} })) };
  return { api: { mandates, webauthn } as unknown as DeskApi, mandates, webauthn };
}

/** Desk actions whose mandate actions are the real ones, over a fake API. */
function realMandateActions(api: DeskApi, hasPasskey = true) {
  const mandateActions = createMandateActions({ api, hasPasskey });
  return deskActions({
    activateMandateProposal: mandateActions.activateMandateProposal,
    discardMandateProposal: mandateActions.discardMandateProposal,
  });
}

const activateFromDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
  return dialog;
};

const discardFromDialog = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
};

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

  it('closes the Place order dialog when the live feed reports that the proposal is settled', async () => {
    const actions = renderArtifact(orderProposal());
    fireEvent.click(confirmButton());
    expect(await screen.findByRole('dialog')).toBeTruthy();

    // The user confirms the proposal on another device while this dialog is open.
    act(() => {
      deskLiveStore.applyProposal({ ...proposalRow('proposal-1'), status: 'confirmed', order_id: 'order-elsewhere' });
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Place live order' })).toBeNull();
    const card = screen.getByTestId('artifact-order-proposal');
    expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('confirmed');
    expect(actions.confirmProposal).not.toHaveBeenCalled();
  });
});

describe('OrderProposalCard after a confirm', () => {
  const placeOrder = async (id: string) => {
    const actions = renderArtifact(orderProposal({ proposal_id: id }), deskActions({
      confirmProposal: vi.fn(async () => ({
        proposal: { ...proposalRow(id), status: 'confirmed' as const, order_id: 'order-9' },
        order: { id: 'order-9', status: 'OPEN' },
      })) as unknown as DeskActions['confirmProposal'],
    }));
    fireEvent.click(confirmButton());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Place live order' }));
    await waitFor(() => expect(actions.confirmProposal).toHaveBeenCalledWith(id));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    return screen.getByTestId('artifact-order-proposal') as HTMLDetailsElement;
  };

  it('marks the record of an order that this user placed, and decodes its ID when the record opens', async () => {
    const card = await placeOrder('proposal-here');
    expect(card.classList.contains('motion-pulse')).toBe(true);
    expect(card.querySelector('summary .motion-check')).toBeTruthy();
    expect(card.querySelector('.motion-decode')).toBeNull();
    expect(within(card).getByText('Order ID: order-9')).toBeTruthy();

    act(() => {
      card.open = true;
      fireEvent(card, new Event('toggle'));
    });
    expect(card.querySelector('.motion-decode')?.parentElement?.textContent).toBe('Order ID: order-9');
  });

  it('marks nothing on an order that was confirmed before or elsewhere', () => {
    renderArtifact(orderProposal({ proposal_id: 'proposal-old', status: 'confirmed', order_id: 'order-1' }));
    renderArtifact(orderProposal({ proposal_id: 'proposal-far' }));
    act(() => {
      deskLiveStore.applyProposal({ ...proposalRow('proposal-far'), status: 'confirmed', order_id: 'order-2' });
    });
    expect(screen.getByText('Order ID: order-1')).toBeTruthy();
    expect(screen.getByText('Order ID: order-2')).toBeTruthy();
    expect(document.querySelector('.motion-pulse, .motion-check, .motion-decode')).toBeNull();
  });

  it('marks nothing when the user discards the order', async () => {
    renderArtifact(orderProposal({ proposal_id: 'proposal-no' }));
    discardFromDialog();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
    expect(document.querySelector('.motion-pulse, .motion-check')).toBeNull();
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
    expect(await within(dialog).findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();

    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const calls = vi.mocked(actions.activateMandateProposal).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBe(calls[1][1]);
  });

  it('sends the same request ID after a lost response, also from a card mounted again', async () => {
    vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
    const { api, mandates } = mandateApi();
    // The server stored the mandate, but the response never arrived.
    mandates.create.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const actions = realMandateActions(api);
    const view = render(
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={mandateProposal()} />
      </DeskActionsProvider>,
    );

    const dialog = await activateFromDialog();
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(mandates.create).toHaveBeenCalledTimes(1);

    // A tab switch unmounts the thread and renders the same artifact again.
    view.unmount();
    renderArtifact(mandateProposal(), actions);
    await activateFromDialog();
    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(2));

    const [first, second] = mandates.create.mock.calls.map(([input]) => input.client_request_id);
    expect(first).toBe('artifact-mandate-1');
    expect(second).toBe(first);
  });

  it('binds the passkey of an unstored proposal to the SHA-256 of its exact terms', async () => {
    vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
    const { api, mandates, webauthn } = mandateApi();
    renderArtifact(mandateProposal(), realMandateActions(api));

    await activateFromDialog();
    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(1));

    const canonicalTerms = '{"expires_at":"2027-01-31T23:59:59Z","kind":"buyer_mandate",'
      + '"label":"Singapore B30 top-up","last_look_threshold_mt":null,"max_daily_qty_mt":"1000",'
      + '"max_order_qty_mt":"500","max_price_usd":"760.00",'
      + '"rules":{"delivery_point":"Singapore","market_product":"B30"},"spread_over_index_usd":null}';
    const digest = createHash('sha256').update(canonicalTerms, 'utf8').digest('hex');
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${digest}`);
    expect(mandates.create.mock.calls[0][0].webauthn_assertion).toBe(signed);
  });

  it('binds the passkey of a stored proposal to a resume or a revoke of that mandate', async () => {
    vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
    const { api, mandates, webauthn } = mandateApi();
    const actions = realMandateActions(api);
    const view = render(
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={mandateProposal({ mandate_id: 'mandate-9' })} />
      </DeskActionsProvider>,
    );

    await activateFromDialog();
    await waitFor(() => expect(mandates.setStatus).toHaveBeenCalledTimes(1));
    expect(webauthn.stepUpStart).toHaveBeenLastCalledWith('activate_mandate', 'resume-mandate:mandate-9');

    view.unmount();
    renderArtifact(mandateProposal({ mandate_id: 'mandate-9' }), actions);
    discardFromDialog();
    await waitFor(() => expect(mandates.revoke).toHaveBeenCalledWith('mandate-9', signed));
    expect(webauthn.stepUpStart).toHaveBeenLastCalledWith('activate_mandate', 'revoke-mandate:mandate-9');
    expect(mandates.create).not.toHaveBeenCalled();
  });

  it('discards an unstored proposal without a request result', async () => {
    const actions = renderArtifact(mandateProposal());

    discardFromDialog();

    await waitFor(() => expect(actions.discardMandateProposal).toHaveBeenCalledTimes(1));
    const card = screen.getByTestId('artifact-mandate-proposal');
    await waitFor(() => expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('rejected'));
    expect(within(card).queryByRole('button', { name: 'Activate mandate' })).toBeNull();
  });

  it('keeps the proposal when the discard question is closed', () => {
    const actions = renderArtifact(mandateProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard this mandate proposal?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.discardMandateProposal).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Activate mandate' })).toBeTruthy();
  });

  it('revokes a stored proposal when it is discarded', async () => {
    const actions = renderArtifact(mandateProposal({ mandate_id: 'mandate-9' }));

    discardFromDialog();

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
