import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken } from '../../../../services/authToken';
import { clearMarketSupportContextId, setMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { capabilities, clarification, offerTable, orderProposal } from '../../__tests__/fixtures';
import { CAPTURE_DRAIN_TIMEOUT_MS, CAPTURE_STALL_MS } from '../pcmAudio';
import { DICTATION_FLUSH_MS, MAX_BUFFERED_AUDIO_BYTES, VOICE_CONNECT_TIMEOUT_MS } from '../voiceConnection';
import { MAX_SESSION_SECONDS, VOICE_ERROR, useDeskVoice, voiceStartBlock } from '../useDeskVoice';
import type { VoiceMode } from '../voiceProtocol';
import {
  FakeAudioContext,
  FakeMediaStream,
  FakeWebSocket,
  FakeWorkletNode,
  installSpeechFakes,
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
  clearMarketSupportContextId();
  vi.useRealTimers();
});

function renderVoice(initialAllowed = true) {
  const resolveUrl = vi.fn(async (mode: VoiceMode, _isActive?: () => boolean) =>
    `wss://api.test/api/desk/voice/ws?mode=${mode}`);
  const onDictation = vi.fn();
  const onEnded = vi.fn();
  const onTurnSaved = vi.fn<(_: () => void) => void>();
  const hook = renderHook(
    ({ allowed }) => useDeskVoice({ allowed, resolveUrl, onDictation, onEnded, onTurnSaved }),
    { initialProps: { allowed: initialAllowed } },
  );
  return { ...hook, resolveUrl, onDictation, onEnded, onTurnSaved };
}

/** Starts a session and opens its socket. */
async function startOpen(result: ReturnType<typeof renderVoice>['result'], mode: VoiceMode = 'call') {
  await act(async () => {
    await result.current.start(mode);
  });
  const socket = FakeWebSocket.last();
  act(() => socket.open());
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
  it.each([true, false])('shares a selection only on negotiated screen calls (screen=%s)', async enabled => {
    const { result, resolveUrl, unmount } = renderVoice();
    if (enabled) resolveUrl.mockResolvedValue('wss://api.test/api/desk/voice/ws?mode=call&screen=1');
    const socket = await startOpen(result);
    expect(socket.jsonFrames()).toEqual([]);
    act(() => {
      socket.serverJson({ type: 'screen_ready' });
      socket.serverJson({ type: 'screen_ready' });
    });
    expect(socket.jsonFrames()).toEqual(enabled ? [{ type: 'screen_context', selection: null }] : []);
    unmount();
  });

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

  it.each([
    { type: 'transcript_in', text: 'What about', final: false },
    { type: 'transcript_in', text: 'What about Antwerp?', final: true },
    { type: 'state', state: 'thinking' },
  ])('interrupts a released answer when the next turn starts with %o', async (nextTurn) => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find((context) => context !== micContext())!;
    const second = pcmBytes(new Array(24_000).fill(1000));

    // The gateway sends a checked answer in a burst and immediately listens again.
    act(() => {
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverJson({ type: 'transcript_out', text: 'Rotterdam is cheapest', final: true });
      socket.serverAudio(second);
      socket.serverAudio(second);
      socket.serverJson({ type: 'state', state: 'listening' });
      socket.serverJson({ type: 'transcript_in', text: '  ', final: false });
    });
    expect(player.bufferSources).toHaveLength(2);
    expect(result.current.playing).toBe(true);
    expect(result.current.said).toBe('Rotterdam is cheapest');
    player.bufferSources.forEach((source) => expect(source.stop).not.toHaveBeenCalled());

    player.currentTime = 0.25;
    act(() => socket.serverJson(nextTurn));
    expect(result.current.playing).toBe(false);
    expect(result.current.said).toBe('');
    player.bufferSources.forEach((source) => {
      expect(source.stop).toHaveBeenCalledTimes(1);
      expect(source.disconnect).toHaveBeenCalledTimes(1);
    });
    act(() => {
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverAudio(second);
    });
    expect(player.bufferSources[2].start).toHaveBeenCalledWith(0.25);
    expect(socket.close).not.toHaveBeenCalled();
    act(() => result.current.hangup());
  });

  it.each(['sending', 'listening'])('stops just this answer while %s, including during mute', async phase => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find(context => context !== micContext())!;
    const chunk = pcmBytes(new Array(12_000).fill(1000));
    act(() => {
      result.current.toggleMute();
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverJson({ type: 'transcript_out', text: 'Shanghai', final: true });
      socket.serverAudio(chunk);
      if (phase === 'listening') socket.serverJson({ type: 'state', state: 'listening' });
    });
    const interrupt = result.current.interrupt!;
    act(() => {
      interrupt();
      interrupt();
    });
    expect(result.current.state).toBe('listening');
    act(() => {
      socket.serverAudio(chunk);
      if (phase === 'sending') socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(result.current.interrupt).toBeNull();
    expect(result.current.playing).toBe(false);
    expect(result.current.said).toBe('Shanghai');
    expect(result.current.muted).toBe(true);
    expect(player.bufferSources).toHaveLength(1);
    expect(player.bufferSources[0].stop).toHaveBeenCalledOnce();
    expect(socket.close).not.toHaveBeenCalled();
    act(() => {
      result.current.toggleMute();
      socket.serverJson({ type: 'transcript_in', text: 'Next port?', final: true });
      socket.serverAudio(chunk);
      interrupt();
    });
    expect(result.current.playing).toBe(true);
    expect(player.bufferSources[1].stop).not.toHaveBeenCalled();
    act(() => result.current.hangup());
  });

  it('bridges a late second packet without starting and stopping the first syllable', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find(context => context !== micContext())!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverAudio(pcmBytes(new Array(3360).fill(500)));
      vi.advanceTimersByTime(159);
    });
    expect(player.bufferSources).toHaveLength(0);
    player.currentTime = 0.159;
    act(() => socket.serverAudio(pcmBytes(new Array(3840).fill(500))));
    expect(player.bufferSources[0].start).toHaveBeenCalledWith(0.159);
    expect(player.bufferSources[1].start).toHaveBeenCalledWith(0.159 + 0.14);
    expect(result.current.playing).toBe(true);
    act(() => result.current.hangup());
  });

  it.each(['barge_in', 'listening', 'timeout', 'hangup'])('handles a short first packet on %s', async boundary => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find(context => context !== micContext())!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => {
      socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverAudio(pcmBytes(new Array(960).fill(500)));
      if (boundary === 'listening') socket.serverJson({ type: 'state', state: 'listening' });
      if (boundary === 'barge_in') socket.serverJson({ type: 'barge_in' });
      if (boundary === 'hangup') result.current.hangup();
    });
    expect(player.bufferSources).toHaveLength(boundary === 'listening' ? 1 : 0);
    act(() => vi.advanceTimersByTime(250));
    expect(player.bufferSources).toHaveLength(['listening', 'timeout'].includes(boundary) ? 1 : 0);
    act(() => result.current.hangup());
  });

  it('keeps every chunk of a verified answer and starts the next answer afresh', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const first = '价格'.repeat(998) + '731.';
    act(() => {
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'transcript_out', text: first, final: true });
      socket.serverJson({ type: 'transcript_out', text: '2', final: false });
      socket.serverJson({ type: 'transcript_out', text: '20 美元/吨。', final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(result.current.said).toBe(first + '20 美元/吨。');
    act(() => {
      socket.serverJson({ type: 'transcript_in', text: 'Next port?', final: true });
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'transcript_out', text: 'Next', final: false });
      socket.serverJson({ type: 'transcript_out', text: 'Next port is Rotterdam.', final: true });
    });
    expect(result.current.said).toBe('Next port is Rotterdam.');
    act(() => result.current.hangup());
  });

  it('keeps an identical second turn visible until its own saved messages arrive', async () => {
    const { result, onTurnSaved } = renderVoice();
    const socket = await startOpen(result);
    const repeat = () => act(() => {
      socket.serverJson({ type: 'transcript_in', text: 'Best price?', final: true });
      socket.serverJson({ type: 'transcript_out', text: '$748 per tonne.', final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    repeat();
    repeat();
    expect(onTurnSaved).toHaveBeenCalledTimes(2);
    act(onTurnSaved.mock.calls[0][0]);
    expect(result.current.heard).toBe('Best price?');
    expect(result.current.said).toBe('$748 per tonne.');
    act(onTurnSaved.mock.calls[1][0]);
    expect(result.current.heard).toBe('');
    expect(result.current.said).toBe('');
    act(() => result.current.hangup());
  });

  it('flushes queued speech at once on barge_in', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find((context) => context !== micContext())!;

    act(() => {
      socket.serverJson({ type: 'transcript_out', text: 'Old answer.', final: true });
      socket.serverAudio(pcmBytes(new Array(24_000).fill(1000)));
      socket.serverAudio(pcmBytes(new Array(24_000).fill(1000)));
    });
    act(() => socket.serverJson({ type: 'barge_in' }));

    expect(result.current.said).toBe('');
    act(() => socket.serverJson({ type: 'transcript_out', text: 'Interrupted.', final: true }));
    expect(result.current.said).toBe('Interrupted.');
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
    const lateStream = new FakeMediaStream();
    await act(async () => {
      grant(lateStream);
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

  it('ends a call and releases playback when the microphone disconnects', async () => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result);
    act(() => {
      socket.serverAudio(pcmBytes([1, 2, 3]));
      fakes.streams[0].track.loseDevice();
    });

    expect(result.current.error).toBe(VOICE_ERROR.micUnavailable);
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('call');
    expect(socket.close).toHaveBeenCalledTimes(1);
    FakeAudioContext.instances.forEach((context) => expect(context.close).toHaveBeenCalledTimes(1));
    expect(FakeAudioContext.instances[0].bufferSources[0].stop).toHaveBeenCalledTimes(1);
  });

  it('ends a call when the microphone stops delivering blocks without an ended event', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result);
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    const node = FakeWorkletNode.last();
    node.deliver(new Float32Array(1_920));
    act(() => vi.advanceTimersByTime(2 * CAPTURE_STALL_MS));

    expect(result.current.error).toBe(VOICE_ERROR.micUnavailable);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('call');
    node.deliver(new Float32Array(1_920));
    expect(socket.audioFrames()).toHaveLength(1);
  });

  it('keeps the call open during silence and voluntary mute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result } = renderVoice();
    const socket = await startOpen(result);
    act(() => result.current.toggleMute());
    act(() => vi.advanceTimersByTime(3 * CAPTURE_STALL_MS - 1));
    act(() => result.current.toggleMute());
    act(() => vi.advanceTimersByTime(1));
    for (let index = 0; index < 3; index += 1) {
      FakeWorkletNode.last().deliver(new Float32Array(1_920));
      act(() => vi.advanceTimersByTime(CAPTURE_STALL_MS));
    }
    expect(socket.audioFrames()).toHaveLength(3);
    expect(socket.close).not.toHaveBeenCalled();
    act(() => result.current.hangup());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens no socket when the microphone is already disconnected at setup', async () => {
    const stream = new FakeMediaStream();
    stream.track.loseDevice();
    fakes.getUserMedia.mockResolvedValueOnce(stream);
    const { result, resolveUrl } = renderVoice();
    await act(async () => result.current.start('dictate'));
    expect(result.current.error).toBe(VOICE_ERROR.micUnavailable);
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('reports a socket that closes unexpectedly', async () => {
    const { result } = renderVoice();
    const socket = await startOpen(result);

    act(() => socket.serverClose());

    expect(result.current.state).toBe('error');
    expect(result.current.error).toBe(VOICE_ERROR.connectionLost);
    expect(fakes.streams[0].track.stop).toHaveBeenCalled();
  });

  it.each(['verdaxis:auth-logout', 'verdaxis:auth-identity-changed'])(
    'closes a retry before its socket can enable capture on %s', async event => {
      const { result, onEnded } = renderVoice();
      const first = await startOpen(result);
      act(() => first.serverClose());
      onEnded.mockClear();
      await act(async () => result.current.start('call'));
      const retry = FakeWebSocket.last();
      const connect = retry.onopen;
      const node = FakeWorkletNode.last();
      expect(fakes.streams[1].track.enabled).toBe(false);
      act(() => {
        window.dispatchEvent(new Event(event));
        // A queued socket-open event can run before React removes the old view.
        retry.readyState = FakeWebSocket.OPEN;
        connect?.();
        node.deliver(new Float32Array(1_920).fill(0.5));
      });
      expect(retry.audioFrames()).toHaveLength(0);
      expect(fakes.streams[1].track.stop).toHaveBeenCalledOnce();
      expect(result.current.active).toBe(false);
      expect(onEnded).not.toHaveBeenCalled();
    },
  );

  it.each(['identity', 'workspace'])('rejects a delayed ticket after a change of %s', async change => {
    const { result, resolveUrl, onEnded } = renderVoice();
    let complete!: (url: string) => void;
    resolveUrl.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await act(async () => { void result.current.start('call'); });
    expect(fakes.streams[0].track.enabled).toBe(false);
    await act(async () => {
      if (change === 'identity') clearAccessToken();
      else setMarketSupportContextId('assisted');
      complete('wss://api.test/old-ticket');
    });
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
    expect(result.current.active).toBe(false);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('ignores speech from a dictation after logout without warning the next draft', async () => {
    const { result, onDictation, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    const deliver = socket.onmessage;
    act(() => {
      window.dispatchEvent(new Event('verdaxis:auth-logout'));
      deliver?.({ data: JSON.stringify({ type: 'transcript_in', final: true, text: 'old voice' }) });
    });
    expect(onDictation).not.toHaveBeenCalled();
    expect(onEnded).not.toHaveBeenCalled();
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
  });

  it.each(['identity', 'workspace'])('stops sending audio before a changed %s can render', async change => {
    const { result, onEnded } = renderVoice();
    const socket = await startOpen(result);
    act(() => {
      if (change === 'identity') clearAccessToken();
      else setMarketSupportContextId('assisted');
      FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    });
    expect(socket.audioFrames()).toHaveLength(0);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
    expect(result.current.active).toBe(false);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('allows a blank chat to acquire its ID, but drops a retry if the chat changes', async () => {
    const owner = { id: 'account', active: true };
    const resolveUrl = vi.fn(async () => 'wss://api.test/voice');
    const onEnded = vi.fn();
    const initialProps: { id: string | null } = { id: null };
    const { result, rerender } = renderHook(({ id }) => useDeskVoice({
      allowed: true, threadId: id, resolveUrl, onDictation: vi.fn(), onEnded,
    }), {
      initialProps,
      wrapper: ({ children }) => <DeskReloadOwner.Provider value={owner}>{children}</DeskReloadOwner.Provider>,
    });
    let ticket!: (url: string) => void;
    const waitForTicket = () => resolveUrl.mockReturnValueOnce(new Promise(resolve => { ticket = resolve; }));
    waitForTicket();
    await act(async () => { void result.current.start('call'); });
    act(() => result.current.toggleMute());
    rerender({ id: 'A' });
    await act(async () => ticket('wss://api.test/A'));
    const first = FakeWebSocket.last();
    act(() => first.open());
    expect(fakes.streams[0].track.enabled).toBe(false);
    const withdrawn = orderProposal({ status: 'rejected' });
    act(() => first.serverJson({ type: 'artifact', artifact: withdrawn }));
    act(() => first.serverClose());
    onEnded.mockClear();

    waitForTicket();
    await act(async () => { void result.current.start('call'); });
    expect(result.current.priorOrders.get(withdrawn.artifact_id)).toEqual(withdrawn);
    rerender({ id: 'B' });
    expect(result.current.priorOrders.size).toBe(0);
    expect(result.current.liveArtifacts).toEqual([]);
    await act(async () => ticket('wss://api.test/late-A'));
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(fakes.streams[1].track.stop).toHaveBeenCalledOnce();
    expect(onEnded).not.toHaveBeenCalled();
    await startOpen(result);
    expect(result.current.muted).toBe(false);
    act(() => result.current.hangup());
    rerender({ id: 'A' });
    await startOpen(result);
    expect(result.current.muted).toBe(true);
    act(() => result.current.hangup());
  });

  it('scopes a muted retry to its own chat, account and sign-in', async () => {
    const owner = { id: 'first', active: true };
    const mount = (threadId: string, account = owner) => renderHook(() => useDeskVoice({
      allowed: true, threadId, resolveUrl: async () => 'wss://api.test/voice', onDictation: vi.fn(), onEnded: vi.fn(),
    }), { wrapper: ({ children }) => <DeskReloadOwner.Provider value={account}>{children}</DeskReloadOwner.Provider> });
    const call = mount('A');
    await startOpen(call.result);
    act(() => call.result.current.toggleMute());
    call.unmount();
    for (const [chat, account, muted] of [
      ['B', owner, false], ['A', { ...owner, id: 'second' }, false], ['A', owner, true],
    ] as const) {
      const retry = mount(chat, account);
      const socket = await startOpen(retry.result);
      FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
      expect(socket.audioFrames()).toHaveLength(muted ? 0 : 1);
      retry.unmount();
    }
    clearAccessToken();
    const next = mount('A');
    await startOpen(next.result);
    expect(next.result.current.muted).toBe(false);
    next.unmount();
  });

  it('keeps a dropped call muted on manual restart, separately from deliberate dictation', async () => {
    const { result } = renderVoice();
    const first = await startOpen(result);
    act(() => result.current.toggleMute());
    act(() => first.serverClose());
    act(() => result.current.dismissError());
    expect(fakes.getUserMedia).toHaveBeenCalledTimes(1);
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();

    const retry = await startOpen(result);
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    expect(retry.audioFrames()).toHaveLength(0);
    expect(result.current.muted).toBe(true);
    expect(fakes.streams[1].track.enabled).toBe(false);
    act(() => retry.serverClose());

    const dictation = await startOpen(result, 'dictate');
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    expect(dictation.audioFrames()).toHaveLength(1);
    expect(result.current.muted).toBe(false);
    act(() => dictation.serverJson({ type: 'state', state: 'ended' }));

    const next = await startOpen(result);
    expect(result.current.muted).toBe(true);
    act(() => result.current.toggleMute());
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.5));
    expect(next.audioFrames()).toHaveLength(1);
    act(() => result.current.hangup());
  });

  it('leaves the microphone off until the socket opens, even after unmuting while connecting', async () => {
    const { result, resolveUrl } = renderVoice();
    let ticket!: (url: string) => void;
    resolveUrl.mockReturnValueOnce(new Promise(resolve => { ticket = resolve; }));
    await act(async () => { void result.current.start('call'); });
    const { track } = fakes.streams[0];
    expect(track.enabled).toBe(false);
    act(() => result.current.toggleMute());
    act(() => result.current.toggleMute());
    expect(track.enabled).toBe(false);
    await act(async () => ticket('wss://api.test/voice'));
    expect(track.enabled).toBe(false);
    const socket = FakeWebSocket.last();
    act(() => socket.open());
    expect(track.enabled).toBe(true);
    act(() => result.current.hangup());
  });

  it.each(['ticket', 'handshake'])('releases a stalled %s and ignores it after a manual restart', async stage => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result, resolveUrl, onEnded } = renderVoice();
    let complete!: (url: string) => void;
    if (stage === 'ticket') resolveUrl.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const settled = vi.fn();
    await act(async () => { void result.current.start('call').then(settled); });
    const isActive = resolveUrl.mock.calls[0][1];
    const stale = FakeWebSocket.instances[0];
    const lateOpen = stale?.onopen;
    expect(fakes.streams[0].track.enabled).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(VOICE_CONNECT_TIMEOUT_MS));
    expect(result.current.error).toBe(VOICE_ERROR.connectionFailed);
    expect(isActive?.()).toBe(false);
    expect(settled).toHaveBeenCalledOnce();
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('call');
    expect(fakes.getUserMedia).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    const next = await startOpen(result);
    await act(async () => {
      if (stage === 'ticket') complete('wss://api.test/late');
      else lateOpen?.();
    });
    expect(isActive?.()).toBe(false);
    expect(resolveUrl.mock.calls[1][1]?.()).toBe(true);
    expect(fakes.streams[0].track.enabled).toBe(false);
    expect(FakeWebSocket.last()).toBe(next);
    expect(next.close).not.toHaveBeenCalled();
    act(() => result.current.hangup());
  });

  it.each(['connecting', 'mute'])('never sends a partial microphone frame from before %s ended', async boundary => {
    const { result } = renderVoice();
    await act(async () => result.current.start('call'));
    const socket = FakeWebSocket.last();
    const node = FakeWorkletNode.last();
    if (boundary === 'mute') act(() => socket.open());
    // 961 device samples leave both half a frame and a fraction of a downsampled sample.
    node.deliver(new Float32Array(961).fill(0.5));
    if (boundary === 'mute') {
      act(() => result.current.toggleMute());
      act(() => result.current.toggleMute());
    } else act(() => socket.open());
    node.deliver(new Float32Array(1_920));
    expect(socket.audioFrames()).toHaveLength(1);
    expect(new Int16Array(socket.audioFrames()[0]).every(sample => sample === 0)).toBe(true);
    act(() => result.current.hangup());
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
    act(() => socket.open());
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
  it('does not ask for microphone access from an already hidden tab', async () => {
    const { result } = renderVoice();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      await act(async () => result.current.start('call'));
      expect(fakes.getUserMedia).not.toHaveBeenCalled();
      expect(FakeAudioContext.instances).toHaveLength(0);
    } finally {
      visibility.mockRestore();
    }
  });

  it('releases a late microphone grant after pagehide, even without a visibility event', async () => {
    const { result, resolveUrl } = renderVoice();
    const stream = new FakeMediaStream();
    let grant!: (stream: FakeMediaStream) => void;
    fakes.getUserMedia.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    act(() => { void result.current.start('call'); });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    await act(async () => grant(stream));
    expect(stream.track.stop).toHaveBeenCalledTimes(1);
    expect(resolveUrl).not.toHaveBeenCalled();
    expect(result.current.state).toBe('idle');
  });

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
  it('warns about missing words if the socket drops before Stop, keeping only the final phrase', async () => {
    const { result, onDictation } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    act(() => {
      socket.serverJson({ type: 'transcript_in', text: '买 500 吨', final: true });
      socket.serverJson({ type: 'transcript_in', text: '在新加', final: false });
      socket.serverClose(1011);
    });
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(result.current.heard).toBe('');
    expect(onDictation).toHaveBeenCalledExactlyOnceWith('买 500 吨');
    expect(fakes.streams[0].track.stop).toHaveBeenCalledOnce();
  });

  it.each([false, true])('warns when the tab hides during dictation (Stop pressed = %s)', async (stop) => {
    const { result, onDictation, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    act(() => {
      socket.serverJson({ type: 'transcript_in', text: 'Buy 500 MT', final: true });
      socket.serverJson({ type: 'transcript_in', text: 'in Singa', final: false });
    });
    if (stop) await stopDictation(result);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    } finally {
      visibility.mockRestore();
    }
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: true }));
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onDictation).toHaveBeenCalledExactlyOnceWith('Buy 500 MT');
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('dictate');
    expect(fakes.streams[0].track.stop).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it.each(['ended', 'muted'])('saves the last phrase when the device stays %s during dictation', async (loss) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { result, onDictation, onEnded } = renderVoice();
    const socket = await startOpen(result, 'dictate');
    act(() => socket.serverJson({ type: 'transcript_in', text: 'in Singa', final: false }));
    FakeWorkletNode.last().post(new Float32Array(960).fill(0.25));
    const { track } = fakes.streams[0];
    if (loss === 'ended') {
      await act(async () => track.loseDevice());
    } else {
      // A system-muted device can keep supplying silent blocks indefinitely.
      track.muted = true;
      FakeWorkletNode.last().deliver(new Float32Array(1_920));
      await act(async () => vi.advanceTimersByTimeAsync(CAPTURE_STALL_MS));
    }

    expect(result.current.state).toBe('finishing');
    expect(socket.audioFrames().at(-1)?.byteLength).toBe(640);
    expect(socket.jsonFrames()).toEqual([{ type: 'end_turn' }]);
    act(() => {
      socket.serverJson({ type: 'transcript_in', text: 'in Singapore', final: true });
      socket.serverJson({ type: 'state', state: 'ended' });
    });
    expect(onDictation).toHaveBeenCalledExactlyOnceWith('in Singapore');
    expect(result.current.error).toBe(VOICE_ERROR.dictationInterrupted);
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('dictate');
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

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
    expect(result.current.state).toBe('finishing');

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

describe('local playback of text-only call answers', () => {
  it('reads only the two corrected turns of a six-turn detour when other replies have checked PCM', async () => {
    const speech = installSpeechFakes();
    const { result, onTurnSaved } = renderVoice();
    const socket = await startOpen(result);
    const player = FakeAudioContext.instances.find(context => context !== micContext())!;
    const turns = [
      ['Compare a detour to Houston.', 'How much would delivery cost in each port?', true],
      ['Fifteen here, twelve there.', 'How much extra fuel, time and port fees?', true],
      ['It adds fuel, fees and 380 hours.', 'Rotterdam is $87,000 cheaper with the detour included.', false],
      ['I would only divert to save at least $25,000.', 'Rotterdam is $87,000 cheaper with the detour included.', true],
      ['Check again, please.', 'Houston is $48,000 cheaper with the detour included.', false],
      ['Actually, 400 hours and $260,000 for fuel.', 'Rotterdam is $19,000 cheaper with the detour included.', true],
    ] as const;
    let spoken = 0;
    let recordings = 0;
    for (const [index, [heard, said, hasPcm]] of turns.entries()) {
      act(() => {
        socket.serverJson({ type: 'transcript_in', text: heard, final: true });
        socket.serverJson({ type: 'state', state: 'thinking' });
        if (hasPcm) socket.serverJson({ type: 'state', state: 'speaking' });
        socket.serverJson({ type: 'transcript_out', text: said, final: true });
        if (hasPcm) socket.serverAudio(pcmBytes(new Array(480).fill(2000)));
        socket.serverJson({ type: 'state', state: 'listening' });
      });
      expect(result.current.said).toBe(said);
      expect(result.current.unspoken).toBeNull();
      expect(onTurnSaved).toHaveBeenCalledTimes(index + 1);
      act(onTurnSaved.mock.calls[index][0]);
      expect(result.current.said).toBe('');
      if (hasPcm) {
        expect(result.current.playing).toBe(true);
        const source = player.bufferSources[recordings++];
        act(() => {
          player.currentTime += source.buffer!.duration;
          source.onended?.();
        });
      } else {
        expect(result.current.playing).toBe(false);
        const [reading] = speech.speak.mock.calls[spoken++];
        expect(reading.voice?.localService).toBe(true);
        act(() => reading.onstart?.());
        expect(result.current.playing).toBe(true);
        act(() => reading.onend?.());
      }
      expect(result.current.playing).toBe(false);
      expect(player.bufferSources).toHaveLength(recordings);
      expect(speech.speak).toHaveBeenCalledTimes(spoken);
    }
    expect(speech.speak.mock.calls.map(([u]) => u.text)).toEqual([
      'Rotterdam is 87000 U S dollars cheaper with the detour included.',
      'Houston is 48000 U S dollars cheaper with the detour included.',
    ]);
    expect(speech.cancel).not.toHaveBeenCalled();
    act(() => result.current.hangup());
  });


  const say = (socket: FakeWebSocket, text = 'Your spread is -12.5 USD/mt.') => act(() => {
    socket.serverJson({ type: 'state', state: 'thinking' });
    socket.serverJson({ type: 'transcript_out', text, final: true });
    socket.serverJson({ type: 'state', state: 'listening' });
  });

  it.each(['Reply interrupted.', '回答已中断。'])('quietly hands back the mic on %s', async (text) => {
    const speech = installSpeechFakes();
    const { result, onTurnSaved } = renderVoice();
    const socket = await startOpen(result);
    act(() => {
      socket.serverJson({ type: 'transcript_in', text: 'One more thing', final: true });
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'barge_in' });
      socket.serverJson({ type: 'transcript_out', text, final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(result.current.said).toBe('');
    expect(speech.speak).not.toHaveBeenCalled();
    expect(onTurnSaved).toHaveBeenCalledWith(expect.any(Function), false);
    act(() => {
      socket.serverJson({ type: 'transcript_out', text: 'Go on.', final: true });
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(speech.speak).toHaveBeenCalledOnce();
    expect(result.current.said).toBe('Go on.');
  });

  it('waits for the complete verified answer and a real playback event while the microphone stays live', async () => {
    const speech = installSpeechFakes();
    const { result, onTurnSaved } = renderVoice();
    const socket = await startOpen(result);
    act(() => {
      socket.serverJson({ type: 'state', state: 'thinking' });
      socket.serverJson({ type: 'transcript_out', text: 'The price is $73', final: true });
      socket.serverJson({ type: 'transcript_out', text: '2', final: false });
      socket.serverJson({ type: 'transcript_out', text: '1.20/MT.', final: true });
    });
    expect(result.current.said).toBe('The price is $731.20/MT.');
    expect(result.current.unspoken).toBeNull();
    expect(speech.speak).not.toHaveBeenCalled();
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(speech.speak).toHaveBeenCalledOnce();
    const [reading] = speech.speak.mock.calls[0];
    expect(reading.lang).toBe('en-GB');
    expect(reading.voice?.localService).toBe(true);
    expect(reading.text).toBe('The price is 731 point two zero U S dollars per metric tonne.');
    expect(result.current.playing).toBe(false);
    act(() => reading.onstart?.());
    expect(result.current.playing).toBe(true);
    act(() => reading.onpause?.());
    expect(result.current.playing).toBe(false);
    act(() => reading.onresume?.());
    expect(result.current.playing).toBe(true);
    expect(result.current.unspoken).toBeNull();
    act(onTurnSaved.mock.calls[0][0]);
    expect(result.current.said).toBe('');
    expect(result.current.playing).toBe(true);
    FakeWorkletNode.last().deliver(new Float32Array(1_920).fill(0.25));
    expect(socket.audioFrames()).toHaveLength(1);
    act(() => reading.onend?.());
    expect(result.current.playing).toBe(false);
    act(() => socket.serverJson({ type: 'state', state: 'listening' }));
    expect(speech.speak).toHaveBeenCalledOnce();
    say(socket, '当前价差为 -2 美元/吨。');
    const [mandarin] = speech.speak.mock.calls[1];
    expect(mandarin.lang).toBe('zh-CN');
    expect(mandarin.text).toBe('当前价差为 每吨负2美元。');
    act(() => { mandarin.onstart?.(); mandarin.onend?.(); result.current.hangup(); });
    expect(speech.cancel).not.toHaveBeenCalled();
  });

  it.each(['speaking', 'pcm', 'interim', 'trailing interim', 'dictation'])('does not read %s output', async kind => {
    const speech = installSpeechFakes();
    const { result } = renderVoice();
    const socket = await startOpen(result, kind === 'dictation' ? 'dictate' : 'call');
    act(() => {
      if (kind === 'speaking') socket.serverJson({ type: 'state', state: 'speaking' });
      socket.serverJson({ type: 'transcript_out', text: 'Do not repeat', final: kind !== 'interim' });
      if (kind === 'trailing interim') socket.serverJson({ type: 'transcript_out', text: ' the rest', final: false });
      if (kind === 'pcm') socket.serverAudio(pcmBytes([500, 500]));
      socket.serverJson({ type: 'state', state: 'listening' });
    });
    expect(speech.speak).not.toHaveBeenCalled();
    expect(result.current.unspoken).toBeNull();
    if (kind === 'dictation') expect(speech.getVoices).not.toHaveBeenCalled();
    act(() => result.current.hangup());
    expect(speech.cancel).not.toHaveBeenCalled();
  });

  it.each(['no voices', 'remote', 'wrong language', 'busy', 'queued', 'paused', 'blocked', 'echo disabled'])(
    'retains captions and a single polite fallback when %s without touching other speech', async issue => {
      const speech = installSpeechFakes();
      const { result } = renderVoice();
      const socket = await startOpen(result);
      if (issue === 'no voices') speech.getVoices.mockReturnValue([]);
      if (issue === 'remote') speech.getVoices.mockReturnValue([{ lang: 'en', localService: false }]);
      if (issue === 'wrong language') speech.getVoices.mockReturnValue([{ lang: 'de', localService: true }]);
      if (issue === 'busy') speech.speaking = true;
      if (issue === 'queued') speech.pending = true;
      if (issue === 'paused') speech.paused = true;
      if (issue === 'blocked') speech.getVoices.mockImplementation(() => { throw new Error('Unavailable'); });
      if (issue === 'echo disabled') fakes.streams[0].track.getSettings.mockReturnValue({ echoCancellation: false });
      say(socket);
      expect(result.current.unspoken).toEqual({ id: 1, text: 'Your spread is -12.5 USD/mt.' });
      expect(result.current.said).toBe(result.current.unspoken?.text);
      expect(result.current.playing).toBe(false);
      act(() => result.current.hangup());
      expect(speech.speak).not.toHaveBeenCalled();
      expect(speech.cancel).not.toHaveBeenCalled();
    },
  );

  it.each(['manual stop', 'interruption', 'new question', 'thinking', 'speaking', 'audio', 'hangup', 'access', 'logout', 'hidden', 'loss', 'unmount'])(
    'stops only its own read on %s and ignores stale callbacks', async reason => {
      const speech = installSpeechFakes();
      const { result, rerender, unmount } = renderVoice();
      const socket = await startOpen(result);
      say(socket);
      const [reading] = speech.speak.mock.calls[0];
      const late = reading.onerror!;
      act(() => reading.onstart?.());
      expect(result.current.playing).toBe(true);
      act(() => {
        if (reason === 'manual stop') result.current.interrupt!();
        if (reason === 'interruption') socket.serverJson({ type: 'barge_in' });
        if (reason === 'new question') socket.serverJson({ type: 'transcript_in', text: 'Wait', final: false });
        if (reason === 'thinking' || reason === 'speaking') socket.serverJson({ type: 'state', state: reason });
        if (reason === 'audio') socket.serverAudio(pcmBytes([300, 200]));
        if (reason === 'hangup') result.current.hangup();
        if (reason === 'access') rerender({ allowed: false });
        if (reason === 'logout') window.dispatchEvent(new Event('verdaxis:auth-logout'));
        if (reason === 'hidden') window.dispatchEvent(new Event('pagehide'));
        if (reason === 'loss') socket.serverClose();
        if (reason === 'unmount') unmount();
      });
      expect(speech.cancel).toHaveBeenCalledOnce();
      act(() => late());
      if (reason !== 'unmount') {
        expect(result.current.unspoken).toBeNull();
        expect(result.current.playing).toBe(reason === 'audio');
        act(() => result.current.hangup());
      }
      expect(speech.cancel).toHaveBeenCalledOnce();
    },
  );

  it('stops a muted read if the account changed before the UI rerendered', async () => {
    const speech = installSpeechFakes();
    const { result } = renderVoice();
    const socket = await startOpen(result);
    act(() => result.current.toggleMute());
    say(socket);
    const [reading] = speech.speak.mock.calls[0];
    act(() => {
      reading.onstart?.();
      clearAccessToken();
      reading.onboundary?.();
    });
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(result.current.playing).toBe(false);
    expect(result.current.active).toBe(false);
  });

  it('keeps a muted microphone off and stops local readback before unmuting without echo cancellation', async () => {
    const speech = installSpeechFakes();
    const { result } = renderVoice();
    const socket = await startOpen(result);
    const track = fakes.streams[0].track;
    track.getSettings.mockReturnValue({ echoCancellation: false });
    act(() => result.current.toggleMute());
    say(socket);
    expect(track.enabled).toBe(false);
    act(() => speech.speak.mock.calls[0][0].onstart?.());
    expect(result.current.playing).toBe(true);
    speech.cancel.mockImplementation(() => { expect(track.enabled).toBe(false); });
    act(() => result.current.toggleMute());
    expect(speech.cancel).toHaveBeenCalledOnce();
    expect(track.enabled).toBe(true);
    expect(result.current.playing).toBe(false);
    expect(result.current.unspoken?.text).toBe(result.current.said);
  });

  it('leaves markup as plain text and ignores late startup after a barge-in', async () => {
    const speech = installSpeechFakes();
    const { result } = renderVoice();
    const socket = await startOpen(result);
    say(socket, '<speak>Check the quote.</speak>');
    expect(speech.speak).not.toHaveBeenCalled();
    expect(result.current.unspoken?.text).toBe('<speak>Check the quote.</speak>');
    say(socket, 'Do you mean the full price?');
    const late = speech.speak.mock.calls[0][0].onstart!;
    act(() => socket.serverJson({ type: 'barge_in' }));
    act(() => late());
    expect(result.current.playing).toBe(false);
    expect(result.current.unspoken).toBeNull();
    expect(speech.cancel).toHaveBeenCalledOnce();
  });

  it.each(['denied', 'timeout', 'failure'])('announces the exact reply once on local synthesis %s', async reason => {
    const speech = installSpeechFakes();
    const { result } = renderVoice();
    const socket = await startOpen(result);
    vi.useFakeTimers();
    if (reason === 'denied') speech.speak.mockImplementation(() => { throw new Error('Blocked'); });
    say(socket);
    const [reading] = speech.speak.mock.calls[0];
    act(() => {
      if (reason === 'failure') { reading.onstart?.(); reading.onerror?.(); }
      vi.advanceTimersByTime(3_000);
    });
    expect(result.current.playing).toBe(false);
    expect(result.current.unspoken).toEqual({ id: 1, text: 'Your spread is -12.5 USD/mt.' });
    expect(result.current.state).toBe('listening');
    act(() => result.current.hangup());
    expect(speech.cancel).toHaveBeenCalledTimes(reason === 'timeout' ? 1 : 0);
  });
});
