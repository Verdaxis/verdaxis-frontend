import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authToken';
import { createDeskApi } from '../../api/deskApi';
import { deskEvent, orderProposal } from '../../__tests__/fixtures';
import { DeskReloadOwner } from '../pendingTurn';
import { useDeskThread } from '../useDeskThread';

const thread = { id: 'thread-1', status: 'open', recent_history: true };
const pair = (name: string, seq: number, answer = seq + 1) => [
  deskEvent({ id: name, seq, kind: 'user_text', client_turn_id: name, turn_state: 'completed' }),
  deskEvent({ id: name + '-answer', seq: answer, content: { text: name, reply_to: name } }),
];
const original = pair('original', 99);
const remote = pair('remote', 101);
const local = pair('local', 103);
const page = (events = original) => ({ thread, events, has_earlier: true, has_more: false });

async function open(initial = original) {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(page(initial));
  const api = createDeskApi(transport);
  const owner = { id: 'account', active: true };
  const wrapper = ({ children }: PropsWithChildren) => (
    <DeskReloadOwner.Provider value={owner}>{children}</DeskReloadOwner.Provider>
  );
  const view = renderHook(() => useDeskThread(api), { wrapper });
  await act(async () => {});
  expect(view.result.current.events).toEqual(initial);
  const send = async ([user_event, assistant_event] = local) => {
    transport.mockResolvedValueOnce({ user_event, assistant_event, artifacts: [], proposals: [] });
    await act(async () => {
      expect(await view.result.current.send({ text: 'Hello', mode: 'type' }, user_event.id)).toBe(true);
    });
  };
  return { ...view, transport, send, owner };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('recovers messages another device added before a successful POST without losing earlier history', async () => {
  const { result, transport, send } = await open();
  transport.mockResolvedValue({ thread, events: [...remote, ...local] });
  await send();
  expect(result.current.events).toEqual([...original, ...remote, ...local]);
  expect(result.current.earlier?.before).toBe(99);
  expect(transport.mock.calls.slice(2).map(([path]) => path)).toEqual([
    '/desk/threads/thread-1/turns', '/desk/threads/thread-1/events?after_seq=100&limit=200',
  ]);
});

it('reads from the visible tail for a gap inside a pair, never for an ordinary send or replay', async () => {
  const { result, transport, send } = await open();
  const first = pair('first', 101);
  await send(first);
  await send(first);
  expect(transport).toHaveBeenCalledTimes(4);
  const [user, reply] = pair('local', 103, 106);
  const extra = pair('other', 104);
  const tail = [user, ...extra, reply];
  transport.mockResolvedValue({ thread, events: tail });
  await send([user, reply]);
  expect(result.current.events).toEqual([...original, ...first, ...tail]);
  expect(transport).toHaveBeenCalledTimes(6);
  expect(transport.mock.calls.at(-1)?.[0]).toBe('/desk/threads/thread-1/events?after_seq=102&limit=200');
});

it.each([
  'request failed', 'wrong turn', 'wrong reply', 'reused ID', 'moved ID', 'reused client ID', 'different thread',
])(
  'keeps the successful reply and rejects conflicting catch-up data after %s', async reason => {
    const { result, transport, send } = await open();
    const tail = [...remote, ...local];
    if (reason === 'wrong turn') tail[2] = { ...local[0], id: 'other' };
    if (reason === 'wrong reply') tail[3] = { ...local[1], content: { reply_to: 'other' } };
    if (reason === 'reused ID') tail[0] = { ...remote[0], id: original[0].id };
    if (reason === 'moved ID') tail[0] = { ...remote[0], id: local[0].id };
    if (reason === 'reused client ID') tail[0] = { ...remote[0], client_turn_id: local[0].client_turn_id };
    if (reason === 'different thread') tail[0] = { ...remote[0], thread_id: 'foreign' };
    if (reason === 'request failed') transport.mockRejectedValue(new TypeError('offline'));
    else transport.mockResolvedValue({ thread, events: tail });
    await send();
    expect(result.current.events).toEqual([...original, ...local]);
    expect(result.current.sendError).toBeNull();
    expect(transport).toHaveBeenCalledTimes(4);
  },
);

it.each(['sign-in', 'account change', 'unmount'])('drops stale reads after %s and never holds the successful send open', async reason => {
  const { result, transport, send, unmount, owner } = await open();
  let finish!: () => void;
  transport.mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ thread, events: [...remote, ...local] });
  }));
  await send();
  expect(result.current.sending).toBe(false);
  expect(transport).toHaveBeenCalledTimes(4);
  if (reason === 'sign-in') vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  else if (reason === 'account change') owner.active = false;
  else unmount();
  await act(async () => finish());
  expect(result.current.events).toEqual([...original, ...local]);
  if (reason === 'unmount') expect(transport.mock.calls[3][1].signal.aborted).toBe(true);
});

it('leaves recovery of a running question in charge of the single incremental read', async () => {
  vi.useFakeTimers();
  const [old, answer] = pair('running', 97, 105);
  const { result, transport, send } = await open([{ ...old, turn_state: 'running' }, ...original]);
  const events = [old, ...original, ...remote, ...local, answer];
  transport.mockResolvedValue({ thread, events });
  await send();
  expect(transport).toHaveBeenCalledTimes(3);
  await act(async () => result.current.refresh());
  expect(result.current.events).toEqual(events);
  expect(transport.mock.calls[3][0]).toBe('/desk/threads/thread-1/events?after_seq=96&limit=200');
  expect(transport).toHaveBeenCalledTimes(4);
});

it('keeps an older page that arrived while checking an explicitly retried turn', async () => {
  const [old, answer] = pair('earlier', 98, 103);
  const { result, transport, send } = await open([{ ...old, turn_state: 'interrupted' }, ...original]);
  let finish!: () => void;
  transport.mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ thread, events: [...remote, answer] });
  }));
  await send([old, answer]);
  const older = pair('older', 96);
  transport.mockResolvedValueOnce(page(older));
  await act(async () => result.current.earlier!.load());
  await act(async () => finish());
  expect(result.current.events).toEqual([...older, old, ...original, ...remote, answer]);
  expect(result.current.earlier?.before).toBe(96);
  expect(transport).toHaveBeenCalledTimes(5);
});

it('retains settled outcomes and newer rows when the gap read and another refresh overlap', async () => {
  const { result, transport, send } = await open();
  const pending = { ...local[1], artifacts: [orderProposal()] };
  const confirmed = { ...local[1], artifacts: [orderProposal({ status: 'confirmed', order_id: 'order' })] };
  const later = pair('later', 105);
  let finish!: () => void;
  transport.mockReturnValue(new Promise(resolve => {
    finish = () => resolve({ thread, events: [...remote, local[0], pending] });
  }));
  await send([local[0], pending]);
  const events = [...remote, local[0], confirmed, ...later];
  transport.mockResolvedValueOnce({ thread, events });
  await act(async () => result.current.refresh());
  await act(async () => finish());
  expect(result.current.events).toEqual([...original, ...events]);
  expect(transport).toHaveBeenCalledTimes(5);
});
