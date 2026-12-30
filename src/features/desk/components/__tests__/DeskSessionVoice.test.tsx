import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import {
  clearMarketSupportContextId,
  setMarketSupportContextId,
} from '../../../../services/marketSupportContextStore';
import { createDeskApi, DeskApiError, type DeskApi } from '../../api/deskApi';
import type { DeskEvent, DeskTurnInput, VoyageDraftArtifact } from '../../api/deskTypes';
import { voyagesApi } from '../../api/voyages';
import { capabilities, ladderProposal, compliantCost, offerTable, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { deskLiveStore } from '../../liveUpdates';
import {
  FakeAudioContext, FakeMediaStream, FakeWebSocket, FakeWorkletNode,
  installSpeechFakes, installVoiceFakes, pcmBytes, restoreVoiceFakes, type VoiceFakes,
} from '../../voice/__tests__/voiceFakes';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { DeskDraftScope } from '../DeskDraftScope';
import { MAX_TEXT_LENGTH } from '../DeskComposer';
import { CALL_END_RECHECK_MS, DeskSession, appendDictation } from '../DeskSession';
import type { VelaScreen } from '../../hooks/useVelaScreen';

const CALL_BUTTON = 'Start a voice call with Vela';

/** 300 ms of 24 kHz sound: enough for an answer to start playing at once. */
const OPENING_AUDIO = new Array<number>(7_200).fill(4096);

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
  act(() => deskLiveStore.clear());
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
    proposals: { getForEvent: vi.fn() },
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
  act(() => socket.open());
  return socket;
}

const stopDictation = () => fireEvent.click(screen.getAllByRole('button', { name: 'Stop dictation' })[0]);

async function startCall() {
  fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  const socket = FakeWebSocket.last();
  act(() => socket.open());
  return socket;
}

describe('DeskSession voice access', () => {
  it.each(['call', 'dictate'])('stops %s capture when earlier messages reveal an unavailable chat', async (mode) => {
    const thread = { id: 'thread-1', status: 'open', recent_history: true };
    const missing = new DeskApiError('Unavailable', 404, 'THREAD_NOT_FOUND');
    let rejectEarlier!: (error: Error) => void;
    const earlier = new Promise<never>((_, reject) => { rejectEarlier = reject; });
    const transport = vi.fn().mockImplementation(async (path: string) => {
      if (path.endsWith('/threads')) return { threads: [thread] };
      if (path.includes('?recent=')) {
        return { thread, events: [{ ...callEvent(), seq: 101 }], has_more: false, has_earlier: true };
      }
      if (path.endsWith('/voice/ticket')) return { ticket: 'voice-ticket-1', expires_at: '2026-12-04T10:00:00Z' };
      if (path.includes('?before_seq=')) return earlier;
      throw missing;
    });
    render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ voice_enabled: true })} />);
    const button = await screen.findByRole('button', { name: i18n.t('desk:feed.showEarlier') });
    const socket = mode === 'call' ? await startCall() : await startDictation();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(button);
      expect(transport.mock.calls.at(-1)?.[0]).toContain('?before_seq=101&');
      expect(fakes.streams[0].track.stop).not.toHaveBeenCalled();
      expect(socket.readyState).toBe(FakeWebSocket.OPEN);
      await act(async () => { rejectEarlier(missing); });
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('desk:session.chatUnavailable'));
      expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
      await act(async () => { await vi.advanceTimersByTimeAsync(CALL_END_RECHECK_MS); });
      expect(transport.mock.calls.filter(([path]) => path.endsWith('/voice/ticket'))).toHaveLength(1);
      expect(fakes.getUserMedia).toHaveBeenCalledTimes(1);
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['call', 'dictate'])('keeps examples separate from an active %s session', async (mode) => {
    const { api, raw, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const name = i18n.t('desk:feed.exampleTrades');
    fireEvent.click(await screen.findByRole('button', { name }));
    expect(fakes.getUserMedia).not.toHaveBeenCalled();
    expect(raw.voice.ticket).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    expect(screen.getByRole('button', { name })).toBeTruthy();
    if (mode === 'call') await startCall();
    else await startDictation();
    expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('switches from calling to sending and keeps secondary actions separate from the draft', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const field = await screen.findByLabelText('Message');
    expect(screen.getByRole('button', { name: CALL_BUTTON })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.change(field, { target: { value: 'What is my spread?' } });
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false);
    expect(screen.queryByRole('button', { name: CALL_BUTTON })).toBeNull();
    const more = screen.getByRole('button', { name: i18n.t('desk:composer.moreActions') });
    fireEvent.click(more);
    fireEvent.keyDown(screen.getByRole('button', { name: CALL_BUTTON }), { key: 'Escape' });
    expect(document.activeElement).toBe(more);
    expect(screen.queryByRole('button', { name: CALL_BUTTON })).toBeNull();
    fireEvent.click(more);
    const forward = () => screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded') });
    forward().focus();
    fireEvent.click(forward());
    expect(document.activeElement).toBe(forward());
    expect(screen.getByLabelText('Paste the forwarded message')).toBeTruthy();
    expect(screen.getByLabelText(i18n.t('desk:composer.instructionLabel'))).toHaveProperty('value', 'What is my spread?');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    expect(fakes.getUserMedia).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
  });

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

describe('DeskSession first voice use', () => {
  const guard = capabilities({ voice_enabled: true, first_thread_guard: true, idempotent_thread_creation: true });
  const thread = { id: 'thread-1', title: 'Desk', status: 'open' as const, created_at: '', updated_at: '' };
  const message: DeskEvent = {
    ...callEvent(), kind: 'user_text', mode: 'type', content: { text: 'New question from another tab' }, artifacts: [],
  };
  const call = () => screen.queryByRole('button', { name: CALL_BUTTON });
  const changed = new DeskApiError('Server detail', 409, 'DESK_CONVERSATION_CHANGED');

  it('keeps the empty-chat guard if the first message arrives while the microphone is opening', async () => {
    const { api, raw, savedEvents } = fakeApi();
    // A restored page already had its pageshow listener before going away.
    // Finish mounting the idle chat, including effects, before simulating that return.
    await act(async () => { render(<DeskSession api={api} capabilities={guard} />); });
    const start = screen.getByRole('button', { name: CALL_BUTTON });
    // Returning to an empty chat starts a background read. Call is still available.
    let finishRead!: () => void;
    raw.threads.events.mockReturnValueOnce(new Promise(resolve => { finishRead = () => resolve([message]); }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(raw.threads.events).toHaveBeenCalledTimes(2);

    const stream = new FakeMediaStream();
    let grant!: () => void;
    fakes.getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = () => resolve(stream); }));
    fireEvent.click(start);
    expect(fakes.getUserMedia).toHaveBeenCalledOnce();
    savedEvents.push(message);
    await act(async () => finishRead());
    expect(screen.getByText(message.content.text!)).toBeTruthy();
    expect(raw.voice.ticket).not.toHaveBeenCalled();

    raw.voice.ticket.mockRejectedValueOnce(changed);
    await act(async () => grant());
    expect(raw.voice.ticket).toHaveBeenCalledExactlyOnceWith(thread.id, 'call', 0);
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('Review the new messages before calling again.');
    await startCall();
    expect(raw.voice.ticket).toHaveBeenLastCalledWith(thread.id, 'call');
  });

  it.each(['ticket', 'socket'])('holds voice for the same chat after a %s conflict, then allows a muted manual retry', async phase => {
    const { api, raw, sendTurn } = fakeApi();
    render(
      <DeskReloadOwner.Provider value={{ id: 'account', active: true }}>
        <DeskSession api={api} capabilities={guard} />
      </DeskReloadOwner.Provider>,
    );
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'My unsent draft' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.moreActions') }));
    const target = { ...thread, recent_history: true };
    raw.threads.list.mockResolvedValue([{ ...thread, id: 'newest' }, target]);
    let finish!: () => void;
    raw.threads.events.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve([message]); }));
    let refuse!: () => void;
    if (phase === 'ticket') {
      raw.voice.ticket.mockReturnValueOnce(new Promise((_, reject) => { refuse = () => reject(changed); }));
      fireEvent.click(call()!);
      await waitFor(() => expect(raw.voice.ticket).toHaveBeenCalledOnce());
    } else {
      const socket = await startCall();
      refuse = () => socket.serverJson({ type: 'error', code: changed.code, message: changed.message });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone' }));
    await act(async () => refuse());
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
    expect(call()).toBeNull();
    expect(raw.threads.events).toHaveBeenLastCalledWith(thread.id, undefined, expect.any(AbortSignal));
    await act(async () => finish());
    expect(screen.getByText(message.content.text!)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Review the new messages before calling again.');
    expect(screen.getByLabelText('Message')).toHaveProperty('value', 'My unsent draft');
    expect(fakes.getUserMedia).toHaveBeenCalledOnce();
    expect(raw.voice.ticket).toHaveBeenCalledExactlyOnceWith(thread.id, 'call', 0);
    expect(sendTurn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.moreActions') }));
    fireEvent.click(call()!);
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(phase === 'ticket' ? 1 : 2));
    expect(raw.voice.ticket).toHaveBeenLastCalledWith(thread.id, 'call');
    act(() => FakeWebSocket.last().open());
    expect(fakes.streams[1].track.enabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Mute the microphone', pressed: true })).toBeTruthy();
  });

  it.each(['offline', 'empty'])('offers a history retry after a %s read without restarting voice', async result => {
    const { api, raw } = fakeApi();
    const chinese = result === 'empty';
    try {
      if (chinese) {
        await i18n.changeLanguage('zh');
        await loadNamespace('desk');
      }
      render(<DeskSession api={api} capabilities={guard} />);
      const name = chinese ? '与 Vela 开始语音通话' : CALL_BUTTON;
      const start = await screen.findByRole('button', { name });
      raw.voice.ticket.mockRejectedValueOnce(changed);
      if (chinese) raw.threads.events.mockResolvedValueOnce([]);
      else raw.threads.events.mockRejectedValueOnce(new TypeError('offline'));
      raw.threads.events.mockResolvedValueOnce([message]);
      fireEvent.click(start);
      const retry = await screen.findByRole('button', { name: i18n.t('desk:actions.retry') });
      expect(screen.queryByRole('button', { name })).toBeNull();
      fireEvent.click(retry);
      expect(await screen.findByText(message.content.text!)).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain(chinese ? '请先查看新消息' : 'Review the new messages');
      expect(screen.getByRole('button', { name })).toBeTruthy();
      expect(fakes.getUserMedia).toHaveBeenCalledOnce();
      expect(raw.voice.ticket).toHaveBeenCalledOnce();
      expect(FakeWebSocket.instances).toHaveLength(0);
    } finally {
      if (chinese) await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it.each([CALL_BUTTON, 'Dictate'])('explains a lost create race for %s without issuing a ticket', async name => {
    const { api, raw, sendTurn } = fakeApi();
    raw.threads.list.mockResolvedValueOnce([]);
    let refuse!: () => void;
    raw.threads.create.mockReturnValueOnce(new Promise((_, reject) => {
      refuse = () => reject(new DeskApiError('Server detail', 409, 'DESK_ALREADY_STARTED'));
    }));
    raw.threads.events.mockResolvedValue([message]);
    render(
      <DeskReloadOwner.Provider value={{ id: 'account', active: true }}>
        <DeskSession api={api} capabilities={guard} />
      </DeskReloadOwner.Provider>,
    );
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Unsent words' } });
    if (name === CALL_BUTTON) fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.moreActions') }));
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(raw.threads.create).toHaveBeenCalledOnce());
    if (name === CALL_BUTTON) fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone' }));
    await act(async () => refuse());
    expect(screen.getByText(message.content.text!)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('This chat started elsewhere.');
    expect(screen.getByLabelText('Message')).toHaveProperty('value', 'Unsent words');
    expect(raw.threads.events).toHaveBeenCalledOnce();
    expect(raw.voice.ticket).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
    if (name === CALL_BUTTON) {
      fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.moreActions') }));
      await startCall();
      expect(fakes.streams[1].track.enabled).toBe(false);
    }
  });
});

describe('DeskSession voice call', () => {
  it.each(['order', 'ladder'])('closes confirmation when the gateway withdraws a pending %s', async (kind) => {
    const { api } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    const pending = kind === 'order' ? orderProposal() : ladderProposal();
    const withdrawn = pending.artifact_type === 'order_proposal'
      ? { ...pending, status: 'rejected' }
      : { ...pending, rows: pending.rows.map((row) => ({ ...row, status: 'rejected' })) };

    act(() => socket.serverJson({ type: 'artifact', artifact: pending }));
    const live = screen.getByTestId('desk-live-artifacts');
    const review = kind === 'order'
      ? i18n.t('desk:actions.reviewAndConfirm')
      : i18n.t('desk:ladder.reviewOrders', { count: 3 });
    const target = kind === 'order' ? screen.getByTestId('voice-call-bar') : live;
    fireEvent.click(within(target).getByRole('button', { name: review }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => socket.serverJson({ type: 'artifact', artifact: withdrawn }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: review })).toBeNull();
    expect(live.querySelectorAll('[data-status="pending"]')).toHaveLength(0);
    expect(within(live).getAllByText(i18n.t('desk:status.rejected'))).toHaveLength(kind === 'order' ? 1 : 3);
  });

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

  it.each([['Dictate', 'Stop dictation'], [CALL_BUTTON, 'Mute the microphone']])(
    'keeps keyboard users on a live voice control after %s', async (name, control) => {
      const { api, sendTurn } = fakeApi();
      render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
      const button = await screen.findByRole('button', { name });
      button.focus();
      fireEvent.click(button, { detail: 0 });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: control }));
      expect(sendTurn).not.toHaveBeenCalled();
    },
  );

  it.each(['end', 'dismiss', 'pointer'])('guards the return to the remounted call trigger (%s)', async action => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    try {
      const { api, sendTurn } = fakeApi();
      render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
      const opener = await screen.findByRole('button', { name: CALL_BUTTON });
      opener.focus();
      await startCall();
      const failed = action === 'dismiss';
      if (failed) act(() => FakeWebSocket.last().serverClose());
      const control = screen.getByRole('button', { name: failed ? 'Dismiss' : 'End call' });
      control.focus();
      fireEvent.click(control, { detail: action === 'pointer' ? 1 : 0 });
      const current = screen.getByRole('button', { name: CALL_BUTTON });
      expect(current).not.toBe(opener);
      expect(document.activeElement === current).toBe(action !== 'pointer');
      expect(sendTurn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['stay', 'edit', 'pointer'])('returns focus after Stop only while still waiting (%s)', async next => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const opener = await screen.findByRole('button', { name: 'Dictate' });
    opener.focus();
    const socket = await startDictation();
    stopDictation();
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    const draft = screen.getByLabelText('Message');
    if (next === 'edit') draft.focus();
    if (next === 'pointer') fireEvent.pointerDown(document.body);
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));
    const current = screen.getByRole('button', { name: 'Dictate' });
    expect(document.activeElement === current).toBe(next === 'stay');
    if (next === 'edit') expect(document.activeElement).toBe(draft);
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it('leaves pointer starts out of the keyboard focus handoff', async () => {
    const { api } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const start = await screen.findByRole('button', { name: CALL_BUTTON });
    start.focus();
    fireEvent.click(start, { detail: 1 });
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Mute the microphone' }));
  });

  it.each(['forwardedLabel', 'instructionLabel'])(
    'preserves the active %s selection when a short call drops mid-edit', async key => {
      vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
      try {
        const { api, sendTurn } = fakeApi();
        const { container } = render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
        const label = (value: string) => i18n.t(`desk:composer.${value}`);
        fireEvent.click(await screen.findByRole('button', { name: label('modeForwarded') }));
        const socket = await startCall();
        fireEvent.click(container.querySelector('details > summary')!);
        const field = () => screen.getByLabelText(label(key)) as HTMLTextAreaElement;
        fireEvent.change(field(), { target: { value: 'Compare B30 offers' } });
        field().focus();
        field().setSelectionRange(8, 11, 'backward');
        act(() => socket.serverClose());
        expect(document.activeElement).toBe(field());
        expect(field().value).toBe('Compare B30 offers');
        expect([field().selectionStart, field().selectionEnd, field().selectionDirection]).toEqual([8, 11, 'backward']);
        expect(sendTurn).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('keeps a forwarded draft editable under the call controls on short screens', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const { api, sendTurn } = fakeApi();
    const { container } = render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const label = (key: string) => i18n.t(`desk:composer.${key}`);
    fireEvent.click(await screen.findByRole('button', { name: label('modeForwarded'), pressed: false }));
    fireEvent.change(screen.getByLabelText(label('forwardedLabel')), { target: { value: 'Quoted price' } });
    const socket = await startCall();
    const summary = container.querySelector('details > summary')!;
    expect(summary.parentElement).toHaveProperty('open', false);
    fireEvent.click(summary);
    expect(summary.parentElement).toHaveProperty('open', true);
    const draft = screen.getByLabelText(label('instructionLabel'));
    fireEvent.change(draft, { target: { value: 'Check this' } });
    draft.focus();
    act(() => socket.serverJson({ type: 'transcript_out', text: 'London '.repeat(200), final: true }));
    expect(document.activeElement).toBe(draft);
    expect(summary.parentElement).toHaveProperty('open', true);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:voice.hangup') }));
    expect(container.contains(summary)).toBe(false);
    expect(screen.getByLabelText(label('forwardedLabel'))).toHaveProperty('value', 'Quoted price');
    expect(screen.getByLabelText(label('instructionLabel'))).toHaveProperty('value', 'Check this');
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it('uses one transcript in an empty call and returns space to an incoming approval', async () => {
    const { api, sendTurn } = fakeApi();
    const { container } = render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    const bar = screen.getByTestId('voice-call-bar');
    const announcement = bar.querySelector('[aria-live="polite"]')!;
    const mute = within(bar).getByRole('button', { name: 'Mute the microphone' });
    mute.focus();
    expect(container.querySelector('.desk-welcome')).toBeNull();
    expect(announcement.childElementCount).toBe(0);
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Offer in Singapore?', final: true }));
    const transcript = screen.getByRole('log');
    expect(transcript).toHaveProperty('tabIndex', 0);
    expect(screen.getByText('Offer in Singapore?').closest('[role=log]')).toBe(transcript);
    act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
    act(() => socket.serverJson({ type: 'transcript_out', text: '$749.', final: true }));
    act(() => socket.serverJson({ type: 'transcript_out', text: '875/MT', final: true }));
    expect(screen.getByText('$749.875/MT').closest('[role=log]')).toBe(transcript);
    expect(document.activeElement).toBe(mute);

    act(() => socket.serverJson({ type: 'artifact', artifact: orderProposal() }));
    expect(within(bar).getByTestId('artifact-order-proposal')).toBeTruthy();
    expect(announcement.textContent).not.toContain('$749.875/MT');
    expect(bar.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(screen.getByText('$749.875/MT').closest('[role=log]')).toBe(transcript);
    expect(transcript).toHaveProperty('tabIndex', -1);
    expect(screen.getByTestId('desk-caption-vela')).toHaveProperty('tabIndex', 0);
    expect(document.activeElement).toBe(mute);
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it('keeps the compact transcript alongside existing chat history', async () => {
    const { api, savedEvents } = fakeApi();
    savedEvents.push(callEvent());
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'transcript_out', text: 'Current bid', final: true }));
    expect(screen.getByText('Rotterdam is the cheapest.')).toBeTruthy();
    const answer = screen.getByTestId('desk-caption-vela');
    expect(answer).toHaveProperty('tabIndex', 0);
    expect(answer.textContent).toBe('Current bid');
    expect(answer.closest('[role=log]')).toHaveProperty('tabIndex', -1);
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

  it.each(['Does that timing work?', 'I used the Rotterdam cutoff.'])(
    'offers one explicit hedge confirmation after hangup with “%s”', async text => {
      const { api, savedEvents, sendTurn } = fakeApi();
      const draft: VoyageDraftArtifact = {
        artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(),
        terms: {
          vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', quantity_mt: '500', delivery_window: '11–12 Jan',
          entry_usd_per_mt: '2000', hedge_period: 'Jan 2042', matched_long: true, target_usd_per_mt: '35',
          comparator: 'lt', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00Z',
        },
      };
      const create = vi.spyOn(voyagesApi, 'create').mockRejectedValue(new Error('Unexpected save'));
      try {
        render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true, watch_mode: 'manual' })} />);
        const socket = await startCall();
        act(() => socket.serverJson({ type: 'state', state: 'speaking' }));
        act(() => socket.serverJson({ type: 'artifact', artifact: draft }));
        expect(within(screen.getByTestId('desk-live-artifacts')).getByTestId('voyage-draft')).toBeTruthy();
        expect(screen.queryByTestId('voyage-save-draft')).toBeNull();

        savedEvents.push({ ...callEvent(), content: { text }, artifacts: [draft] });
        fireEvent.click(screen.getByRole('button', { name: 'End call' }));
        expect(await screen.findByText(text)).toBeTruthy();
        expect(screen.queryByTestId('desk-live-artifacts')).toBeNull();
        const review = within(screen.getByTestId('voyage-draft'));
        expect(review.getByText(i18n.t('desk:voyages.matchRequired', { quantity: '500' }))).toBeTruthy();
        expect(review.getByRole('button', { name: i18n.t('desk:voyages.confirmMatch') })).toHaveProperty('disabled', false);
        expect(create).not.toHaveBeenCalled();
        expect(sendTurn).not.toHaveBeenCalled();
      } finally {
        create.mockRestore();
      }
    },
  );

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

    expect(screen.getByRole('alert').textContent).toContain('Voice disconnected. Try again.');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('DeskSession dictation', () => {
  function renderResumable(api: DeskApi, owner = { id: 'account', active: true }) {
    const view = (open: boolean) => (
      <DeskReloadOwner.Provider value={owner}>
        <DeskDraftScope>
          {open && <DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />}
        </DeskDraftScope>
      </DeskReloadOwner.Provider>
    );
    const { rerender } = render(view(true));
    return (open: boolean) => rerender(view(open));
  }

  it.each(['listening', 'stopping', 'pagehide', 'disconnect', 'upstream', 'upstream after Stop', 'upstream without preview'])(
    'keeps the interruption warning when the user reopens Desk (%s)',
    async (stage) => {
      const { api, sendTurn } = fakeApi();
      const showDesk = renderResumable(api);
      await screen.findByLabelText('Message');
      const socket = await startDictation();
      act(() => {
        socket.serverJson({ type: 'transcript_in', text: 'Compare 500 MT B30', final: true });
        if (stage !== 'upstream without preview') {
          socket.serverJson({ type: 'transcript_in', text: 'for delivery in Rotterdam', final: false });
        }
      });
      if (stage === 'stopping' || stage === 'upstream after Stop' || stage === 'upstream without preview') {
        stopDictation();
        await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
      }
      if (stage === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
      if (stage === 'disconnect') act(() => socket.serverClose());
      if (stage.startsWith('upstream')) {
        // The gateway can fail before returning the last phrase, even
        // without a preview. It sends an error frame before closing.
        act(() => {
          socket.serverJson({ type: 'error', code: 'VOICE_UPSTREAM_UNAVAILABLE',
            message: 'The voice model is unavailable. Try again.' });
          socket.serverClose(1000);
        });
        expect(screen.getByRole('alert').textContent).toContain(i18n.t('desk:voice.errors.dictationInterrupted'));
      }
      showDesk(false);
      expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
      act(() => socket.serverJson({ type: 'transcript_in', text: 'late words', final: true }));
      showDesk(true);
      expect(await screen.findByLabelText('Message')).toHaveProperty('value', 'Compare 500 MT B30');
      expect(sendTurn).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain('Check the last few words');
      const dismiss = screen.getByRole('button', { name: 'Dismiss' });
      expect(dismiss.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
      fireEvent.click(dismiss);
      showDesk(false);
      showDesk(true);
      expect(await screen.findByLabelText('Message')).toHaveProperty('value', 'Compare 500 MT B30');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fakes.getUserMedia).toHaveBeenCalledTimes(1);
      expect(sendTurn).not.toHaveBeenCalled();
    },
  );

  it.each(['call', 'dictate'])('keeps a %s refusal separate from lost dictation', async mode => {
    const { api, sendTurn } = fakeApi();
    const showDesk = renderResumable(api);
    await screen.findByLabelText('Message');
    const socket = mode === 'call' ? await startCall() : await startDictation();
    act(() => {
      if (mode === 'call') socket.serverJson({ type: 'transcript_in', text: 'Compare 500 MT', final: false });
      socket.serverJson({ type: 'error', code: 'VOICE_UNAVAILABLE', message: 'Unavailable' });
    });
    expect(screen.getByRole('alert').textContent).toContain(i18n.t('desk:voice.errors.unavailable'));
    showDesk(false);
    showDesk(true);
    expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it.each(['end', 'pagehide', 'drawer', 'new blank', 'account'])(
    'scopes a mute when the first call ends before the chat is saved (%s)', async (step) => {
      const { api, raw } = fakeApi();
      const thread = { id: 'new-chat', title: 'New', status: 'open' as const, created_at: '', updated_at: '' };
      raw.threads.list.mockResolvedValueOnce([]).mockResolvedValue([{ ...thread, title: 'Renamed' }]);
      let create!: () => void;
      raw.threads.create.mockReturnValueOnce(new Promise(resolve => { create = () => resolve(thread); }));
      const showDesk = renderResumable(api);
      fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
      await waitFor(() => expect(raw.threads.create).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone' }));
      expect(screen.getByRole('button', { name: 'Mute the microphone', pressed: true })).toBeTruthy();
      if (step === 'drawer' || step === 'account') showDesk(false);
      else if (step === 'pagehide') act(() => { window.dispatchEvent(new Event('pagehide')); });
      else fireEvent.click(screen.getByRole('button', { name: 'End call' }));
      expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
      await act(async () => { create(); });
      if (step === 'drawer') showDesk(true);
      if (step === 'account') renderResumable(api, { id: 'other', active: true });
      if (step === 'new blank') {
        raw.threads.list.mockResolvedValue([thread]);
        raw.threads.create.mockResolvedValueOnce({ ...thread, id: 'different-chat' });
        fireEvent.click(await screen.findByRole('button', { name: 'New chat' }));
      }
      expect(raw.voice.ticket).not.toHaveBeenCalled();
      expect(FakeWebSocket.instances).toHaveLength(0);
      const retry = await startCall();
      expect(raw.threads.create).toHaveBeenCalledTimes(step === 'new blank' ? 2 : 1);
      expect(raw.voice.ticket.mock.calls).toEqual([[step === 'new blank' ? 'different-chat' : 'new-chat', 'call']]);
      FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
      const fresh = step === 'new blank' || step === 'account';
      expect(retry.audioFrames()).toHaveLength(fresh ? 1 : 0);
      expect(fakes.streams[1].track.enabled).toBe(fresh);
    },
  );

  it('keeps a dropped call muted after returning to this chat through Orders', async () => {
    const { api, raw } = fakeApi();
    const showDesk = renderResumable(api);
    const socket = await startCall();
    fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone' }));
    act(() => socket.serverClose());
    showDesk(false);
    showDesk(true);
    fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const retry = FakeWebSocket.last();
    act(() => retry.open());
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    expect(retry.audioFrames()).toHaveLength(0);
    expect(fakes.streams[1].track.enabled).toBe(false);
    expect(raw.voice.ticket.mock.calls).toEqual([['thread-1', 'call'], ['thread-1', 'call']]);
    fireEvent.click(screen.getByRole('button', { name: 'Mute the microphone', pressed: true }));
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    expect(retry.audioFrames()).toHaveLength(1);
  });

  it('keeps an interruption without final words in this conversation only, until sign-out', async () => {
    const { api, raw, sendTurn } = fakeApi();
    const first = { id: 'thread-1', title: 'Desk', status: 'open' as const, created_at: '', updated_at: '' };
    const second = { ...first, id: 'thread-2', title: 'Other' };
    const showDesk = renderResumable(api);
    await screen.findByLabelText('Message');
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'unconfirmed', final: false }));
    showDesk(false);
    raw.threads.list.mockResolvedValue([second, first]);
    showDesk(true);
    await screen.findByLabelText('Message');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Chat history'), { target: { value: first.id } });
    expect(await screen.findByLabelText('Message')).toHaveProperty('value', '');
    expect(screen.getByRole('alert').textContent).toContain('Check the last few words');
    showDesk(false);
    act(() => { window.dispatchEvent(new Event('verdaxis:auth-logout')); });
    raw.threads.list.mockResolvedValue([first]);
    showDesk(true);
    await screen.findByLabelText('Message');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it.each(['finished', 'disconnected'])('leaves no warning after sending a reviewed draft (%s)', async (outcome) => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const field = await screen.findByLabelText('Message');
    const socket = await startDictation();
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Compare prices', final: true }));
    if (outcome === 'finished') {
      stopDictation();
      await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
      act(() => socket.serverJson({ type: 'state', state: 'ended' }));
      expect(screen.queryByRole('alert')).toBeNull();
    } else {
      act(() => socket.serverClose());
      expect(screen.getByRole('alert').textContent).toContain('Check the last few words');
    }
    fireEvent.change(field, { target: { value: 'Compare prices in Rotterdam' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'Compare prices in Rotterdam' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['end', 'earlier line'])('keeps the reader at the %s if a warning shortens a dictated draft', async position => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const field = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    const socket = await startDictation();
    stopDictation();
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    const text = 'Compare 500 MT B30 only in Rotterdam under $740/MT.';
    act(() => socket.serverJson({ type: 'transcript_in', text, final: true }));

    // A short phone with its keyboard open fits one fewer line after the warning.
    let top = position === 'end' ? 16 : 0;
    Object.defineProperties(field, {
      scrollHeight: { configurable: true, value: 80 },
      clientHeight: { configurable: true, get: () => document.querySelector('[role="alert"]') ? 42 : 64 },
      scrollTop: { configurable: true, get: () => top,
        set: (next: number) => { top = Math.min(next, field.scrollHeight - field.clientHeight); } },
    });
    act(() => socket.serverJson({ type: 'error', code: 'VOICE_UPSTREAM_UNAVAILABLE', message: 'Voice unavailable.' }));
    expect(screen.getByRole('alert').textContent).toContain('Check the last few words');
    expect(field.value).toBe(text);
    expect(field.scrollTop).toBe(position === 'end' ? 38 : 0);
    expect(sendTurn).not.toHaveBeenCalled();
  });

  it.each(['typed', 'forwarded'])('waits for the last words after Stop before sending a %s draft', async (mode) => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const field = await screen.findByLabelText('Message');
    const forwarded = mode === 'forwarded';
    const offer = 'B30, 500 MT at $745/MT.';
    if (forwarded) {
      fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
      fireEvent.change(screen.getByLabelText('Paste the forwarded message'), { target: { value: offer } });
    }
    const socket = await startDictation();
    const first = 'Compare 500 MT';
    const last = 'only in Rotterdam under $740/MT.';
    const send = screen.getByRole('button', { name: 'Send' });
    act(() => socket.serverJson({ type: 'transcript_in', text: first, final: true }));
    expect(send).toHaveProperty('disabled', false);
    if (forwarded) {
      act(() => socket.serverJson({ type: 'transcript_in', text: 'only in Rotterdam', final: false }));
      expect(send).toHaveProperty('disabled', true);
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
      expect(sendTurn).not.toHaveBeenCalled();
    }
    stopDictation();
    expect(send).toHaveProperty('disabled', true);
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    // An earlier listening state can arrive after the microphone was stopped.
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(screen.getByText('Finishing dictation…')).toBeTruthy();
    const stop = screen.getByRole('button', { name: 'Stop dictation' });
    expect(stop.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(stop);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    fireEvent.click(send);
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    expect(sendTurn).not.toHaveBeenCalled();
    act(() => socket.serverJson({ type: 'transcript_in', text: last, final: true }));
    expect(field).toHaveProperty('value', first + ' ' + last);
    expect(send).toHaveProperty('disabled', true);
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));
    expect(sendTurn).not.toHaveBeenCalled();
    expect(send).toHaveProperty('disabled', false);
    fireEvent.click(send);
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({
      text: first + ' ' + last,
      mode: forwarded ? 'forwarded' : 'dictate',
      ...(forwarded ? { attached_untrusted_text: offer } : {}),
    });
  });

  it('puts dictated words in the draft and sends nothing until the user taps Send', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Please' } });

    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last();
    act(() => socket.open());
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

  it('protects a final dictation phrase that arrives in the same render as Send', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'Check this price' } });
    const socket = await startDictation();
    const send = screen.getByRole('button', { name: 'Send' });
    await act(async () => {
      socket.serverJson({ type: 'transcript_in', text: 'only if below 750', final: true });
      fireEvent.click(send);
    });
    expect(draft.value).toBe('Check this price only if below 750');
    expect(sendTurn).not.toHaveBeenCalled();
    fireEvent.click(send);
    await waitFor(() => expect(sendTurn).toHaveBeenCalledExactlyOnceWith('thread-1', expect.objectContaining({
      mode: 'dictate', text: 'Check this price only if below 750',
    })));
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
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));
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
    const review = screen.getByRole('alert').querySelector('button');
    expect(review).toBeTruthy();
    fireEvent.click(review!);
    expect(screen.getByRole('dialog').textContent).toContain('Buy 500');
    expect(draft.value).toBe('Also check Rotterdam');
    expect(sendTurn).toHaveBeenCalledTimes(1);
  });

  it('puts pasted text back after a failed forwarded send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const pasted = screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(pasted, { target: { value: 'Offer: 500 MT B30 at 748' } });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(pasted.value).toBe('');
    await act(async () => turn.reject(new Error('network down')));

    expect(pasted.value).toBe('Offer: 500 MT B30 at 748');
  });

  it.each(['before Send', 'after reopening'])('keeps the next phrase separate when dictation starts %s', async stage => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    const showDesk = renderResumable(api);
    const field = await screen.findByLabelText('Message');
    const first = 'Compare 500 MT in Singapore.';
    const next = 'Show 50 MT in Rotterdam.';
    const active = stage === 'before Send' ? await startDictation() : undefined;
    if (active) act(() => active.serverJson({ type: 'transcript_in', text: first, final: true }));
    else fireEvent.change(field, { target: { value: first } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    if (!active) {
      showDesk(false);
      showDesk(true);
      await screen.findByLabelText('Message');
    }
    const socket = active ?? await startDictation();
    await act(async () => turn.reject(new DeskApiError('Unavailable', 503, null)));
    act(() => socket.serverJson({ type: 'transcript_in', text: next, final: true }));
    expect(screen.getByLabelText('Message')).toHaveProperty('value', next);
    expect(document.querySelector('[data-desk-unsent]')).toBeTruthy();
    expect(sendTurn).toHaveBeenCalledTimes(1);
  });

  it.each(['final', 'empty', 'interrupted'])('keeps a failed quote separate from a new dictation (%s)', async outcome => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    const showDesk = renderResumable(api);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const first = 'Compare 500 MT in Singapore.';
    const quote = 'Singapore B30 at $745/MT';
    const next = 'Show only 50 MT in Rotterdam.';
    const instruction = () => screen.getByLabelText(i18n.t('desk:composer.instructionLabel'));
    const attachment = () => screen.getByLabelText('Paste the forwarded message');
    fireEvent.change(instruction(), { target: { value: first } });
    fireEvent.change(attachment(), { target: { value: quote } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    const socket = await startDictation();
    if (outcome !== 'empty') act(() => socket.serverJson({ type: 'transcript_in', text: 'Show only', final: false }));
    stopDictation();
    await waitFor(() => expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]));
    if (outcome === 'interrupted') {
      act(() => socket.serverJson({ type: 'error', code: 'VOICE_UPSTREAM_UNAVAILABLE', message: 'Disconnected' }));
    }
    await act(async () => turn.reject(new DeskApiError('Unavailable', 503, null)));
    if (outcome !== 'interrupted') act(() => {
      socket.serverJson({ type: 'transcript_in', text: outcome === 'final' ? next : '', final: true });
      socket.serverJson({ type: 'state', state: 'ended' });
    });
    expect(instruction()).toHaveProperty('value', outcome === 'final' ? next : '');
    expect(attachment()).toHaveProperty('value', '');
    expect(sendTurn).toHaveBeenCalledTimes(1);
    showDesk(false);
    showDesk(true);
    await screen.findByLabelText('Paste the forwarded message');
    if (outcome === 'interrupted') expect(screen.getByText(i18n.t('desk:voice.errors.dictationInterrupted'))).toBeTruthy();
    fireEvent.click(document.querySelector('[data-desk-unsent]')!);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(first);
    expect(dialog.textContent).toContain(quote);
    fireEvent.click(dialog.querySelector('[data-desk-retry]')!);
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
    expect(sendTurn.mock.calls[1]).toEqual(sendTurn.mock.calls[0]);
    expect(instruction()).toHaveProperty('value', outcome === 'final' ? next : '');
    expect(attachment()).toHaveProperty('value', '');
  });

  it('does not put a failed instruction back beside a new forwarded message pasted during the send', async () => {
    const { api, sendTurn } = fakeApi();
    const turn = holdNextTurn(sendTurn);
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const instruction = screen.getByLabelText(i18n.t('desk:composer.instructionLabel')) as HTMLTextAreaElement;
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
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const instruction = screen.getByLabelText(i18n.t('desk:composer.instructionLabel')) as HTMLTextAreaElement;
    fireEvent.change(instruction, { target: { value: 'Accept this quote' } });
    fireEvent.change(screen.getByLabelText('Paste the forwarded message'), {
      target: { value: 'Quote A: 500 MT B30 at 748' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    // While quote A is in flight, the user starts a typed message.
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: true }));
    await act(async () => turn.reject(new Error('network down')));

    // In Type mode quote A is hidden, so "Accept this quote" must not come back alone.
    const message = screen.getByLabelText('Message') as HTMLTextAreaElement;
    expect(message.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getByRole('button', { name: CALL_BUTTON })).toBeTruthy();
  });

  it('keeps pasted text that a typed message did not send', async () => {
    const { api, sendTurn } = fakeApi();
    render(<DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />);
    const draft = await screen.findByLabelText('Message') as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
    const pasted = screen.getByLabelText('Paste the forwarded message') as HTMLTextAreaElement;
    fireEvent.change(pasted, { target: { value: 'Offer: 500 MT B30 at 748' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: true }));
    fireEvent.change(draft, { target: { value: 'What is the cheapest B30?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    expect(sendTurn.mock.calls[0][1]).toMatchObject({ text: 'What is the cheapest B30?', mode: 'type' });
    expect(sendTurn.mock.calls[0][1]).not.toHaveProperty('attached_untrusted_text');
    await waitFor(() => expect(draft.value).toBe(''));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded'), pressed: false }));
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
    socket.serverAudio(pcmBytes(OPENING_AUDIO));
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
    // An ended device, unlike a temporary source mute, cannot reconnect.
    act(() => fakes.streams[0].track.endFromSource());
    expect(bar.dataset.presence).toBe('error');
    expect(bar.dataset.mic).toBe('off');
    expect(within(bar).getByRole('alert').textContent).toContain(i18n.t('desk:voice.errors.micUnavailable'));
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(screen.getByRole('button', { name: CALL_BUTTON })).toHaveProperty('disabled', false);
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

  it('keeps focus on Stop dictation, and a late server state does not blame a stopped microphone', async () => {
    const animation = installFrames();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const toggle = await screen.findByRole('button', { name: 'Dictate' });
    toggle.focus();
    await act(async () => { fireEvent.click(toggle); });
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    animation.step();
    const stop = within(panel()).getByRole('button', { name: 'Stop dictation' });
    expect(document.activeElement).toBe(stop);
    const socket = FakeWebSocket.instances[0];
    act(() => socket.open());

    await act(async () => { fireEvent.click(stop); });
    expect(document.activeElement).toBe(stop);
    expect(stop.getAttribute('aria-disabled')).toBe('true');
    expect(panel().dataset.presence).toBe('working');
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(panel().dataset.presence).toBe('working');
    expect(within(panel()).queryByText(/Check your microphone/)).toBeNull();
  });

  it('gives a checked answer once via local playback or an announcement while preserving captions and call focus', async () => {
    installFrames();
    const engine = installSpeechFakes();
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    const bar = panel();
    const region = bar.querySelector('[aria-live="polite"]')!;
    const mute = within(bar).getByRole('button', { name: 'Mute the microphone' });
    mute.focus();
    const text = 'Your spread is -12.5 USD/mt.';
    act(() => {
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'transcript_out', text, final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    const [utterance] = engine.speak.mock.calls[0];
    expect(bar.dataset.presence).toBe('listening');
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe(text);
    expect(region.textContent).toBe('');
    act(() => utterance.onstart?.());
    expect(bar.dataset.presence).toBe('speaking');
    expect(bar.dataset.mic).toBe('on');
    expect(region.textContent).toBe('');
    act(() => utterance.onerror?.());
    expect(region.textContent).toBe('Vela: ' + text);
    expect(bar.dataset.presence).toBe('listening');
    expect(document.activeElement).toBe(mute);
    expect(engine.speak).toHaveBeenCalledOnce();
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
  const session = (screenProp?: VelaScreen, api = fakeApi().api) => (
    <DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} screen={screenProp} />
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
    const { api } = fakeApi();
    const { rerender } = render(session(waiting, api));
    const socket = await startCall();
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    fireEvent.click(screen.getByRole('button', { name: /^Open .*Singapore/ }));
    expect(waiting.openHeld).toHaveBeenCalled();

    rerender(session(velaScreen({ latest: { view: { kind: 'page', page: 'trades' }, held: false } }), api));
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
    const workspace = velaScreen();
    render(session(workspace));
    await screen.findByLabelText('Message');
    const dictation = await startDictation();
    expect(new URL(dictation.url).searchParams.has('screen')).toBe(false);
    act(() => {
      dictation.serverJson({ type: 'show_view', view, requested: true });
      dictation.serverJson({ type: 'artifact', artifact: orderProposal() });
      dictation.serverJson({ type: 'transcript_in', text: 'Check B30', final: true });
    });
    expect(workspace.show).not.toHaveBeenCalled();
    expect(screen.queryByTestId('artifact-order-proposal')).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveProperty('value', 'Check B30');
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
  const nextCall = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    fireEvent.click(await screen.findByRole('button', { name: CALL_BUTTON }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const socket = FakeWebSocket.last();
    act(() => socket.open());
    return socket;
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

  it('keeps a completed call answer through partial history, hangup and a quick return', async () => {
    const call = await callWithCard();
    call.raw.threads.events.mockResolvedValueOnce([heardEvent()]);
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(within(log()).getAllByText('Bid for B30')).toHaveLength(1);
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    await act(async () => undefined);
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: CALL_BUTTON }));
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const fresh = FakeWebSocket.last();
    act(() => fresh.open());
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    call.savedEvents.push(heardEvent(), answerEvent());
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    expect(screen.queryByTestId('desk-caption-vela')).toBeNull();
    expect(call.sendTurn).not.toHaveBeenCalled();
  });

  it('reconciles checked call captions after an independent reconnect history read', async () => {
    const call = await callWithCard();
    call.raw.threads.events.mockRejectedValueOnce(new Error('offline'));
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe('Your bid is ready.');
    call.savedEvents.push(heardEvent(), answerEvent());
    await act(async () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    expect(call.raw.threads.events).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('desk-caption-vela')).toBeNull();
    expect(screen.queryByTestId('desk-caption-user')).toBeNull();
    expect(within(log()).getAllByText('Bid for B30')).toHaveLength(1);
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
  });

  it('keeps an answer at hangup once playback starts, even before listening resumes', async () => {
    const call = await callWithCard();
    act(() => {
      call.socket.serverJson({ type: 'state', state: 'speaking' });
      call.socket.serverAudio(pcmBytes(OPENING_AUDIO));
    });
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    await act(async () => undefined);
    expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
    expect(call.sendTurn).not.toHaveBeenCalled();
  });

  it('drops a possibly incomplete price if the call stops before playback or listening', async () => {
    render(<DeskSession api={fakeApi().api} capabilities={capabilities({ voice_enabled: true })} />);
    const socket = await startCall();
    act(() => {
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverJson({ type: 'transcript_out', text: 'It costs $72', final: true });
    });
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe('It costs $72');
    fireEvent.click(screen.getByRole('button', { name: 'End call' }));
    await act(async () => undefined);
    expect(screen.queryByText('It costs $72')).toBeNull();
  });

  it('retires the last caption on barge-in before any new words arrive', async () => {
    const call = await callWithCard();
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(screen.getByTestId('desk-caption-vela').textContent).toBe('Your bid is ready.');
    act(() => call.socket.serverJson({ type: 'barge_in' }));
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
    expect(record.querySelector('summary')?.textContent).toContain('B30 · Singapore · 2,500 MT · Limit $748.00/MT');
    expect(within(record).getByText('Order ID: order-9')).toBeTruthy();
  });

  it.each(['confirmed', 'rejected', 'expired'] as const)(
    'reads fills only for a confirmed bid in saved call history (%s)', async status => {
      const { api, savedEvents } = fakeApi();
      const order = status === 'confirmed' ? 'order-9' : null;
      const event = answerEvent();
      event.artifacts = [orderProposal({ status, order_id: order })];
      savedEvents.push(heardEvent(), event);
      const transport = vi.fn().mockResolvedValue({
        proposal: {
          ...proposalRow('proposal-1'), status, order_id: order, event_id: event.id, total_value_usd: '1870000.00',
          execution: {
            order_id: order, order_status: 'FILLED', order_version: 2, as_of: '2026-12-26T08:00:00Z',
            trade_count: 2, matched_quantity_mt: '2500', matched_value_usd: '1850000.00',
            average_price_usd_per_mt: '740.00', below_limit_usd: '20000.00',
            remaining_quantity_mt: '0', pending_quantity_mt: '0',
          },
        },
      });
      api.proposals = createDeskApi(transport).proposals;
      render(<DeskReloadOwner.Provider value={{ id: 'voice-buyer', active: true }}>
        <DeskSession api={api} capabilities={capabilities({ voice_enabled: true })} />
      </DeskReloadOwner.Provider>);
      const record = await screen.findByTestId('artifact-order-proposal');
      const summary = record.querySelector('summary')!;
      expect(summary.textContent).toContain('B30 · Singapore · 2,500 MT · ');
      expect(transport).not.toHaveBeenCalled();
      fireEvent.click(summary);
      if (status === 'confirmed') {
        const fills = await within(record).findByTestId('bid-execution');
        expect(summary.textContent).toContain('Limit $748.00/MT');
        expect(fills.textContent).toContain('2,500 MT matched at $740.00/MT on average');
        expect(transport).toHaveBeenCalledExactlyOnceWith('/desk/proposals/proposal-1',
          { signal: expect.any(AbortSignal), cache: 'no-store' });
      } else {
        await act(async () => undefined);
        expect(summary.textContent).toContain('2,500 MT · $748.00/MT');
        expect(summary.textContent).not.toContain('Limit');
        expect(within(record).queryByTestId('bid-execution')).toBeNull();
        expect(transport).not.toHaveBeenCalled();
      }
    },
  );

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
      expect(document.querySelector('.motion-check, .motion-ring[data-done]')).toBeNull();
    }
    await act(async () => answer({ proposal: { ...proposal }, order: { id: 'order-9', status: 'OPEN' } }));

    expect(bar().dataset.cards).toBeUndefined();
    const record = within(log()).getByTestId('artifact-order-proposal');
    expect(record.classList.contains('motion-pulse')).toBe(true);
    expect(record.querySelector('summary .motion-ring[data-done]')).toBeTruthy();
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

  it('picks up the final turn when a confirmation stays open past the end-of-call recheck', async () => {
    localStorage.setItem('verdaxis_velaCards', 'chat');
    const call = await callWithCard();
    fireEvent.click(within(log()).getByRole('button', { name: 'Review and confirm' }));
    const dialog = await screen.findByRole('dialog');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await finishTurn(call);
      act(() => call.socket.serverJson({ type: 'state', state: 'ended' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(CALL_END_RECHECK_MS * 2); });
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(call.raw.threads.events).toHaveBeenCalledTimes(1);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(CALL_END_RECHECK_MS); });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(log()).getAllByText('Your bid is ready.')).toHaveLength(1);
      expect(call.raw.threads.events).toHaveBeenCalledTimes(2);
      expect(screen.getAllByTestId('artifact-order-proposal')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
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

  it.each(['history', 'gateway before history', 'gateway after history'])(
    'never reopens a withdrawn order when call and history disagree (%s)', async source => {
      const call = await callWithCard();
      const withdrawn = orderProposal({ status: 'rejected' });
      const update = () => act(() => call.socket.serverJson({ type: 'artifact', artifact: withdrawn }));
      if (source === 'gateway before history') update();
      const answer = source === 'history' ? { ...answerEvent(), artifacts: [withdrawn] } : answerEvent();
      call.savedEvents.push(heardEvent(), answer);
      await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
      if (source === 'gateway after history') {
        fireEvent.click(within(bar()).getByRole('button', { name: 'Review and confirm' }));
        expect(screen.getByRole('dialog')).toBeTruthy();
        update();
      }
      act(() => call.socket.serverJson({ type: 'artifact', artifact: orderProposal() }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull();
      expect(within(log()).getByText(i18n.t('desk:status.rejected'))).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
      expect(screen.getAllByTestId('artifact-order-proposal')).toHaveLength(1);
    },
  );

  it('keeps a withdrawal when the next call starts before history catches up', async () => {
    const call = await callWithCard();
    await finishTurn(call);
    act(() => call.socket.serverJson({ type: 'artifact', artifact: orderProposal({ status: 'rejected' }) }));
    const next = await nextCall();
    expect(within(log()).getByText(i18n.t('desk:status.rejected'))).toBeTruthy();
    act(() => next.serverJson({ type: 'artifact', artifact: orderProposal() }));
    expect(within(log()).getByText(i18n.t('desk:status.rejected'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
    expect(screen.getAllByTestId('artifact-order-proposal')).toHaveLength(1);
  });

  it('leaves an earlier pending order in chat while a new one waits below', async () => {
    const call = await callWithCard();
    await finishTurn(call);
    const next = await nextCall();
    const fresh = orderProposal({ artifact_id: 'second', proposal_id: 'second-order', delivery_point: 'Rotterdam' });
    act(() => next.serverJson({ type: 'artifact', artifact: fresh }));
    expect(within(log()).getByText('Singapore')).toBeTruthy();
    expect(within(log()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();
    expect(within(bar()).getByText('Rotterdam')).toBeTruthy();
    expect(within(bar()).getByRole('button', { name: 'Review and confirm' })).toBeTruthy();
  });

  it('blocks a call order when its saved quantity differs from the spoken proposal', async () => {
    const call = await callWithCard();
    const changed = orderProposal({ quantity_mt: '3500', total_value_usd: '2618000.00' });
    call.savedEvents.push(heardEvent(), { ...answerEvent(), artifacts: [changed] });
    await act(async () => call.socket.serverJson({ type: 'state', state: 'listening' }));
    expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull();
    const record = within(log()).getByTestId('artifact-order-proposal');
    expect(within(record).getByRole('alert').textContent).toContain(i18n.t('desk:errors.orderTermsChanged'));
    const review = within(record).getByRole('button', { name: 'Review and confirm' });
    expect(review).toHaveProperty('disabled', true);
    fireEvent.click(review);
    expect(screen.queryByRole('dialog')).toBeNull();
    await nextCall();
    expect(within(log()).getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', true);
  });

  it('moves an expired order out of the panel', async () => {
    const call = await callWithCard();
    const soon = orderProposal({ expires_at: new Date(Date.now() + 80).toISOString() });
    act(() => call.socket.serverJson({ type: 'artifact', artifact: soon }));
    expect(within(bar()).getByTestId('artifact-order-proposal')).toBeTruthy();
    await waitFor(() => expect(within(bar()).queryByTestId('artifact-order-proposal')).toBeNull());
    const record = within(log()).getByTestId('artifact-order-proposal');
    expect(within(record).getByText(i18n.t('desk:status.expired'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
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
      expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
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
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
    top = 200;
    fireEvent.scroll(feed);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
    await finishTurn(call);
    expect(feed.scrollTop).toBe(200);
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });
});
