import { describe, expect, it, vi } from 'vitest';
import { createDeskApi, DeskApiError } from '../deskApi';
import type { DeskTurnInput } from '../deskTypes';

const id = '6cf62b0c-26f6-49ef-b01a-83a7867c7bd6';

describe('first-use Desk requests', () => {
  it.each([undefined, '', ' '])('requires a key before guarded creation (%s)', async key => {
    const transport = vi.fn();
    await expect(createDeskApi(transport).threads.create(undefined, key, true)).rejects.toThrow(RangeError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('keeps explicit creation unguarded and never drops the guard after a conflict', async () => {
    const other = '05388932-7e65-46db-b4fa-bcc270fb7188';
    const error = new DeskApiError('Already started', 409, 'DESK_ALREADY_STARTED');
    const transport = vi.fn().mockResolvedValueOnce({ id: other, status: 'open' }).mockRejectedValue(error);
    const { threads } = createDeskApi(transport);
    await threads.create(undefined, other);
    await expect(threads.create(undefined, id, true)).rejects.toBe(error);
    expect(transport.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { client_thread_id: other },
      { client_thread_id: id, only_if_empty: true },
    ]);
  });

  it('sends zero on a guarded turn and never retries it as an ordinary turn', async () => {
    const error = new DeskApiError('Unsupported', 422, 'INVALID_DESK_REQUEST');
    const transport = vi.fn().mockRejectedValue(error);
    const input: DeskTurnInput = {
      mode: 'forwarded', text: 'Compare', attached_untrusted_text: 'Quote', client_turn_id: 'turn-1', expected_seq: 0,
    };
    await expect(createDeskApi(transport).threads.sendTurn(id, input)).rejects.toBe(error);
    expect(transport).toHaveBeenCalledExactlyOnceWith(`/desk/threads/${id}/turns`, {
      method: 'POST', body: JSON.stringify(input), signal: expect.any(AbortSignal),
    });
  });

  it('only guards an explicitly requested first call, leaving dictation unchanged', async () => {
    const error = new DeskApiError('Already started', 409, 'DESK_ALREADY_STARTED');
    const transport = vi.fn().mockResolvedValue({ ticket: 'ok', expires_at: '2026-12-10T12:00:00Z' });
    const { voice } = createDeskApi(transport);
    await voice.ticket(id, 'call');
    await voice.ticket(id, 'dictate', 0);
    transport.mockRejectedValueOnce(error);
    await expect(voice.ticket(id, 'call', 0)).rejects.toBe(error);
    expect(transport.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { thread_id: id, mode: 'call' },
      { thread_id: id, mode: 'dictate' },
      { thread_id: id, mode: 'call', expected_seq: 0 },
    ]);
  });
});
