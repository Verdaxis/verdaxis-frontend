import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capabilities, clarification, offerTable } from '../../__tests__/fixtures';
import { CAPTURE_DRAIN_TIMEOUT_MS } from '../pcmAudio';
import { DICTATION_FLUSH_MS, MAX_BUFFERED_AUDIO_BYTES } from '../voiceConnection';
import { MAX_SESSION_SECONDS, VOICE_ERROR, useDeskVoice, voiceStartBlock } from '../useDeskVoice';
import type { VoiceMode } from '../voiceProtocol';
import {
  FakeAudioContext,
  FakeMediaStream,
  FakeWebSocket,
  FakeWorkletNode,
  installVoiceFakes,
  pcmBytes,
  restoreVoiceFakes,
  type VoiceFakes,
} from './voiceFakes';

let fakes: VoiceFakes;

beforeEach(() => {
  fakes = installVoiceFakes();
});

afterEach(() => {
  restoreVoiceFakes();
  vi.useRealTimers();
});

function renderVoice(initialAllowed = true) {
  const resolveUrl = vi.fn(async (mode: VoiceMode) => `wss://api.test/api/desk/voice/ws?mode=${mode}`);
  const onDictation = vi.fn();
  const onEnded = vi.fn();
  const hook = renderHook(
    ({ allowed }) => useDeskVoice({ allowed, resolveUrl, onDictation, onEnded }),
    { initialProps: { allowed: initialAllowed } },
  );
  return { ...hook, resolveUrl, onDictation, onEnded };
}

/** Starts a session and opens its socket. */
async function startOpen(result: ReturnType<typeof renderVoice>['result'], mode: VoiceMode = 'call') {
  await act(async () => {
    await result.current.start(mode);
  });
  const socket = FakeWebSocket.last();
  socket.open();
  return socket;
}

/** Presses Stop on an open dictation and waits until its last audio and `end_turn` are sent. */
async function stopDictation(result: ReturnType<typeof renderVoice>['result']) {
  await act(async () => {
    result.current.finishDictation();
  });
}

/** The context that captures the microphone: the one with a worklet node. */
const micContext = () => FakeWorkletNode.last().context as FakeAudioContext;

describe('voiceStartBlock', () => {
  it('blocks voice when it is off, paused or in an assisted workspace', () => {
    expect(voiceStartBlock(capabilities({ voice_enabled: false }), false)).toBe('disabled');
    expect(voiceStartBlock(capabilities({ voice_enabled: true, paused: true }), false)).toBe('paused');
    expect(voiceStartBlock(capabilities({ voice_enabled: true }), true)).toBe('assisted');
    expect(voiceStartBlock(capabilities({ voice_enabled: true }), false)).toBeNull();
  });
});

describe('useDeskVoice call', () => {
  it('sends 16 kHz PCM, plays 24 kHz PCM and releases everything on hangup', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result);

    expect(socket.url).toBe('wss://api.test/api/desk/voice/ws?mode=call');
    expect(socket.binaryType).toBe('arraybuffer');
    expect(result.current.state).toBe('connecting');

    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(result.current.state).toBe('listening');

    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(socket.audioFrames()).toHaveLength(1);
    expect(socket.audioFrames()[0].byteLength).toBe(1_280);

    const player = FakeAudioContext.instances.find((context) => context !== micContext())!;
    act(() => socket.serverAudio(pcmBytes(new Array(480).fill(2000))));
    expect(player.bufferSources).toHaveLength(1);
    expect(player.bufferSources[0].buffer?.sampleRate).toBe(24_000);

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Cheapest B30', final: false }));
    act(() => socket.serverJson({ type: 'transcript_out', text: 'Rotterdam is cheapest', final: false }));
    expect(result.current.heard).toBe('Cheapest B30');
    expect(result.current.said).toBe('Rotterdam is cheapest');

    act(() => result.current.hangup());
    expect(socket.jsonFrames()).toContainEqual({ type: 'hangup' });
    expect(socket.close).toHaveBeenCalledWith(1000);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    FakeAudioContext.instances.forEach((context) => expect(context.close).toHaveBeenCalledTimes(1));
    expect(result.current.state).toBe('idle');
    expect(onEnded).toHaveBeenCalledWith('call');
  });

  it('flushes queued speech at once on barge_in', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find((context) => context !== micContext())!;

    act(() => {
      socket.serverAudio(pcmBytes(new Array(24_000).fill(1000)));
      socket.serverAudio(pcmBytes(new Array(24_000).fill(1000)));
    });
    act(() => socket.serverJson({ type: 'barge_in' }));

    expect(player.bufferSources).toHaveLength(2);
    player.bufferSources.forEach((source) => expect(source.stop).toHaveBeenCalledTimes(1));
    expect(result.current.state).not.toBe('error');
    act(() => result.current.hangup());
  });

  it('collects artifacts live and replaces a resent artifact', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const updated = { ...offerTable(), certified_only: false };

    act(() => socket.serverJson({ type: 'artifact', artifact: offerTable() }));
    act(() => socket.serverJson({ type: 'artifact', artifact: clarification() }));
    act(() => socket.serverJson({ type: 'artifact', artifact: updated }));

    expect(result.current.liveArtifacts.map((artifact) => artifact.artifact_id)).toEqual(['offer-1', 'clarify-1']);
    expect(result.current.liveArtifacts[0]).toEqual(updated);
    act(() => result.current.hangup());
  });

  it('releases the microphone, audio and socket on unmount without reporting an end', async () => {
    const { result, unmount, onEnded } = renderVoice();
    const socket = await startOpen(result);

    unmount();

    expect(socket.jsonFrames()).toContainEqual({ type: 'hangup' });
    expect(socket.close).toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    FakeAudioContext.instances.forEach((context) => expect(context.close).toHaveBeenCalled());
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('releases a microphone that opens after unmount and opens no socket', async () => {
    let grant: (stream: unknown) => void = () => undefined;
    fakes.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => {
      grant = resolve;
    }));
    const { result, unmount, resolveUrl } = renderVoice();

    act(() => {
      void result.current.start('call');
    });
    unmount();
    const lateStream = { track: { stop: vi.fn() } };
    await act(async () => {
      grant({ getTracks: () => [lateStream.track], getAudioTracks: () => [lateStream.track] });
    });

    expect(lateStream.track.stop).toHaveBeenCalled();
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('stops the microphone at once on hangup while the capture worklet still loads', async () => {
    let finishLoad: () => void = () => undefined;
    FakeAudioContext.workletLoad = new Promise((resolve) => {
      finishLoad = () => resolve(undefined);
    });
    const { result, resolveUrl } = renderVoice();

    // A dictation has no player, so its only audio context is the microphone's.
    act(() => {
      void result.current.start('dictate');
    });
    const micContext = await waitFor(() => {
      const context = FakeAudioContext.instances[0];
      expect(context?.audioWorklet?.addModule).toHaveBeenCalled();
      return context;
    });
    act(() => result.current.hangup());

    // Released before the worklet load settles.
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(micContext.close).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('idle');

    await act(async () => {
      finishLoad();
    });
    expect(FakeWorkletNode.instances).toHaveLength(0);
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('reports an audio context that the browser does not start', async () => {
    class SuspendedContext extends FakeAudioContext {
      state: AudioContextState = 'suspended';
    }
    vi.stubGlobal('AudioContext', SuspendedContext);
    const { result } = renderVoice();

    await act(async () => {
      await result.current.start('dictate');
    });

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.audioBlocked);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('ends with an error and releases everything on a server error frame', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);

    act(() => socket.serverJson({ type: 'error', code: 'DESK_PAUSED', message: 'Paused' }));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe('DESK_PAUSED');
    expect(socket.close).toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('reports a socket that closes unexpectedly', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);

    act(() => socket.serverClose());

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.connectionLost);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('ends normally when the server ends the session', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result);

    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(result.current.state).toBe('idle');
    expect(onEnded).toHaveBeenCalledWith('call');
    expect(socket.close).toHaveBeenCalled();
  });

  it('reports a refused microphone and opens no socket', async () => {
    fakes.getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    const { result } = renderVoice();

    await act(async () => {
      await result.current.start('call');
    });

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.micDenied);
    expect(FakeWebSocket.instances).toHaveLength(0);
    FakeAudioContext.instances.forEach((context) => expect(context.close).toHaveBeenCalled());
  });

  it('keeps a mute that the user taps while the microphone is still opening', async () => {
    let grant: (stream: FakeMediaStream) => void = () => undefined;
    fakes.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => {
      grant = resolve;
    }));
    const { result } = renderVoice();

    act(() => {
      void result.current.start('call');
    });
    act(() => result.current.toggleMute());
    const stream = new FakeMediaStream();
    await act(async () => {
      grant(stream);
    });
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.last();
    socket.open();
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));

    expect(result.current.muted).toBe(true);
    expect(stream.track.enabled).toBe(false);
    expect(socket.audioFrames()).toHaveLength(0);

    act(() => result.current.toggleMute());
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(stream.track.enabled).toBe(true);
    expect(socket.audioFrames()).toHaveLength(1);
    act(() => result.current.hangup());
  });

  it('drops microphone frames while the socket cannot keep up', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);

    socket.bufferedAmount = MAX_BUFFERED_AUDIO_BYTES + 1;
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(socket.audioFrames()).toHaveLength(0);

    socket.bufferedAmount = 0;
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(socket.audioFrames()).toHaveLength(1);
    act(() => result.current.hangup());
  });

  it('mutes the microphone', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);

    act(() => result.current.toggleMute());
    FakeWorkletNode.last().deliver(new Float32Array(1_920));

    expect(result.current.muted).toBe(true);
    expect(socket.audioFrames()).toHaveLength(0);
    act(() => result.current.hangup());
  });

  it('hangs up at the session limit', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const { result } = renderVoice();
    const socket = await startOpen(result);

    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.elapsedSeconds).toBe(60);
    act(() => vi.advanceTimersByTime((MAX_SESSION_SECONDS - 60) * 1000));

    expect(socket.jsonFrames()).toContainEqual({ type: 'hangup' });
    expect(result.current.state).toBe('idle');
  });

  it('hangs up when the tab is hidden', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(socket.jsonFrames()).toContainEqual({ type: 'hangup' });
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    visibility.mockRestore();
  });
});

describe('useDeskVoice access', () => {
  it('does not start while voice is not allowed', async () => {
    const { result } = renderVoice(false);

    await act(async () => {
      await result.current.start('call');
    });

    expect(fakes.getUserMedia).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(result.current.state).toBe('idle');
  });

  it('hangs up when voice stops being allowed', async () => {
    const { result, rerender } = renderVoice();
    const socket = await startOpen(result);

    rerender({ allowed: false });

    expect(socket.jsonFrames()).toContainEqual({ type: 'hangup' });
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
  });
});

describe('useDeskVoice dictation', () => {
  it('gives final phrases to the draft and never plays audio', async () => {
    const { result, onDictation, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    expect(socket.url).toContain('mode=dictate');
    // Only the microphone context exists: dictation has no player.
    expect(FakeAudioContext.instances).toHaveLength(1);
    act(() => socket.serverAudio(pcmBytes([1, 2, 3])));
    expect(FakeAudioContext.instances[0].bufferSources).toHaveLength(0);

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy five hundred', final: false }));
    expect(result.current.heard).toBe('Buy five hundred');
    expect(onDictation).not.toHaveBeenCalled();

    act(() => socket.serverJson({ type: 'transcript_in', text: ' Buy 500 MT B30 ', final: true }));
    expect(onDictation).toHaveBeenCalledWith('Buy 500 MT B30');
    expect(result.current.heard).toBe('');

    await stopDictation(result);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(result.current.state).toBe('thinking');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: true }));
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(onDictation).toHaveBeenLastCalledWith('in Singapore');
    expect(result.current.state).toBe('idle');
    expect(onEnded).toHaveBeenCalledWith('dictate');
  });

  it('ends a dictation that is stopped before its socket opens', async () => {
    const { result, onEnded } = renderVoice();
    await act(async () => {
      await result.current.start('dictate');
    });

    act(() => result.current.finishDictation());

    expect(FakeWebSocket.last().close).toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
    expect(onEnded).toHaveBeenCalledWith('dictate');
  });

  it('reports a finished dictation that the server does not end in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singa', final: false }));
    await stopDictation(result);
    act(() => vi.advanceTimersByTime(DICTATION_FLUSH_MS));

    expect(socket.close).toHaveBeenCalled();
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    // The phrase that was already final stays in the draft.
    expect(onDictation).toHaveBeenCalledTimes(1);
    expect(onDictation).toHaveBeenCalledWith('Buy 500 MT');
  });

  it('reports a dictation whose socket breaks after Stop', async () => {
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singa', final: false }));
    await stopDictation(result);
    act(() => socket.serverClose(1006));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(result.current.heard).toBe('');
    expect(onDictation).toHaveBeenCalledTimes(1);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('reports a dictation stopped while its opened socket is already closing', async () => {
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(socket.audioFrames()).toHaveLength(1);
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singa', final: false }));

    socket.startClosing();
    act(() => result.current.finishDictation());

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onDictation).toHaveBeenCalledTimes(1);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('sends the last part frame of speech before end_turn', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    // 3 000 device samples are 1 000 output samples: one whole frame and 360 samples left over.
    FakeWorkletNode.last().deliver(new Float32Array(3_000).fill(0.25));

    await stopDictation(result);

    const sent = socket.sent.map((item) => (typeof item === 'string' ? JSON.parse(item) : item.byteLength));
    expect(sent).toEqual([1_280, 720, { type: 'end_turn' }]);
    act(() => socket.serverClose(1000));
  });

  it('sends the speech still on its way from the worklet before end_turn', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    const node = FakeWorkletNode.last();
    node.deliver(new Float32Array(3_000).fill(0.25));
    // The last words: posted by the worklet, not yet received when the user taps Stop.
    node.post(new Float32Array(1_500).fill(0.25));

    await stopDictation(result);

    const sent = socket.sent.map((item) => (typeof item === 'string' ? JSON.parse(item) : item.byteLength));
    expect(sent).toEqual([1_280, 1_280, 440, { type: 'end_turn' }]);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
    act(() => socket.serverClose(1000));
  });

  it('reports a dictation whose socket closes while its last speech is sent', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    FakeWorkletNode.last().answersDrain = false;

    act(() => result.current.finishDictation());
    act(() => socket.serverClose(1000));

    expect(socket.jsonFrames()).toEqual([]);
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it('reports a dictation whose socket starts closing while its last speech is sent', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    await act(async () => {
      result.current.finishDictation();
      // The closing handshake starts while the worklet hands over the last blocks.
      socket.startClosing();
    });
    act(() => socket.serverClose(1000));

    // `end_turn` could not go out, so a clean close is not a finished dictation.
    expect(socket.jsonFrames()).toEqual([]);
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it.each([
    ['an ended state', (socket: FakeWebSocket) => socket.serverJson({ type: 'state', state: 'ended' })],
    ['a clean close', (socket: FakeWebSocket) => socket.serverClose(1000)],
  ])('reports a dictation whose worklet does not hand over its last speech, after %s', async (_name, endSession) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    FakeWorkletNode.last().answersDrain = false;

    act(() => result.current.finishDictation());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CAPTURE_DRAIN_TIMEOUT_MS);
    });
    // The words that the server already heard still arrive.
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => endSession(socket));

    expect(onDictation).toHaveBeenCalledWith('Buy 500 MT');
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
  });

  it('reports a dictation that the server ends while its last speech is still on its way', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    FakeWorkletNode.last().answersDrain = false;

    act(() => result.current.finishDictation());
    // The server ends the session before the drain sends the last speech and `end_turn`.
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(socket.jsonFrames()).toEqual([]);
    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it.each([
    ['an ended state', (socket: FakeWebSocket) => socket.serverJson({ type: 'state', state: 'ended' })],
    ['a clean close', (socket: FakeWebSocket) => socket.serverClose(1000)],
  ])('reports a dictation that dropped its last speech on a full socket, after %s', async (_name, endSession) => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    const node = FakeWorkletNode.last();
    node.deliver(new Float32Array(1_920).fill(0.25));
    // The last words are still on their way from the worklet when the uplink falls behind.
    node.post(new Float32Array(1_920).fill(0.25));
    socket.bufferedAmount = MAX_BUFFERED_AUDIO_BYTES + 1;

    await stopDictation(result);
    expect(socket.audioFrames()).toHaveLength(1);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    act(() => endSession(socket));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
  });

  it.each([
    ['an ended state', (socket: FakeWebSocket) => socket.serverJson({ type: 'state', state: 'ended' })],
    ['a clean close', (socket: FakeWebSocket) => socket.serverClose(1000)],
  ])('reports a dictation whose last interim phrase never becomes final, after %s', async (_name, endSession) => {
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: false }));
    await stopDictation(result);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    act(() => endSession(socket));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(result.current.heard).toBe('');
    // The interim phrase is not promoted into the draft.
    expect(onDictation).toHaveBeenCalledTimes(1);
    expect(onDictation).toHaveBeenCalledWith('Buy 500 MT');
  });

  it.each([
    ['an ended state', (socket: FakeWebSocket) => socket.serverJson({ type: 'state', state: 'ended' })],
    ['a clean close', (socket: FakeWebSocket) => socket.serverClose(1000)],
  ])('ends normally when the last interim phrase becomes final, after %s', async (_name, endSession) => {
    const { result, onDictation, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true }));
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: false }));
    await stopDictation(result);
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: true }));
    act(() => endSession(socket));

    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
    expect(onDictation.mock.calls).toEqual([['Buy 500 MT'], ['in Singapore']]);
    expect(onEnded).toHaveBeenCalledWith('dictate');
  });

  it('reports a dictation that the server ends before Stop while an interim phrase is not final', async () => {
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: false }));
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onDictation).not.toHaveBeenCalled();
  });

  it('ends a call normally while an interim phrase is not final', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'call');

    act(() => socket.serverJson({ type: 'transcript_in', text: 'Cheapest B30', final: false }));
    act(() => socket.serverJson({ type: 'state', state: 'ended' }));

    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
  });

  it('reports a finished dictation whose socket closes uncleanly with a normal code', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    await stopDictation(result);
    act(() => socket.serverClose(1000, false));

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
  });

  it('ends normally when the server closes a finished dictation cleanly', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');

    await stopDictation(result);
    act(() => socket.serverClose(1000));

    expect(result.current.state).toBe('idle');
    expect(result.current.error).toBeNull();
    expect(onEnded).toHaveBeenCalledWith('dictate');
  });
});
