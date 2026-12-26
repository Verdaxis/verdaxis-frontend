import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { AgentComposer } from '../AgentComposer';
import { insertTranscript } from '../DictateButton';
import { api } from '../../../../services/api';
import { AgentError, type AgentMessageInput } from '../../api/agentTypes';
import { FINISH_TIMEOUT_MS } from '../../voice/dictation';
import { loadNamespace } from '../../../../i18n';
import copy from '../../../../locales/en/agent.json';
import { FakeWebSocket, installVoiceFakes, speak, type VoiceFakes } from '../../../../tests/fakes/voiceFakes';

const ability = vi.hoisted(() => ({ value: { allowed: true, reasonCode: null, reason: null } as unknown }));
vi.mock('../../../../context/AbilitiesContext', () => ({ useAbility: () => ability.value }));

const token = {
    token: 'auth_tokens/fake',
    model: 'gemini-3.5-transcribe-live',
    endpoint: 'wss://live.example.test/ws/BidiGenerateContentConstrained',
    expiresAt: '2026-12-01T05:00:00Z',
};

// jsdom has no PointerEvent, so `fireEvent.pointerDown` would give an event without `button`.
class FakePointerEvent extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
    }
}

let fakes: VoiceFakes;
let send: Mock<(input: AgentMessageInput) => Promise<boolean>>;
beforeEach(async () => {
    vi.restoreAllMocks();
    await loadNamespace('agent');
    fakes = installVoiceFakes();
    vi.stubGlobal('PointerEvent', FakePointerEvent);
    ability.value = { allowed: true, reasonCode: null, reason: null };
    vi.spyOn(api.agent, 'transcriptionToken').mockResolvedValue(token);
    send = vi.fn(async (_input: AgentMessageInput) => true);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const sendButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
const dictate = () => screen.findByRole('button', { name: 'Dictate: hold to speak' });

function show() {
    return render(<AgentComposer disabled={false} pending={false} send={send} />);
}

function typeWithCaret(value: string, caret: number) {
    fireEvent.change(field(), { target: { value } });
    field().setSelectionRange(caret, caret);
}

/** Presses the button and waits until the microphone and the session are open. */
async function pressAndListen(button: HTMLElement) {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    await waitFor(() => expect(FakeWebSocket.last).toBeDefined());
    act(() => FakeWebSocket.last.accept());
    await screen.findByText('Listening. Release to stop.');
    return FakeWebSocket.last;
}

function transcript(socket: FakeWebSocket, text: string, final: boolean) {
    const content = final ? { inputTranscription: { text } } : { interimInputTranscription: { text } };
    act(() => socket.receive({ serverContent: content }));
}

const audioEnd = { realtimeInput: { audioStreamEnd: true } };
const finishingText = copy.dictate.finishing;

/** Releases the button and checks that the dictation waits for the last words. */
function releaseAndFinish(button: HTMLElement, socket: FakeWebSocket) {
    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(socket.sent.at(-1)).toEqual(audioEnd);
    expect(screen.getByText(finishingText)).toBeTruthy();
}

describe('insertTranscript', () => {
    it('puts the words at the caret with one space at each join', () => {
        expect(insertTranscript({ before: 'Buy', after: 'please' }, '921 MT')).toEqual({
            value: 'Buy 921 MT please', caret: 10,
        });
        expect(insertTranscript({ before: 'Buy ', after: '' }, 'B30')).toEqual({ value: 'Buy B30', caret: 7 });
        expect(insertTranscript({ before: '', after: '' }, 'B30')).toEqual({ value: 'B30', caret: 3 });
    });
});

describe('DictateButton in the composer', () => {
    it('is absent without the voice ability', async () => {
        ability.value = { allowed: false, reasonCode: 'AGENT_VOICE_DISABLED', reason: null };
        show();
        await act(async () => undefined);
        expect(screen.queryByRole('button', { name: 'Dictate: hold to speak' })).toBeNull();
        ability.value = undefined;
        cleanup();
        show();
        await act(async () => undefined);
        expect(screen.queryByRole('button', { name: 'Dictate: hold to speak' })).toBeNull();
    });

    it('writes the transcript at the caret, never sends, and lets the user edit before Send', async () => {
        show();
        const button = await dictate();
        typeWithCaret('Buy please', 3);
        const socket = await pressAndListen(button);
        expect(new URL(socket.url).searchParams.get('access_token')).toBe(token.token);
        speak(100);
        expect(socket.audioMessages()).toHaveLength(1);
        transcript(socket, 'nine', false);
        expect(field().value).toBe('Buy nine please');
        transcript(socket, '921 MT', true);
        expect(field().value).toBe('Buy 921 MT please');
        expect(field().readOnly).toBe(true);
        expect(sendButton().disabled).toBe(true);

        fireEvent.pointerUp(button, { pointerId: 1 });
        expect(socket.sent.at(-1)).toEqual(audioEnd);
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(screen.getByText(finishingText)).toBeTruthy();
        speak(500);
        expect(socket.audioMessages()).toHaveLength(1);

        act(() => socket.receive({ serverContent: { generationComplete: true } }));
        expect(socket.closeCalls).toEqual([1000]);
        expect(field().readOnly).toBe(false);
        expect(document.activeElement).toBe(field());
        expect(send).not.toHaveBeenCalled();

        fireEvent.change(field(), { target: { value: 'Buy 921 MT of B30 please' } });
        fireEvent.click(sendButton());
        await waitFor(() => expect(send).toHaveBeenCalledWith({ text: 'Buy 921 MT of B30 please', untrusted: [] }));
        expect(send).toHaveBeenCalledOnce();
    });

    it('holds with Space and requests one token for each press', async () => {
        show();
        const button = await dictate();
        button.focus();
        fireEvent.keyDown(button, { key: ' ' });
        fireEvent.keyDown(button, { key: ' ', repeat: true });
        await waitFor(() => expect(FakeWebSocket.last).toBeDefined());
        act(() => FakeWebSocket.last.accept());
        await screen.findByText('Listening. Release to stop.');
        fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
        expect(api.agent.transcriptionToken).toHaveBeenCalledTimes(1);

        fireEvent.keyUp(button, { key: ' ' });
        expect(FakeWebSocket.last.sent.at(-1)).toEqual(audioEnd);
        act(() => FakeWebSocket.last.serverClose(1000, ''));
        await waitFor(() => expect(screen.queryByText(finishingText)).toBeNull());

        fireEvent.keyDown(button, { key: 'Enter' });
        await waitFor(() => expect(api.agent.transcriptionToken).toHaveBeenCalledTimes(2));
        expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('shows the line for a refused microphone and closes the session', async () => {
        fakes.getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
        show();
        fireEvent.pointerDown(await dictate(), { button: 0, pointerId: 1 });
        expect((await screen.findByRole('alert')).textContent)
            .toBe('Allow the microphone in the browser to dictate.');
        expect(FakeWebSocket.last.closeCalls).toEqual([1000]);
        // The field leaves read-only in an effect after the commit that shows the alert.
        await waitFor(() => expect(field().readOnly).toBe(false));
    });

    it('shows the line for a missing microphone', async () => {
        fakes.getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotFoundError' }));
        show();
        fireEvent.pointerDown(await dictate(), { button: 0, pointerId: 1 });
        expect((await screen.findByRole('alert')).textContent)
            .toBe('No microphone was found. Connect one to dictate.');
    });

    it.each([
        [new AgentError('rate_limited', 42), 'Too many dictations. Try again in 42 seconds.'],
        [new AgentError('rate_limited'), 'Too many dictations. Try again shortly.'],
        [new AgentError('unavailable'), 'Dictation is not available now. Use the keyboard.'],
    ])('shows a failed token request without opening the microphone (%s)', async (error, text) => {
        vi.mocked(api.agent.transcriptionToken).mockRejectedValue(error);
        show();
        fireEvent.pointerDown(await dictate(), { button: 0, pointerId: 1 });
        expect((await screen.findByRole('alert')).textContent).toBe(text);
        expect(fakes.getUserMedia).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
    });

    it('stops the microphone and keeps the text when the session closes early', async () => {
        show();
        const socket = await pressAndListen(await dictate());
        transcript(socket, 'Spore', true);
        act(() => socket.serverClose(1011, 'auth token has expired'));
        expect((await screen.findByRole('alert')).textContent)
            .toBe('Dictation stopped early. Check the text in the message field.');
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(field().value).toBe('Spore');
        // The field leaves read-only in an effect after the commit that shows the alert.
        await waitFor(() => expect(field().readOnly).toBe(false));
    });

    it('stops the microphone and closes the session when the panel closes while listening', async () => {
        const view = show();
        const socket = await pressAndListen(await dictate());
        view.unmount();
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(socket.closeCalls).toEqual([1000]);
        speak(500);
        expect(socket.audioMessages()).toHaveLength(0);
    });

    it('opens no microphone when the panel closes while the token is requested', async () => {
        let resolveToken!: (value: typeof token) => void;
        vi.mocked(api.agent.transcriptionToken).mockReturnValue(new Promise(resolve => { resolveToken = resolve; }));
        const view = show();
        fireEvent.pointerDown(await dictate(), { button: 0, pointerId: 1 });
        view.unmount();
        await act(async () => resolveToken(token));
        expect(fakes.getUserMedia).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
    });

    it('keeps waiting for the last words after a blur, a pointer cancel or a second key release', async () => {
        show();
        const button = await dictate();
        const socket = await pressAndListen(button);
        transcript(socket, 'Buy', true);
        releaseAndFinish(button, socket);

        fireEvent.blur(button);
        fireEvent.pointerCancel(button, { pointerId: 1 });
        fireEvent.keyUp(button, { key: ' ' });
        expect(socket.closeCalls).toEqual([]);
        expect(screen.getByText(finishingText)).toBeTruthy();

        transcript(socket, '921 MT', true);
        expect(field().value).toBe('Buy 921 MT');
        act(() => socket.receive({ serverContent: { generationComplete: true } }));
        expect(socket.closeCalls).toEqual([1000]);
        expect(field().readOnly).toBe(false);
    });

    it('stops the microphone and closes the session when the panel closes while the last words arrive', async () => {
        const view = show();
        const button = await dictate();
        const socket = await pressAndListen(button);
        releaseAndFinish(button, socket);
        view.unmount();
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(socket.closeCalls).toEqual([1000]);
        speak(500);
        expect(socket.audioMessages()).toHaveLength(0);
    });

    it('closes the session with the text that arrived when the last words take too long', async () => {
        show();
        const button = await dictate();
        const socket = await pressAndListen(button);
        transcript(socket, 'Spore', true);
        vi.useFakeTimers();
        releaseAndFinish(button, socket);

        act(() => vi.advanceTimersByTime(FINISH_TIMEOUT_MS - 1));
        expect(socket.closeCalls).toEqual([]);
        act(() => vi.advanceTimersByTime(1));
        expect(socket.closeCalls).toEqual([1000]);
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expect(screen.queryByText(finishingText)).toBeNull();
        expect(field().value).toBe('Spore');
        expect(field().readOnly).toBe(false);
    });

    it('stops the microphone that opens after a release before listening', async () => {
        let grantMicrophone!: () => void;
        fakes.getUserMedia.mockReturnValue(new Promise(resolve => {
            grantMicrophone = () => resolve({ getTracks: () => [fakes.track] });
        }));
        show();
        const button = await dictate();
        fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
        await waitFor(() => expect(fakes.getUserMedia).toHaveBeenCalledOnce());
        const socket = FakeWebSocket.last;
        act(() => socket.accept());
        fireEvent.pointerUp(button, { pointerId: 1 });
        expect(socket.closeCalls).toEqual([1000]);

        await act(async () => grantMicrophone());
        await waitFor(() => expect(fakes.track.stop).toHaveBeenCalledOnce());
        speak(500);
        expect(socket.audioMessages()).toHaveLength(0);
        expect(field().readOnly).toBe(false);
    });
});
