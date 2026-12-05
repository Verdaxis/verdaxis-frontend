import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import {
  clearMarketSupportContextId,
  setMarketSupportContextId,
} from '../../../../services/marketSupportContextStore';
import type { DeskApi } from '../../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../../api/deskTypes';
import { capabilities, offerTable } from '../../__tests__/fixtures';
import { FakeWebSocket, installVoiceFakes, restoreVoiceFakes, type VoiceFakes } from '../../voice/__tests__/voiceFakes';
import { MAX_TEXT_LENGTH } from '../DeskComposer';
import { CALL_END_RECHECK_MS, DeskSession, appendDictation } from '../DeskSession';

const CALL_BUTTON = 'Start a voice call with the Desk';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

let fakes: VoiceFakes;

beforeEach(() => {
  fakes = installVoiceFakes();
});

afterEach(() => {
  restoreVoiceFakes();
  clearMarketSupportContextId();
});

const callEvent = (): DeskEvent => ({
  id: 'event-voice-1',
  thread_id: 'thread-1',
  seq: 1,
  kind: 'assistant_turn',
  mode: 'call',
  content: { text: 'Rotterdam is the cheapest.' },
  artifacts: [offerTable()],
  created_at: '2026-12-04T00:00:00Z',
});

const turnResult = (text: string) => ({
  user_event: { ...callEvent(), id: 'user-1', seq: 10, kind: 'user_text' as const, artifacts: [] },
  assistant_event: { ...callEvent(), id: 'answer-1', seq: 11, content: { text: `Answer: ${text}` } },
  artifacts: [],
  proposals: [],
});

function fakeApi() {
  const savedEvents: DeskEvent[] = [];
  const sendTurn = vi.fn(async (_threadId: string, input: DeskTurnInput) => turnResult(input.text));
  const api = {
    threads: {
      list: vi.fn(async () => [
        { id: 'thread-1', title: 'Desk', status: 'open' as const, created_at: '', updated_at: '' },
      ]),
      events: vi.fn(async () => [...savedEvents]),
      create: vi.fn(),
      sendTurn,
    },
    voice: {
      ticket: vi.fn(async (_threadId: string, _mode: string) => ({ ticket: 'voice-ticket-1', expires_at: '2026-12-04T10:00:00Z' })),
    },
  };
  return { api: api as unknown as DeskApi, raw: api, sendTurn, savedEvents };
}

/** Makes the next turn wait until the test resolves or rejects it. */
function holdNextTurn(sendTurn: ReturnType<typeof fakeApi>['sendTurn']) {
  const turn = { resolve: () => undefined as void, reject: (_error: Error) => undefined as void };
  sendTurn.mockImplementationOnce((_threadId, input) => new Promise((resolve, reject) => {
    turn.resolve = () => resolve(turnResult(input.text));
    turn.reject = reject;
  }));
  return turn;
}

async function startDictation() {
  fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  const socket = FakeWebSocket.last();
  socket.open();
  return socket;
}

const stopDictation = () => fireEvent.click(screen.getAllByRole('button', { name: 'Stop dictation' })[0]);

async function startCall() {
  fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  const socket = FakeWebSocket.last();
  socket.open();
  return socket;
}

describe('DeskSession voice access', () => {
  it('shows no voice controls when voice is off', async () => {
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: false })} />);

    expect(await screen.findByLabelText('Message')).toBeTruthy();
    expect(screen.queryByRole('button', { name: CALL_BUTTON })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dictate' })).toBeNull();
  });

  it('disables voice while the Desk is paused', async () => {
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true, paused: true })} />);

    const call = await screen.findByRole('button', { name: CALL_BUTTON });
    expect(call).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Dictate' })).toHaveProperty('disabled', true);
    fireEvent.click(call);
    expect(fakes.getUserMedia).not.toHaveBeenCalled();
  });

  it('disables voice in an assisted workspace', async () => {
    setMarketSupportContextId('support-context-1');
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);

    expect(await screen.findByRole('button', { name: CALL_BUTTON })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Dictate' })).toHaveProperty('disabled', true);
  });
});

describe('DeskSession voice call', () => {
  it('opens the socket of the open thread with a single-use voice ticket', async () => {
    const { api, raw } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);

    const socket = await startCall();
    const url = new URL(socket.url);

    expect(url.protocol).toMatch(/^wss?:$/);
    expect(url.pathname).toMatch(/\/desk\/voice\/ws$/);
    expect(url.searchParams.get('thread_id')).toBe('thread-1');
    expect(url.searchParams.get('mode')).toBe('call');
    expect(url.searchParams.get('ticket')).toBe('voice-ticket-1');
    expect(url.searchParams.has('stream_token')).toBe(false);
    expect(raw.voice.ticket).toHaveBeenCalledWith('thread-1', 'call');
    expect(screen.getByTestId('voice-call-bar')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
  });

  it('shows a call artifact at once and does not repeat it after the thread reloads', async () => {
    const { api, raw, savedEvents } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();

    act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
    act(() => socket.serverJson({ type: 'artifact', artifact: offerTable() }));

    const live = screen.getByTestId('desk-live-artifacts');
    expect(within(live).getByTestId('artifact-offer-table')).toBeTruthy();
    expect(screen.getByText('The Desk is speaking. Speak to interrupt.')).toBeTruthy();

    // The server saved the call turn with the same artifact.
    savedEvents.push(callEvent());
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));

    expect(await screen.findByText('Rotterdam is the cheapest.')).toBeTruthy();
    expect(raw.threads.events).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('desk-live-artifacts')).toBeNull();
    expect(screen.getAllByTestId('artifact-offer-table')).toHaveLength(1);
    expect(screen.queryByTestId('voice-call-bar')).toBeNull();
  });

  it('loads the thread again shortly after a call, for a turn the server saves late', async () => {
    const { api, raw, savedEvents } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    await startCall();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'End call' }));
      await act(async () => undefined);
      expect(raw.threads.events).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Rotterdam is the cheapest.')).toBeNull();

      // The server finishes saving the call turn after the first reload.
      savedEvents.push(callEvent());
      await act(async () => {
        vi.advanceTimersByTime(CALL_END_RECHECK_MS);
      });
      await act(async () => undefined);

      expect(raw.threads.events).toHaveBeenCalledTimes(3);
      expect(screen.getByText('Rotterdam is the cheapest.')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why a call failed', async () => {
    const { api } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();

    act(() => socket.serverClose());

    expect(screen.getByRole('alert').textContent).toContain('The voice session stopped unexpectedly.');
    fireEvent.click(screen.getByRole('button', { name: 'Close this message' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('DeskSession dictation', () => {
  it('puts dictated words in the draft and sends nothing until the user taps Send', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Please' } });

    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last();
    socket.open();
    expect(new URL(socket.url).searchParams.get('mode')).toBe('dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'buy 500', final: false }));
    expect(screen.getByText('Heard: buy 500')).toBeTruthy();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'buy 500 MT B30 in Singapore', final: true }));
    expect(draft.value).toBe('Please buy 500 MT B30 in Singapore');

    stopDictation();
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(sendTurn).not.toHaveBeenCalled();

    fireEvent.change(draft, { target: { value: `${draft.value}, January` } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({
      text: 'Please buy 500 MT B30 in Singapore, January',
      mode: 'dictate',
    });
    await waitFor(() => expect(draft.value).toBe(''));
  });

  it('clears the draft when a send starts and keeps words dictated while it is in flight', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(draft.value).toBe('');
    act(() => socket.serverJson({ type: 'transcript_in', text: 'and 200 MT in Rotterdam', final: true }));
    expect(draft.value).toBe('and 200 MT in Rotterdam');

    await act(async () => turn.resolve());

    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'Buy 500 MT B30', mode: 'dictate' });
    expect(draft.value).toBe('and 200 MT in Rotterdam');
    stopDictation();
  });

  it('keeps a phrase dictated in the same render batch as the end of a send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));

    // The phrase is queued and the send resolves before React renders or runs effects.
    await act(async () => {
      socket.serverJson({ type: 'transcript_in', text: 'and 200 MT in Rotterdam', final: true });
      turn.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(draft.value).toBe('and 200 MT in Rotterdam');
    stopDictation();
  });

  it('keeps in full a new draft that starts with the words just sent', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Buy 500' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: 'Buy 500 MT in Rotterdam' } });
    await act(async () => turn.resolve());

    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'Buy 500', mode: 'type' });
    expect(draft.value).toBe('Buy 500 MT in Rotterdam');
  });

  it('keeps a draft that the user edited while a send was in flight', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Buy 500' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: 'Buy 5000' } });
    await act(async () => turn.resolve());

    expect(draft.value).toBe('Buy 5000');
  });

  it('gives a phrase dictated after a full draft was sent the whole draft limit', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const fullDraft = 'a'.repeat(MAX_TEXT_LENGTH);
    fireEvent.change(draft, { target: { value: fullDraft } });
    const socket = await startDictation();

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT in Rotterdam', final: true }));
    await act(async () => turn.resolve());

    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: fullDraft, mode: 'type' });
    expect(draft.value).toBe('Buy 500 MT in Rotterdam');
    stopDictation();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(sendTurn.mock.calls[1][1]).toMatchObject({ text: 'Buy 500 MT in Rotterdam', mode: 'dictate' });
  });

  it('sends a follow-up typed while a dictated draft was sending as typed', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));
    stopDictation();
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: 'What about Rotterdam?' } });
    await act(async () => turn.resolve());
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'Buy 500 MT B30', mode: 'dictate' });
    expect(sendTurn.mock.calls[1][1]).toMatchObject({ text: 'What about Rotterdam?', mode: 'type' });
  });

  it('puts a dictated draft back after a failed send, so the retry is still dictated', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));
    stopDictation();
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(draft.value).toBe('');
    await act(async () => turn.reject(new Error('network down')));

    expect(draft.value).toBe('Buy 500 MT B30');
    expect(screen.getByText('Something went wrong. Try again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(sendTurn.mock.calls[1][1]).toMatchObject({
      text: 'Buy 500 MT B30',
      mode: 'dictate',
      client_turn_id: sendTurn.mock.calls[0][1].client_turn_id,
    });
  });

  it('keeps a new draft written during a failed send and shows the error', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Buy 500' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: 'Also check Rotterdam' } });
    await act(async () => turn.reject(new Error('network down')));

    expect(draft.value).toBe('Also check Rotterdam');
    expect(screen.getByText('Something went wrong. Try again.')).toBeTruthy();
  });

  it('puts pasted text back after a failed forwarded send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Forwarded email or WhatsApp' }));
    const pasted = screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(pasted, { target: { value: 'Offer: 500 MT B30 at 748' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(pasted.value).toBe('');
    await act(async () => turn.reject(new Error('network down')));

    expect(pasted.value).toBe('Offer: 500 MT B30 at 748');
  });

  it('does not put a failed instruction back beside a new forwarded message pasted during the send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Forwarded email or WhatsApp' }));
    const instruction = screen.getByLabelText('Instruction for the forwarded message') as HTMLTextAreaElement;
    const pasted = screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(instruction, { target: { value: 'Accept this quote' } });
    fireEvent.change(pasted, { target: { value: 'Quote A: 500 MT B30 at 748' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    // While quote A is in flight, the user pastes quote B and leaves the instruction empty.
    fireEvent.change(pasted, { target: { value: 'Quote B: 300 MT B24 at 690' } });
    await act(async () => turn.reject(new Error('network down')));

    // The failed pair is not split: "Accept this quote" must not apply to quote B.
    expect(instruction.value).toBe('');
    expect(pasted.value).toBe('Quote B: 300 MT B24 at 690');
  });

  it('does not put a failed forwarded instruction back after the user switches to Type during the send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Forwarded email or WhatsApp' }));
    const instruction = screen.getByLabelText('Instruction for the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(instruction, { target: { value: 'Accept this quote' } });
    fireEvent.change(screen.getByLabelText('Paste the forwarded message'), {
      target: { value: 'Quote A: 500 MT B30 at 748' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    // While quote A is in flight, the user starts a typed message.
    fireEvent.click(screen.getByRole('radio', { name: 'Type' }));
    await act(async () => turn.reject(new Error('network down')));

    // In Type mode quote A is hidden, so "Accept this quote" must not come back alone.
    const message = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(message.value).toBe('');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
  });

  it('keeps pasted text that a typed message did not send', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole('radio', { name: 'Forwarded email or WhatsApp' }));
    const pasted = screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(pasted, { target: { value: 'Offer: 500 MT B30 at 748' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Type' }));
    fireEvent.change(draft, { target: { value: 'What is the cheapest B30?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'What is the cheapest B30?', mode: 'type' });
    expect(sendTurn.mock.calls[0][1]).not.toHaveProperty('attached_untrusted_text');
    await waitFor(() => expect(draft.value).toBe(''));
    fireEvent.click(screen.getByRole('radio', { name: 'Forwarded email or WhatsApp' }));
    expect((screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement).value)
      .toBe('Offer: 500 MT B30 at 748');
  });

  it('joins dictated phrases with one space', () => {
    expect(appendDictation('', 'Buy B30')).toBe('Buy B30');
    expect(appendDictation('Buy B30  ', 'in Rotterdam')).toBe('Buy B30 in Rotterdam');
  });

  it('keeps the draft within the composer limit', () => {
    const nearlyFull = 'a'.repeat(MAX_TEXT_LENGTH - 5);
    expect(appendDictation(nearlyFull, 'Buy B30 in Rotterdam')).toBe(`${nearlyFull} Buy `);
    expect(appendDictation(nearlyFull, 'Buy B30 in Rotterdam')).toHaveLength(MAX_TEXT_LENGTH);
    expect(appendDictation('', 'b'.repeat(MAX_TEXT_LENGTH + 10))).toHaveLength(MAX_TEXT_LENGTH);
  });
});
