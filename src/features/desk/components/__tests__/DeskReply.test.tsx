import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { FakeWebSocket, installVoiceFakes, restoreVoiceFakes } from '../../voice/__tests__/voiceFakes';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const thread = { id: 'thread-1', status: 'open' };
const user = deskEvent({ id: 'q', thread_id: thread.id, seq: 1, kind: 'user_text', content: { text: 'Any trades?' } });
// The turn POST, including replay, returns reply. Only the history GET adds text.
const response = {
  user_event: user,
  assistant_event: {
    ...deskEvent({ id: 'a', thread_id: thread.id, seq: 2 }),
    content: { reply_to: user.id, reply: 'No trades this week.' },
  },
  artifacts: [],
  proposals: [],
};

async function submit() {
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: user.content.text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

function holdTurn() {
  let finish!: (body: unknown) => void;
  let fail!: (error: Error) => void;
  const pending = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  return { pending, finish, fail };
}

const quote = 'Private supplier quote for 300 MT';

async function submitQuestion(mode: 'type' | 'dictate' | 'forwarded') {
  if (mode === 'type') return submit();
  if (mode === 'forwarded') {
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    fireEvent.change(screen.getByLabelText('Paste the forwarded message'), { target: { value: quote } });
    fireEvent.change(screen.getByLabelText('Your request (optional)'), { target: { value: user.content.text } });
  } else {
    installVoiceFakes();
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Dictate' }));
      await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
      const socket = FakeWebSocket.last();
      act(() => {
        socket.open();
        socket.serverJson({ type: 'transcript_in', text: user.content.text, final: true });
        socket.serverJson({ type: 'state', state: 'ended' });
      });
    } finally {
      restoreVoiceFakes();
    }
  }
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

it.each(['type', 'dictate', 'forwarded'] as const)('shows the pending %s question even after reopening empty history', async (mode) => {
  const { pending, finish } = holdTurn();
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/threads')) return { threads: [thread] };
    if (path.endsWith('/voice/ticket')) return { ticket: 'ticket', expires_at: '2026-12-04T10:00:00Z' };
    if (path.endsWith('/turns')) return pending;
    return { thread, events: [] };
  });
  const posts = () => transport.mock.calls.filter(([path]) => path.endsWith('/turns'));
  const session = <DeskSession api={createDeskApi(transport)} capabilities={capabilities({ voice_enabled: mode === 'dictate' })} />;
  const first = render(session);
  await submitQuestion(mode);
  await waitFor(() => expect(posts()).toHaveLength(1));
  const request = JSON.parse(posts()[0][1].body);
  expect(request).toMatchObject({ mode, text: user.content.text });
  if (mode === 'forwarded') expect(request.attached_untrusted_text).toBe(quote);

  const checkQuestion = async () => {
    const log = await screen.findByRole('log');
    const questions = log.querySelectorAll('[data-desk-pending]');
    expect(questions).toHaveLength(1);
    expect(questions[0].textContent).toContain(user.content.text);
    if (mode === 'dictate') expect(questions[0].textContent).toContain('Dictated');
    if (mode === 'forwarded') expect(questions[0].textContent).toContain('Forwarded message');
    expect(log.textContent).not.toContain(quote);
    expect(log.querySelector('[data-desk-event-id]')).toBeNull();
  };
  await checkQuestion();
  first.unmount();
  render(session);
  await checkQuestion();
  const kind = { type: 'user_text', dictate: 'user_voice', forwarded: 'user_forwarded' }[mode];
  const eventMode = mode === 'dictate' ? 'dictate' : 'type';
  await act(async () => {
    finish({
      ...response,
      user_event: { ...user, kind, mode: eventMode, client_turn_id: request.client_turn_id },
      assistant_event: { ...response.assistant_event, mode: eventMode },
    });
  });
  expect(await screen.findByText(response.assistant_event.content.reply)).toBeTruthy();
  expect(document.querySelector('[data-desk-pending]')).toBeNull();
  expect(screen.getAllByText(user.content.text!)).toHaveLength(1);
  expect(posts()).toHaveLength(1);
});

it('removes a failed pending question without overwriting the next draft', async () => {
  const { pending, fail } = holdTurn();
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events: [] }).mockReturnValueOnce(pending);
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await submit();
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
  expect(document.querySelector('[data-desk-pending]')?.textContent).toContain(user.content.text);
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Next question' } });
  await act(async () => { fail(new DeskApiError('Declined', 403, 'ACCESS_DENIED')); });
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(document.querySelector('[data-desk-pending]')).toBeNull();
  expect(screen.queryByText(user.content.text!)).toBeNull();
  expect(screen.getByDisplayValue('Next question')).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each([false, true])('shows the answer immediately with the Rust POST shape (replayed=%s)', async (replayed) => {
  const transport = vi.fn()
    .mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events: [] })
    .mockResolvedValueOnce({ ...response, replayed });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await submit();
  expect(await screen.findByText(response.assistant_event.content.reply)).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each([false, true])('keeps a pending answer across a tab change without sending the turn twice (keyed=%s)', async (keyed) => {
  const { pending, finish } = holdTurn();
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path.endsWith('/threads')) return { threads: [thread] };
    if (path.endsWith('/turns')) return pending;
    const saved = keyed && sent() ? { ...user, client_turn_id: JSON.parse(transport.mock.calls[2][1].body).client_turn_id } : user;
    return { thread, events: sent() ? [saved] : [] };
  });
  const sent = () => transport.mock.calls.filter(([path]) => path.endsWith('/turns')).length;
  const api = createDeskApi(transport);
  const session = <DeskSession api={api} capabilities={capabilities()} />;
  const first = render(session);
  await submit();
  await waitFor(() => expect(sent()).toBe(1));
  first.unmount();
  render(session);
  expect(await screen.findByText(user.content.text!)).toBeTruthy();
  expect(document.querySelector('[data-desk-pending]')).toBeNull();
  expect(screen.getAllByText(user.content.text!)).toHaveLength(1);
  await act(async () => { finish(response); });
  expect(await screen.findByText(response.assistant_event.content.reply)).toBeTruthy();
  expect(screen.getAllByText(user.content.text!)).toHaveLength(1);
  expect(sent()).toBe(1);
});

const clientId = '22222222-2222-4222-8222-222222222222';
const running = { ...user, turn_state: 'running', client_turn_id: clientId };
const stopped = { ...running, turn_state: 'interrupted' };

it('recovers a running turn after a fresh load, ignoring unrelated replies and a failed read', async () => {
  vi.useFakeTimers();
  try {
    const other = deskEvent({ id: 'other', seq: 2, content: { text: 'Other answer', reply_to: 'voice' } });
    const { content } = response.assistant_event;
    const answer = { ...response.assistant_event, seq: 3, content: { ...content, text: content.reply } };
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [running, other] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ thread, events: [{ ...running, turn_state: 'completed' }, other, answer] });
    await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
    expect(screen.getByText('Other answer')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText(answer.content.reply)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(transport).toHaveBeenCalledTimes(4);
    for (const [path] of transport.mock.calls.slice(2)) expect(path).toMatch(/events\?after_seq=0&limit=200$/);
  } finally {
    vi.useRealTimers();
  }
});

it('retries an interrupted forwarded message only on request, keeping the same ID and the new draft', async () => {
  vi.useFakeTimers();
  try {
    const content = { text: 'Check this', attached_untrusted_text: 'Offer 100 MT' };
    const forwarded = { ...running, kind: 'user_forwarded', content };
    const { pending, finish } = holdTurn();
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [forwarded] })
      .mockResolvedValueOnce({ thread, events: [{ ...forwarded, turn_state: 'interrupted' }] })
      .mockReturnValueOnce(pending);
    await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Another question' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(transport).toHaveBeenCalledTimes(3);
    const retry = screen.getByRole('button', { name: 'Try again' });
    await act(async () => { retry.click(); retry.click(); });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(JSON.parse(transport.mock.calls[3][1].body)).toEqual({ ...content, mode: 'forwarded', client_turn_id: clientId });
    expect(screen.getAllByText(content.text)).toHaveLength(1);
    expect(document.querySelector('[data-desk-pending]')).toBeNull();
    await act(async () => { finish({ ...response, user_event: forwarded }); });
    expect(screen.getByText(response.assistant_event.content.reply)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Another question');
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [{ ...stopped, mode: 'call', kind: 'user_voice' }],
  [{ ...stopped, client_turn_id: null }],
  [stopped, response.assistant_event],
  [stopped, { ...user, id: 'later', seq: 2 }],
])('does not offer replay of a call, an unkeyed or a superseded message %#', async (...events) => {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] }).mockResolvedValueOnce({ thread, events });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await screen.findByLabelText('Message');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([
  new TypeError('response lost'),
  new DeskApiError('Timed out', 408, null),
  { user_event: {}, assistant_event: {}, artifacts: [], proposals: [] },
  { ...response, user_event: { ...user, thread_id: 'other-chat' } },
  { ...response, assistant_event: { ...response.assistant_event, kind: 'user_text' } },
  { ...response, assistant_event: { ...response.assistant_event, content: { reply_to: 'old', reply: 'Old answer' } } },
])('checks an ambiguous POST response against the saved client ID before restoring the draft %#', async failure => {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events: [] }).mockImplementationOnce(async () => {
      if (failure instanceof Error) throw failure;
      return failure;
    })
    .mockImplementationOnce(async () => {
      const input = JSON.parse(transport.mock.calls[2][1].body);
      return { thread, events: [
        { ...user, client_turn_id: input.client_turn_id, turn_state: 'completed' },
        { ...response.assistant_event, content: { reply_to: user.id, text: 'Recovered reply' } },
      ] };
    });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  await submit();
  expect(await screen.findByText('Recovered reply')).toBeTruthy();
  expect(screen.queryByText('Old answer')).toBeNull();
  expect(screen.queryByText(response.assistant_event.content.reply)).toBeNull();
  expect(transport.mock.calls.filter(([path]) => path.endsWith('/turns'))).toHaveLength(1);
  expect(transport).toHaveBeenCalledTimes(4);
  expect(transport.mock.calls[3][0]).toContain('/events?');
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByRole('alert')).toBeNull();
});

async function stalledTurn(mode: 'type' | 'forwarded') {
  const post = holdTurn();
  const prior = deskEvent({ id: 'prior', seq: 5 });
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events: [prior] }).mockReturnValueOnce(post.pending);
  await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
  if (mode === 'forwarded') {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    fireEvent.change(screen.getByLabelText('Paste the forwarded message'), { target: { value: quote } });
  }
  const label = mode === 'type' ? 'Message' : 'Your request (optional)';
  fireEvent.change(screen.getByLabelText(label), { target: { value: user.content.text } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
  const init = transport.mock.calls[2][1];
  const input = JSON.parse(init.body);
  const saved = { ...running, seq: 6, client_turn_id: input.client_turn_id };
  return { post, signal: init.signal as AbortSignal, saved, input, transport };
}

it('hands a stalled POST to reply polling once history shows the same running turn', async () => {
  vi.useFakeTimers();
  try {
    const { transport, saved, signal } = await stalledTurn('type');
    const completed = { ...saved, turn_state: 'completed' };
    const reply = deskEvent({ id: 'reply', seq: 7, content: { reply_to: saved.id, text: 'Answer after a stall' } });
    transport.mockResolvedValueOnce({ thread, events: [saved] }).mockResolvedValueOnce({ thread, events: [completed, reply] });
    await act(async () => { await vi.advanceTimersByTimeAsync(44_999); });
    expect(transport).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByText(i18n.t('desk:session.awaitingReply'))).toBeTruthy();
    expect(signal.aborted).toBe(false);
    expect(transport.mock.calls[3][0]).toContain('/events?after_seq=5');
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText('Answer after a stall')).toBeTruthy();
    expect(screen.getAllByText(user.content.text!)).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(250_000); });
    expect(signal.aborted).toBe(true);
    expect(transport).toHaveBeenCalledTimes(5);
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['hidden', 'offline'])('recovers a stalled POST if the tab was %s at the 45s check', async reason => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  try {
    const { transport, saved, signal, post } = await stalledTurn('type');
    const reply = deskEvent({ id: 'reply', seq: 7, content: { reply_to: saved.id, text: 'Saved while away' } });
    transport.mockResolvedValueOnce({ thread, events: [{ ...saved, turn_state: 'completed' }, reply] });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const field = screen.getByLabelText('Your request (optional)');
    const pasted = screen.getByLabelText('Paste the forwarded message');
    fireEvent.change(field, { target: { value: 'Compare this price' } });
    fireEvent.change(pasted, { target: { value: quote } });
    hidden.mockReturnValue(reason === 'hidden');
    online.mockReturnValue(reason !== 'offline');
    if (reason === 'hidden') document.dispatchEvent(new Event('visibilitychange'));
    else window.dispatchEvent(new Event('offline'));
    await act(async () => { await vi.advanceTimersByTimeAsync(46_000); });
    // Connectivity alone doesn't bring the trader back, and a visible
    // editor can still be offline. Neither event should consume the check.
    await act(async () => {
      if (reason === 'hidden') window.dispatchEvent(new Event('online'));
      else document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(transport).toHaveBeenCalledTimes(3);

    hidden.mockReturnValue(false);
    online.mockReturnValue(true);
    await act(async () => {
      if (reason === 'hidden') document.dispatchEvent(new Event('visibilitychange'));
      else window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
    });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(transport.mock.calls[3][0]).toContain('/events?after_seq=5');
    expect(signal.aborted).toBe(false);
    expect(screen.getByText('Saved while away')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
    await act(async () => {
      post.finish({ ...response, user_event: saved, assistant_event: { ...response.assistant_event, seq: 7 } });
    });
    expect(screen.getAllByText(user.content.text!)).toHaveLength(1);
    expect(screen.queryByText(response.assistant_event.content.reply)).toBeNull();
    expect(field).toHaveProperty('value', 'Compare this price');
    expect(pasted).toHaveProperty('value', quote);
    expect(transport).toHaveBeenCalledTimes(4);
  } finally {
    hidden.mockRestore();
    online.mockRestore();
    vi.useRealTimers();
  }
});

it.each(['after', 'before'])('recovers when connectivity returns %s the 45s history check fails', async timing => {
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  try {
    const { transport, saved, signal, post } = await stalledTurn('type');
    const probe = holdTurn();
    const reply = deskEvent({ id: 'reply', seq: 7, content: { reply_to: saved.id, text: 'Reply after reconnect' } });
    transport.mockReturnValueOnce(probe.pending)
      .mockResolvedValueOnce({ thread, events: [{ ...saved, turn_state: 'completed' }, reply] });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Next question' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(transport.mock.calls[3][0]).toContain('/events?after_seq=5');
    const checking = transport.mock.calls[3][1].signal;
    online.mockReturnValue(false);
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
      if (timing === 'after') probe.fail(new TypeError('Lost connection'));
    });
    expect(transport).toHaveBeenCalledTimes(4);

    online.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
    });
    if (timing === 'before') {
      // Reconnection can beat the failed GET's deadline. Keep the return
      // check queued without starting a second read alongside the first.
      if (!checking.aborted) expect(transport).toHaveBeenCalledTimes(4);
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      expect(checking.aborted).toBe(true);
    }
    expect(transport).toHaveBeenCalledTimes(5);
    expect(transport.mock.calls[4][0]).toBe(transport.mock.calls[3][0]);
    expect(signal.aborted).toBe(false);
    expect(screen.getByText('Reply after reconnect')).toBeTruthy();
    expect(screen.getByLabelText('Message')).toHaveProperty('value', 'Next question');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
    await act(async () => {
      post.finish({ ...response, user_event: saved, assistant_event: { ...response.assistant_event, seq: 7 } });
    });
    expect(screen.queryByText(response.assistant_event.content.reply)).toBeNull();
    expect(transport.mock.calls.filter(([path]) => path.endsWith('/turns'))).toHaveLength(1);
  } finally {
    online.mockRestore();
    vi.useRealTimers();
  }
});

it.each(['unrelated', 'denied'])('keeps a healthy POST without another read on reconnect when history is %s', async kind => {
  vi.useFakeTimers();
  try {
    const { transport, post, saved, signal } = await stalledTurn('type');
    if (kind === 'denied') transport.mockRejectedValueOnce(new DeskApiError('Unavailable', 403, null));
    else transport.mockResolvedValueOnce({ thread, events: [{ ...saved, client_turn_id: 'different-id' }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      window.dispatchEvent(new Event('offline'));
      online.mockReturnValue(true);
      window.dispatchEvent(new Event('online'));
      await act(async () => { await vi.advanceTimersByTimeAsync(165_000); });
    } finally {
      online.mockRestore();
    }
    expect(transport).toHaveBeenCalledTimes(4);
    expect(signal.aborted).toBe(false);
    expect(document.querySelector('[data-desk-pending]')).toBeTruthy();
    await act(async () => { post.finish({ ...response, user_event: saved, assistant_event: { ...response.assistant_event, seq: 7 } }); });
    expect(screen.getByText(response.assistant_event.content.reply)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('releases a forwarded draft with its original ID when both the POST and the checks ignore cancellation', async () => {
  vi.useFakeTimers();
  try {
    const { transport, input, post, signal } = await stalledTurn('forwarded');
    transport.mockReturnValue(new Promise(() => {}));
    await act(async () => { await vi.advanceTimersByTimeAsync(250_000); });
    expect(signal.aborted).toBe(true);
    expect(transport.mock.calls[3][1].signal.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(transport.mock.calls[4][1].signal.aborted).toBe(true);
    expect(screen.getByLabelText('Your request (optional)')).toHaveProperty('value', user.content.text);
    expect(screen.getByLabelText('Paste the forwarded message')).toHaveProperty('value', quote);
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => { post.finish(response); });
    expect(screen.queryByText(response.assistant_event.content.reply)).toBeNull();
    const posts = () => transport.mock.calls.filter(([path]) => path.endsWith('/turns'));
    expect(posts()).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(posts()[1][1].body)).toEqual(input);
  } finally {
    vi.useRealTimers();
  }
});

it('pauses recovery in a hidden tab, bounds failed checks and allows one manual check', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [running] })
      .mockRejectedValue(new TypeError('offline'));
    await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(transport).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    const checks = transport.mock.calls.length;
    expect(checks).toBeGreaterThan(2);
    expect(checks).toBeLessThan(30);
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(transport).toHaveBeenCalledTimes(checks);
    transport.mockResolvedValueOnce({ thread, events: [stopped] });
    await act(async () => { screen.getByRole('button', { name: 'Check for a reply' }).click(); });
    expect(transport).toHaveBeenCalledTimes(checks + 1);
    expect(transport.mock.calls.every(([path]) => !path.endsWith('/turns'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});

it('abandons a stalled history check and recovers the reply without resending the question', async () => {
  vi.useFakeTimers();
  try {
    const aborted = vi.fn();
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [running] })
      .mockImplementationOnce((_path: string, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted();
          reject(new DOMException('Timed out', 'AbortError'));
        });
      }))
      .mockResolvedValueOnce({ thread, events: [
        { ...running, turn_state: 'completed' },
        { ...response.assistant_event, content: { reply_to: user.id, text: 'Found after reconnecting' } },
      ] });
    await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByText('Found after reconnecting')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(transport).toHaveBeenCalledTimes(4);
    expect(transport.mock.calls.every(([path]) => !path.endsWith('/turns'))).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('ignores an older poll after another tab starts the retry first', async () => {
  vi.useFakeTimers();
  try {
    const second = { ...stopped, id: 'second', seq: 2, client_turn_id: 'second-id', content: { text: 'Prices?' } };
    const active = { ...second, turn_state: 'running' };
    const secondReply = deskEvent({ id: 'prices', seq: 3, content: { reply_to: second.id, text: 'Price list' } });
    let finish!: (body: unknown) => void;
    const transport = vi.fn()
      .mockResolvedValueOnce({ threads: [thread] })
      .mockResolvedValueOnce({ thread, events: [running, second] })
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new DeskApiError('Already running', 409, 'TURN_IN_PROGRESS'))
      .mockResolvedValueOnce({ thread, events: [active] })
      .mockResolvedValueOnce({ thread, events: [running, { ...active, turn_state: 'completed' }, secondReply] });
    await act(async () => { render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await act(async () => { screen.getByRole('button', { name: 'Try again' }).click(); });
    // The canceled request still resolves with its snapshot from before the retry.
    await act(async () => finish({ thread, events: [running, second] }));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.getByText('Price list')).toBeTruthy();
    expect(transport.mock.calls.filter(([path]) => path.endsWith('/turns'))).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps drafts separate and only creates the new chat on first send', async () => {
  const old = { ...thread, title: 'Earlier quotes', created_at: '', updated_at: '' };
  const next = { ...old, id: 'thread-2', title: 'Second chat' };
  const threads = [old];
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/threads') && init?.method === 'POST') {
      threads.unshift(next);
      return next;
    }
    if (path.endsWith('/threads')) return { threads: [...threads] };
    if (path.endsWith('/turns')) {
      const input = JSON.parse(String(init?.body));
      return {
        ...response,
        user_event: { ...user, thread_id: next.id, client_turn_id: input.client_turn_id, content: { text: input.text } },
        assistant_event: { ...response.assistant_event, thread_id: next.id },
      };
    }
    return path.includes('/threads/thread-2/') ? { thread: next, events: [] } : { thread: old, events: [user] };
  });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities()} />);
  const open = async (id: string) => {
    fireEvent.change(await screen.findByRole('combobox', { name: 'Chat history' }), { target: { value: id } });
  };
  const write = async (value: string) => {
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value } });
  };
  await write('Earlier question');
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  await write('Separate question');
  expect(screen.queryByText('Any trades?')).toBeNull();
  await open(old.id);
  expect(await screen.findByDisplayValue('Earlier question')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Resume draft' }));
  expect(await screen.findByDisplayValue('Separate question')).toBeTruthy();
  expect(transport.mock.calls.every(([, init]) => !init?.method)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('No trades this week.');
  const writes = transport.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes.map(([path]) => path)).toEqual(['/desk/threads', '/desk/threads/thread-2/turns']);
  expect(JSON.parse(writes[1][1].body)).toMatchObject({ text: 'Separate question', mode: 'type' });
  await write('Next follow-up');
  await open(old.id);
  expect(await screen.findByDisplayValue('Earlier question')).toBeTruthy();
  await open(next.id);
  expect(await screen.findByDisplayValue('Next follow-up')).toBeTruthy();
});
