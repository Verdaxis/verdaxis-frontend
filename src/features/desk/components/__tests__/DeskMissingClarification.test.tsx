import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, clarification, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskTurnInput } from '../../api/deskTypes';
import { DeskReloadOwner, rememberPendingTurn } from '../../hooks/pendingTurn';
import { DeskSession } from '../DeskSession';

const thread = { id: crypto.randomUUID(), status: 'open', recent_history: true };
const owner = { id: JSON.stringify(['one', 'org', 'BUYER', null]), active: true };
const card = { ...clarification(), artifact_id: 'ffffffff-5d14-4226-8168-1d24f93a92fa' };
const choiceId = '00000000-5d14-8226-8168-1d24f93a92fa'; // option 1
const entry = history.state;
const field = () => screen.getByLabelText<HTMLTextAreaElement>('Message');
const button = (name: string) => screen.getByRole('button', { name });

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  history.replaceState(entry, '');
});

function pair(seq: number, text = 'Any bids?', client_turn_id: string = crypto.randomUUID()) {
  const user = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq, kind: 'user_text',
    client_turn_id, turn_state: 'completed', content: { text } });
  const answer = deskEvent({ id: crypto.randomUUID(), thread_id: thread.id, seq: seq + 1,
    content: { reply_to: user.id, text: seq === 1 ? 'One detail first.' : 'No bids.' },
    artifacts: seq === 1 ? [card] : [] });
  return [user, answer];
}

async function reload(id = choiceId, stale = false) {
  vi.useFakeTimers();
  rememberPendingTurn(owner.id, thread.id, id);
  vi.stubGlobal('performance', Object.create(performance, {
    timeOrigin: { value: Date.now() + 10 },
    getEntriesByType: { value: () => [{ type: 'reload' }] },
  }));

  // The first 25 conversational events exclude only the parent from model history.
  // A superseded interruption at 3 has no live attempt or last-message retry.
  const events = [...pair(1, 'Compare offers'), { ...pair(3)[0], turn_state: 'interrupted' as const }];
  for (let seq = 4; seq <= 24; seq += 2) events.push(...pair(seq));
  const posts: DeskTurnInput[] = [];
  const path = '/desk/threads/' + thread.id;
  const transport = vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
    if (url === '/desk/threads') return { threads: [thread] };
    if (url === path + '/events?limit=200') return { thread, events, has_more: false };
    if (url === path + '/events?recent=true&limit=100') return { thread, events, has_earlier: false, has_more: false };
    if (url === path + '/events?after_seq=25&limit=200') return { thread, events: [], has_more: false };
    if (url !== path + '/turns' || init.method !== 'POST') throw new Error(url);
    const input: DeskTurnInput = JSON.parse(String(init.body));
    posts.push(input);
    if (input.client_turn_id === choiceId) {
      expect(input.clarification).toEqual({ event_id: events[1].id, artifact_id: card.artifact_id, option_index: 1 });
      if (stale) throw new DeskApiError('stale', 409, 'DESK_CLARIFICATION_STALE');
    }
    const [user_event, assistant_event] = pair(26, input.text, input.client_turn_id);
    return { user_event, assistant_event, artifacts: [], proposals: [], replayed: false };
  });
  await act(async () => {
    render(<DeskReloadOwner.Provider value={owner}>
      <DeskSession api={createDeskApi(transport)} capabilities={capabilities({ clarification_guard: true })} />
    </DeskReloadOwner.Provider>);
  });
  expect(screen.getByText('Draft a reply')).toBeTruthy();
  for (const delay of [1000, 2000, 4000]) await act(() => vi.advanceTimersByTimeAsync(delay));
  expect(transport.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(3).fill(path + '/events?after_seq=25&limit=200'));
  expect(button('Check message status')).toBeTruthy();
  expect(posts).toEqual([]);
  return posts;
}

async function submit(posts: DeskTurnInput[]) {
  const previous = [...posts];
  const text = field().value;
  expect(button('Send')).toHaveProperty('disabled', false);
  await act(async () => { fireEvent.click(button('Send')); });
  expect(posts).toEqual([...previous, { text, mode: 'type',
    client_turn_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) }]);
  expect(field().value).toBe('');
}

it('allows an ordinary new message after the three empty checks', async () => {
  const posts = await reload();
  fireEvent.change(field(), { target: { value: 'Check availability only.' } });
  await submit(posts);
});

it.each([false, true])('retries only the missing option under its original ID after reload (stale %s)', async stale => {
  const posts = await reload(choiceId, stale);
  const retry = button(i18n.t('desk:clarification.retry', { answer: card.options[1] }));
  expect(button(card.options[0])).toBeTruthy();
  await act(async () => { fireEvent.click(retry); });
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ client_turn_id: choiceId, mode: 'type', text: card.options[1],
    clarification: { artifact_id: card.artifact_id, option_index: 1 } });
  expect(field().value).toBe('');
  if (!stale) {
    expect(button(card.options[1])).toHaveProperty('disabled', true);
    return;
  }
  expect(screen.getByText(i18n.t('desk:clarification.stale'))).toBeTruthy();
  fireEvent.click(button(card.options[1]));
  expect(field().value).toContain(card.question);
  expect(field().value).toContain(card.options[1]);
  expect(document.activeElement).toBe(field());
  expect(posts).toHaveLength(1);
  await submit(posts);
});

it('does not relax the draft guard for an unrelated missing typed message', async () => {
  const posts = await reload(crypto.randomUUID());
  fireEvent.click(button(card.options[1]));
  expect(field().value).toBe('');
  expect(posts).toEqual([]);
});
