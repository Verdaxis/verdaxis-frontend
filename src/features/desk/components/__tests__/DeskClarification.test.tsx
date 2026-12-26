import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, clarification, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../../api/deskTypes';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const thread = { id: 'thread-1', status: 'open' };
const first = { ...clarification(), artifact_id: 'ffffffff-5d14-4226-8168-1d24f93a92fa' };
const second = { ...first, artifact_id: '85c77ad7-53e1-42f3-bc49-81d6615dd640' };
const pick = (index: number, card = 0) => screen.getAllByRole('button', { name: first.options[index] })[card];
const prompt = deskEvent({ id: 'prompt', artifacts: [first, second] });
const user = (seq: number, text: string, id: string) => deskEvent({
  id: 'user-' + seq, seq, kind: 'user_text', client_turn_id: id, content: { text },
});
const reply = (seq: number) => deskEvent({
  id: 'reply-' + seq, seq, content: { text: 'Result ' + seq, reply_to: 'user-' + (seq - 1) },
});

async function open(history: DeskEvent[], recent = false) {
  const posts: DeskTurnInput[] = [];
  const reads: string[] = [];
  let finish!: () => void;
  let fail!: () => void;
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/threads') return { threads: [{ ...thread, recent_history: recent }] };
    if (path.startsWith('/desk/threads/thread-1/events?')) {
      reads.push(path);
      return { thread, events: structuredClone(history), has_more: false, has_earlier: false };
    }
    if (path !== '/desk/threads/thread-1/turns') throw new Error(path);
    const input: DeskTurnInput = JSON.parse(String(init?.body));
    posts.push(input);
    return new Promise((resolve, reject) => {
      fail = () => reject(new Error('offline'));
      finish = () => {
        const user_event = user(history.length + 1, input.text, input.client_turn_id!);
        const assistant_event = reply(history.length + 2);
        history.push(user_event, assistant_event);
        resolve({ user_event, assistant_event, artifacts: [], proposals: [] });
      };
    });
  });
  const api = createDeskApi(transport);
  const chat = <DeskSession api={api} capabilities={capabilities()} />;
  const { rerender, unmount } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  await screen.findByLabelText('Message');
  return {
    posts, reads, unmount,
    leave: () => rerender(<DeskDraftScope />),
    reopen: async () => {
      rerender(<DeskDraftScope>{chat}</DeskDraftScope>);
      await screen.findByLabelText('Message');
    },
    send: async (option: number, card = 0) => {
      const count = posts.length;
      fireEvent.click(pick(option, card));
      await waitFor(() => expect(posts).toHaveLength(count + 1));
      return posts[count];
    },
    finish: () => act(async () => finish()),
    fail: () => act(async () => fail()),
  };
}

it.each(['completed', undefined] as const)('locks a live choice saved before its voice card (state %s)', async state => {
  const selected = user(2, first.options[1], '00000000-5d14-8226-8168-1d24f93a92fa');
  const desk = await open([
    deskEvent({ id: 'call', kind: 'user_voice', mode: 'call' }),
    { ...selected, turn_state: state },
    { ...prompt, seq: 3, mode: 'call', content: { reply_to: 'call' } },
    { ...reply(3), seq: 4 },
  ]);
  expect(pick(1).getAttribute('aria-pressed')).toBe('true');
  expect(pick(0)).toHaveProperty('disabled', true);
  fireEvent.click(pick(0));
  expect(desk.posts).toHaveLength(0);
});

it.each(['another option', 'saved reply'])('resumes recent reads after a failed choice resolves via %s', async via => {
  const card = via === 'saved reply' ? clarification() : first;
  const history = [deskEvent({ id: 'prompt', artifacts: [card] })];
  const desk = await open(history, true);
  const original = await desk.send(0);
  await desk.fail();
  desk.leave();
  if (via === 'saved reply') history.push(user(2, original.text, original.client_turn_id!), reply(3));
  await desk.reopen();
  expect(desk.reads.at(-1)).not.toContain('recent=true');
  if (via === 'another option') {
    const other = await desk.send(1);
    expect(other.client_turn_id).not.toBe(original.client_turn_id);
    await desk.finish();
  }
  desk.leave();
  await desk.reopen();
  expect(desk.reads.at(-1)).toContain('recent=true');
  expect(pick(via === 'saved reply' ? 0 : 1).getAttribute('aria-pressed')).toBe('true');
  expect(pick(0)).toHaveProperty('disabled', true);
  expect(pick(1)).toHaveProperty('disabled', true);
});

it('keeps a delayed clarification locked on return and after a reload with 110 newer messages', async () => {
  const history = [prompt];
  const desk = await open(history);
  const original = await desk.send(1);
  desk.leave();
  await desk.reopen();
  expect(pick(1)).toHaveProperty('disabled', true);
  await desk.finish();
  expect(pick(1).getAttribute('aria-pressed')).toBe('true');
  desk.unmount();
  for (let n = 4; n <= 112; n += 2) history.push(user(n, 'Other question', crypto.randomUUID()), reply(n + 1));

  const fresh = await open(history);
  expect(pick(1).getAttribute('aria-pressed')).toBe('true');
  for (const index of [0, 1]) {
    expect(pick(index)).toHaveProperty('disabled', true);
    fireEvent.click(pick(index));
  }
  expect(fresh.posts).toHaveLength(0);
  fireEvent.click(pick(1, 1));
  expect(fresh.posts).toHaveLength(0);
  const field = screen.getByLabelText('Message') as HTMLTextAreaElement;
  expect(field.value).toContain(second.question);
  expect(field.value).toContain(original.text);
  expect(document.activeElement).toBe(field);
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(fresh.posts).toHaveLength(1));
  const [separate] = fresh.posts;
  expect(separate.text).toContain(second.question);
  expect(separate.text).toContain(original.text);
  expect(separate.client_turn_id).not.toBe(original.client_turn_id);
  await fresh.finish();
});

it.each(['failed', 'interrupted'])('retries only the exact %s choice after it moves out of context', async reason => {
  const repeated = { ...first, options: ['February', 'February'] };
  const history: DeskEvent[] = [{ ...prompt, artifacts: [repeated] }];
  const desk = await open(history);
  fireEvent.click(screen.getAllByRole('button', { name: 'February' })[1]);
  await waitFor(() => expect(desk.posts).toHaveLength(1));
  const [original] = desk.posts;
  await desk.fail();
  desk.leave();
  if (reason === 'interrupted') {
    history.push({ ...user(2, 'February', original.client_turn_id!), turn_state: 'interrupted' });
  }
  for (let n = 3; n <= 25; n += 2) history.push(user(n, 'Other question', crypto.randomUUID()), reply(n + 1));
  if (reason === 'interrupted') desk.unmount();
  else await desk.reopen();
  const later = reason === 'interrupted' ? await open(history) : desk;
  const count = later.posts.length;
  const other = screen.getByRole('button', { name: 'February' });
  fireEvent.click(other);
  expect(later.posts).toHaveLength(count);
  const field = screen.getByLabelText('Message') as HTMLTextAreaElement;
  expect(field.value).toContain(repeated.question);
  const preview = field.value;
  fireEvent.click(screen.getByRole('button', { name: 'Retry “February”' }));
  await waitFor(() => expect(later.posts).toHaveLength(count + 1));
  expect(later.posts[count]).toEqual(original);
  await later.finish();
  expect(field.value).toBe(preview);
  expect(screen.getAllByRole('button', { name: 'February' }).map(choice =>
    choice.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
});

it('keeps separate retry IDs across two failures and a reload, even with the same option label', async () => {
  const history = [prompt];
  const desk = await open(history);
  const original = await desk.send(0);
  await desk.fail();
  const other = await desk.send(0, 1);
  await desk.fail();
  expect(original.client_turn_id).not.toBe(other.client_turn_id);
  desk.unmount();
  const fresh = await open(history);
  expect(await fresh.send(0)).toEqual(original);
  await fresh.finish();
  expect(await fresh.send(0, 1)).toEqual(other);
  await fresh.finish();
});

it('does not infer a selection from matching typed text or reuse a different interrupted option', async () => {
  const history = [prompt, user(2, first.options[0], crypto.randomUUID()), reply(3)];
  const desk = await open(history);
  const original = await desk.send(0);
  expect(original.client_turn_id).not.toBe(history[1].client_turn_id);
  await desk.fail();
  desk.unmount();
  history.push({ ...user(4, original.text, original.client_turn_id!), turn_state: 'interrupted' });
  const fresh = await open(history);
  const changed = await fresh.send(1);
  expect(changed.client_turn_id).not.toBe(original.client_turn_id);
  await fresh.finish();
});

it('binds a legacy non-UUID card only within the same sign-in and to the exact option', async () => {
  const card = { ...clarification(), options: ['January', 'January'] };
  const desk = await open([deskEvent({ id: 'prompt', artifacts: [card] })]);
  const options = () => screen.getAllByRole('button', { name: 'January' });
  fireEvent.click(options()[1]);
  await waitFor(() => expect(desk.posts).toHaveLength(1));
  desk.leave();
  await desk.finish();
  await desk.reopen();
  expect(options().map(button => button.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  expect(options().every(button => button.hasAttribute('disabled'))).toBe(true);
});
