import { describe, expect, it, vi } from 'vitest';
import { createDeskApi, DeskApiError, UNEXPECTED_RESPONSE_CODE } from '../deskApi';

const id = '6cf62b0c-26f6-49ef-b01a-83a7867c7bd6';

describe('creating a Desk thread', () => {
  it('sends only a title for an older server and accepts its assigned ID', async () => {
    const saved = { id, status: 'open', title: 'Rotterdam' };
    const transport = vi.fn().mockResolvedValue(saved);
    const thread = await createDeskApi(transport).threads.create('Rotterdam');
    expect(thread).toEqual(saved);
    expect(transport).toHaveBeenCalledExactlyOnceWith('/desk/threads', {
      method: 'POST', body: JSON.stringify({ title: 'Rotterdam' }), signal: expect.any(AbortSignal),
    });
  });

  it('never silently retries a rejected creation without its key', async () => {
    const error = new DeskApiError('Unsupported', 422, 'INVALID_DESK_REQUEST');
    const transport = vi.fn().mockRejectedValue(error);
    await expect(createDeskApi(transport).threads.create('Rotterdam', id)).rejects.toBe(error);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(transport.mock.calls[0][1].body)).toEqual({ title: 'Rotterdam', client_thread_id: id });
  });

  it.each([null, {}, { id: 'other', status: 'open' }, { id, status: 'archived' }, { id, status: 'open', title: {} }])(
    'does not bind or send into an unexpected chat %j', async response => {
      const transport = vi.fn().mockResolvedValue(response);
      await expect(createDeskApi(transport).threads.create(undefined, id))
        .rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );
});
