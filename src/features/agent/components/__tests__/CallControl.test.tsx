import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../AgentPanel';
import { api, ApiError, ApiOutcomeUnknownError } from '../../../../services/api';
import { AgentError, type AgentDraft } from '../../api/agentTypes';
import type { VoiceCallSession, VoiceToolResult } from '../../api/voiceCallWire';
import { voiceCallApi } from '../../api/voiceCallApi';
import { pcmToBase64 } from '../../voice/liveSession';
import { loadNamespace } from '../../../../i18n';
import {
    FakeAudioContext,
    FakeWebSocket,
    installVoiceFakes,
    type VoiceFakes,
} from '../../../../tests/fakes/voiceFakes';

const ability = vi.hoisted(() => ({ value: { allowed: true, reasonCode: null, reason: null } as unknown }));
vi.mock('../../../../context/AbilitiesContext', () => ({ useAbility: () => ability.value }));

const conversation = { id: 'c', status: 'open' as const, createdAt: '2026-12-01', updatedAt: '2026-12-01' };
const callSession: VoiceCallSession = {
    sessionId: 's1',
    token: 'auth_tokens/call',
    model: 'gemini-3.8-live',
    endpoint: 'wss://live.example.test/ws/BidiGenerateContentConstrained',
    expiresAt: '2026-12-01T05:00:00Z',
    maxSeconds: 900,
};
const offers: VoiceToolResult = { ok: true, provenance: 'LIVE', content: { items: [] } };
const draft: AgentDraft = {
    id: 'd1', conversationId: 'c', marketProduct: 'B30', side: 'BID', deliveryPoint: 'Singapore',
    availabilityWindow: 'Feb 2027', quantityMt: 921, limitPriceUsd: 990, expiresAt: null,
    status: 'draft', createdAt: '', updatedAt: '', termsDigest: '', sourceText: 'bid 921', orderId: null,
};

/** The form of `crypto.randomUUID()`, the only form of a client turn ID that the backend accepts. */
const LOWERCASE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const anyTurnId = expect.stringMatching(LOWERCASE_UUID);

const startText = 'Start a call';
const endText = 'End the call';
const liveText = 'In a call. Speak freely; the assistant stops when you speak.';
const timeLimitText = 'The call reached its time limit. Start a new call to continue.';
const lostText = 'The call was lost.';
const sessionEndedText = 'The call session has ended. Start a new call to continue.';

let fakes: VoiceFakes;
beforeEach(async () => {
    vi.restoreAllMocks();
    await loadNamespace('agent');
    fakes = installVoiceFakes();
    ability.value = { allowed: true, reasonCode: null, reason: null };
    vi.spyOn(api.agent, 'listConversations').mockResolvedValue([conversation]);
    vi.spyOn(api.agent, 'history').mockResolvedValue({ ...conversation, messages: [], drafts: [] });
    vi.spyOn(api.agent, 'createConversation').mockResolvedValue(conversation);
    vi.spyOn(api.agent, 'transcriptionToken').mockImplementation(() => new Promise(() => {}));
    vi.spyOn(voiceCallApi, 'voiceSession').mockResolvedValue(callSession);
    vi.spyOn(voiceCallApi, 'voiceToolCall').mockResolvedValue(offers);
    vi.spyOn(voiceCallApi, 'voiceTurn').mockResolvedValue({ userSeq: 3, assistantSeq: 4 });
    vi.spyOn(api.agent, 'draft').mockResolvedValue(draft);
    vi.spyOn(api.agent, 'confirmDraft');
    vi.spyOn(api.orderbook, 'myOrders').mockResolvedValue([]);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function panel() {
    return (
        <MemoryRouter>
            <QueryClientProvider client={new QueryClient()}>
                <AgentPanel scope={[1, 'buyer', null, null]} paused={false} onClose={vi.fn()} />
            </QueryClientProvider>
        </MemoryRouter>
    );
}

function show() {
    return render(panel());
}

/**
 * The call button, once it is enabled. The panel enables it when the history has loaded; a click
 * before that does nothing.
 */
async function enabledStartButton() {
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: startText });
    await waitFor(() => expect(button.disabled).toBe(false));
    return button;
}

/** Starts a call and waits until the microphone and the session are open. */
async function startCall() {
    fireEvent.click(await enabledStartButton());
    await waitFor(() => expect(FakeWebSocket.last).toBeDefined());
    const socket = FakeWebSocket.last;
    act(() => socket.accept());
    await screen.findByText(liveText);
    return socket;
}

function receive(socket: FakeWebSocket, message: object) {
    act(() => socket.receive(message));
}

function heard(socket: FakeWebSocket, text: string) {
    receive(socket, { serverContent: { inputTranscription: { text } } });
}

function said(socket: FakeWebSocket, text: string) {
    receive(socket, { serverContent: { outputTranscription: { text } } });
}

function turnComplete(socket: FakeWebSocket) {
    receive(socket, { serverContent: { turnComplete: true } });
}

function toolCall(socket: FakeWebSocket, id: string, name: string, args: object) {
    receive(socket, { toolCall: { functionCalls: [{ id, name, args }] } });
}

function toolCalls(socket: FakeWebSocket, calls: { id: string; name: string; args: object }[]) {
    receive(socket, { toolCall: { functionCalls: calls } });
}

function answerAudio(socket: FakeWebSocket) {
    const inlineData = { mimeType: 'audio/pcm;rate=24000', data: pcmToBase64(new Int16Array(2400)) };
    receive(socket, { serverContent: { modelTurn: { parts: [{ inlineData }] } } });
}

function interrupted(socket: FakeWebSocket) {
    receive(socket, { serverContent: { interrupted: true } });
}

/** The next tool call waits until the test answers it. */
function holdNextToolCall() {
    let answer: (result: VoiceToolResult) => void = () => undefined;
    const pending = new Promise<VoiceToolResult>(resolve => {
        answer = resolve;
    });
    vi.mocked(voiceCallApi.voiceToolCall).mockReturnValueOnce(pending);
    return async (result: VoiceToolResult) => {
        await act(async () => answer(result));
    };
}

const createdDraft: VoiceToolResult = {
    ok: true, provenance: 'USER_DATA', content: { id: 'd1', status: 'draft' },
};

function sentToolResponse(socket: FakeWebSocket) {
    const message = socket.sent.find(sent => 'toolResponse' in (sent as object)) as {
        toolResponse: { functionResponses: { response: { ok: boolean; content: { error_code: string } } }[] };
    } | undefined;
    return message?.toolResponse.functionResponses[0].response;
}

/** The refusal of a call route for a session that the backend no longer accepts. */
function sessionGone(status: 410 | 404) {
    const code = status === 410 ? 'VOICE_SESSION_ENDED' : 'VOICE_SESSION_NOT_FOUND';
    return new ApiError('The call session has ended.', status, code);
}

/** The next voice turn post waits until the test answers it. */
function holdNextVoiceTurn() {
    let answer: () => void = () => undefined;
    const pending = new Promise<{ userSeq: number; assistantSeq: number }>(resolve => {
        answer = () => resolve({ userSeq: 3, assistantSeq: 4 });
    });
    vi.mocked(voiceCallApi.voiceTurn).mockReturnValueOnce(pending);
    return async () => {
        await act(async () => answer());
    };
}

function postedTurnIds() {
    return vi.mocked(voiceCallApi.voiceTurn).mock.calls.map(([, request]) => request.clientTurnId);
}

/** The backend's user text of a call turn with tool calls and no heard text. */
const toolOnlyTurnText = '(voice request)';

/** Failures after which a turn post may be stored: the backend's answer did not arrive or is not known. */
const unknownOutcomes: [string, () => Error][] = [
    ['a network error', () => new TypeError('Failed to fetch')],
    ['a client timeout', () => new ApiOutcomeUnknownError(new Error('Request timed out. Please try again.'))],
    ['a server error', () => new ApiOutcomeUnknownError(new ApiError('Server error', 500))],
    ['a 503 that is not a busy refusal', () => new AgentError('unavailable')],
];

function postedHeardTexts() {
    return vi.mocked(voiceCallApi.voiceTurn).mock.calls.map(([, request]) => request.heard);
}

/** Every audio context of the call, the microphone's and the answer audio's, is closed. */
function expectAudioClosed() {
    expect(FakeAudioContext.instances.length).toBeGreaterThan(0);
    for (const context of FakeAudioContext.instances) expect(context.close).toHaveBeenCalledOnce();
}

function expectMicrophoneReleased(socket: FakeWebSocket) {
    expect(fakes.track.stop).toHaveBeenCalledOnce();
    expect(socket.closeCalls).toEqual([1000]);
    expectAudioClosed();
}

function isAbove(upper: HTMLElement, lower: HTMLElement) {
    return (upper.compareDocumentPosition(lower) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

const turnNotSavedText = 'A call turn was not saved in the conversation history.';

/** The backend's refusal when the user already has two voice requests in flight. */
function tooManyVoiceRequests() {
    return new AgentError('rate_limited', 1, 'AGENT_VOICE_TOO_MANY_REQUESTS');
}

/** The backend's refusal when the turn slots or the session lock are not free in time. */
function assistantBusy() {
    return new AgentError('busy', 5, 'AGENT_BUSY');
}

/**
 * Every tool call and turn post waits until the test answers it, and the most requests that were
 * in flight at one time is counted, as the backend counts them for one user.
 */
function holdVoiceRequests() {
    const waiting: (() => void)[] = [];
    let inFlight = 0;
    let mostInFlight = 0;
    function held<T>(result: T) {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        return new Promise<T>(resolve => {
            waiting.push(() => {
                inFlight -= 1;
                resolve(result);
            });
        });
    }
    vi.mocked(voiceCallApi.voiceToolCall).mockImplementation(() => held(offers));
    vi.mocked(voiceCallApi.voiceTurn).mockImplementation(() => held({ userSeq: 3, assistantSeq: 4 }));
    return {
        get mostInFlight() {
            return mostInFlight;
        },
        get waitingCount() {
            return waiting.length;
        },
        async answerNext() {
            await act(async () => waiting.shift()?.());
        },
    };
}

function sentCallIds() {
    return vi.mocked(voiceCallApi.voiceToolCall).mock.calls.map(([, request]) => request.callId);
}

describe('Call control', () => {
    it('has no call button without the voice ability', async () => {
        ability.value = { allowed: false, reasonCode: 'AGENT_VOICE_DISABLED', reason: null };
        show();
        await screen.findByRole('textbox', { name: 'Message' });
        await act(async () => undefined);
        expect(screen.queryByRole('button', { name: startText })).toBeNull();
    });

    it('opens the Live session with the token of the call session and sends the microphone audio', async () => {
        show();
        const socket = await startCall();
        expect(voiceCallApi.voiceSession).toHaveBeenCalledExactlyOnceWith('c');
        expect(new URL(socket.url).searchParams.get('access_token')).toBe(callSession.token);
        expect(fakes.getUserMedia).toHaveBeenCalledOnce();
    });

    it('sends each tool call to the backend once and returns its result into the session', async () => {
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', { market_product: 'B30' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceToolCall).toHaveBeenCalledWith('c', {
            sessionId: 's1', callId: 'call-1', tool: 'find_offers', arguments: { market_product: 'B30' },
        });
        const response = { id: 'call-1', name: 'find_offers', response: offers };
        await waitFor(() => expect(socket.sent).toContainEqual({ toolResponse: { functionResponses: [response] } }));
        expect(screen.getByText('Offer search: live data')).toBeTruthy();
    });

    it('tells the model that a refused tool call failed, and shows the refusal', async () => {
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValue(new Error('429'));
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(socket.sent.some(message => 'toolResponse' in (message as object))).toBe(true));
        const message = socket.sent.find(sent => 'toolResponse' in (sent as object)) as {
            toolResponse: { functionResponses: { response: { ok: boolean } }[] };
        };
        expect(message.toolResponse.functionResponses[0].response.ok).toBe(false);
        expect(await screen.findByText('Offer search: not available')).toBeTruthy();
    });

    it('posts one voice turn with both transcripts and the call IDs, and shows both as messages', async () => {
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30');
        heard(socket, ' in ARA?');
        expect(screen.getByText('Cheapest B30 in ARA?')).toBeTruthy();
        toolCall(socket, 'call-1', 'find_offers', { market_product: 'B30' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        // The turn end that closes a tool call comes before the spoken answer: no voice turn yet.
        turnComplete(socket);
        said(socket, 'There are no offers');
        said(socket, ' in ARA.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1',
            heard: 'Cheapest B30 in ARA?',
            said: 'There are no offers in ARA.',
            callIds: ['call-1'],
            clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        await waitFor(() => expect(within(log).getByText('Cheapest B30 in ARA?')).toBeTruthy());
        expect(within(log).getByText('There are no offers in ARA.')).toBeTruthy();
        expect(within(log).getAllByLabelText('Spoken in a call')).toHaveLength(2);
    });

    it('empties the playback queue at once when the user interrupts', async () => {
        show();
        const socket = await startCall();
        answerAudio(socket);
        answerAudio(socket);
        const output = FakeAudioContext.output();
        expect(output?.bufferSources).toHaveLength(2);
        receive(socket, { serverContent: { interrupted: true } });
        for (const source of output?.bufferSources ?? []) expect(source.stop).toHaveBeenCalledOnce();
    });

    it('shows a draft from create_draft as the normal draft card, which only a click confirms', async () => {
        const created = { ok: true, provenance: 'USER_DATA', content: { id: 'd1', status: 'draft' } };
        vi.mocked(voiceCallApi.voiceToolCall).mockResolvedValue(created);
        show();
        const socket = await startCall();
        heard(socket, 'Bid 921 tonnes of Spore ethanol at 990');
        toolCall(socket, 'call-2', 'create_draft', { quantity_mt: '921' });
        expect(await screen.findByText('Draft bid: not on the order book')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
        said(socket, 'Check the card and click Confirm.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(api.agent.confirmDraft).not.toHaveBeenCalled();
    });

    it('keeps a tool result in its turn when the turn end comes while the tool runs', async () => {
        const answerTool = holdNextToolCall();
        show();
        const socket = await startCall();
        heard(socket, 'Bid 921 tonnes of B30 at 990');
        said(socket, 'Sure, let me draft that.');
        toolCall(socket, 'call-2', 'create_draft', { quantity_mt: '921' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        turnComplete(socket);
        await answerTool(createdDraft);
        expect(await screen.findByText('Draft bid: not on the order book')).toBeTruthy();
        said(socket, ' Check the card and click Confirm.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1',
            heard: 'Bid 921 tonnes of B30 at 990',
            said: 'Sure, let me draft that. Check the card and click Confirm.',
            callIds: ['call-2'], clientTurnId: anyTurnId,
        });
    });

    it('stores a tool call that still runs at hang-up with its turn, and shows its draft', async () => {
        const answerTool = holdNextToolCall();
        show();
        const socket = await startCall();
        heard(socket, 'Bid 921 tonnes of B30 at 990');
        toolCall(socket, 'call-2', 'create_draft', { quantity_mt: '921' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await answerTool(createdDraft);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1',
            heard: 'Bid 921 tonnes of B30 at 990',
            said: '',
            callIds: ['call-2'],
            clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        expect(await within(log).findByText('Draft bid: not on the order book')).toBeTruthy();
    });

    it('shows and posts ended turns in the order they started, also when an earlier tool call runs', async () => {
        const answerTool = holdNextToolCall();
        show();
        const socket = await startCall();
        heard(socket, 'Bid 921 tonnes of B30 at 990');
        said(socket, 'Let me draft that.');
        toolCall(socket, 'call-2', 'create_draft', { quantity_mt: '921' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        heard(socket, 'Never mind');
        interrupted(socket);
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await act(async () => undefined);
        expect(voiceCallApi.voiceTurn).not.toHaveBeenCalled();
        await answerTool(createdDraft);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        expect(postedHeardTexts()).toEqual(['Bid 921 tonnes of B30 at 990', 'Never mind']);
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(1, 'c', {
            sessionId: 's1',
            heard: 'Bid 921 tonnes of B30 at 990',
            said: 'Let me draft that.',
            callIds: ['call-2'],
            clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        const bid = await within(log).findByText('Bid 921 tonnes of B30 at 990');
        expect(isAbove(bid, within(log).getByText('Never mind'))).toBe(true);
    });

    it('sends a tool call of a turn only after the earlier turn is stored', async () => {
        const answerFirstTurn = holdNextVoiceTurn();
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        heard(socket, 'Bid 921 tonnes of B30 at 990');
        toolCall(socket, 'call-2', 'create_draft', { quantity_mt: '921' });
        await act(async () => undefined);
        expect(voiceCallApi.voiceToolCall).not.toHaveBeenCalled();
        await answerFirstTurn();
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
    });

    it('starts the next turn with the speech that interrupted the model', async () => {
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'The cheapest offer');
        heard(socket, 'And in ARA?');
        interrupted(socket);
        said(socket, 'There are no offers in ARA.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(1, 'c', {
            sessionId: 's1', heard: 'Cheapest B30?', said: 'The cheapest offer', callIds: [], clientTurnId: anyTurnId,
        });
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(2, 'c', {
            sessionId: 's1', heard: 'And in ARA?', said: 'There are no offers in ARA.', callIds: [],
            clientTurnId: anyTurnId,
        });
    });

    it('tells the model and the user that the turn reached its tool limit', async () => {
        const limit = new AgentError('rate_limited', undefined, 'AGENT_VOICE_TOOL_LIMIT');
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValue(limit);
        show();
        const socket = await startCall();
        toolCall(socket, 'call-7', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        expect(sentToolResponse(socket)?.ok).toBe(false);
        expect(sentToolResponse(socket)?.content.error_code).toBe('AGENT_VOICE_TOOL_LIMIT');
        expect(await screen.findByText('Offer search: not run, this turn reached its tool limit')).toBeTruthy();
    });

    it('shows a tool call with arguments the backend does not accept as refused, and returns the answer', async () => {
        const invalid: VoiceToolResult = {
            ok: false, provenance: null, content: { error_code: 'INVALID_ARGUMENTS', message: 'Use a tool.' },
        };
        vi.mocked(voiceCallApi.voiceToolCall).mockResolvedValue(invalid);
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', { extra: true });
        expect(await screen.findByText('Offer search: refused')).toBeTruthy();
        await waitFor(() => expect(sentToolResponse(socket)).toEqual(invalid));
    });

    it.each([410, 404] as const)('ends the call with a clear line when a tool call gets %i', async status => {
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValue(sessionGone(status));
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        toolCall(socket, 'call-1', 'find_offers', {});
        expect(await screen.findByText(sessionEndedText)).toBeTruthy();
        expectMicrophoneReleased(socket);
        expect(screen.getByRole('button', { name: startText })).toBeTruthy();
        // The backend no longer accepts the session: no turn post that must fail.
        expect(voiceCallApi.voiceTurn).not.toHaveBeenCalled();
        expect(screen.queryByText('A call turn was not saved in the conversation history.')).toBeNull();
    });

    it.each([410, 404] as const)('ends the call with a clear line when a voice turn gets %i', async status => {
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValue(sessionGone(status));
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        expect(await screen.findByText(sessionEndedText)).toBeTruthy();
        expectMicrophoneReleased(socket);
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce();
    });

    it('stores a late transcription after the turn end with that turn, its call IDs and its draft', async () => {
        vi.mocked(voiceCallApi.voiceToolCall).mockResolvedValue(createdDraft);
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'create_draft', { quantity_mt: '921' });
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'Check the card and click Confirm.');
        turnComplete(socket);
        await act(async () => undefined);
        // The transcription can come after the turn end: the turn waits for it.
        expect(voiceCallApi.voiceTurn).not.toHaveBeenCalled();
        const log = screen.getByRole('log');
        expect(within(log).queryByText(toolOnlyTurnText)).toBeNull();
        heard(socket, 'Bid 921 tonnes of B30');
        heard(socket, ' at 990');
        toolCall(socket, 'call-2', 'find_offers', {});
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledTimes(2));
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledExactlyOnceWith('c', {
            sessionId: 's1',
            heard: 'Bid 921 tonnes of B30 at 990',
            said: 'Check the card and click Confirm.',
            callIds: ['call-1'],
            clientTurnId: anyTurnId,
        });
        // The backend stores the waiting turn before it gets a tool call of the next turn.
        const turnPostOrder = vi.mocked(voiceCallApi.voiceTurn).mock.invocationCallOrder[0];
        const secondToolCallOrder = vi.mocked(voiceCallApi.voiceToolCall).mock.invocationCallOrder[1];
        expect(turnPostOrder).toBeLessThan(secondToolCallOrder);
        const request = await within(log).findByText('Bid 921 tonnes of B30 at 990');
        expect(isAbove(request, within(log).getByText('Check the card and click Confirm.'))).toBe(true);
        expect(within(log).getAllByText('Bid 921 tonnes of B30 at 990')).toHaveLength(1);
        expect(within(log).queryByText(toolOnlyTurnText)).toBeNull();
    });

    it('posts a turn with only tool calls and no transcription before the next turn does work', async () => {
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'There are no offers.');
        turnComplete(socket);
        toolCall(socket, 'call-2', 'find_offers', { delivery_point: 'ARA' });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledTimes(2));
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledExactlyOnceWith('c', {
            sessionId: 's1', heard: '', said: 'There are no offers.', callIds: ['call-1'], clientTurnId: anyTurnId,
        });
        const turnPostOrder = vi.mocked(voiceCallApi.voiceTurn).mock.invocationCallOrder[0];
        const secondToolCallOrder = vi.mocked(voiceCallApi.voiceToolCall).mock.invocationCallOrder[1];
        expect(turnPostOrder).toBeLessThan(secondToolCallOrder);
        heard(socket, 'And in ARA?');
        said(socket, 'None in ARA either.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(2, 'c', {
            sessionId: 's1', heard: 'And in ARA?', said: 'None in ARA either.', callIds: ['call-2'],
            clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        const request = await within(log).findByText(toolOnlyTurnText);
        expect(isAbove(request, within(log).getByText('There are no offers.'))).toBe(true);
    });

    it('does not post a turn without heard text whose tool calls the backend did not run', async () => {
        const invalid: VoiceToolResult = {
            ok: false, provenance: null, content: { error_code: 'INVALID_ARGUMENTS', message: 'Use a tool.' },
        };
        vi.mocked(voiceCallApi.voiceToolCall).mockResolvedValue(invalid);
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', { extra: true });
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'I could not search.');
        turnComplete(socket);
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await act(async () => undefined);
        expect(voiceCallApi.voiceTurn).not.toHaveBeenCalled();
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
        expect(within(screen.getByRole('log')).queryByText(toolOnlyTurnText)).toBeNull();
    });

    it('gives each turn its own client turn ID in the form of crypto.randomUUID', async () => {
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        heard(socket, 'And in ARA?');
        said(socket, 'None in ARA either.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        const [first, second] = postedTurnIds();
        expect(first).toMatch(LOWERCASE_UUID);
        expect(second).toMatch(LOWERCASE_UUID);
        expect(first).not.toBe(second);
    });

    it('does not run the second tool call of one message after a hang-up during the first', async () => {
        const answerTool = holdNextToolCall();
        show();
        const socket = await startCall();
        heard(socket, 'Offers and my orders?');
        toolCalls(socket, [
            { id: 'call-1', name: 'find_offers', args: {} },
            { id: 'call-2', name: 'get_my_orders', args: {} },
        ]);
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await answerTool(offers);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce();
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1', heard: 'Offers and my orders?', said: '', callIds: ['call-1'], clientTurnId: anyTurnId,
        });
        expect(socket.sent.some(message => 'toolResponse' in (message as object))).toBe(false);
        expect(screen.queryByText('Your orders: not available')).toBeNull();
    });

    it('opens the answer audio in the click that starts the call', async () => {
        show();
        const button = await enabledStartButton();
        fireEvent.click(button);
        // No await since the click: a browser starts audio only in a user action.
        expect(FakeAudioContext.output()).toBeDefined();
    });

    it('ends the call at 900 seconds and releases the microphone', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        show();
        const socket = await startCall();
        expect(screen.getByText('15:00 left')).toBeTruthy();
        act(() => vi.advanceTimersByTime(899_000));
        expect(screen.getByText('0:01 left')).toBeTruthy();
        expect(socket.closeCalls).toEqual([]);
        act(() => vi.advanceTimersByTime(1_000));
        expect(await screen.findByText(timeLimitText)).toBeTruthy();
        expectMicrophoneReleased(socket);
        expect(screen.getByRole('button', { name: startText })).toBeTruthy();
    });

    it('ends the call on hang-up, posts the unfinished turn and releases the microphone', async () => {
        show();
        const socket = await startCall();
        heard(socket, 'What has matched this week?');
        fireEvent.click(screen.getByRole('button', { name: endText }));
        expectMicrophoneReleased(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1', heard: 'What has matched this week?', said: '', callIds: [], clientTurnId: anyTurnId,
        });
        expect(screen.getByRole('button', { name: startText })).toBeTruthy();
    });

    it('shows a lost session, keeps the conversation and releases the microphone', async () => {
        show();
        const socket = await startCall();
        act(() => socket.serverClose(1006, ''));
        expect(await screen.findByText(lostText)).toBeTruthy();
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expectAudioClosed();
        expect(screen.getByRole('textbox', { name: 'Message' })).toBeTruthy();
    });

    it('maps an expired token during the call to the time limit', async () => {
        show();
        const socket = await startCall();
        act(() => socket.serverClose(1011, 'auth token has expired'));
        expect(await screen.findByText(timeLimitText)).toBeTruthy();
        expect(fakes.track.stop).toHaveBeenCalledOnce();
        expectAudioClosed();
    });

    it('ends the call when the voice ability goes away', async () => {
        const view = show();
        const socket = await startCall();
        ability.value = { allowed: false, reasonCode: 'AGENT_VOICE_DISABLED', reason: null };
        view.rerender(panel());
        await waitFor(() => expectMicrophoneReleased(socket));
        expect(screen.queryByRole('button', { name: startText })).toBeNull();
    });

    it('ends the call when the assistant is paused', async () => {
        const view = show();
        const socket = await startCall();
        view.rerender(
            <MemoryRouter>
                <QueryClientProvider client={new QueryClient()}>
                    <AgentPanel scope={[1, 'buyer', null, null]} paused onClose={vi.fn()} />
                </QueryClientProvider>
            </MemoryRouter>,
        );
        expectMicrophoneReleased(socket);
    });

    it('ends the call when the panel closes', async () => {
        const view = show();
        const socket = await startCall();
        view.unmount();
        expectMicrophoneReleased(socket);
    });

    it('explains a refused microphone and closes the session', async () => {
        fakes.getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
        show();
        fireEvent.click(await enabledStartButton());
        expect(await screen.findByText('Allow the microphone in the browser to call.')).toBeTruthy();
        expect(FakeWebSocket.last.closeCalls).toEqual([1000]);
        expectAudioClosed();
    });

    it('keeps the message field usable during a call', async () => {
        show();
        await startCall();
        const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
        expect(field.readOnly).toBe(false);
    });

    it('has at most two voice requests in flight and sends the tool calls in the model order', async () => {
        const requests = holdVoiceRequests();
        show();
        const socket = await startCall();
        heard(socket, 'Offers, my orders and the trades?');
        toolCalls(socket, [
            { id: 'call-1', name: 'find_offers', args: {} },
            { id: 'call-2', name: 'get_my_orders', args: {} },
            { id: 'call-3', name: 'get_market_trades', args: {} },
        ]);
        toolCall(socket, 'call-4', 'find_offers', { market_product: 'B30' });
        toolCall(socket, 'call-5', 'find_offers', { market_product: 'B100' });
        for (let answered = 0; answered < 5; answered += 1) {
            await waitFor(() => expect(requests.waitingCount).toBeGreaterThan(0));
            await requests.answerNext();
        }
        said(socket, 'Here are the results.');
        turnComplete(socket);
        await waitFor(() => expect(requests.waitingCount).toBe(1));
        await requests.answerNext();
        expect(sentCallIds()).toEqual(['call-1', 'call-2', 'call-3', 'call-4', 'call-5']);
        expect(requests.mostInFlight).toBeLessThanOrEqual(2);
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledExactlyOnceWith('c', {
            sessionId: 's1',
            heard: 'Offers, my orders and the trades?',
            said: 'Here are the results.',
            callIds: ['call-1', 'call-2', 'call-3', 'call-4', 'call-5'], clientTurnId: anyTurnId,
        });
    });

    it('sends a tool call again one time after Retry-After when there are too many voice requests', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValueOnce(tooManyVoiceRequests());
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        await act(async () => undefined);
        expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(sentToolResponse(socket)).toEqual(offers));
        expect(screen.getByText('Offer search: live data')).toBeTruthy();
    });

    it('gives the model the refusal when the second try also has too many voice requests', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValue(tooManyVoiceRequests());
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        expect(voiceCallApi.voiceToolCall).toHaveBeenCalledTimes(2);
        expect(sentToolResponse(socket)?.ok).toBe(false);
        expect(sentToolResponse(socket)?.content.error_code).toBe('AGENT_VOICE_TOO_MANY_REQUESTS');
    });

    it('sends no tool call again when the call ends during the Retry-After wait', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceToolCall).mockRejectedValueOnce(tooManyVoiceRequests());
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'create_draft', {});
        await waitFor(() => expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce());
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(voiceCallApi.voiceToolCall).toHaveBeenCalledOnce();
    });

    it('posts a turn again one time after Retry-After when the assistant is busy, with the same turn ID', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValueOnce(assistantBusy());
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4_000);
        });
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        const request = {
            sessionId: 's1', heard: 'Cheapest B30?', said: 'There are no offers.', callIds: [], clientTurnId: anyTurnId,
        };
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(1, 'c', request);
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(2, 'c', request);
        const [first, second] = postedTurnIds();
        expect(second).toBe(first);
        await act(async () => undefined);
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
    });

    it('shows the line for a turn that was not saved when the assistant is busy for its second post too', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValue(assistantBusy());
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(await screen.findByText(turnNotSavedText)).toBeTruthy();
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2);
    });

    it.each(unknownOutcomes)('posts a turn again one time with the same turn ID after %s', async (_name, failure) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValueOnce(failure());
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        const [first, second] = postedTurnIds();
        expect(second).toBe(first);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2);
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
    });

    it('shows the line for a turn that was not saved when its second post has an unknown outcome too', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValue(new TypeError('Failed to fetch'));
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(await screen.findByText(turnNotSavedText)).toBeTruthy();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2);
    });

    it('does not post a turn again when the session is gone after its outcome was unknown', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        vi.mocked(voiceCallApi.voiceTurn)
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockRejectedValueOnce(sessionGone(410));
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(await screen.findByText(sessionEndedText)).toBeTruthy();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2);
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
    });

    it('sends the call IDs of a turn that the backend refused with the next turn post', async () => {
        const refused = new AgentError('rate_limited', undefined, 'AGENT_RATE_LIMITED');
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValueOnce(refused);
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'There are no offers.');
        turnComplete(socket);
        expect(await screen.findByText(turnNotSavedText)).toBeTruthy();
        heard(socket, 'And in ARA?');
        said(socket, 'None in ARA either.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(2));
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(2, 'c', {
            sessionId: 's1',
            heard: 'And in ARA?',
            said: 'None in ARA either.',
            callIds: ['call-1'],
            clientTurnId: anyTurnId,
        });
    });

    it('does not send the call IDs of a turn whose post outcome is unknown with the next turn', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const unknown = () => new ApiOutcomeUnknownError(new ApiError('Server error', 500));
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValueOnce(unknown()).mockRejectedValueOnce(unknown());
        show();
        const socket = await startCall();
        heard(socket, 'Cheapest B30?');
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(await screen.findByText(turnNotSavedText)).toBeTruthy();
        heard(socket, 'And in ARA?');
        said(socket, 'None in ARA either.');
        turnComplete(socket);
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledTimes(3));
        expect(voiceCallApi.voiceTurn).toHaveBeenNthCalledWith(3, 'c', {
            sessionId: 's1', heard: 'And in ARA?', said: 'None in ARA either.', callIds: [], clientTurnId: anyTurnId,
        });
    });

    it('posts a turn with only tool calls at hang-up with no heard text, as the history shows it', async () => {
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledWith('c', {
            sessionId: 's1', heard: '', said: '', callIds: ['call-1'], clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        const request = await within(log).findByText(toolOnlyTurnText);
        expect(isAbove(request, within(log).getByText('Offer search: live data'))).toBe(true);
        expect(within(log).getAllByLabelText('Spoken in a call')).toHaveLength(2);
        await act(async () => undefined);
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
    });

    it('posts a turn with only tool calls and no transcription until the hang-up once, with no heard text', async () => {
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        said(socket, 'There are no offers.');
        turnComplete(socket);
        await act(async () => undefined);
        expect(voiceCallApi.voiceTurn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: endText }));
        await waitFor(() => expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce());
        await act(async () => undefined);
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledExactlyOnceWith('c', {
            sessionId: 's1', heard: '', said: 'There are no offers.', callIds: ['call-1'], clientTurnId: anyTurnId,
        });
        const log = screen.getByRole('log');
        expect(within(log).getAllByText(toolOnlyTurnText)).toHaveLength(1);
        expect(within(log).getAllByText('There are no offers.')).toHaveLength(1);
        expect(screen.queryByText(turnNotSavedText)).toBeNull();
    });

    it('shows the line for a turn with only tool calls that the backend refused with 422', async () => {
        vi.mocked(voiceCallApi.voiceTurn).mockRejectedValue(new AgentError('invalid'));
        show();
        const socket = await startCall();
        toolCall(socket, 'call-1', 'find_offers', {});
        await waitFor(() => expect(sentToolResponse(socket)).toBeDefined());
        fireEvent.click(screen.getByRole('button', { name: endText }));
        expect(await screen.findByText(turnNotSavedText)).toBeTruthy();
        expect(voiceCallApi.voiceTurn).toHaveBeenCalledOnce();
    });

    it('shows a stored turn with only tool calls after a reload as the call showed it', async () => {
        vi.mocked(api.agent.history).mockResolvedValue({
            ...conversation,
            drafts: [],
            messages: [
                { role: 'user', seq: 1, createdAt: '', content: { text: toolOnlyTurnText }, mode: 'call' },
                {
                    role: 'assistant', seq: 3, createdAt: '', mode: 'call',
                    content: { reply: 'There are no offers.', draftIds: [], drafts: [], question: null,
                        assistantSeq: 3, stopped: null },
                },
            ],
        });
        show();
        const log = await screen.findByRole('log');
        const request = await within(log).findByText(toolOnlyTurnText);
        expect(isAbove(request, within(log).getByText('There are no offers.'))).toBe(true);
        expect(within(log).getAllByLabelText('Spoken in a call')).toHaveLength(2);
    });

    it('does not start the call when the voice ability goes away while the call code loads', async () => {
        const view = show();
        fireEvent.click(await enabledStartButton());
        ability.value = { allowed: false, reasonCode: 'AGENT_VOICE_DISABLED', reason: null };
        view.rerender(panel());
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 50));
        });
        expect(voiceCallApi.voiceSession).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
        expect(fakes.getUserMedia).not.toHaveBeenCalled();
        expectAudioClosed();
    });

    it('does not start the call when the assistant is paused while the call code loads', async () => {
        const view = show();
        fireEvent.click(await enabledStartButton());
        view.rerender(
            <MemoryRouter>
                <QueryClientProvider client={new QueryClient()}>
                    <AgentPanel scope={[1, 'buyer', null, null]} paused onClose={vi.fn()} />
                </QueryClientProvider>
            </MemoryRouter>,
        );
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 50));
        });
        expect(voiceCallApi.voiceSession).not.toHaveBeenCalled();
        expect(FakeWebSocket.instances).toHaveLength(0);
        expectAudioClosed();
    });

    it('marks call turns from the history with a microphone', async () => {
        vi.mocked(api.agent.history).mockResolvedValue({
            ...conversation,
            drafts: [],
            messages: [
                { role: 'user', seq: 1, createdAt: '', content: { text: 'Typed question' } },
                { role: 'user', seq: 2, createdAt: '', content: { text: 'Spoken question' }, mode: 'call' },
                {
                    role: 'assistant', seq: 3, createdAt: '', mode: 'call',
                    content: { reply: 'Spoken answer', draftIds: [], drafts: [], question: null,
                        assistantSeq: 3, stopped: null },
                },
            ],
        });
        show();
        const log = await screen.findByRole('log');
        await within(log).findByText('Spoken answer');
        expect(within(log).getAllByLabelText('Spoken in a call')).toHaveLength(2);
    });
});
