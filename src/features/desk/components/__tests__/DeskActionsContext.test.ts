import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskApi } from '../../api/deskApi';
import { DeskApiError } from '../../api/deskApi';
import { PasskeyError, getPasskeyAssertion } from '../../api/webauthn';
import { ConfirmNotSentError, actionErrorKey, createExecutionActions } from '../DeskActionsContext';
import { MANDATE_STEP_UP_PURPOSE, createMandateActions, mandateTermsDigest } from '../mandateActions';
import { mandateProposal, proposalRow } from '../../__tests__/fixtures';

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

const assertion = vi.mocked(getPasskeyAssertion);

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

  it('does not mark a failure of the sent confirmation as not sent', async () => {
    assertion.mockResolvedValueOnce({} as Awaited<ReturnType<typeof getPasskeyAssertion>>);
    const { api, actions } = fakeApi();
    api.ladders.confirmAll.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const error = await actions.confirmLadder('ladder-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TypeError);
    expect(api.ladders.confirmAll).toHaveBeenCalledTimes(1);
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

  const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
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

    await actions.resumeMandate('mandate-1');
    expect(api.mandates.setStatus).toHaveBeenLastCalledWith('mandate-1', {
      status: 'active',
      webauthn_assertion: signed,
    });
    await actions.revokeMandate('mandate-1');
    expect(api.mandates.revoke).toHaveBeenCalledWith('mandate-1', signed);
    expect(api.webauthn.stepUpStart.mock.calls).toEqual([
      [MANDATE_STEP_UP_PURPOSE, 'resume-mandate:mandate-1'],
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

    await actions.activateMandateProposal(mandateProposal({ mandate_id: 'mandate-9' }), 'request-2');
    expect(api.mandates.setStatus).toHaveBeenCalledWith('mandate-9', {
      status: 'active',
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
