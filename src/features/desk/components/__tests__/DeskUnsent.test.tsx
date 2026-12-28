import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../../api/deskTypes';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const thread = { id: 'thread-1', status: 'open', recent_history: true };
const original = 'Check the Singapore offer.';
const quote = 'Private offer for 500 MT of B30';
const next = 'What about Rotterdam?';
const nextQuote = 'Another offer for 300 MT of B24';
const notice = () => document.querySelector<HTMLButtonElement>('[data-desk-unsent]');
const write = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function failWhileEditing(forwarded: boolean) {
  let fail!: (error: Error) => void;
  const pending = new Promise<never>((_, reject) => { fail = reject; });
  const sent: DeskTurnInput[] = [];
  let saved: DeskEvent[] = [];
  const user = (input: DeskTurnInput) => deskEvent({
    id: 'q', kind: forwarded ? 'user_forwarded' : 'user_text', client_turn_id: input.client_turn_id,
    content: { text: input.text, attached_untrusted_text: input.attached_untrusted_text },
  });
  const reply = deskEvent({ id: 'a', seq: 2, content: { reply_to: 'q', text: 'Offer checked.' } });
  const transport = vi.fn().mockImplementation(async (path, init) => {
    if (!init?.method && path.endsWith('/threads')) return { threads: [thread] };
    if (!init?.method && path.includes('/events?')) {
      // The original turn may have fallen outside the recent window on reopen.
      return { thread, events: path.includes('recent=true') ? [] : saved, has_earlier: false, has_more: false };
    }
    const input = JSON.parse(init.body);
    sent.push(input);
    if (sent.length === 1) return pending;
    return { user_event: user(input), assistant_event: reply, artifacts: [], proposals: [] };
  });
  const chat = <DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />;
  const { rerender } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  await screen.findByLabelText('Message');
  if (forwarded) {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    write('Paste the forwarded message', quote);
  }
  const field = forwarded ? 'Your request (optional)' : 'Message';
  write(field, original);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(screen.getByLabelText(field)).toHaveProperty('value', '');
  expect(notice()).toBeNull();
  write(field, next);
  if (forwarded) write('Paste the forwarded message', nextQuote);
  await act(async () => fail(new DeskApiError('Unavailable', 503, null)));
  expect(transport.mock.calls.at(-1)?.[0]).toContain('/events?');
  expect(notice()).toBeTruthy();
  expect(screen.getByDisplayValue(next)).toBeTruthy();
  const reopen = async (accepted = false) => {
    rerender(<DeskDraftScope />);
    if (accepted) saved = [user(sent[0]), reply];
    rerender(<DeskDraftScope>{chat}</DeskDraftScope>);
    await screen.findByDisplayValue(next);
  };
  return { sent, reopen };
}

function review() {
  fireEvent.click(notice()!);
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain(original);
  return dialog;
}

it.each(['type', 'forwarded'] as const)('retries the original %s turn once without changing the next draft', async (mode) => {
  const { sent, reopen } = await failWhileEditing(mode === 'forwarded');
  if (mode === 'forwarded') await reopen();
  expect(screen.queryByText(quote)).toBeNull();
  const dialog = review();
  if (mode === 'forwarded') {
    const attachment = dialog.querySelector('details');
    expect(attachment).toHaveProperty('open', false);
    expect(attachment?.textContent).toContain(quote);
  }
  expect(sent).toHaveLength(1);
  expect(sent[0]).toEqual({
    mode, text: original, client_turn_id: expect.stringMatching(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i),
    ...(mode === 'forwarded' ? { attached_untrusted_text: quote } : {}),
  });
  const retry = dialog.querySelector<HTMLButtonElement>('[data-desk-retry]')!;
  await act(async () => { retry.click(); retry.click(); });
  await screen.findByText('Offer checked.');
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(notice()).toBeNull();
  expect(screen.getByDisplayValue(next)).toBeTruthy();
  if (mode === 'forwarded') expect(screen.getByDisplayValue(nextQuote)).toBeTruthy();
});

it('dismisses only the earlier message without sending anything', async () => {
  const { sent, reopen } = await failWhileEditing(false);
  fireEvent.click(review().querySelector('[data-desk-dismiss]')!);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(notice()).toBeNull();
  await reopen();
  expect(notice()).toBeNull();
  expect(sent).toHaveLength(1);
});

it('clears the notice when history confirms delivery and leaves the follow-up alone', async () => {
  const { sent, reopen } = await failWhileEditing(false);
  // A passive cleanup can leave a second, stale review action for a frame.
  let offeredRetry = false;
  const observer = new MutationObserver(() => {
    if (notice() && screen.queryByText('Offer checked.')) offeredRetry = true;
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    await reopen(true);
    await screen.findByText('Offer checked.');
  } finally {
    observer.disconnect();
  }
  expect(offeredRetry).toBe(false);
  expect(notice()).toBeNull();
  expect(screen.getByDisplayValue(next)).toBeTruthy();
  expect(sent).toHaveLength(1);
});

it('resumes both messages if first chat creation failed and another chat has since appeared', async () => {
  let reject!: (error: Error) => void;
  const create = new Promise<never>((_, fail) => { reject = fail; });
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads: [] }).mockReturnValueOnce(create)
    .mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events: [], has_earlier: false, has_more: false })
    .mockResolvedValueOnce({ threads: [thread] });
  const chat = <DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />;
  const { rerender } = render(<DeskDraftScope>{chat}</DeskDraftScope>);
  await screen.findByLabelText('Message');
  write('Message', original);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  write('Message', next);
  await act(async () => reject(new TypeError('Lost connection')));
  expect(notice()).toBeTruthy();
  rerender(<DeskDraftScope />);
  rerender(<DeskDraftScope>{chat}</DeskDraftScope>);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume draft' }));
  expect(await screen.findByDisplayValue(next)).toBeTruthy();
  expect(review().textContent).toContain(original);
  expect(transport.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('reviews consecutive failed messages separately and keeps keyboard focus inside the new review', async () => {
  const attempts: Array<(reason: Error) => void> = [];
  const transport = vi.fn().mockImplementation(async (path) => {
    if (path.endsWith('/threads')) return { threads: [thread] };
    if (path.includes('/events?')) return { thread, events: [], has_earlier: false, has_more: false };
    return new Promise((_, reject) => attempts.push(reject));
  });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByLabelText('Message');
  write('Message', original);
  for (const text of [next, 'Compare total costs']) {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(attempts).toHaveLength(1));
    write('Message', text);
    await act(async () => attempts.shift()!(new TypeError('offline')));
    // A transport error can still be checking whether the turn was saved.
    // Start the next message only when the composer accepts another send.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false));
    expect(notice()).toBeTruthy();
  }
  const first = review();
  expect(screen.getByRole('dialog', { name: 'Unanswered message 1 of 2' })).toBe(first);
  fireEvent.click(screen.getByRole('button', { name: 'Next message' }));
  const second = screen.getByRole('dialog', { name: 'Unanswered message 2 of 2' });
  expect(second.textContent).toContain(next);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(second.querySelector('[data-desk-dismiss]')!);
  expect(screen.getByDisplayValue('Compare total costs')).toBeTruthy();
  const remaining = review();
  expect(screen.getByRole('dialog', { name: 'Review unanswered message' })).toBe(remaining);
  expect(remaining.textContent).not.toContain(next);
});
