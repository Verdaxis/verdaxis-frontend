import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAccessToken } from '../../../../services/authToken';
import { clearMarketSupportContextId, setMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import { proposalRow } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { deskLiveStore } from '../../liveUpdates';
import { ConfirmNotSentError, createExecutionActions, observeListedOrders } from '../DeskActionsContext';

const draft = { ...proposalRow('p'), event_id: 'event', accepts_orders: true };
const confirmed = { ...draft, status: 'confirmed' as const, order_id: 'placed' };
const discarded = { ...draft, status: 'rejected' as const };
const lost = new TypeError('Connection closed');
const snapshot = deskLiveStore.getSnapshot;
const unresolved = () => snapshot().unresolvedOrders.get('p');
const never = new Promise<never>(() => {});
const read = ['/desk/proposals/p', { signal: expect.any(AbortSignal), cache: 'no-store' }];

function setup() {
  const transport = vi.fn();
  const account = { id: 'original', active: true };
  const actions = createExecutionActions({ api: createDeskApi(transport), account, hasPasskey: false });
  deskLiveStore.applyProposal(draft);
  return { transport, actions, account };
}

beforeEach(() => { vi.useFakeTimers(); });

afterEach(() => {
  deskLiveStore.clear();
  clearMarketSupportContextId();
  vi.useRealTimers();
});

it.each(['confirm', 'discard'] as const)('checks a stalled %s once and returns only the verified proposal', async action => {
  const { transport, actions } = setup();
  const proposal = action === 'confirm' ? confirmed : discarded;
  transport.mockReturnValueOnce(never).mockResolvedValueOnce({ proposal });
  const request = action === 'confirm' ? actions.confirmProposal('p') : actions.discardProposal('p');
  await vi.advanceTimersByTimeAsync(59_999);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0][1]).toMatchObject({ method: 'POST', signal: expect.any(AbortSignal) });
  await vi.advanceTimersByTimeAsync(1);
  await expect(request).resolves.toEqual(action === 'confirm' ? { proposal, order: null, receipt: null } : { proposal });
  expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenLastCalledWith(...read);
  expect(snapshot().proposals.get('p')).toEqual(proposal);
  expect(snapshot().revisions.proposals).toBe(1);
  expect(snapshot().orderActions.size).toBe(0);
  expect(unresolved()).toBeUndefined();
});

it('bounds the check, retains uncertainty across views and only reads again on request', async () => {
  const { transport, actions } = setup();
  const timedOut = new DeskApiError('Gateway timeout', 504, null);
  transport.mockRejectedValueOnce(timedOut).mockReturnValueOnce(never).mockResolvedValueOnce({ proposal: confirmed });
  const request = expect(actions.confirmProposal('p')).rejects.toBe(timedOut);
  await vi.advanceTimersByTimeAsync(3_999);
  expect(unresolved()).toMatchObject({ action: 'confirm', checking: true });
  expect(snapshot().orderActions.has('p')).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await request;
  expect(transport.mock.calls[1][1].signal.aborted).toBe(true);
  expect(unresolved()).toEqual({ reviewed: draft, action: 'confirm', status: 'unavailable', checking: false });
  expect(snapshot().orderActions.size).toBe(0);
  const other = createExecutionActions({ api: createDeskApi(transport), hasPasskey: false });
  await expect(other.confirmProposal('p')).rejects.toBeInstanceOf(ConfirmNotSentError);
  const check = other.checkOrderOutcome('p');
  expect(unresolved()?.checking).toBe(true);
  await expect(actions.checkOrderOutcome('p')).rejects.toMatchObject({ status: 409 });
  await expect(check).resolves.toEqual(confirmed);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(transport).toHaveBeenLastCalledWith(...read);
  expect(unresolved()).toBeUndefined();
});

it('keeps PROPOSAL_HAS_ORDER through pending and failed reads, allowing only explicit same-ID confirmation', async () => {
  const { transport, actions } = setup();
  const conflict = new DeskApiError('Already placed', 409, 'PROPOSAL_HAS_ORDER');
  transport.mockRejectedValueOnce(conflict).mockResolvedValueOnce({ proposal: draft })
    .mockRejectedValueOnce(lost).mockResolvedValueOnce({ proposal: draft }).mockRejectedValueOnce(lost)
    .mockResolvedValueOnce({ proposal: draft }).mockResolvedValueOnce({ proposal: confirmed });
  await expect(actions.discardProposal('p')).rejects.toBe(conflict);
  expect(unresolved()).toEqual({ reviewed: draft, action: 'discard', status: 'has_order', checking: false, proposal: draft });
  await expect(actions.discardProposal('p')).rejects.toBeInstanceOf(ConfirmNotSentError);
  await expect(actions.checkOrderOutcome('p')).rejects.toBe(lost);
  expect(unresolved()).toEqual({ reviewed: draft, action: 'discard', status: 'has_order', checking: false });
  await expect(actions.checkOrderOutcome('p')).resolves.toEqual(draft);
  expect(transport).toHaveBeenCalledTimes(4);
  await expect(actions.confirmProposal('p')).rejects.toBe(lost);
  expect(unresolved()).toEqual({ reviewed: draft, action: 'confirm', status: 'has_order', checking: false, proposal: draft });
  await expect(actions.confirmProposal('p')).resolves.toEqual({ proposal: confirmed });
  expect(transport.mock.calls.filter(([, init]) => init.method === 'POST').map(([url]) => url)).toEqual([
    '/desk/proposals/p/discard', '/desk/proposals/p/confirm', '/desk/proposals/p/confirm',
  ]);
  expect(unresolved()).toBeUndefined();
});

it.each([400, 401, 403, 409, 423, 429])('preserves a %s refusal without checking or resending', async status => {
  const { transport, actions } = setup();
  const refusal = new DeskApiError('Refused', status, 'EXPLICIT_REFUSAL');
  transport.mockRejectedValueOnce(refusal);
  await expect(actions.confirmProposal('p')).rejects.toBe(refusal);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(unresolved()).toBeUndefined();
});

it.each([
  { ...confirmed, id: 'foreign' }, { ...confirmed, event_id: 'foreign' }, { ...confirmed, order_id: null },
  { ...discarded, order_id: 'placed' }, { ...draft, order_id: 'placed' }, { ...draft, terms_digest: 'changed' },
  { ...draft, quantity_mt: '2500.01' }, { ...draft, status: 'expired' }, { ...draft, ladder_group_id: 'group' },
])('cannot resolve a lost request from an inconsistent or inconclusive read (#$#)', async proposal => {
  const { transport, actions } = setup();
  transport.mockRejectedValueOnce(lost).mockResolvedValueOnce({ proposal });
  await expect(actions.confirmProposal('p')).rejects.toBe(lost);
  expect(snapshot().proposals.get('p')).toBe(draft);
  expect(unresolved()).toEqual({
    reviewed: draft, action: 'confirm', checking: false, status: 'unavailable',
    changed: proposal.quantity_mt === '2500.01' ? true : undefined,
  });
});

it('reports a verified placement without pretending a discard succeeded', async () => {
  const { transport, actions } = setup();
  transport.mockRejectedValueOnce(lost).mockResolvedValueOnce({ proposal: confirmed });
  await expect(actions.discardProposal('p')).rejects.toBe(lost);
  expect(snapshot().proposals.get('p')).toEqual(confirmed);
  expect(unresolved()).toBeUndefined();
});

it.each(['account', 'generation', 'support', 'owner'])('drops a late recovery after a change of %s', async change => {
  const { transport, actions, account } = setup();
  let finish!: (value: unknown) => void;
  transport.mockRejectedValueOnce(lost).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const request = actions.confirmProposal('p');
  await vi.advanceTimersByTimeAsync(0);
  expect(unresolved()?.checking).toBe(true);
  if (change === 'account') account.active = false;
  if (change === 'generation') clearAccessToken();
  if (change === 'support') setMarketSupportContextId('assistant');
  if (change === 'owner') {
    deskLiveStore.clear();
    deskLiveStore.setUnresolvedOrder('p', { action: 'discard', status: 'unavailable', checking: false });
  }
  finish({ proposal: confirmed });
  await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  expect(snapshot().proposals.get('p')?.order_id).toBeFalsy();
  expect(snapshot().revisions.proposals).toBe(0);
  expect(unresolved()?.action).toBe(change === 'owner' ? 'discard' : undefined);
});

it.each(['stream', 'list'])('a late pending result cannot undo a confirmed %s update', async source => {
  const { transport, actions } = setup();
  let finish!: (value: unknown) => void;
  transport.mockRejectedValueOnce(lost).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const request = actions.confirmProposal('p');
  await vi.advanceTimersByTimeAsync(0);
  if (source === 'stream') deskLiveStore.applyProposal(confirmed);
  else deskLiveStore.applyProposals([confirmed, draft]);
  expect(unresolved()).toBeUndefined();
  finish({ proposal: draft });
  await expect(request).resolves.toEqual({ proposal: confirmed, order: null, receipt: null });
  expect(snapshot().proposals.get('p')).toBe(confirmed);
  expect(unresolved()).toBeUndefined();
});

it.each(['DESK_CONFIRM_BUSY', 'PROPOSAL_BUSY'])('preserves an explicit %s refusal even on 503', async code => {
  const { transport, actions } = setup();
  const refusal = new DeskApiError('Busy', 503, code);
  transport.mockRejectedValueOnce(refusal);
  await expect(actions.confirmProposal('p')).rejects.toBe(refusal);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(unresolved()).toBeUndefined();
});

it.each([
  {},
  { proposal: draft },
  { proposal: { ...confirmed, id: 'wrong' } },
  { proposal: confirmed, order: { id: 'wrong' } },
])('checks a malformed success after commit and returns only the real receipt ID (#$#)', async body => {
  const { transport, actions } = setup();
  transport.mockResolvedValueOnce(body).mockResolvedValueOnce({ proposal: confirmed });
  await expect(actions.confirmProposal('p')).resolves.toEqual({ proposal: confirmed, order: null, receipt: null });
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenLastCalledWith(...read);
  expect(snapshot().revisions.proposals).toBe(1);
  expect(unresolved()).toBeUndefined();
});

it.each(['confirm', 'discard'] as const)('blocks the opposite action after a lost %s even on pending', async action => {
  const { transport, actions } = setup();
  transport.mockRejectedValueOnce(lost).mockResolvedValueOnce({ proposal: draft });
  const sent = action === 'confirm' ? actions.confirmProposal : actions.discardProposal;
  const opposite = action === 'confirm' ? actions.discardProposal : actions.confirmProposal;
  await expect(sent('p')).rejects.toBe(lost);
  await expect(opposite('p')).rejects.toBeInstanceOf(ConfirmNotSentError);
  expect(transport).toHaveBeenCalledTimes(2);
  expect(unresolved()).toEqual({ reviewed: draft, action, status: 'pending', checking: false, proposal: draft });
  deskLiveStore.applyProposals([{ ...draft, status: 'expired' }]);
  expect(unresolved()?.action).toBe(action);
  deskLiveStore.applyProposal(confirmed);
  expect(unresolved()).toBeUndefined();
});

it.each(['confirm', 'discard'] as const)('does not cover a live placement with a conflicting late %s result', async action => {
  const { transport, actions } = setup();
  const proposal = action === 'confirm' ? { ...confirmed, order_id: 'other' } : discarded;
  transport.mockResolvedValueOnce({ proposal });
  const request = action === 'confirm' ? actions.confirmProposal('p') : actions.discardProposal('p');
  deskLiveStore.applyProposal(confirmed);
  await expect(request).rejects.toMatchObject({ code: 'PROPOSAL_NOT_PENDING' });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(snapshot().proposals.get('p')).toBe(confirmed);
  expect(unresolved()).toBeUndefined();
});

it('a list entry must agree with the checked proposal before resolving a lost confirmation', async () => {
  const { transport, actions } = setup();
  transport.mockRejectedValueOnce(lost).mockResolvedValueOnce({ proposal: draft });
  await expect(actions.confirmProposal('p')).rejects.toBe(lost);
  const original = unresolved();
  observeListedOrders([
    { ...confirmed, quantity_mt: '2500.1' }, { ...confirmed, event_id: 'other' },
    { ...confirmed, terms_digest: 'different' }, { ...confirmed, order_id: null },
    { ...draft, status: 'expired' }, draft,
  ]);
  expect(snapshot().proposals.get('p')).toBe(draft);
  expect(unresolved()).toBe(original);
  observeListedOrders([confirmed]);
  expect(snapshot().proposals.get('p')).toBe(confirmed);
  expect(unresolved()).toBeUndefined();
  expect(transport).toHaveBeenCalledTimes(2);
});
