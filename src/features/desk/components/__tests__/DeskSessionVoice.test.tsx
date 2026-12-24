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
import { capabilities, compliantCost, offerTable, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { deskLiveStore } from '../../liveUpdates';
import {
  FakeAudioContext, FakeMediaStream, FakeWebSocket, FakeWorkletNode,
  installVoiceFakes, pcmBytes, restoreVoiceFakes, type VoiceFakes,
} from '../../voice/__tests__/voiceFakes';
import { MAX_TEXT_LENGTH } from '../DeskComposer';
import { CALL_END_RECHECK_MS, DeskSession, appendDictation } from '../DeskSession';
import type { VelaScreen } from '../../hooks/useVelaScreen';

const CALL_BUTTON = 'Start a voice call with Vela';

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
  deskLiveStore.clear();
  localStorage.clear();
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
    expect(within(screen.getByTestId('voice-call-bar')).getByText('Working…')).toBeTruthy();

    // The server saved the call turn with the same artifact.
    savedEvents.push(callEvent());
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));

    expect(await screen.findByText('Rotterdam is the cheapest.')).toBeTruthy();
    expect(raw.threads.events).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('desk-live-artifacts')).toBeNull();
    expect(screen.getAllByTestId('artifact-offer-table')).toHaveLength(1);
    expect(screen.getByTestId('voice-call-bar').dataset.presence).toBe('idle');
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
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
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

function installFrames(reduced = false) {
  let next = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const media = new EventTarget() as MediaQueryList;
  Object.defineProperty(media, 'matches', { value: reduced, writable: true, configurable: true });
  vi.stubGlobal('matchMedia', () => media);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    pending.set(++next, callback);
    return next;
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => { pending.delete(frame); });
  return {
    pending,
    step: () => act(() => {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback(performance.now());
    }),
    reduce: () => act(() => {
      Object.defineProperty(media, 'matches', { value: true });
      media.dispatchEvent(new Event('change'));
    }),
  };
}

describe('Vela presence through the real Desk call controls', () => {
  const panel = () => screen.getByRole('region', { name: 'Vela by Verdaxis, voice' });
  const edge = (bar: HTMLElement) => bar.querySelector<HTMLElement>('.vela-voice__edge')!;
  const speak = (socket: FakeWebSocket) => act(() => {
    socket.serverAudio(pcmBytes(new Array(1_200).fill(4096)));
  });

  it('changes only the bounded edge with actual output, not server state or mic audio', async () => {
    const animation = installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    await screen.findByRole('button', { name: CALL_BUTTON });
    const bar = panel();
    expect(within(bar).getByRole('status').textContent).toBe('Voice offMic off');
    expect(fakes.getUserMedia).not.toHaveBeenCalled();
    const socket = await startCall();
    const player = FakeAudioContext.instances[0];
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(bar.dataset.presence).toBe('listening');
    expect(bar.dataset.mic).toBe('on');
    act(() => FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.9)));
    expect(socket.audioFrames()).toHaveLength(1);
    expect(animation.pending.size).toBe(0);

    act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
    expect(bar.dataset.presence).toBe('working');
    expect(player.analyser.getFloatTimeDomainData).not.toHaveBeenCalled();

    speak(socket);
    expect(bar.dataset.presence).toBe('speaking');
    player.analyser.output = 0.18;
    animation.step();
    const loud = Number(edge(bar).style.getPropertyValue('--vela-level'));
    expect(loud).toBeGreaterThan(0.4);
    player.analyser.output = 0.02;
    animation.step();
    expect(Number(edge(bar).style.getPropertyValue('--vela-level'))).toBeLessThan(loud);

    const mute = within(bar).getByRole('button', { name: 'Mute the microphone' });
    fireEvent.click(mute);
    expect(mute.getAttribute('aria-pressed')).toBe('true');
    expect(bar.dataset.mic).toBe('muted');
    expect(bar.dataset.presence).toBe('speaking');
    expect(fakes.getUserMedia).toHaveBeenCalledTimes(1);

    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    // The final PCM is still in the speaker queue. The server state cannot cut the indicator early.
    expect(bar.dataset.presence).toBe('speaking');
    act(() => player.bufferSources[0].onended?.());
    expect(bar.dataset.presence).toBe('ready');
    expect(animation.pending.size).toBe(0);
    expect(edge(bar).style.getPropertyValue('--vela-level')).toBe('');

    const end = within(bar).getByRole('button', { name: 'End call' });
    end.focus();
    fireEvent.click(end);
    animation.step();
    expect(panel()).toBe(bar);
    expect(bar.dataset.presence).toBe('idle');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CALL_BUTTON }));
  });

  it('stops on barge-in and hidden tab; ignores frames from the cancelled call', async () => {
    const animation = installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
    speak(socket);
    animation.step();
    expect(panel().dataset.presence).toBe('speaking');
    act(() => socket.serverJson({ type: 'barge_in' }));
    expect(panel().dataset.presence).toBe('working');
    expect(animation.pending.size).toBe(0);

    speak(socket);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(panel().dataset.presence).toBe('idle');
      expect(panel().dataset.mic).toBe('off');
      expect(animation.pending.size).toBe(0);
      expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
      speak(socket);
      act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
      expect(panel().dataset.presence).toBe('idle');
    } finally {
      visibility.mockRestore();
    }
  });

  it('keeps speaking text but reads no audio for the edge in reduced motion', async () => {
    const animation = installFrames(true);
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    speak(socket);
    const bar = panel();
    expect(within(bar).getByRole('status').textContent).toBe('SpeakingMic on');
    expect(animation.pending.size).toBe(0);
    expect(FakeAudioContext.instances[0].analyser.getFloatTimeDomainData).not.toHaveBeenCalled();
    expect(edge(bar).style.getPropertyValue('--vela-level')).toBe('');
    fireEvent.click(within(bar).getByRole('button', { name: 'End call' }));
  });

  it('updates the microphone status on interruption and honors a motion-setting change in place', async () => {
    const animation = installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    const bar = panel();
    act(() => fakes.streams[0].track.changeSourceMute(true));
    expect(within(bar).getByRole('status').textContent).toBe('Waiting for micMic off');
    act(() => fakes.streams[0].track.changeSourceMute(false));
    expect(bar.dataset.presence).toBe('listening');
    speak(socket);
    animation.step();
    expect(edge(bar).style.getPropertyValue('--vela-level')).toBe('0.000');
    animation.reduce();
    expect(animation.pending.size).toBe(0);
    expect(edge(bar).style.getPropertyValue('--vela-level')).toBe('');
    expect(bar.dataset.presence).toBe('speaking');
    act(() => FakeAudioContext.instances[0].setState('suspended'));
    expect(bar.dataset.presence).toBe('listening');
    act(() => fakes.streams[0].track.endFromSource());
    expect(bar.dataset.presence).toBe('awaitingMic');
  });

  it('can stop during microphone permission without reviving the closed call', async () => {
    let grant!: (stream: FakeMediaStream) => void;
    fakes.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
    const bar = panel();
    expect(within(bar).getByRole('status').textContent).toBe('Connecting…Mic off');
    fireEvent.click(within(bar).getByRole('button', { name: 'End call' }));
    const late = new FakeMediaStream();
    await act(async () => grant(late));
    expect(late.track.stop).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(bar.dataset.presence).toBe('idle');
  });

  it('keeps focus on the dictation toggle, and a late server state does not blame a stopped microphone', async () => {
    const animation = installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const toggle = await screen.findByRole('button', { name: 'Dictate' });
    toggle.focus();
    await act(async () => { fireEvent.click(toggle); });
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    animation.step();
    expect(document.activeElement).toBe(toggle);
    const socket = FakeWebSocket.instances[0];
    act(() => socket.open());

    await act(async () => { fireEvent.click(toggle); });
    expect(panel().dataset.presence).toBe('working');
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(panel().dataset.presence).toBe('working');
    expect(within(panel()).queryByText(/Check your microphone/)).toBeNull();
  });

  it('announces a reply that the server sends without speech, and not a spoken one', async () => {
    installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    const region = () => panel().querySelector('[aria-live="polite"]')!;
    act(() => {
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverJson({ type: 'transcript_out', text: 'B30 is 761 dollars', final: true });
    });
    expect(region().textContent).toBe('');
    act(() => {
      socket.serverJson({ type: 'state', state: 'listening' });
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'transcript_out', text: 'I did not play it.', final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(region().textContent).toBe('Vela: I did not play it.');
  });
});

describe('DeskSession app views', () => {
  const view = {
    kind: 'market' as const, market_product: 'BIO_METHANOL', delivery_point: 'Singapore', availability_window: 'SPOT',
  };
  const velaScreen = (overrides: Partial<VelaScreen> = {}): VelaScreen => ({
    follow: true, toggleFollow: vi.fn(), latest: null, show: vi.fn(), openHeld: vi.fn(), reset: vi.fn(), ...overrides,
  });
  const session = (screenProp?: VelaScreen) => (
    <DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} screen={screenProp} />
  );

  it('offers the screen to a call, passes on its views and clears them at the end', async () => {
    const vela = velaScreen();
    render(session(vela));
    const socket = await startCall();
    expect(new URL(socket.url).searchParams.get('screen')).toBe('1');
    // The view of an earlier call that ended with its tab goes away too.
    expect(vela.reset).toHaveBeenCalledTimes(1);

    act(() => {
      socket.serverJson({ type: 'state', state: 'listening' });
      socket.serverJson({ type: 'show_view', view, requested: false });
    });
    expect(vela.show).toHaveBeenCalledWith(view, false);

    fireEvent.click(screen.getByRole('button', { name: 'Let Vela move the screen' }));
    expect(vela.toggleFollow).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    expect(vela.reset).toHaveBeenCalledTimes(2);
  });

  it('shows the open view, or a button for a view that waits', async () => {
    const waiting = velaScreen({ latest: { view, held: true } });
    const { rerender } = render(session(waiting));
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open .*Singapore/ }));
    expect(waiting.openHeld).toHaveBeenCalled();

    rerender(session(velaScreen({ latest: { view: { kind: 'page', page: 'trades' }, held: false } })));
    expect(await screen.findByText('Opened Trade History')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
  });

  it('asks for no views without a workspace, as on the mobile Desk, or for dictation', async () => {
    const { unmount } = render(session());
    const call = await startCall();
    expect(new URL(call.url).searchParams.has('screen')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Let Vela move the screen' })).toBeNull();
    unmount();

    FakeWebSocket.instances.length = 0;
    render(session(velaScreen()));
    await screen.findByLabelText('Message');
    const dictation = await startDictation();
    expect(new URL(dictation.url).searchParams.has('screen')).toBe(false);
  });
});

describe('DeskSession call conversation', () => {
  const heardEvent = (): DeskEvent => ({
    ...callEvent(), id: 'event-heard', seq: 1, kind: 'user_voice', content: { text: 'Bid for B30' }, artifacts: [],
  });
  const answerEvent = (): DeskEvent => ({
    ...callEvent(), id: 'event-answer', seq: 2, content: { text: 'Your bid is ready.' }, artifacts: [orderProposal()],
  });
  const bar = () => screen.getByTestId('voice-call-bar');
  const log = () => screen.getByRole('log');

  /** A call whose first turn prepared an order card and is saved. */
  async function callWithCard(fake = fakeApi()) {
    render(<DeskSession api={fake.api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => {
      socket.serverJson({ type: 'state', state: 'listening' });
      socket.serverJson({ type: 'transcript_in', text: 'Bid for B30', final: true });
      socket.serverJson({ type: 'artifact', artifact: orderProposal() });
      socket.serverJson({ type: 'transcript_out', text: 'Your bid is ready.', final: true });
    });
    return { ...fake, socket };
  }
  const finishTurn = async ({ socket, savedEvents }: Awaited<ReturnType<typeof callWithCard>>) => {
    savedEvents.push(heardEvent(), answerEvent());
    await act(async () => socket.serverJson({ type: 'state', state: 'listening' }));
  };

  it('shows the words at once and replaces them with the saved turn during the call', async () => {
    const call = await callWithCard();
    expect(screen.getByTestId('desk-caption-user').textContent).toBe('Bid for B30');
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe('Your bid is ready.');
    // Vela speaks these words, so only the rest of the conversation is announced.
    expect(log().getAttribute('aria-live')).toBe('polite');
    expect(screen.getByTestId('desk-caption-vela').getAttribute('aria-live')).toBe('off');

    await finishTurn(call);
    expect(within(log()).getByText('Your bid is ready.').closest('[aria-live]')?.getAttribute('aria-live')).toBe('off');
    expect(screen.queryByTestId('desk-caption-user')).toBeNull();
    expect(screen.queryByTestId('desk-caption-vela')).toBeNull();
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    expect(call.raw.threads.events).toHaveBeenCalledTimes(2);
  });

  it('keeps the words when the thread does not load, and words that came after the turn', async () => {
    const call = await callWithCard();
    let answer!: (events: DeskEvent[]) => void;
    call.raw.threads.events.mockRejectedValueOnce(new Error('offline'));
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe('Your bid is ready.');

    call.raw.threads.events.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    act(() => {
      call.socket.serverJson({ type: 'transcript_out', text: 'Anything else?', final: true });
      call.socket.serverJson({ type: 'state', state: 'listening' });
      call.socket.serverJson({ type: 'transcript_in', text: 'What about', final: false });
    });
    await act(async () => answer([heardEvent(), answerEvent()]));
    expect(screen.getByTestId('desk-caption-user').textContent).toBe('What about');
    expect(screen.queryByTestId('desk-caption-vela')).toBeNull();
  });

  it('grows the panel only for a card that waits, and folds the settled card into the conversation', async () => {
    const call = await callWithCard();
    await finishTurn(call);
    expect(within(bar()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();
    expect(within(log()).queryByTestId('artifact-order-proposal')).toBeNull();
    expect(within(log()).getByText('Waiting for you below')).toBeTruthy();

    // The card stays when the call ends: the order still waits.
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    await act(async () => undefined);
    expect(bar().dataset.rest).toBe('cards');
    expect(within(bar()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();

    act(() => deskLiveStore.applyProposal({ ...proposalRow('proposal-1'), status: 'confirmed', order_id: 'order-9' }));
    expect(bar().dataset.rest).toBe('empty');
    expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull();
    const record = within(log()).getByTestId('artifact-order-proposal');
    expect(record.tagName).toBe('DETAILS');
    expect(record.hasAttribute('open')).toBe(false);
    expect(record.querySelector('summary')?.textContent).toContain('B30 · Singapore · 2,500 MT · $748.00/MT');
    expect(within(record).getByText('Order ID: order-9')).toBeTruthy();
  });

  // In this order: the card remembers a confirm for a moment, and the first case needs none before it.
  it.each(['before', 'after'])('shows a drawn check on the record when the feed reports the confirm %s its response', async (order) => {
    const call = await callWithCard();
    await finishTurn(call);
    let answer!: (result: unknown) => void;
    Object.assign(call.api, { proposals: { confirm: () => new Promise((resolve) => { answer = resolve; }) } });
    fireEvent.click(within(bar()).getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Place live order' }));
    const proposal = { ...proposalRow('proposal-1'), status: 'confirmed' as const, order_id: 'order-9' };
    if (order === 'before') {
      act(() => deskLiveStore.applyProposal(proposal));
      expect(document.querySelector('.motion-check')).toBeNull();
    }
    await act(async () => answer({ proposal: { ...proposal }, order: { id: 'order-9', status: 'OPEN' } }));

    expect(bar().dataset.cards).toBeUndefined();
    const record = within(log()).getByTestId('artifact-order-proposal');
    expect(record.classList.contains('motion-pulse')).toBe(true);
    expect(record.querySelector('summary .motion-check')).toBeTruthy();
  });

  it('keeps cards in the conversation when the user prefers it, also in the next session', async () => {
    const call = await callWithCard();
    await finishTurn(call);
    fireEvent.click(within(bar()).getByRole('button', { name: 'Show in chat' }));
    expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull();
    expect(within(log()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();
    expect(localStorage.getItem('verdaxis_velaCards')).toBe('chat');

    fireEvent.click(within(log()).getByRole('button', { name: 'Keep below the chat' }));
    expect(within(bar()).getByTestId('artifact-order-proposal')).toBeTruthy();
    expect(localStorage.getItem('verdaxis_velaCards')).toBe('call');
  });

  it('does not close an open confirmation when a turn is saved, and loads the turn after it', async () => {
    localStorage.setItem('verdaxis_velaCards', 'chat');
    const call = await callWithCard();
    fireEvent.click(within(log()).getByRole('button', { name: 'Review and confirm' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    await finishTurn(call);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(call.raw.threads.events).toHaveBeenCalledTimes(1);

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('desk-caption-vela')).toBeNull(), { timeout: 2000 });
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
  });

  it('does not close a confirmation that opens while the saved turn loads', async () => {
    localStorage.setItem('verdaxis_velaCards', 'chat');
    const call = await callWithCard();
    let answer!: (events: DeskEvent[]) => void;
    call.raw.threads.events.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    act(() => call.socket.serverJson({ type: 'state', state: 'listening' }));
    fireEvent.click(within(log()).getByRole('button', { name: 'Review and confirm' }));
    await act(async () => answer([heardEvent(), answerEvent()]));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('keeps the values that the user edits in a card of the call when a turn is saved', async () => {
    const call = await callWithCard();
    const cost = compliantCost();
    act(() => call.socket.serverJson({ type: 'artifact', artifact: cost }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit assumptions' }));
    const input = within(screen.getByTestId('desk-live-artifacts')).getAllByRole('textbox')[0];
    fireEvent.change(input, { target: { value: '99' } });
    call.savedEvents.push(heardEvent(), { ...answerEvent(), artifacts: [orderProposal(), cost] });
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(input.isConnected).toBe(true);
    expect((input as HTMLInputElement).value).toBe('99');
  });

  it('keeps a waiting order reachable through a dictation and when voice goes off', async () => {
    const fake = fakeApi();
    const { rerender } = render(<DeskSession api={fake.api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'artifact', artifact: orderProposal() }));
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    expect(within(bar()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();

    rerender(<DeskSession api={fake.api} capabilities={capabilities({ voice_enabled: false })} />);
    expect(screen.queryByTestId('voice-call-bar')).toBeNull();
    expect(within(log()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();
  });

  it('moves an expired order out of the panel', async () => {
    const call = await callWithCard();
    const soon = orderProposal({ expires_at: new Date(Date.now() + 80).toISOString() });
    act(() => call.socket.serverJson({ type: 'artifact', artifact: soon }));
    expect(within(bar()).getByTestId('artifact-order-proposal')).toBeTruthy();
    await waitFor(() => expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull());
    expect(within(log()).getByTestId('artifact-order-proposal')).toBeTruthy();
  });

  it('keeps the focus on a waiting order when the call ends by itself', async () => {
    const call = await callWithCard();
    const review = within(bar()).getByRole('button', { name: 'Review and confirm' });
    review.focus();
    await act(async () => {
      call.socket.serverJson({ type: 'state', state: 'ended' });
      await new Promise((resolve) => { requestAnimationFrame(() => resolve(undefined)); });
    });
    expect(document.activeElement).toBe(review);
  });

  it('announces a waiting order also when it waits in the conversation', async () => {
    localStorage.setItem('verdaxis_velaCards', 'chat');
    await callWithCard();
    expect(within(bar()).getByText('An order card is ready to review.')).toBeTruthy();
  });

  it('keeps following the call after it shows a settled card further up', async () => {
    const call = await callWithCard();
    await finishTurn(call);
    const feed = log().parentElement!;
    let top = 900;
    Object.defineProperties(feed, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 100 },
      scrollTop: { configurable: true, get: () => top },
    });
    fireEvent.scroll(feed);
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => { top = 300; });
    try {
      act(() => deskLiveStore.applyProposal({ ...proposalRow('proposal-1'), status: 'rejected', order_id: null }));
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
      fireEvent.scroll(feed);
      act(() => call.socket.serverJson({ type: 'transcript_in', text: 'And B100?', final: true }));
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'end' });
      expect(screen.queryByRole('button', { name: 'Latest messages' })).toBeNull();
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it('follows the conversation until the user scrolls up, and offers the way back', async () => {
    const call = await callWithCard();
    const feed = log().parentElement!;
    let top = 900;
    Object.defineProperties(feed, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 100 },
      scrollTop: { configurable: true, get: () => top },
    });
    fireEvent.scroll(feed);
    top = 200;
    fireEvent.scroll(feed);
    expect(screen.queryByRole('button', { name: 'Latest messages' })).toBeNull();
    await finishTurn(call);
    fireEvent.click(screen.getByRole('button', { name: 'Latest messages' }));
    expect(screen.queryByRole('button', { name: 'Latest messages' })).toBeNull();
  });
});
