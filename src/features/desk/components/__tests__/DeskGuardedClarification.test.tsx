import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { capabilities, clarification, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../../api/deskTypes';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => { vi.restoreAllMocks(); });

const thread = { id: crypto.randomUUID(), status: 'open', recent_history: true };
const otherFirst = { threads: [{ ...thread, id: crypto.randomUUID() }, thread] };
const list = '/desk/threads';
const base = list + '/' + thread.id;
const recent = base + '/events?recent=true&limit=100';
const full = base + '/events?limit=200';
const turns = base + '/turns';
const stale = new DeskApiError('Stale choice', 409, 'DESK_CLARIFICATION_STALE');
const card = { ...clarification(), artifact_id: 'ffffffff-5d14-4226-8168-1d24f93a92fa' };
const next = { ...clarification(), artifact_id: '85c77ad7-53e1-42f3-bc49-81d6615dd640',
  question: 'Which port?', options: ['Rotterdam', 'Singapore'] };

function pair(seq: number, question = 'Any bids?', prompt?: typeof card) {
  const user = deskEvent({ thread_id: thread.id, id: crypto.randomUUID(), seq,
    kind: 'user_text', turn_state: 'completed', content: { text: question } });
  const reply = prompt?.question ?? 'No bids.';
  const answer = deskEvent({ thread_id: thread.id, id: crypto.randomUUID(), seq: seq + 1,
    content: { text: reply, reply, reply_to: user.id }, artifacts: prompt ? [prompt] : [] });
  return [user, answer];
}
const start = pair(1, 'Compare Bio Methanol prices.', card);
const later = (from: number) => Array.from({ length: 12 }, (_, i) => pair(from + 2 * i)).flat();
const updated = [...start, ...later(3), ...pair(27, 'Where can I buy B30?', next)];
const history = (events: readonly DeskEvent[]) => ({ thread, events, has_earlier: false, has_more: false });
const guarded = {
  text: card.options[1], mode: 'type', client_turn_id: '00000000-5d14-8226-8168-1d24f93a92fa',
  clarification: { event_id: start[1].id, artifact_id: card.artifact_id, option_index: 1 },
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const field = () => screen.getByLabelText<HTMLTextAreaElement>('Message');

// Record the serialized requests, including any unexpected fallback POST.
async function open(events = start) {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce(history(events));
  const paths = () => transport.mock.calls.map(([path]) => path);
  const posts = (): DeskTurnInput[] => transport.mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => JSON.parse(init.body));
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ clarification_guard: true })} />);
  await screen.findByTestId('artifact-clarification');
  return { transport, paths, posts };
}

it('keeps the full guard and option ID on an explicit retry after an uncertain POST', async () => {
  const { transport, posts } = await open();
  transport.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(history([]));
  click(card.options[1]);
  await screen.findByRole('alert');
  expect(posts()).toEqual([guarded]);
  const [user_event, assistant_event] = pair(3, guarded.text);
  transport.mockResolvedValueOnce({ user_event: { ...user_event, client_turn_id: guarded.client_turn_id },
    assistant_event, artifacts: [], proposals: [] });
  click(card.options[1]);
  await screen.findByText('No bids.');
  expect(posts()).toEqual([guarded, guarded]);
});

it('restores the exact guarded option on a saved interrupted retry after newer turns', async () => {
  const interrupted = deskEvent({ thread_id: thread.id, id: crypto.randomUUID(), seq: 3, kind: 'user_text',
    client_turn_id: guarded.client_turn_id, turn_state: 'interrupted', content: { text: guarded.text } });
  const { transport, posts } = await open([...start, interrupted, ...later(4)]);
  transport.mockRejectedValueOnce(new Error('offline'));
  click(i18n.t('desk:clarification.retry', { answer: guarded.text }));
  await screen.findByRole('alert');
  expect(posts()).toEqual([guarded]);
});

it('rechecks the same chat on each stale choice even when another chat becomes newest', async () => {
  const { transport, paths, posts } = await open();
  const refusals = [[guarded.text, updated, 1], [next.options[0], [...updated, ...later(29)], 2]] as const;
  for (const [answer, events, draftCount] of refusals) {
    transport.mockRejectedValueOnce(stale).mockResolvedValueOnce(otherFirst).mockResolvedValueOnce(history(events));
    click(answer);
    await waitFor(() => expect(screen.getAllByText('Draft a reply')).toHaveLength(draftCount));
    expect(screen.getByText(i18n.t('desk:clarification.stale'))).toBeTruthy();
    expect(field().value).toBe('');
  }
  expect(paths()).toEqual([list, recent, turns, list, full, turns, list, full]);
  expect(posts()).toEqual([guarded, {
    text: next.options[0], mode: 'type', client_turn_id: '85c77ad7-53e1-82f3-bc49-81d6615dd640',
    clarification: { event_id: updated.at(-1)!.id, artifact_id: next.artifact_id, option_index: 0 },
  }]);
});

it('protects an edit while the choice is pending, then requires a fresh tap and Send', async () => {
  const { transport, posts } = await open();
  let reject!: (error: Error) => void;
  transport.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
    .mockResolvedValueOnce(otherFirst).mockResolvedValueOnce(history(updated));
  click(guarded.text);
  await waitFor(() => expect(posts()).toEqual([guarded]));
  fireEvent.change(field(), { target: { value: 'Keep my draft' } });
  await act(async () => reject(stale));
  await screen.findByText('Draft a reply');
  click('View question');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: guarded.text }));
  expect(screen.queryByText(i18n.t('desk:clarification.stale'))).toBeNull();
  expect(field().value).toBe('Keep my draft');
  expect(posts()).toEqual([guarded]);
  click(guarded.text);
  expect(screen.getByText(i18n.t('desk:clarification.busy'))).toBeTruthy();
  expect(field().value).toBe('Keep my draft');
  fireEvent.change(field(), { target: { value: '' } });
  click(guarded.text);
  const text = field().value;
  expect(text).toContain(card.question);
  expect(text).toContain(guarded.text);
  expect(document.activeElement).toBe(field());
  expect(posts()).toEqual([guarded]);
  const [user_event, assistant_event] = pair(29, text);
  transport.mockResolvedValueOnce({ user_event, assistant_event, artifacts: [], proposals: [] });
  await act(async () => { click('Send'); });
  expect(posts()).toEqual([guarded, { text, mode: 'type',
    client_turn_id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/) }]);
});

it('retries a failed refresh as a read and keeps the draft', async () => {
  const { transport, paths, posts } = await open();
  transport.mockRejectedValueOnce(stale).mockResolvedValueOnce(otherFirst).mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(otherFirst).mockResolvedValueOnce(history(updated));
  fireEvent.change(field(), { target: { value: 'Keep my draft' } });
  click(guarded.text);
  await screen.findByText(i18n.t('desk:session.loadError'));
  expect(screen.queryByRole('button', { name: guarded.text })).toBeNull();
  click('Try again');
  await screen.findByText('Draft a reply');
  expect(paths()).toEqual([list, recent, turns, list, full, list, full]);
  expect(posts()).toEqual([guarded]);
  expect(field().value).toBe('Keep my draft');
});

it('ignores a stale refusal delivered after a change of sign-in', async () => {
  const { transport, paths, posts } = await open();
  let reject!: (error: Error) => void;
  transport.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  click(guarded.text);
  await waitFor(() => expect(posts()).toEqual([guarded]));
  vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  await act(async () => reject(stale));
  expect(paths()).toEqual([list, recent, turns]);
  expect(field().value).toBe('');
});

it('shows the answer from the other tab and keeps a separate draft without offering to send again', async () => {
  const { transport, paths, posts } = await open();
  const [winner, reply] = pair(3, card.options[0]);
  winner.client_turn_id = 'ffffffff-5d14-8226-8168-1d24f93a92fa';
  winner.content.clarification = { ...guarded.clarification, option_index: 0 };
  let reject!: (error: Error) => void;
  transport.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
    .mockResolvedValueOnce(otherFirst).mockResolvedValueOnce(history([...start, winner, reply]));
  click(guarded.text);
  await waitFor(() => expect(posts()).toEqual([guarded]));
  fireEvent.change(field(), { target: { value: 'Keep my freight question.' } });
  await act(async () => reject(stale));
  const notice = await screen.findByText(i18n.t('desk:clarification.answered'));
  expect(notice.getAttribute('role')).toBe('status');
  card.options.forEach((name, index) => {
    const button = screen.getByRole('button', { name });
    expect(button.getAttribute('aria-pressed')).toBe(String(index === 0));
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
  });
  for (const name of ['View question', 'Try again']) expect(screen.queryByRole('button', { name })).toBeNull();
  expect(field().value).toBe('Keep my freight question.');
  expect(paths()).toEqual([list, recent, turns, list, full]);
  expect(posts()).toEqual([guarded]);
});

it('can retry a saved interrupted choice after the other option lost a race', async () => {
  const { transport, posts } = await open();
  const [saved, done] = pair(3, card.options[0]);
  saved.turn_state = 'interrupted';
  saved.client_turn_id = 'ffffffff-5d14-8226-8168-1d24f93a92fa';
  saved.content.clarification = { ...guarded.clarification, option_index: 0 };
  transport.mockRejectedValueOnce(stale).mockResolvedValueOnce(otherFirst)
    .mockResolvedValueOnce(history([...start, saved]));
  click(guarded.text);
  await screen.findByText(i18n.t('desk:clarification.stale'));
  expect(posts()).toEqual([guarded]);
  expect(screen.queryByText(i18n.t('desk:clarification.answered'))).toBeNull();
  const retry = i18n.t('desk:clarification.retry', { answer: card.options[0] });
  expect(screen.getByRole('button', { name: retry })).toHaveProperty('disabled', false);
  transport.mockResolvedValueOnce({ user_event: { ...saved, turn_state: 'completed' },
    assistant_event: done, artifacts: [], proposals: [] });
  click('Try again');
  await screen.findByText('No bids.');
  expect(posts()).toEqual([guarded, { text: card.options[0], mode: 'type',
    client_turn_id: saved.client_turn_id, clarification: saved.content.clarification }]);
});
