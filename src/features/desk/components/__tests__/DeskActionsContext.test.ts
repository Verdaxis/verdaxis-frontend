import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken } from '../../../../services/authToken';
import type { DeskApi } from '../../api/deskApi';
import { DeskApiError } from '../../api/deskApi';
import { PasskeyError, getPasskeyAssertion } from '../../api/webauthn';
import { deskLiveStore } from '../../liveUpdates';
import { ConfirmNotSentError, actionErrorKey, createExecutionActions, watchApprovalPage } from '../DeskActionsContext';
import { MANDATE_STEP_UP_PURPOSE, createMandateActions, mandateTermsDigest } from '../mandateActions';
import { mandateProposal, proposalRow } from '../../__tests__/fixtures';

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

const assertion = vi.mocked(getPasskeyAssertion);
const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;

// A completed browser prompt can still return its assertion after sign-out.
async function signAfterLogout() {
  clearAccessToken();
  return signed;
}

function fakeApi() {
  const api = {
    proposals: { confirm: vi.fn(async () => ({})), list: vi.fn(async () => []) },
    ladders: { confirmAll: vi.fn(async () => ({})) },
    webauthn: { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge-1', options: {} })) },
  };
  return { api, actions: createExecutionActions({ api: api as unknown as DeskApi, hasPasskey: true }) };
}

describe('createExecutionActions', () => {
  beforeEach(() => {
    assertion.mockReset();
  });

  it.each(['confirmLadder', 'confirmProposal'] as const)(
    '%s marks a closed passkey prompt as not sent, and sends nothing',
    async (action) => {
      assertion.mockRejectedValueOnce(new PasskeyError('cancelled', 'The passkey prompt was dismissed.'));
      const { api, actions } = fakeApi();

      const error = await actions[action]('target-1').catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConfirmNotSentError);
      expect(actionErrorKey(error)).toBe('errors.passkey.cancelled');
      expect(api.ladders.confirmAll).not.toHaveBeenCalled();
      expect(api.proposals.confirm).not.toHaveBeenCalled();
    },
  );

  it('marks a failed step-up challenge as not sent', async () => {
    const { api, actions } = fakeApi();
    api.webauthn.stepUpStart.mockRejectedValueOnce(new DeskApiError('Locked', 423, null));

    const error = await actions.confirmLadder('ladder-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConfirmNotSentError);
    expect(actionErrorKey(error)).toBe('errors.paused');
    expect(api.ladders.confirmAll).not.toHaveBeenCalled();
  });

  it('does not open the passkey prompt if the session changed during the challenge', async () => {
    const { api, actions } = fakeApi();
    const pending = actions.confirmProposal('target-1');
    expect(api.webauthn.stepUpStart).toHaveBeenCalledTimes(1);
    clearAccessToken();
    await expect(pending).rejects.toBeInstanceOf(ConfirmNotSentError);
    expect(assertion).not.toHaveBeenCalled();
    expect(api.proposals.confirm).not.toHaveBeenCalled();
  });

  it.each(['confirmLadder', 'confirmProposal'] as const)(
    '%s sends nothing if the session changed in the passkey prompt',
    async (action) => {
      assertion.mockImplementationOnce(signAfterLogout);
      const { api, actions } = fakeApi();
      const error = await actions[action]('target-1').catch((caught: unknown) => caught);
      expect(assertion).toHaveBeenCalledTimes(1);
      expect(api.ladders.confirmAll).not.toHaveBeenCalled();
      expect(api.proposals.confirm).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(ConfirmNotSentError);
    },
  );

  it('does not mark a failure of the sent confirmation as not sent', async () => {
    assertion.mockResolvedValueOnce({} as Awaited<ReturnType<typeof getPasskeyAssertion>>);
    const { api, actions } = fakeApi();
    api.ladders.confirmAll.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const error = await actions.confirmLadder('ladder-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(api.ladders.confirmAll).toHaveBeenCalledTimes(1);
  });

  it.each(['leaving', 'late pagehide', 'cached', 'active'])('refreshes Orders only in a live document after a ladder interruption (%s)', async stage => {
    const page = watchApprovalPage({ threadId: 'thread', eventId: 'event' });
    try {
      const before = deskLiveStore.getSnapshot().revisions.proposals;
      const { api, actions } = fakeApi();
      assertion.mockResolvedValueOnce(signed);
      const lost = new TypeError('Failed to fetch');
      let cancel!: () => void;
      api.ladders.confirmAll.mockReturnValueOnce(new Promise<never>((_, reject) => { cancel = () => reject(lost); }));
      const hide = () => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: stage === 'cached' }));
      const result = actions.confirmLadder('ladder-1', () => page).catch(error => error);
      await vi.waitFor(() => expect(api.ladders.confirmAll).toHaveBeenCalledTimes(1));
      if (stage === 'leaving' || stage === 'cached') hide();
      cancel();
      // A transport rejection can run between native pagehide listeners.
      await Promise.resolve();
      if (stage === 'late pagehide') hide();
      if (stage === 'cached') {
        expect(deskLiveStore.getSnapshot().revisions.proposals).toBe(before);
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }
      expect(await result).toBe(lost);
      expect(api.ladders.confirmAll).toHaveBeenCalledTimes(1);
      const live = stage === 'active' || stage === 'cached';
      expect(deskLiveStore.getSnapshot().revisions.proposals).toBe(before + Number(live));
    } finally {
      page.stop();
    }
  });

  it('preserves a transport abort if the session changes after the confirmation was sent', async () => {
    assertion.mockResolvedValueOnce(signed);
    const { api, actions } = fakeApi();
    const abort = new DOMException('Authentication session changed', 'AbortError');
    api.ladders.confirmAll.mockImplementationOnce(async () => {
      clearAccessToken();
      throw abort;
    });

    await expect(actions.confirmLadder('ladder-1')).rejects.toBe(abort);
    expect(api.ladders.confirmAll).toHaveBeenCalledWith('ladder-1', signed, undefined);
  });
});

describe('refreshLadder', () => {
  it('asks for the rows of the ladder with the ladder filter and keeps only that ladder', async () => {
    const { api, actions } = fakeApi();
    const ladderRow = { ...proposalRow('row-1'), ladder_group_id: 'ladder-1' };
    const otherRow = { ...proposalRow('row-2'), ladder_group_id: 'ladder-2' };
    api.proposals.list.mockResolvedValueOnce([ladderRow, otherRow] as never);

    const rows = await actions.refreshLadder('ladder-1');

    expect(api.proposals.list).toHaveBeenCalledWith({ ladder_group_id: 'ladder-1', limit: 200 });
    expect(rows).toEqual([ladderRow]);
  });
});

describe('createMandateActions', () => {
  const revision = '2026-12-04T12:00:00.000001Z';
  const mandateResult = { id: 'mandate-1', status: 'active' };

  function fakeMandateApi(hasPasskey: boolean) {
    const api = {
      mandates: {
        create: vi.fn(async () => mandateResult),
        setStatus: vi.fn(async () => mandateResult),
        revoke: vi.fn(async () => ({ ...mandateResult, status: 'revoked' })),
      },
      webauthn: { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge-1', options: {} })) },
    };
    return { api, actions: createMandateActions({ api: api as unknown as DeskApi, hasPasskey }) };
  }

  const newMandate = {
    kind: 'buyer_mandate' as const,
    label: 'Top-up',
    rules: { market_product: 'B30', delivery_point: 'Singapore' },
    max_order_qty_mt: '500',
    max_daily_qty_mt: '1000',
    max_price_usd: '760.00',
    expires_at: '2027-01-31T23:59:59Z',
    client_request_id: 'request-1',
  };

  beforeEach(() => {
    assertion.mockReset();
  });

  it.each([true, false])('does not carry a draft into a new session while preparing it (passkey %s)', async (hasPasskey) => {
    const { api, actions } = fakeMandateApi(hasPasskey);
    const pending = actions.createMandate(newMandate);
    clearAccessToken();
    const error = await pending.catch((caught: unknown) => caught);
    expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();
    expect(api.mandates.create).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(ConfirmNotSentError);
  });

  it.each(['activate', 'resume', 'revoke'] as const)(
    'does not %s a mandate if sign-in changed in the passkey prompt',
    async (action) => {
      assertion.mockImplementationOnce(signAfterLogout);
      const { api, actions } = fakeMandateApi(true);
      const pending = {
        activate: () => actions.activateMandateProposal(mandateProposal(), 'request-3'),
        resume: () => actions.resumeMandate('mandate-1', revision),
        revoke: () => actions.revokeMandate('mandate-1'),
      }[action]();
      const error = await pending.catch((caught: unknown) => caught);
      expect(assertion).toHaveBeenCalledTimes(1);
      expect(api.mandates.create).not.toHaveBeenCalled();
      expect(api.mandates.setStatus).not.toHaveBeenCalled();
      expect(api.mandates.revoke).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(ConfirmNotSentError);
    },
  );

  it('signs a create with the passkey, bound to the digest of its terms and not to the request ID', async () => {
    assertion.mockResolvedValueOnce(signed);
    const { api, actions } = fakeMandateApi(true);

    await actions.createMandate(newMandate);

    const target = `create-mandate:${await mandateTermsDigest(newMandate)}`;
    expect(api.webauthn.stepUpStart).toHaveBeenCalledWith(MANDATE_STEP_UP_PURPOSE, target);
    expect(api.webauthn.stepUpStart).not.toHaveBeenCalledWith(MANDATE_STEP_UP_PURPOSE, 'request-1');
    expect(api.mandates.create).toHaveBeenCalledWith({ ...newMandate, webauthn_assertion: signed });
  });

  it('signs a resume and a revoke, but never a pause', async () => {
    assertion.mockResolvedValue(signed);
    const { api, actions } = fakeMandateApi(true);

    await actions.pauseMandate('mandate-1');
    expect(api.mandates.setStatus).toHaveBeenLastCalledWith('mandate-1', { status: 'paused' });
    expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();

    await actions.resumeMandate('mandate-1', revision);
    expect(api.mandates.setStatus).toHaveBeenLastCalledWith('mandate-1', {
      status: 'active', expected_updated_at: revision,
      webauthn_assertion: signed,
    });
    await actions.revokeMandate('mandate-1');
    expect(api.mandates.revoke).toHaveBeenCalledWith('mandate-1', signed);
    expect(api.webauthn.stepUpStart.mock.calls).toEqual([
      [MANDATE_STEP_UP_PURPOSE, `resume-mandate:mandate-1:${revision}`],
      [MANDATE_STEP_UP_PURPOSE, 'revoke-mandate:mandate-1'],
    ]);
  });

  it('sends no assertion when the user has no passkey', async () => {
    const { api, actions } = fakeMandateApi(false);

    await actions.revokeMandate('mandate-1');
    await actions.createMandate(newMandate);

    expect(api.webauthn.stepUpStart).not.toHaveBeenCalled();
    expect(api.mandates.revoke).toHaveBeenCalledWith('mandate-1', undefined);
    expect(api.mandates.create).toHaveBeenCalledWith({ ...newMandate, webauthn_assertion: undefined });
  });

  it('sends nothing when the passkey prompt is closed', async () => {
    assertion.mockRejectedValueOnce(new PasskeyError('cancelled', 'The passkey prompt was dismissed.'));
    const { api, actions } = fakeMandateApi(true);

    const error = await actions.revokeMandate('mandate-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConfirmNotSentError);
    expect(actionErrorKey(error)).toBe('errors.passkey.cancelled');
    expect(api.mandates.revoke).not.toHaveBeenCalled();
  });

  it('activates a stored proposal by its ID and creates an unstored one', async () => {
    const { api, actions } = fakeMandateApi(false);

    await actions.activateMandateProposal(mandateProposal({ mandate_id: 'mandate-9', updated_at: revision }), 'request-2');
    expect(api.mandates.setStatus).toHaveBeenCalledWith('mandate-9', {
      status: 'active', expected_updated_at: revision,
      webauthn_assertion: undefined,
    });
    expect(api.mandates.create).not.toHaveBeenCalled();

    await actions.activateMandateProposal(mandateProposal(), 'request-3');
    expect(api.mandates.create).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'buyer_mandate',
      rules: { market_product: 'B30', delivery_point: 'Singapore' },
      max_price_usd: '760.00',
      client_request_id: 'request-3',
    }));
  });

  it('revokes a stored proposal on discard and sends nothing for an unstored one', async () => {
    const { api, actions } = fakeMandateApi(false);

    expect(await actions.discardMandateProposal(mandateProposal())).toBeNull();
    expect(api.mandates.revoke).not.toHaveBeenCalled();

    await actions.discardMandateProposal(mandateProposal({ mandate_id: 'mandate-9' }));
    expect(api.mandates.revoke).toHaveBeenCalledWith('mandate-9', undefined);
  });
});
