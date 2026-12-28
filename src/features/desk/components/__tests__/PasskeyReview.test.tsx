import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { createDeskApi, type DeskApi } from '../../api/deskApi';
import type { DeskArtifact, DeskProposal } from '../../api/deskTypes';
import { getPasskeyAssertion } from '../../api/webauthn';
import { capabilities, deskActions, ladderProposal, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createLadderStatusStore } from '../../ladderStatus';
import { deskLiveStore, publishProposalUpdate } from '../../liveUpdates';
import { createExecutionActions, DeskActionsProvider } from '../DeskActionsContext';
import { OrdersMandatesPanel } from '../OrdersMandatesPanel';
import { ArtifactRenderer } from '../artifacts/ArtifactRenderer';

vi.mock('../../api/webauthn', async (original) => ({
  ...(await original<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  vi.mocked(getPasskeyAssertion).mockReset();
});

const signed = { challenge_id: 'challenge' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
const single = { ...proposalRow('proposal-1'), total_value_usd: '1870000.00' };

it.each(['order', 'ladder'])('releases a stalled %s challenge without sending a placement or checking status', async kind => {
  vi.useFakeTimers();
  try {
    let reply!: () => void;
    const transport = vi.fn().mockReturnValue(new Promise(resolve => {
      reply = () => resolve({ challenge_id: 'late', options: {} });
    }));
    const ladder = kind === 'ladder';
    const ladderStatus = createLadderStatusStore();
    const actions = deskActions(createExecutionActions({ api: createDeskApi(transport), hasPasskey: true, ladderStatus }));
    render(<DeskActionsProvider value={actions}>
      <ArtifactRenderer artifact={ladder ? ladderProposal() : orderProposal()} />
    </DeskActionsProvider>);
    fireEvent.click(screen.getByRole('button', { name: ladder ? 'Review 3 orders' : 'Review and confirm' }));
    fireEvent.click(screen.getByRole('button', { name: ladder ? 'Place 3 live orders' : 'Place live order' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
    expect(deskLiveStore.getSnapshot().orderActions.size).toBe(ladder ? 3 : 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(deskLiveStore.getSnapshot().orderActions.size).toBe(0);
    if (ladder) expect(ladderStatus.get('ladder-1')).toMatchObject({ inFlight: false, statusUnknown: false });
    await act(async () => reply());
    expect(getPasskeyAssertion).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledExactlyOnceWith('/desk/webauthn/step-up/start',
      expect.objectContaining({ method: 'POST', signal: expect.objectContaining({ aborted: true }) }));
  } finally {
    vi.useRealTimers();
  }
});

async function prompt(card: DeskArtifact) {
  const ladderStatus = createLadderStatusStore();
  const api = {
    proposals: { confirm: vi.fn(async () => ({
      proposal: { ...single, status: 'confirmed', order_id: 'order' }, order: { id: 'order' }, receipt: null,
    })), list: vi.fn(async () => []) },
    ladders: { confirmAll: vi.fn() },
    webauthn: { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge', options: {} })) },
  };
  const actions = deskActions(createExecutionActions({ api: api as unknown as DeskApi, hasPasskey: true, ladderStatus }));
  let approve!: () => void;
  vi.mocked(getPasskeyAssertion).mockImplementationOnce(() => new Promise(resolve => { approve = () => resolve(signed); }));
  const view = (artifact: DeskArtifact) => (
    <DeskActionsProvider value={actions}><ArtifactRenderer artifact={artifact} /></DeskActionsProvider>
  );
  const { rerender, unmount } = render(view(card));
  const ladder = card.artifact_type === 'ladder_proposal';
  fireEvent.click(screen.getByRole('button', { name: ladder ? 'Review 3 orders' : 'Review and confirm' }));
  fireEvent.click(screen.getByRole('button', { name: ladder ? 'Place 3 live orders' : 'Place live order' }));
  await waitFor(() => expect(getPasskeyAssertion).toHaveBeenCalledOnce());
  return {
    api, ladderStatus, unmount, replace: (next: DeskArtifact) => rerender(view(next)),
    finish: async () => {
      await act(async () => approve());
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(0);
    },
  };
}

it.each(['settled', 'changed', 'withdrawn', 'replaced'])('skips a %s single order when the assertion returns', async (change) => {
  deskLiveStore.applyProposal(single);
  const { api, ladderStatus, replace, finish } = await prompt(orderProposal());
  if (change === 'withdrawn') replace(orderProposal({ status: 'rejected' }));
  if (change === 'replaced') replace(orderProposal({ quantity_mt: '300' }));
  if (change === 'settled') {
    act(() => publishProposalUpdate({ ...single, status: 'confirmed', order_id: 'elsewhere' }, deskLiveStore, ladderStatus));
  }
  if (change === 'changed') {
    act(() => deskLiveStore.applyProposals([{ ...single, quantity_mt: '2500.000000000001' }]));
  }
  await finish();
  expect(api.proposals.confirm).not.toHaveBeenCalled();
  if (change === 'changed' || change === 'replaced') expect(screen.getByText(i18n.t('desk:errors.conflict'))).toBeTruthy();
});

it('signs only the existing order verification and never downgrades it to placement', async () => {
  const checked = { ...single, order_recovery_required: true, event_id: 'source', accepts_orders: true };
  const api = {
    proposals: {
      get: vi.fn(async () => checked),
      confirm: vi.fn(async () => ({ proposal: { ...single, event_id: 'source', status: 'confirmed', order_id: 'existing' } })),
    },
    webauthn: { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge', options: {} })) },
  };
  const actions = createExecutionActions({ api: api as unknown as DeskApi, hasPasskey: true });
  deskLiveStore.applyProposals([single]); // An older unflagged list predates the key match.
  deskLiveStore.setUnresolvedOrder(single.id, {
    action: 'confirm', status: 'unlinked', checking: false, reviewed: orderProposal({ order_recovery_required: true }),
  });
  const terms = await actions.checkOrderOutcome(single.id);
  await expect(actions.confirmProposal(single.id)).rejects.toThrow();
  expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();
  vi.mocked(getPasskeyAssertion).mockResolvedValueOnce(signed);
  await actions.confirmProposal(single.id, { terms, reconcileOnly: true, current: () => true });
  expect(api.proposals.confirm).toHaveBeenCalledExactlyOnceWith(single.id, {
    webauthn_assertion: signed, reconcile_terms_digest: checked.terms_digest,
  });
  // The now settled card has no verification marker. Even a stale caller must not place another order.
  await expect(actions.confirmProposal(single.id, { terms, reconcileOnly: true, current: () => true })).rejects.toThrow();
  expect(api.webauthn.stepUpStart).toHaveBeenCalledExactlyOnceWith(
    'confirm_proposal', `reconcile:${single.id}:${checked.terms_digest}`,
  );
  expect(api.proposals.confirm).toHaveBeenCalledOnce();
});

it('stops a signed review if the order key was taken during the prompt', async () => {
  const { api, unmount, finish } = await prompt(orderProposal());
  unmount();
  act(() => deskLiveStore.applyProposals([{ ...single, order_recovery_required: true }]));
  await finish();
  expect(api.proposals.confirm).not.toHaveBeenCalled();
});

it('honors a settlement seen on Orders after moving away from the review', async () => {
  const { api, unmount, finish } = await prompt(orderProposal());
  unmount();
  const list = vi.fn(async () => [{ ...single, status: 'confirmed', order_id: 'placed' }]);
  const read = { proposals: { list } } as unknown as DeskApi;
  render(<OrdersMandatesPanel api={read} capabilities={capabilities({ proactive_enabled: false })} />);
  await screen.findByText('Order ID: placed');
  await finish();
  expect(api.proposals.confirm).not.toHaveBeenCalled();
});

it('keeps the verified market read bound to the same stored terms during signing', async () => {
  const listed = { ...single, event_id: 'order-event' };
  const api = {
    proposals: {
      list: vi.fn(async () => [listed]),
      getForEvent: vi.fn(async () => ({ ...listed, accepts_orders: true })),
      confirm: vi.fn(),
    },
    webauthn: { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge', options: {} })) },
  };
  vi.mocked(getPasskeyAssertion).mockImplementationOnce(async () => {
    deskLiveStore.applyProposal({ ...listed, terms_digest: 'other-digest' });
    return signed;
  });
  render(<OrdersMandatesPanel api={api as unknown as DeskApi}
    capabilities={capabilities({ proactive_enabled: false, has_passkey: true })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Review and confirm' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Place live order' }));
  await screen.findByText(i18n.t('desk:errors.conflict'));
  expect(api.proposals.confirm).not.toHaveBeenCalled();
  expect(api.proposals.getForEvent).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', true);
});

it('sends the assertion once for an unchanged review after a duplicate list read', async () => {
  const { api, finish } = await prompt(orderProposal());
  act(() => deskLiveStore.applyProposals([single, { ...proposalRow('other'), status: 'expired' }]));
  await finish();
  expect(api.proposals.confirm).toHaveBeenCalledExactlyOnceWith('proposal-1', { webauthn_assertion: signed });
});

function storedLeg(): DeskProposal {
  const ladder = ladderProposal();
  const row = ladder.rows[0];
  return {
    ...proposalRow(row.proposal_id), kind: 'order_ladder', ladder_group_id: ladder.ladder_group_id,
    ladder_row_index: 0, availability_window: row.availability_window, side: ladder.side,
    market_product: ladder.market_product, compliance_profile_label: ladder.compliance_profile_label,
    limit_price_usd: row.limit_price_usd, quantity_mt: row.quantity_mt, total_value_usd: row.value_usd,
  };
}

it.each(['settled', 'changed', 'duplicate', 'extra', 'withdrawn', 'replaced'])(
  'skips the entire ladder when one row was %s during the prompt', async (change) => {
    const card = ladderProposal();
    const { api, ladderStatus, finish, replace } = await prompt(card);
    const leg = storedLeg();
    const group = card.ladder_group_id;
    const list = (...rows: DeskProposal[]) => act(() => ladderStatus.applyProposals(rows, ladderStatus.beginRead()));
    if (change === 'settled') list({ ...leg, status: 'confirmed', order_id: 'placed-on-phone' });
    if (change === 'changed') list({ ...leg, quantity_mt: '300' });
    if (change === 'duplicate') list({ ...leg, quantity_mt: '300' }, leg);
    if (change === 'extra') list({ ...leg, id: 'unreviewed' });
    if (change === 'replaced') replace({
      ...card, rows: card.rows.map((row, i) => i ? row : { ...row, quantity_mt: '300' }),
    });
    if (change === 'withdrawn') replace({
      ...card, rows: card.rows.map((row, i) => i ? row : { ...row, status: 'rejected' as const }),
    });
    await finish();
    expect(api.ladders.confirmAll).not.toHaveBeenCalled();
    expect(api.proposals.list).not.toHaveBeenCalled();
    expect(ladderStatus.get(group)?.inFlight).toBe(false);
    if (change === 'settled' || change === 'withdrawn') {
      expect(screen.getByRole('button', { name: 'Review 2 orders' })).toHaveProperty('disabled', false);
    } else {
      expect(screen.getByRole('button', { name: 'Refresh status' })).toBeTruthy();
    }
  },
);

it('sends one signed ladder confirmation after an unchanged partial read during the prompt', async () => {
  const card = ladderProposal();
  const { api, ladderStatus, finish } = await prompt(card);
  vi.useFakeTimers();
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Back to Vela' })).toBeNull();
    expect(api.ladders.confirmAll).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
  act(() => ladderStatus.applyProposals([storedLeg()], ladderStatus.beginRead()));
  api.ladders.confirmAll.mockResolvedValueOnce({
    ladder_group_id: card.ladder_group_id,
    confirmed_count: 3,
    failed_count: 0,
    rows: card.rows.map((row, i) => ({ proposal_id: row.proposal_id, status: 'confirmed', order_id: String(i) })),
    artifact: { ...card, rows: card.rows.map((row, i) => ({ ...row, status: 'confirmed', order_id: String(i) })) },
  });
  await finish();
  expect(api.ladders.confirmAll).toHaveBeenCalledExactlyOnceWith(card.ladder_group_id, signed, 3);
  expect(api.proposals.list).not.toHaveBeenCalled();
});
