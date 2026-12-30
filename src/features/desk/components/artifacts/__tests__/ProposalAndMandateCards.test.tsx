import { createHash } from 'node:crypto';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { DeskApiError, type DeskApi } from '../../../api/deskApi';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import type { DeskArtifact, DeskMandateInput } from '../../../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../../../api/webauthn';
import { deskLiveStore } from '../../../liveUpdates';
import { ConfirmNotSentError, DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { createMandateActions } from '../../mandateActions';
import { deskActions, executionReceipt, mandate, mandateProposal, orderProposal, proposalRow } from '../../../__tests__/fixtures';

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

// A polling assertion can miss a commit that leaves the keyboard on the
// document body until a passive effect runs in a later task.
function focusWhen(ready: () => boolean) {
  return new Promise<Element | null>(resolve => {
    const observer = new MutationObserver(() => {
      if (!ready()) return;
      observer.disconnect();
      resolve(document.activeElement);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

const confirmButton = () => screen.getByRole('button', { name: 'Review and confirm' });

it.each(['BID', 'ASK'] as const)('asks about the opposite spot book for a pending %s without confirming', side => {
  const start = vi.fn();
  const actions = deskActions();
  const original = orderProposal({ availability_window: 'SPOT', side, source_text: 'Never echo this' });
  const card = (artifact = original, enabled = true) => (
    <DeskActionsProvider value={actions}>
      <PriceQuestionContext.Provider value={enabled ? start : null}>
        <ArtifactRenderer artifact={artifact} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>
  );
  const { rerender } = render(card());
  const compare = () => screen.queryByRole('button', { name: 'Check the market' });
  fireEvent.click(compare()!);
  expect(start).toHaveBeenCalledWith(expect.stringContaining('$748.00/MT for 2500 MT of B30 in Singapore'));
  expect(start.mock.calls[0][0]).toContain(side === 'BID' ? 'spot offers' : 'spot bids');
  expect(start.mock.calls[0][0]).not.toContain(original.source_text);
  expect(actions.confirmProposal).not.toHaveBeenCalled();
  expect(actions.sendText).not.toHaveBeenCalled();
  rerender(card(original, false));
  expect(compare()).toBeNull();
  for (const change of [
    { availability_window: '2027-02' }, { status: 'confirmed' as const }, { limit_price_usd: null },
    { quantity_mt: '2500.00 and place' }, { delivery_point: 'Singapore and place' },
  ]) {
    rerender(card({ ...original, ...change }));
    expect(compare()).toBeNull();
  }
});

it('labels the order receipt with its limit price even when no fill is reported', () => {
  renderArtifact(executionReceipt());
  const receipt = within(screen.getByTestId('artifact-execution-receipt'));
  expect(receipt.getByText(i18n.t('desk:terms.limitPrice')).nextSibling?.textContent).toBe('$748.00/MT');
});

it.each(['passkey_confirm', 'human_confirm'] as const)('shows a verified existing order for %s', executed_via => {
  renderArtifact(executionReceipt({ reconciled: true, executed_via }));
  const receipt = within(screen.getByTestId('artifact-execution-receipt'));
  expect(receipt.getByText('Existing order verified')).toBeTruthy();
  expect(Boolean(receipt.queryByText('Verified with your passkey'))).toBe(executed_via === 'passkey_confirm');
  expect(receipt.queryByText(i18n.t('desk:receipt.title'))).toBeNull();
  expect(receipt.queryByText(i18n.t(`desk:receipt.via.${executed_via}`))).toBeNull();
});

describe('OrderProposalCard and accepts_orders', () => {
  it('shows the same UTC expiry down to the second on the card and in review', async () => {
    renderArtifact(orderProposal({ expires_at: '2027-02-01T07:59:59+08:00' }));
    const expiry = /Jan 31, 2027.*11:59:59 PM UTC/;
    expect(screen.getByText(expiry)).toBeTruthy();
    fireEvent.click(confirmButton());
    expect(within(await screen.findByRole('dialog')).getByText(expiry)).toBeTruthy();
  });

  it('does not offer an action on a historical draft with no current proposal', () => {
    renderArtifact(orderProposal({ status: 'unknown' }));
    expect(screen.getByText(i18n.t('desk:status.unknown'))).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('checks an unknown draft only on request, then follows live settlement of a verified pending order', async () => {
    const card = orderProposal({ status: 'unknown', accepts_orders: false });
    const pending = { ...proposalRow(card.proposal_id), total_value_usd: card.total_value_usd, executable_market: true };
    deskLiveStore.applyProposal(pending);
    const checkProposal = vi.fn(async () => pending);
    const actions = renderArtifact(card, deskActions({ checkProposal }));
    expect(checkProposal).not.toHaveBeenCalled();
    const refresh = screen.getByRole('button', { name: 'Refresh status' });
    fireEvent.click(refresh);
    expect(refresh).toHaveProperty('disabled', true);
    fireEvent.click(refresh);
    expect(checkProposal.mock.calls).toEqual([[card]]);
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', false);
    expect(document.activeElement).toBe(screen.getByText(i18n.t('desk:proposal.awaitingReview')).closest('[role="group"]'));
    fireEvent.click(confirmButton());
    expect(await screen.findByRole('dialog')).toBeTruthy();
    act(() => {
      deskLiveStore.applyProposal({ ...pending, status: 'confirmed', order_id: 'order-elsewhere' });
    });
    expect(screen.getByText('Order ID: order-elsewhere')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.confirmProposal).not.toHaveBeenCalled();
    expect(actions.discardProposal).not.toHaveBeenCalled();
  });

  it('ignores a pending answer if the chat replaced the original card during its read', async () => {
    const card = orderProposal({ status: 'unknown' });
    const pending = { ...proposalRow(card.proposal_id), total_value_usd: card.total_value_usd, executable_market: true };
    let finish!: () => void;
    const response = new Promise<typeof pending>(resolve => { finish = () => resolve(pending); });
    const actions = deskActions({ checkProposal: () => response });
    const show = (artifact: DeskArtifact) => (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={artifact} />
        <textarea aria-label="Next message" />
      </DeskActionsProvider>
    );
    const view = render(show(card));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    const next = screen.getByRole('textbox');
    next.focus();
    view.rerender(show({ ...card, status: 'rejected' }));
    await act(async () => finish());
    expect(document.activeElement).toBe(next);
    expect(screen.getByText(i18n.t('desk:status.rejected'))).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps different pending terms unresolved and uses current market permissions on retry', async () => {
    const card = orderProposal({ status: 'unknown', accepts_orders: true });
    const pending = { ...proposalRow(card.proposal_id), total_value_usd: card.total_value_usd, accepts_orders: false };
    const checkProposal = vi.fn(async () => pending)
      .mockResolvedValueOnce({ ...pending, limit_price_usd: '748.00000000000001', accepts_orders: true });
    renderArtifact(card, deskActions({ checkProposal }));
    const refresh = screen.getByRole('button', { name: 'Refresh status' });
    const onNotice = focusWhen(() => Boolean(document.querySelector('[role="alert"]')));
    fireEvent.click(refresh);
    expect((await screen.findByRole('alert')).textContent).toContain(i18n.t('desk:errors.orderTermsChanged'));
    expect(screen.getByText(i18n.t('desk:status.unknown'))).toBeTruthy();
    expect(await onNotice).toBe(refresh);
    expect(document.activeElement).toBe(refresh);
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
    fireEvent.click(refresh);
    expect(await screen.findByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', true);
    expect(screen.getByText(i18n.t('desk:proposal.notExecutable'))).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('distinguishes the last empty-book check from the chance of an immediate trade', async () => {
    await loadNamespace('desk', 'zh');
    expect(i18n.getResource('zh', 'desk', 'proposal.restingBadge')).toBe('上次查询时暂无匹配。');
    const actions = renderArtifact(orderProposal({ executable_market: false, accepts_orders: true }));

    const note = screen.getByTestId('proposal-resting-note');
    expect(note.textContent).toContain('No match at last check.');
    expect(note.textContent).toContain(i18n.t('desk:proposal.restingNote'));
    expect(screen.queryByText(i18n.t('desk:proposal.notExecutable'))).toBeNull();
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(confirmButton());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('proposal-resting-note').textContent).toBe(note.textContent);
    expect(within(dialog).getByText(/may trade immediately/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(actions.confirmProposal).toHaveBeenCalledWith('proposal-1',
      expect.objectContaining({ terms: expect.objectContaining({ quantity_mt: '2500', limit_price_usd: '748.00' }) })));
  });

  it('keeps Confirm disabled for a demo-only market', () => {
    renderArtifact(orderProposal({ executable_market: false, accepts_orders: false }));

    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(i18n.t('desk:proposal.notExecutable'))).toBeTruthy();
    expect(screen.queryByTestId('proposal-resting-note')).toBeNull();
  });

  it('keeps Confirm disabled when accepts_orders is false, even with live liquidity', () => {
    renderArtifact(orderProposal({ executable_market: true, accepts_orders: false }));

    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('blocks another last-look confirmation when the mandate is inactive but follows later settlement', async () => {
    const actions = renderArtifact(orderProposal());
    vi.mocked(actions.confirmProposal).mockRejectedValueOnce(new DeskApiError('Inactive', 409, 'MANDATE_NOT_ACTIVE'));
    fireEvent.click(confirmButton());
    const dialog = within(await screen.findByRole('dialog'));
    const place = dialog.getByRole('button', { name: 'Place live order' }) as HTMLButtonElement;
    fireEvent.click(place);
    const message = i18n.t('desk:errors.inactiveMandate');
    expect((await dialog.findByRole('alert')).textContent).toBe(message);
    expect(place.disabled).toBe(true);
    fireEvent.click(place);
    expect(actions.confirmProposal).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('alert').textContent).toBe(message);
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(false);
    expect(actions.discardProposal).not.toHaveBeenCalled();
    act(() => {
      deskLiveStore.applyProposal({ ...proposalRow('proposal-1'), status: 'confirmed', order_id: 'settled-7' });
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Order ID: settled-7')).toBeTruthy();
  });

  it.each([
    new TypeError('Lost response'),
    new DeskApiError('Settling', 409, 'MANDATE_EXECUTION_SETTLING'),
  ])('preserves the same proposal for a retry after %s', async (failure) => {
    const actions = renderArtifact(orderProposal());
    vi.mocked(actions.confirmProposal).mockRejectedValueOnce(failure);
    fireEvent.click(confirmButton());
    const dialog = within(await screen.findByRole('dialog'));
    const place = dialog.getByRole('button', { name: 'Place live order' }) as HTMLButtonElement;
    fireEvent.click(place);
    await dialog.findByRole('alert');
    expect(place.disabled).toBe(false);
    fireEvent.click(place);
    expect(await screen.findByText('Order ID: order-9')).toBeTruthy();
    const reviewed = expect.objectContaining({ terms: orderProposal(), current: expect.any(Function) });
    expect(vi.mocked(actions.confirmProposal).mock.calls).toEqual([['proposal-1', reviewed], ['proposal-1', reviewed]]);
    expect(screen.queryByRole('alert')).toBeNull();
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
    const actions = renderArtifact(orderProposal({ proposal_id: id }));
    fireEvent.click(confirmButton());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Place live order' }));
    await waitFor(() => expect(actions.confirmProposal).toHaveBeenCalledWith(id,
      expect.objectContaining({ terms: expect.objectContaining({ proposal_id: id }) })));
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
    expect(document.querySelector('.motion-pulse, .motion-check, .motion-ring, .motion-decode')).toBeNull();
  });

  it('takes the progress ring away when a placement ends without a confirmation', () => {
    renderArtifact(orderProposal({ proposal_id: 'proposal-failed' }));
    let release: (() => void) | null = null;
    act(() => { release = deskLiveStore.beginOrderAction(['proposal-failed'], 'confirm'); });
    expect(document.querySelector('.motion-ring:not([data-done])')).toBeTruthy();
    act(() => release?.());
    expect(document.querySelector('.motion-check, .motion-ring')).toBeNull();
  });

  it('marks nothing when the user discards the order', async () => {
    renderArtifact(orderProposal({ proposal_id: 'proposal-no' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
    expect(document.querySelector('.motion-pulse, .motion-check, .motion-ring')).toBeNull();
  });
});

describe('MandateProposalCard', () => {
  const plan = { target_mt: '2500.50', participation_pct: '20', pacing: 'even' } as const;
  const rules = { ...mandate().rules, accumulation: plan };

  it('shows identical pacing and limits in chat and before activation', async () => {
    const artifact = mandateProposal({ rules });
    expect(isValidDeskArtifact(artifact)).toBe(true);
    renderArtifact(artifact, deskActions({ accumulationStrategies: true }));
    const check = (root: HTMLElement) => {
      expect(within(root).getByText('Buying pace').nextSibling?.textContent).toBe('Evenly over time');
      expect(within(root).getByText('Max share of best eligible ask per decision').nextSibling?.textContent).toBe('20%');
    };
    check(screen.getByTestId('artifact-mandate-proposal'));
    fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
    check(await screen.findByRole('dialog'));
  });

  it('blocks widening a strategy on an older deployment, even for a saved proposal', async () => {
    const artifact = mandateProposal({ rules, mandate_id: 'saved' });
    const { api, mandates, webauthn } = mandateApi();
    const actions = realMandateActions(api);
    renderArtifact(artifact, actions);
    expect(screen.queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    await expect(actions.activateMandateProposal(artifact, 'id')).rejects.toBeInstanceOf(ConfirmNotSentError);
    await expect(actions.activateMandateProposal(mandateProposal({ rules }), 'id')).rejects.toBeInstanceOf(ConfirmNotSentError);
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();
    expect(mandates.setStatus).not.toHaveBeenCalled();
    expect(mandates.create).not.toHaveBeenCalled();
  });

  it('rejects unknown strategy terms and malformed wire values instead of signing hidden limits', () => {
    expect(isValidDeskArtifact(mandateProposal({ rules, kind: 'supplier_quote_rule' }))).toBe(false);
    for (const accumulation of [null, {}, { ...plan, pacing: 'other' }, { ...plan, target_mt: 2500 },
      { ...plan, participation_pct: '101' }, { ...plan, unreviewed: true }]) {
      expect(isValidDeskArtifact({ ...mandateProposal(), rules: { ...rules, accumulation } })).toBe(false);
    }
  });

  it.each([
    ['0.001', 'confirmEveryOrder', false],
    ['0.01', 'confirmEveryOrder', false],
    ['0.0100000000000001', 'confirmFromThreshold', false],
    ['500.00', 'confirmFromThreshold', false],
    ['500.001', 'activateDescription', true],
  ] as const)('explains which orders need confirmation at a threshold of %s MT', async (threshold, key, unreachable) => {
    renderArtifact(mandateProposal({ max_order_qty_mt: '500.009', last_look_threshold_mt: threshold }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:mandate.activate') }));
    const dialog = await screen.findByRole('dialog');
    const description = document.getElementById(dialog.getAttribute('aria-describedby')!);
    expect(description?.textContent).toBe(i18n.t(`desk:mandate.${key}`));
    const note = within(dialog).queryByText(i18n.t('desk:mandates.unreachableLastLook'));
    expect(Boolean(note)).toBe(unreachable);
  });

  it('keeps negative spreads and per-tonne units visible on a Chinese mandate', async () => {
    await i18n.changeLanguage('zh');
    await loadNamespace('desk');
    try {
      renderArtifact(mandateProposal({ spread_over_index_usd: '-2.125', status: 'active' }));
      expect(screen.getByText(i18n.t('desk:mandate.maxPrice')).nextSibling?.textContent).toBe('$760.00/公吨');
      expect(screen.getByText(i18n.t('desk:mandate.maxSpread')).nextSibling?.textContent).toBe('-$2.125/公吨');
      expect(screen.getByText(i18n.t('desk:mandate.maxDaily')).textContent).toContain('UTC');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it.each([
    [{ rules: { market_product: 'UCOME_B100', delivery_point: 'Singapore' } }, 'unsupportedProduct'],
    [{ rules: { market_product: 'BIO_LNG', delivery_point: 'Rotterdam' } }, 'unsupportedProduct'],
    [{ max_order_qty_mt: '0.009999999999999999' }, 'maxOrder'],
    [{ max_price_usd: '0.009999999999999999' }, 'maxPrice'],
  ] as const)('shows the limits without offering a new mandate that can never place an order %#', (overrides, error) => {
    const actions = renderArtifact(mandateProposal(overrides));
    expect(screen.queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    expect(screen.getByText(i18n.t(`desk:mandates.errors.${error}`))).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('desk:mandate.dismiss') })).toBeTruthy();
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
  });

  it('shows both buyer price limits and the approval threshold before activation', async () => {
    const proposal = mandateProposal({
      max_price_usd: '760.005',
      spread_over_index_usd: '-2.125',
      last_look_threshold_mt: '250',
      expires_at: '2027-02-01T07:59:59+08:00',
    });
    const actions = renderArtifact(proposal);
    const card = screen.getByTestId('artifact-mandate-proposal');
    const checkLimits = (container: HTMLElement) => {
      const terms = within(container);
      expect(terms.getByText(i18n.t('desk:mandate.maxPrice')).nextSibling?.textContent).toBe('$760.005/MT');
      expect(terms.getByText(i18n.t('desk:mandate.maxSpread')).nextSibling?.textContent).toBe('-$2.125/MT');
      expect(terms.getByText(i18n.t('desk:mandate.lastLook')).nextSibling?.textContent).toBe('250 MT');
      expect(terms.getByText(/Jan 31, 2027.*11:59:59 PM UTC/)).toBeTruthy();
    };
    checkLimits(card);
    fireEvent.click(within(card).getByRole('button', { name: 'Activate mandate' }));
    const dialog = await screen.findByRole('dialog');
    checkLimits(dialog);
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(actions.activateMandateProposal).toHaveBeenCalledWith(proposal, proposal.artifact_id, expect.any(Function)));
  });

  it('activates a proposed mandate only from the confirmation dialog', async () => {
    const actions = renderArtifact(mandateProposal());
    const card = screen.getByTestId('artifact-mandate-proposal');
    expect(within(card).getByText('B30')).toBeTruthy();
    expect(within(card).getByText('Singapore')).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Activate mandate' }));
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(i18n.t('desk:mandate.activateTitleBuyer'))).toBeTruthy();
    const onClose = focusWhen(() => !dialog.isConnected);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(actions.activateMandateProposal).toHaveBeenCalledTimes(1);
    const [artifact, clientRequestId] = vi.mocked(actions.activateMandateProposal).mock.calls[0];
    expect(artifact.artifact_id).toBe('artifact-mandate-1');
    expect(typeof clientRequestId).toBe('string');
    expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('active');
    const status = within(card).getByRole('status');
    expect(await onClose).toBe(status);
    expect(document.activeElement).toBe(status);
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

  it('signs the exact SPOT supplier draft produced by the mandate tool', async () => {
    vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
    const { api, mandates, webauthn } = mandateApi();
    const proposal = mandateProposal({
      artifact_id: 'eeaa44a3-97bb-4fdb-acd5-922966028fa1',
      kind: 'supplier_quote_rule',
      label: '新加坡甲醇',
      rules: { market_product: 'BIO_METHANOL', delivery_point: 'Singapore' },
      max_price_usd: null,
      spread_over_index_usd: '-0.001',
      last_look_threshold_mt: '350.50',
      expires_at: '2027-01-10T04:00:00Z',
    });
    renderArtifact(proposal, { ...realMandateActions(api), activationKind: 'supplier_quote_rule' });
    fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(i18n.t('desk:terms.window')).nextSibling?.textContent).toBe('SPOT');
    expect(review.getByText(i18n.t('desk:mandate.minSpread')).nextSibling?.textContent).toBe('-$0.001/MT');
    expect(review.getByText(i18n.t('desk:mandates.supplyProfileNote'))).toBeTruthy();
    expect(review.getByText(i18n.t('desk:mandate.lastLook')).nextSibling?.textContent).toBe('350.50 MT');
    expect(review.queryByText(i18n.t('desk:mandate.maxPrice'))).toBeNull();
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();
    fireEvent.click(review.getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(1));
    const canonical = '{"expires_at":"2027-01-10T04:00:00Z","kind":"supplier_quote_rule","label":"新加坡甲醇",'
      + '"last_look_threshold_mt":"350.50","max_daily_qty_mt":"1000","max_order_qty_mt":"500","max_price_usd":null,'
      + '"rules":{"delivery_point":"Singapore","market_product":"BIO_METHANOL"},"spread_over_index_usd":"-0.001"}';
    const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${digest}`);
    expect(mandates.create.mock.calls[0][0]).toEqual({
      ...JSON.parse(canonical), client_request_id: proposal.artifact_id, webauthn_assertion: signed,
    });
  });

  it.each(['activated', 'withdrawn', 'lost permission', 'changed terms', 'unchanged'] as const)(
    'rechecks a held mandate activation after a chat refresh (%s)', async scenario => {
      let finish!: (value: typeof signed) => void;
      const get = vi.mocked(getPasskeyAssertion).mockReset();
      get.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const { api, mandates } = mandateApi();
      const actions = realMandateActions(api);
      const proposal = mandateProposal(scenario === 'withdrawn'
        ? { mandate_id: 'mandate-9', updated_at: '2026-12-04T12:00:00.000001Z' } : {});
      const card = (value: typeof proposal, allowed = true) => (
        <DeskActionsProvider value={allowed ? actions : { ...actions, activationKind: null }}>
          <ArtifactRenderer artifact={value} />
        </DeskActionsProvider>
      );
      const view = render(card(proposal));
      await activateFromDialog();
      await waitFor(() => expect(get).toHaveBeenCalledOnce());
      const refreshed = { ...proposal };
      if (scenario === 'withdrawn') refreshed.status = 'revoked';
      if (scenario === 'activated') Object.assign(refreshed, { mandate_id: 'mandate-new', status: 'active' });
      if (scenario === 'changed terms') refreshed.max_price_usd = '760.0001';
      view.rerender(card(refreshed, scenario !== 'lost permission'));
      await act(async () => { finish(signed); });
      expect(mandates.setStatus).not.toHaveBeenCalled();
      expect(mandates.create).toHaveBeenCalledTimes(scenario === 'unchanged' ? 1 : 0);
    },
  );

  it('binds the passkey of a stored proposal to a resume or a revoke of that mandate', async () => {
    vi.mocked(getPasskeyAssertion).mockResolvedValue(signed);
    const { api, mandates, webauthn } = mandateApi();
    const actions = realMandateActions(api);
    const view = render(
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={mandateProposal({
          mandate_id: 'mandate-9', updated_at: '2026-12-04T12:00:00.000001Z',
        })} />
      </DeskActionsProvider>,
    );

    await activateFromDialog();
    await waitFor(() => expect(mandates.setStatus).toHaveBeenCalledTimes(1));
    expect(webauthn.stepUpStart).toHaveBeenLastCalledWith('activate_mandate', 'resume-mandate:mandate-9:2026-12-04T12:00:00.000001Z');

    view.unmount();
    renderArtifact(mandateProposal({ mandate_id: 'mandate-9' }), { ...actions, activationKind: null });
    expect(screen.queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(mandates.revoke).toHaveBeenCalledWith('mandate-9', signed));
    expect(webauthn.stepUpStart).toHaveBeenLastCalledWith('activate_mandate', 'revoke-mandate:mandate-9');
    expect(mandates.create).not.toHaveBeenCalled();
  });

  it('collapses and reopens an unstored draft locally without rejecting or revoking it', () => {
    const proposal = mandateProposal();
    const actions = renderArtifact(proposal);
    const dismiss = screen.getByRole('button', { name: i18n.t('desk:mandate.dismiss') });
    expect(document.activeElement).toBe(document.body);
    dismiss.focus();
    fireEvent.click(dismiss);
    const card = screen.getByTestId('artifact-mandate-proposal');
    expect(within(card).queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    expect(card.querySelector('[data-status="rejected"]')).toBeNull();
    expect(actions.discardMandateProposal).not.toHaveBeenCalled();
    const show = within(card).getByRole('button', { name: i18n.t('desk:mandate.showDraft') });
    expect(document.activeElement).toBe(show);
    const reveal = vi.fn();
    card.scrollIntoView = reveal;
    fireEvent.click(show);
    const limits = within(card).getByRole('group', { name: proposal.label });
    expect(document.activeElement).toBe(limits);
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
    expect(within(limits).getByText('Singapore')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Activate mandate' })).toBeTruthy();
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
  });

  it('asks before revoking a stored proposal', async () => {
    const actions = renderArtifact(mandateProposal({ mandate_id: 'mandate-9' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(actions.discardMandateProposal).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(i18n.t('desk:mandates.revokeDescription'))).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Revoke' }));
    const card = screen.getByTestId('artifact-mandate-proposal');
    await waitFor(() => expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe('revoked'));
    expect(vi.mocked(actions.discardMandateProposal).mock.calls[0][0].mandate_id).toBe('mandate-9');
  });

  it('closes an open review when activation goes away and requires a fresh click if it returns', () => {
    const actions = deskActions();
    const show = (activationKind: DeskActions['activationKind']) => (
      <DeskActionsProvider value={{ ...actions, activationKind }}>
        <ArtifactRenderer artifact={mandateProposal()} />
      </DeskActionsProvider>
    );
    const view = render(show('buyer_mandate'));
    fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(show(null));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText(i18n.t('desk:mandate.activationUnavailable')));
    view.rerender(show('buyer_mandate'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Activate mandate' })).toBeTruthy();
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
  });

  it.each(['active', 'paused', 'revoked', 'expired'] as const)('closes an obsolete review on a %s update', (status) => {
    const actions = deskActions();
    const show = (artifact: DeskArtifact) => (
      <DeskActionsProvider value={actions}><ArtifactRenderer artifact={artifact} /></DeskActionsProvider>
    );
    const view = render(show(mandateProposal()));
    fireEvent.click(screen.getByRole('button', { name: 'Activate mandate' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    const outcome = screen.getByRole('status');
    const reveal = vi.fn();
    outcome.closest('header')!.scrollIntoView = reveal;
    view.rerender(show(mandateProposal({ status, mandate_id: status === 'expired' ? null : 'mandate-9' })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(outcome);
    expect(outcome.getAttribute('aria-label')).toContain(i18n.t(`desk:status.${status}`));
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('artifact-mandate-proposal').querySelector('[data-status]')?.getAttribute('data-status'))
      .toBe(status);
    expect(actions.activateMandateProposal).not.toHaveBeenCalled();
  });

  it('does not redirect focus or scroll on a background status update', () => {
    const actions = deskActions();
    const show = (artifact: DeskArtifact) => (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={artifact} />
        <textarea aria-label="Draft" />
      </DeskActionsProvider>
    );
    const view = render(show(mandateProposal()));
    const draft = screen.getByRole('textbox');
    draft.focus();
    const reveal = vi.fn();
    screen.getByRole('status').closest('header')!.scrollIntoView = reveal;
    view.rerender(show(mandateProposal({ status: 'active', mandate_id: 'mandate-9' })));
    expect(document.activeElement).toBe(draft);
    draft.blur();
    view.rerender(show(mandateProposal({ status: 'paused', mandate_id: 'mandate-9' })));
    expect(document.activeElement).toBe(document.body);
    expect(reveal).not.toHaveBeenCalled();
  });

  it('accepts a later pause or revoke after activation and never reopens a settled draft', async () => {
    const actions = deskActions();
    const show = (artifact: DeskArtifact) => (
      <DeskActionsProvider value={actions}><ArtifactRenderer artifact={artifact} /></DeskActionsProvider>
    );
    const view = render(show(mandateProposal()));
    await activateFromDialog();
    const card = screen.getByTestId('artifact-mandate-proposal');
    await waitFor(() => expect(card.querySelector('[data-status="active"]')).toBeTruthy());
    view.rerender(show(mandateProposal()));
    expect(within(card).queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    view.rerender(show(mandateProposal({ status: 'revoked', mandate_id: 'unrelated-rule' })));
    expect(card.querySelector('[data-status="active"]')).toBeTruthy();
    for (const status of ['paused', 'revoked'] as const) {
      view.rerender(show(mandateProposal({ status, mandate_id: 'mandate-new' })));
      expect(card.querySelector('[data-status]')?.getAttribute('data-status')).toBe(status);
    }
  });

  it('offers no actions for a mandate that is already active', () => {
    renderArtifact(mandateProposal({ status: 'active', mandate_id: 'mandate-9' }));

    expect(screen.queryByRole('button', { name: 'Activate mandate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });
});
