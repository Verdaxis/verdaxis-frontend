import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, DeskThread, DeskTurnInput } from '../../api/deskTypes';
import { FakeWebSocket, installVoiceFakes, restoreVoiceFakes } from '../../voice/__tests__/voiceFakes';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
beforeEach(() => { installVoiceFakes(); });
afterEach(() => {
  vi.useRealTimers();
  restoreVoiceFakes();
});

const original = 'Which quote is best?';
const next = 'Compare them in EUR.';
const field = () => screen.getByLabelText('Message');
const write = (value: string) => fireEvent.change(field(), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const send = () => act(async () => { click('Send'); });
const review = () => document.querySelector('[data-desk-unsent]');

async function open({ keyed = false, loseTurn = false, guarded = false } = {}) {
  const threads = new Map<string, DeskThread>();
  const list = vi.fn(() => [...threads.values()]);
  const events = new Map<string, DeskEvent[]>();
  const creates: Array<{
    body: { client_thread_id?: string };
    id: string;
    signal?: AbortSignal;
    commit: (loseResponse?: boolean) => void;
  }> = [];
  const turns: Array<{ id: string; input: DeskTurnInput }> = [];
  const ticket = vi.fn();
  let offline = false;
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/threads') {
      if (!init?.method) return { threads: list() };
      const body = JSON.parse(String(init.body));
      // An old server always makes a new ID. A keyed retry returns the same row.
      const id = body.client_thread_id ?? crypto.randomUUID();
      return new Promise((resolve, reject) => {
        creates.push({
          body, id, signal: init.signal ?? undefined,
          commit: (loseResponse) => {
            if (!threads.has(id)) threads.set(id, { id, status: 'open', title: 'Desk', created_at: '', updated_at: '' });
            if (loseResponse) reject(new TypeError('Lost create response'));
            else resolve(threads.get(id));
          },
        });
      });
    }
    if (path === '/desk/voice/ticket') {
      ticket();
      return { ticket: 'voice', expires_at: '2027-01-01T00:00:00Z' };
    }
    const id = path.split('/')[3];
    if (!threads.has(id)) throw new Error(path);
    if (path.endsWith('/turns')) {
      const input = JSON.parse(String(init?.body));
      turns.push({ id, input });
      const previous = events.get(id) ?? [];
      if (input.expected_seq === 0 && previous.length) {
        throw new DeskApiError('New messages', 409, 'DESK_CONVERSATION_CHANGED');
      }
      const user = deskEvent({
        seq: previous.length + 1,
        thread_id: id, id: 'user', kind: 'user_text', client_turn_id: input.client_turn_id, content: { text: input.text },
      });
      const reply = deskEvent({ thread_id: id, id: 'answer', seq: previous.length + 2, content: { text: 'Saved reply', reply_to: 'user' } });
      events.set(id, [...previous, user, reply]);
      if (loseTurn) {
        offline = true;
        throw new TypeError('Lost turn response');
      }
      return { user_event: user, assistant_event: reply, artifacts: [], proposals: [] };
    }
    if (offline) throw new TypeError('Offline');
    return { thread: threads.get(id), events: events.get(id) ?? [], has_more: false };
  });
  const features = capabilities({
    voice_enabled: true, ...(keyed && { idempotent_thread_creation: true }),
    ...(guarded && { first_thread_guard: true }),
  });
  const chat = <DeskSession api={createDeskApi(transport)} capabilities={features} />;
  const { rerender } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  await screen.findByLabelText('Message');
  return {
    creates, turns, ticket, threads, list, events,
    commit: (index: number, lose?: boolean) => act(async () => creates[index].commit(lose)),
    reopen: async () => {
      offline = false;
      rerender(<DeskDraftScope />);
      await act(async () => rerender(<DeskDraftScope>{chat}</DeskDraftScope>));
    },
    startDictation: async () => {
      click('Dictate');
      await waitFor(() => expect(creates).toHaveLength(1));
    },
  };
}

it('keeps edits in a reopened drawer when the previous dictation finishes creating the chat', async () => {
  const desk = await open();
  await desk.startDictation();
  await desk.reopen();
  write(next);
  await desk.commit(0);
  expect(field()).toHaveProperty('value', next);
  expect(desk.ticket).not.toHaveBeenCalled();
  expect(FakeWebSocket.instances).toHaveLength(0);
  await send();
  expect(desk.creates.map(item => item.body)).toEqual([{}]);
  expect(desk.turns).toEqual([{ id: desk.creates[0].id, input: expect.objectContaining({ text: next }) }]);
});

it('shares a pending legacy voice create with the first text and recovers its lost reply in the same chat', async () => {
  const desk = await open({ loseTurn: true });
  await desk.startDictation();
  await desk.reopen();
  write(original);
  await send();
  write(next);
  expect(desk.creates.map(item => item.body)).toEqual([{}]);
  await desk.commit(0);
  expect(desk.ticket).not.toHaveBeenCalled();
  expect(field()).toHaveProperty('value', next);
  expect(review()).toBeTruthy();
  await desk.reopen();
  expect(screen.getByText('Saved reply')).toBeTruthy();
  expect(field()).toHaveProperty('value', next);
  expect(review()).toBeNull();
  expect(desk.turns).toEqual([{ id: desk.creates[0].id, input: expect.objectContaining({ text: original }) }]);
});

it('restores both messages when an unresponsive first create times out while the drawer reopens', async () => {
  const desk = await open();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  write(original);
  await send();
  write(next);
  await desk.reopen();
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(desk.creates).toHaveLength(1);
  expect(desk.creates[0].signal?.aborted).toBe(true);
  expect(field()).toHaveProperty('value', next);
  // A late legacy commit can leave an empty server chat. It must not send
  // the restored copy or move the newer draft to that chat.
  await desk.commit(0);
  fireEvent.click(review()!);
  expect(screen.getByRole('dialog').textContent).toContain(original);
  expect(field()).toHaveProperty('value', next);
  expect(desk.turns).toHaveLength(0);
});

it('retries a committed first create with the same key after returning to a saved blank draft', async () => {
  const desk = await open({ keyed: true });
  write(original);
  await send();
  await desk.commit(0, true);
  expect(field()).toHaveProperty('value', original);
  expect(desk.creates).toHaveLength(1);
  expect(desk.turns).toHaveLength(0);
  const { id, body } = desk.creates[0];
  expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(body).toEqual({ client_thread_id: id });
  // Another device has pushed this chat off the recent page.
  const other = { ...desk.threads.get(id)!, id: crypto.randomUUID(), title: 'Other chat' };
  desk.threads.set(other.id, other);
  desk.list.mockReturnValue([other]);
  await desk.reopen();
  expect(screen.getByRole('combobox')).toHaveProperty('value', other.id);
  click('Resume draft');
  expect(await screen.findByDisplayValue(original)).toBeTruthy();
  await send();
  expect(desk.creates.map(item => item.body)).toEqual([body, body]);
  await desk.commit(1);
  expect([...desk.threads.keys()]).toEqual([id, other.id]);
  expect(desk.turns).toEqual([{ id, input: expect.objectContaining({ text: original }) }]);
});

it('binds a matching committed chat discovered on return before a second draft can start', async () => {
  const desk = await open({ keyed: true });
  write(original);
  await send();
  write(next);
  await desk.commit(0, true);
  await desk.reopen();
  const { id } = desk.creates[0];
  expect(screen.getByRole('combobox')).toHaveProperty('value', id);
  expect(field()).toHaveProperty('value', next);
  expect(screen.queryByRole('button', { name: 'Resume draft' })).toBeNull();
  expect(desk.turns).toHaveLength(0);
  fireEvent.click(review()!);
  expect(screen.getByRole('dialog').textContent).toContain(original);
  await act(async () => { fireEvent.click(document.querySelector('[data-desk-retry]')!); });
  expect(desk.creates).toHaveLength(1);
  expect(desk.turns).toEqual([{ id, input: expect.objectContaining({ text: original }) }]);
  expect(field()).toHaveProperty('value', next);
  expect(review()).toBeNull();
});

it.each(['delayed', 'lost'])('keeps the first instruction for review after a %s creation response and a remote turn', async kind => {
  const desk = await open({ keyed: true, guarded: true });
  write('Go ahead.');
  await send();
  const { id, body } = desk.creates[0];
  expect(body).toEqual({ client_thread_id: id, only_if_empty: true });
  if (kind === 'lost') {
    await desk.commit(0, true);
    expect(field()).toHaveProperty('value', 'Go ahead.');
    await send();
    expect(desk.creates[1].body).toEqual(body);
  }
  // Another device sees the committed thread before this tab gets its response.
  desk.events.set(id, [
    deskEvent({ thread_id: id, id: 'other', seq: 1, kind: 'user_text', content: { text: 'A different offer' } }),
    deskEvent({ thread_id: id, id: 'other-answer', seq: 2, content: { text: 'Latest offer', reply_to: 'other' } }),
  ]);
  await desk.commit(kind === 'lost' ? 1 : 0);
  expect(desk.turns).toHaveLength(1);
  expect(desk.turns[0].input.expected_seq).toBe(0);
  expect(await screen.findByText('Latest offer')).toBeTruthy();
  expect(field()).toHaveProperty('value', 'Go ahead.');
  expect(desk.events.get(id)).toHaveLength(2);
  await send();
  expect(desk.turns).toHaveLength(2);
  expect(desk.turns[1].input.expected_seq).toBeUndefined();
  expect(desk.turns[1].input.client_turn_id).toBe(desk.turns[0].input.client_turn_id);
  expect(await screen.findByText('Saved reply')).toBeTruthy();
  expect(desk.events.get(id)).toHaveLength(4);
});
