import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, clarification, compliantCost, deskEvent } from '../../__tests__/fixtures';
import { deskApi } from '../../api/deskApi';
import type { DeskEvent, DeskThread, DeskTurnInput } from '../../api/deskTypes';
import { MobileDeskShell } from '../MobileDeskShell';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => { vi.restoreAllMocks(); });

const text = 'What was my latest trade?';
const answer = 'Your last trade was for B30.';
const thread: DeskThread = { id: 'thread', status: 'open', title: 'Trading', created_at: '', updated_at: '' };
const write = (value: string) => fireEvent.change(screen.getByLabelText('Message'), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const visit = (tab: 'desk' | 'orders') => {
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
  fireEvent.click(screen.getByRole('link', { name: i18n.t(`desk:tabs.${tab}`) }));
};

async function openDesk() {
  vi.spyOn(deskApi, 'capabilities').mockResolvedValue(capabilities());
  vi.spyOn(deskApi.proposals, 'list').mockResolvedValue([]);
  vi.spyOn(deskApi.threads, 'list').mockResolvedValue([thread]);
  render(
    <MemoryRouter initialEntries={['/m/desk']}>
      <Routes><Route path="/m/*" element={<MobileDeskShell />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByLabelText('Message');
}

// First POST loses its response. The connection is still down for the
// reconciliation GET, then recovers while the user is checking Orders.
async function lostResponse(mode: 'type' | 'forwarded' | 'hiddenQuote' = 'type', pauseRetry?: Promise<void>) {
  const sent: DeskTurnInput[] = [];
  let history: DeskEvent[] = [];
  let disconnected = false;
  const question = (state?: DeskEvent['turn_state'], input = sent[0]) => deskEvent({
    thread_id: thread.id, id: 'q', seq: 1, turn_state: state,
    client_turn_id: input.client_turn_id, kind: input.mode === 'forwarded' ? 'user_forwarded' : 'user_text',
    content: { text: input.text, attached_untrusted_text: input.attached_untrusted_text },
  });
  const reply = deskEvent({
    thread_id: thread.id, id: 'a', seq: 2, content: { reply_to: 'q', text: answer },
  });
  vi.spyOn(deskApi.threads, 'events').mockImplementation(async () => {
    if (disconnected) throw new TypeError('offline');
    return history;
  });
  vi.spyOn(deskApi.threads, 'sendTurn').mockImplementation(async (_, input) => {
    sent.push(input);
    if (sent.length === 1) {
      disconnected = true;
      throw new TypeError('connection lost');
    }
    await pauseRetry;
    return { user_event: question(undefined, input), assistant_event: reply, artifacts: [], proposals: [], replayed: false };
  });
  await openDesk();
  if (mode !== 'type') {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const [quote, instruction] = screen.getAllByRole('textbox');
    fireEvent.change(quote, { target: { value: '100 MT B30' } });
    fireEvent.change(instruction, { target: { value: text } });
    if (mode === 'hiddenQuote') fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: true }));
  } else write(text);
  click('Send');
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue(text)).toBeTruthy();
  const reopen = async (saved: DeskEvent[]) => {
    visit('orders');
    history = saved;
    disconnected = false;
    visit('desk');
    await screen.findAllByRole('textbox');
  };
  return { sent, reopen, question, reply };
}

it.each(['running', 'completed', 'legacy'] as const)('consumes only the saved request when reopening a %s turn', async (state) => {
  const { sent, reopen, question, reply } = await lostResponse();
  const stored = question(state === 'legacy' ? undefined : state);
  await reopen(state === 'running' ? [stored] : [stored, reply]);
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveProperty('value', ''));
  expect(sent).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
});

it('keeps the original client ID across a remount with no saved turn', async () => {
  const { sent, reopen } = await lostResponse();
  await reopen([]);
  expect(screen.getByDisplayValue(text)).toBeTruthy();
  click('Send');
  await screen.findByText(answer);
  expect(sent[1]).toEqual(sent[0]);
});

function successfulSend() {
  return vi.spyOn(deskApi.threads, 'sendTurn').mockImplementation(async (_, input) => ({
    user_event: deskEvent({
      id: 'q', thread_id: thread.id, seq: 2, kind: 'user_text', content: { text: input.text },
      client_turn_id: input.client_turn_id,
    }),
    assistant_event: deskEvent({ id: 'a', thread_id: thread.id, seq: 3, content: { reply_to: 'q', text: answer } }),
    artifacts: [], proposals: [], replayed: false,
  }));
}

it('does not restore a second draft when Send fires twice before the next render', async () => {
  vi.spyOn(deskApi.threads, 'events').mockResolvedValue([]);
  const send = successfulSend();
  await openDesk();
  write(text);
  const submit = screen.getByRole('button', { name: 'Send' });
  await act(async () => { submit.click(); submit.click(); });
  await screen.findByText(answer);
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
});

it('keeps the answered option selected when a clarification is double clicked', async () => {
  vi.spyOn(deskApi.threads, 'events').mockResolvedValue([
    deskEvent({ thread_id: thread.id, artifacts: [clarification()] }),
  ]);
  const send = successfulSend();
  await openDesk();
  const choice = screen.getByRole('button', { name: 'January 2027' });
  await act(async () => { choice.click(); choice.click(); });
  await screen.findByText(answer);
  expect(send).toHaveBeenCalledTimes(1);
  expect(choice.getAttribute('aria-pressed')).toEqual('true');
  expect(choice).toHaveProperty('disabled', true);
});

it('clears the restored instruction and quote together after Try again succeeds', async () => {
  const { sent, reopen, question } = await lostResponse('forwarded');
  await reopen([question('interrupted')]);
  click('Try again');
  await screen.findByText(answer);
  expect(sent[1]).toEqual(sent[0]);
  await waitFor(() => expect(screen.getAllByRole('textbox').map((field) => (field as HTMLTextAreaElement).value))
    .toEqual(['', '']));
});

it('leaves a hidden quote alone when history confirms a typed turn', async () => {
  const { sent, reopen, question, reply } = await lostResponse('hiddenQuote');
  expect(sent[0].attached_untrusted_text).toBeUndefined();
  await reopen([question('completed'), reply]);
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveProperty('value', ''));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
  expect(screen.getByDisplayValue('100 MT B30')).toBeTruthy();
});

it('keeps edits to a quote made while Try again is in flight and sends them with a new ID', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const { sent, reopen, question } = await lostResponse('forwarded', pending);
  await reopen([question('interrupted')]);
  click('Try again');
  await waitFor(() => expect(sent).toHaveLength(2));
  const edited = '200 MT B30';
  fireEvent.change(screen.getByDisplayValue('100 MT B30'), { target: { value: edited } });
  await act(async () => finish());
  await screen.findByText(answer);
  expect(screen.getByDisplayValue(edited)).toBeTruthy();
  click('Send');
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[2]).toMatchObject({ text, attached_untrusted_text: edited, mode: 'forwarded' });
  expect(sent[2].client_turn_id).not.toBe(sent[0].client_turn_id);
});

it('keeps a new draft even when the user deliberately types the original words again', async () => {
  const { sent, reopen, question } = await lostResponse();
  write('');
  write(text);
  await reopen([question('interrupted')]);
  click('Try again');
  await screen.findByText(answer);
  expect(screen.getByDisplayValue(text)).toBeTruthy();
  expect(sent[1]).toEqual(sent[0]);
  click('Send');
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[2].client_turn_id).not.toBe(sent[0].client_turn_id);
});

it('never matches identical history text to a restored submission with a different ID', async () => {
  const { sent, reopen, question, reply } = await lostResponse();
  await reopen([{ ...question('completed'), client_turn_id: 'older-id' }, reply]);
  expect(screen.getByDisplayValue(text)).toBeTruthy();
  click('Send');
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual(sent[0]);
});

it('sends an edited and then retyped draft with a new ID even before leaving the chat', async () => {
  const { sent } = await lostResponse();
  write('Actually, which supplier?');
  write(text);
  click('Send');
  await screen.findByText(answer);
  expect(sent[1].client_turn_id).not.toBe(sent[0].client_turn_id);
});

it.each(['retry', 'different card', 'composer'])('scopes card replies across tabs to the same action (%s)', async (next) => {
  const artifacts = [clarification(), { ...clarification(), artifact_id: 'second-card' }];
  vi.spyOn(deskApi.threads, 'events').mockResolvedValue([deskEvent({ thread_id: thread.id, artifacts })]);
  const send = vi.spyOn(deskApi.threads, 'sendTurn').mockRejectedValue(new Error('offline'));
  await openDesk();
  const name = 'January 2027';
  fireEvent.click(screen.getAllByRole('button', { name })[0]);
  await screen.findByRole('alert');
  visit('orders');
  visit('desk');
  await screen.findByLabelText('Message');
  expect(send).toHaveBeenCalledTimes(1);
  if (next === 'composer') {
    write(name);
    click('Send');
  } else fireEvent.click(screen.getAllByRole('button', { name })[next === 'retry' ? 0 : 1]);
  await screen.findByRole('alert');

  const [original, repeated] = send.mock.calls.map(([, input]) => input);
  expect(original.client_turn_id).toBeTruthy();
  expect(repeated.text).toEqual(original.text);
  expect(repeated.client_turn_id === original.client_turn_id).toBe(next === 'retry');
});

it('reuses a failed calculation ID until the assumptions are edited', async () => {
  vi.spyOn(deskApi.threads, 'events').mockResolvedValue([
    deskEvent({ thread_id: thread.id, artifacts: [compliantCost()] }),
  ]);
  const send = vi.spyOn(deskApi.threads, 'sendTurn').mockRejectedValue(new Error('offline'));
  await openDesk();
  click('Try different costs');
  const question = (screen.getByLabelText('Message') as HTMLTextAreaElement).value;
  expect(question).toContain('70.00');
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Try different costs' })).toBeNull();
  const calculate = async () => {
    click('Send');
    await screen.findByRole('alert');
  };
  await calculate();
  await calculate();
  write(question.replace('70.00', '80.00'));
  write(question);
  await calculate();
  const [original, unchanged, edited] = send.mock.calls.map(([, input]) => input);
  expect(unchanged).toEqual(original);
  expect(edited.text).toBe(original.text);
  expect(edited.client_turn_id).not.toBe(original.client_turn_id);
});
