import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskApi } from '../../api/deskApi';
import { DeskApiError } from '../../api/deskApi';
import { PasskeyError, getPasskeyAssertion } from '../../api/webauthn';
import { ConfirmNotSentError, actionErrorKey, createExecutionActions } from '../DeskActionsContext';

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
