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

function fakeApi() {
  const savedEvents: DeskEvent[] = [];
  const sendTurn = vi.fn(async (_threadId: string, input: DeskTurnInput) => ({
    user_event: { ...callEvent(), id: 'user-1', seq: 10, kind: 'user_text' as const, artifacts: [] },
    assistant_event: { ...callEvent(), id: 'answer-1', seq: 11, content: { text: `Answer: ${input.text}` } },
    artifacts: [],
    proposals: [],
  }));
  const api = {
    threads: {
      list: vi.fn(async () => [
        { id: 'thread-1', title: 'Desk', status: 'open' as const, created_at: '', updated_at: '' },
      ]),
      events: vi.fn(async () => [...savedEvents]),
      create: vi.fn(),
      sendTurn,
    },
    voice: { streamToken: vi.fn(async () => 'stream-token-1') },
  };
  return { api: api as unknown as DeskApi, raw: api, sendTurn, savedEvents };
}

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
  it('opens the socket of the open thread with a stream token', async () => {
    const { api } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);

    const socket = await startCall();
    const url = new URL(socket.url);

    expect(url.protocol).toMatch(/^wss?:$/);
    expect(url.pathname).toMatch(/\/desk\/voice\/ws$/);
    expect(url.searchParams.get('thread_id')).toBe('thread-1');
    expect(url.searchParams.get('mode')).toBe('call');
    expect(url.searchParams.get('stream_token')).toBe('stream-token-1');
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

    fireEvent.click(screen.getAllByRole('button', { name: 'Stop dictation' })[0]);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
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

  it('keeps words dictated while a send is in flight', async () => {
    const { api, sendTurn } = fakeApi();
    let finishSend: () => void = () => undefined;
    sendTurn.mockImplementationOnce((_threadId, input) => new Promise((resolve) => {
      finishSend = () => resolve({
        user_event: { ...callEvent(), id: 'user-1', seq: 10, kind: 'user_text' as const, artifacts: [] },
        assistant_event: { ...callEvent(), id: 'answer-1', seq: 11, content: { text: `Answer: ${input.text}` } },
        artifacts: [],
        proposals: [],
      });
    }));
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last();
    socket.open();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'and 200 MT in Rotterdam', final: true }));
    expect(draft.value).toBe('Buy 500 MT B30 and 200 MT in Rotterdam');

    await act(async () => {
      finishSend();
    });

    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'Buy 500 MT B30' });
    await waitFor(() => expect(draft.value).toBe('and 200 MT in Rotterdam'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop dictation' })[0]);
  });

  it('keeps a phrase dictated in the same render batch as the end of a send', async () => {
    const { api, sendTurn } = fakeApi();
    let finishSend: () => void = () => undefined;
    sendTurn.mockImplementationOnce((_threadId, input) => new Promise((resolve) => {
      finishSend = () => resolve({
        user_event: { ...callEvent(), id: 'user-1', seq: 10, kind: 'user_text' as const, artifacts: [] },
        assistant_event: { ...callEvent(), id: 'answer-1', seq: 11, content: { text: `Answer: ${input.text}` } },
        artifacts: [],
        proposals: [],
      });
    }));
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last();
    socket.open();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT B30', final: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));

    // The phrase is queued and the send resolves before React renders or runs effects.
    await act(async () => {
      socket.serverJson({ type: 'transcript_in', text: 'and 200 MT in Rotterdam', final: true });
      finishSend();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(draft.value).toBe('and 200 MT in Rotterdam'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop dictation' })[0]);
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

  it('keeps a draft that the user edited while a send was in flight', async () => {
    const { api, sendTurn } = fakeApi();
    let finishSend: () => void = () => undefined;
    sendTurn.mockImplementationOnce((_threadId, input) => new Promise((resolve) => {
      finishSend = () => resolve({
        user_event: { ...callEvent(), id: 'user-1', seq: 10, kind: 'user_text' as const, artifacts: [] },
        assistant_event: { ...callEvent(), id: 'answer-1', seq: 11, content: { text: `Answer: ${input.text}` } },
        artifacts: [],
        proposals: [],
      });
    }));
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Buy 500' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: 'Buy 5000' } });
    await act(async () => {
      finishSend();
    });

    expect(draft.value).toBe('Buy 5000');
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
