import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { deskLiveStore } from '../../liveUpdates';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => { vi.restoreAllMocks(); });

const old = { id: 'old', title: 'Older quotes', status: 'open', created_at: '', updated_at: '' };
const latest = { ...old, id: 'latest', title: 'Latest quotes' };
const archived = { ...old, status: 'archived' };
const first = { thread: latest, events: [] };
const earlier = {
  thread: old,
  events: [deskEvent({ thread_id: old.id, content: { text: 'Original conversation' } })],
};
const recent = Array.from({ length: 50 }, (_, index) => (
  index ? { ...latest, title: 'Chat ' + index, id: String(index) } : latest
));
const select = () => screen.getByRole('combobox', { name: i18n.t('desk:session.chatHistory') });
const choose = (id: string) => fireEvent.change(select(), { target: { value: id } });
const draft = 'Keep this with my original chat';
const read = { cache: 'no-store', signal: expect.objectContaining({ aborted: false }) };
const list = ['/desk/threads', read];
const historyOf = (id: string) => [`/desk/threads/${id}/events?limit=200`, read];

it('offers a draft outside the recent page without changing the default chat or fetching the draft early', async () => {
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads: [old] }).mockResolvedValueOnce(earlier)
    .mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(first);
  const chat = <DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />;
  const { rerender } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: draft } });
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
  const quote = 'Private quote at 750 USD/mt';
  fireEvent.change(screen.getByLabelText(i18n.t('desk:composer.forwardedLabel')), { target: { value: quote } });
  rerender(<DeskDraftScope />);
  rerender(<DeskDraftScope>{chat}</DeskDraftScope>);

  expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
  expect(select()).toHaveProperty('value', latest.id);
  expect(transport.mock.calls.slice(2)).toEqual([list, historyOf(latest.id)]);
  expect(document.body.textContent).not.toContain(draft);
  expect(document.body.textContent).not.toContain(quote);
  const resume = i18n.t('desk:session.resumeDraft');
  expect(screen.getByRole('option', { name: resume })).toHaveProperty('value', old.id);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: quote } });
  expect(screen.getByText(i18n.t('desk:session.noMatches'))).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: resume } });
  transport.mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(earlier);
  fireEvent.click(screen.getByTitle(resume));
  await screen.findByDisplayValue(quote);
  expect(screen.getByDisplayValue(draft)).toBeTruthy();
  expect(select()).toHaveProperty('value', old.id);
  expect(transport.mock.calls.slice(4)).toEqual([list, historyOf(old.id)]);
  expect(screen.queryByRole('option', { name: resume })).toBeNull();

  transport.mockResolvedValueOnce({ threads: recent });
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
  expect(select()).toHaveProperty('value', '');
  expect(screen.getByRole('option', { name: resume })).toHaveProperty('value', old.id);
  expect(transport.mock.calls.slice(6)).toEqual([list]);
});

async function switchWithSlowHistory() {
  // In the expanded panel the library list has a height. The native select is hidden.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  const threads = [latest, old, { ...old, id: 'third', title: 'Third chat' }];
  let finish!: (value: typeof earlier) => void;
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads }).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ threads }).mockImplementationOnce(() => new Promise((done) => { finish = done; }));
  const api = createDeskApi(transport);
  const chat = (client: typeof api) => <><button>Outside</button><DeskSession api={client} capabilities={capabilities()} /></>;
  const { rerender } = render(chat(api));
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: draft } });
  const row = screen.getByTitle(old.title);
  row.focus();
  await act(async () => { row.click(); });
  return {
    transport,
    release: () => act(async () => finish(earlier)),
    replaceApi: (client: typeof api) => rerender(chat(client)),
  };
}

it('keeps keyboard navigation in the library during a slow switch, then respects the next focus choice', async () => {
  const { transport, release } = await switchWithSlowHistory();
  expect(screen.queryByLabelText('Message')).toBeNull();
  expect(screen.queryByDisplayValue(draft)).toBeNull();
  expect(document.activeElement).toBe(screen.getByTitle(old.title));
  const next = screen.getByTitle('Third chat');
  expect(next.getAttribute('aria-disabled')).toBe('true');
  next.focus();
  fireEvent.click(next);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(transport).toHaveBeenCalledTimes(4);
  await release();
  expect(document.activeElement).toBe(next);
  expect(next.hasAttribute('aria-disabled')).toBe(false);
  expect(screen.getByText('Original conversation')).toBeTruthy();
  expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
});

it('does not recapture focus from outside the Desk when the selected history arrives', async () => {
  const { release } = await switchWithSlowHistory();
  const outside = screen.getByText('Outside');
  outside.focus();
  await release();
  expect(document.activeElement).toBe(outside);
});

it('hides the prior library on identity change during navigation', async () => {
  const { release } = await switchWithSlowHistory();
  vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  act(() => { window.dispatchEvent(new Event(auth.AUTH_IDENTITY_CHANGED_EVENT)); });
  expect(screen.queryByTitle(old.title)).toBeNull();
  await release();
  expect(screen.queryByText('Original conversation')).toBeNull();
  expect(screen.queryByLabelText('Message')).toBeNull();
});

it('does not carry a pending library or stale response into a replacement API', async () => {
  const { release, replaceApi } = await switchWithSlowHistory();
  const transport = vi.fn().mockImplementation(() => new Promise(() => {}));
  replaceApi(createDeskApi(transport));
  expect(screen.queryByTitle(old.title)).toBeNull();
  await release();
  expect(screen.queryByText('Original conversation')).toBeNull();
  expect(screen.queryByLabelText('Message')).toBeNull();
  expect(transport).toHaveBeenCalledExactlyOnceWith('/desk/threads', read);
});

it('focuses the blank composer after choosing a new chat from the library', async () => {
  const threads = [latest, old, { ...old, id: 'third', title: 'Third chat' }];
  const transport = vi.fn().mockResolvedValueOnce({ threads }).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ threads });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const newChat = await screen.findByRole('button', { name: 'New chat' });
  newChat.focus();
  fireEvent.click(newChat);
  const field = await screen.findByLabelText('Message');
  expect(document.activeElement).toBe(field);
  expect(field).toHaveProperty('value', '');
});

// During a tab switch another device moves the current thread off the first page.
async function leaveChat() {
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads: [latest, old] }).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ threads: [latest, old] }).mockResolvedValueOnce(earlier);
  const chat = <DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />;
  const { rerender } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  await screen.findByLabelText('Message');
  choose(old.id);
  await screen.findByText('Original conversation');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: draft } });
  rerender(<DeskDraftScope />);
  return { transport, reopen: () => rerender(<DeskDraftScope>{chat}</DeskDraftScope>) };
}

it('recovers the selected chat and its draft outside the latest page with one history read', async () => {
  const { transport, reopen } = await leaveChat();
  transport.mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(earlier);
  reopen();
  expect(await screen.findByDisplayValue(draft)).toBeTruthy();
  expect(select()).toHaveProperty('value', old.id);
  expect(screen.getByText('Original conversation')).toBeTruthy();
  expect(transport.mock.calls.slice(4)).toEqual([list, historyOf(old.id)]);
  transport.mockResolvedValueOnce({
    user_event: deskEvent({ id: 'sent', seq: 2, thread_id: old.id, kind: 'user_text' }),
    assistant_event: deskEvent({ id: 'answer', seq: 3, thread_id: old.id, content: { reply: 'Answer in original chat' } }),
    artifacts: [], proposals: [],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Answer in original chat');
  expect(transport.mock.calls.slice(6).map(([path]) => path)).toEqual(['/desk/threads/old/turns']);
});

it.each(['archived', 'missing', 'archived during load'])('offers a way out of a chat that is %s', async (reason) => {
  const { transport, reopen } = await leaveChat();
  if (reason === 'archived') transport.mockResolvedValueOnce({ threads: [archived, latest] });
  else if (reason === 'missing') transport.mockResolvedValueOnce({ threads: recent })
    .mockRejectedValueOnce(new DeskApiError('No thread', 404, 'THREAD_NOT_FOUND'));
  else transport.mockResolvedValueOnce({ threads: [old, latest] })
    .mockResolvedValueOnce({ ...earlier, thread: archived });
  reopen();
  await screen.findByRole('alert');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText('Original conversation')).toBeNull();
  expect(select()).toHaveProperty('value', '');
  expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
  transport.mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(first);
  choose(latest.id);
  expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
  expect(select()).toHaveProperty('value', latest.id);
  expect(screen.queryByRole('option', { name: i18n.t('desk:session.resumeDraft') })).toBeNull();
  expect(transport.mock.calls.every(([, init]) => !init?.method)).toBe(true);
});

it('leaves an unavailable chat without reviving its draft or creating another until send', async () => {
  const { transport, reopen } = await leaveChat();
  transport.mockResolvedValueOnce({ threads: [archived] }).mockResolvedValueOnce({ threads: [] });
  reopen();
  fireEvent.click(await screen.findByRole('button', { name: 'New chat' }));
  expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
  expect(transport.mock.calls.slice(4)).toEqual([list, list]);
});

it('offers the original draft again after a successful retry establishes the chat is open', async () => {
  const { transport, reopen } = await leaveChat();
  transport.mockResolvedValueOnce({ threads: recent })
    .mockRejectedValueOnce(new DeskApiError('No thread', 404, 'THREAD_NOT_FOUND'))
    .mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(earlier)
    .mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(first);
  reopen();
  await screen.findByRole('alert');
  expect(screen.queryByRole('option', { name: i18n.t('desk:session.resumeDraft') })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:actions.retry') }));
  await screen.findByDisplayValue(draft);
  choose(latest.id);
  expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
  expect(screen.getByRole('option', { name: i18n.t('desk:session.resumeDraft') })).toHaveProperty('value', old.id);
});

it.each(['offline', 'different chat'])('retries the same selection after receiving %s', async (failure) => {
  const { transport, reopen } = await leaveChat();
  transport.mockResolvedValueOnce({ threads: recent });
  if (failure === 'offline') transport.mockRejectedValueOnce(new TypeError('offline'));
  else transport.mockResolvedValueOnce({ ...earlier, thread: latest });
  reopen();
  await screen.findByRole('alert');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByText('Original conversation')).toBeNull();
  transport.mockResolvedValueOnce({ threads: recent }).mockResolvedValueOnce(earlier);
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:actions.retry') }));
  expect(await screen.findByDisplayValue(draft)).toBeTruthy();
  expect(select()).toHaveProperty('value', old.id);
  expect(transport.mock.calls.slice(6)).toEqual([list, historyOf(old.id)]);
});

it('drops an off-page history response when the sign-in changed during the request', async () => {
  const { transport, reopen } = await leaveChat();
  const next = auth.getAuthGeneration() + 1;
  let resolve!: (value: typeof earlier) => void;
  transport.mockResolvedValueOnce({ threads: recent })
    .mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  await act(async () => reopen());
  vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(next);
  await act(async () => resolve(earlier));
  expect(screen.queryByText('Original conversation')).toBeNull();
  expect(screen.queryByDisplayValue(draft)).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('opens a linked alert once and resumes recent reads after an explicit chat switch', async () => {
  const original = window.location.href;
  try {
    const threads = [latest, old].map((item) => ({ ...item, recent_history: true }));
    window.history.replaceState(null, '', '/m/desk?event=alert');
    deskLiveStore.addFeedEvents([deskEvent({ thread_id: 'feed', id: 'alert', kind: 'proactive_card' })]);
    const transport = vi.fn().mockResolvedValueOnce({ threads }).mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ threads }).mockResolvedValueOnce({ ...earlier, has_more: false, has_earlier: false });
    render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
    await screen.findByLabelText('Message');
    expect(document.querySelector('[data-linked="true"]')).toBeTruthy();
    choose(old.id);
    await screen.findByText('Original conversation');
    expect(document.querySelector('[data-linked="true"]')).toBeNull();
    expect(transport.mock.calls.map(([path]) => path)).toEqual([
      '/desk/threads', '/desk/threads/latest/events?limit=200',
      '/desk/threads', '/desk/threads/old/events?recent=true&limit=100',
    ]);
  } finally {
    deskLiveStore.clear();
    window.history.replaceState(null, '', original);
  }
});
