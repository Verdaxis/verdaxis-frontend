import { useCallback, useEffect, useRef, useState } from 'react';
import { DeskApiError } from '../api/deskApi';
import type { DeskArtifact, DeskCapabilities } from '../api/deskTypes';
import { AudioCaptureBlockedError } from './pcmAudio';
import { VoiceConnection, type VoiceCloseReason } from './voiceConnection';
import type { ScreenView } from './screenView';
import type { ServerVoiceFrame, VoiceMode } from './voiceProtocol';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';

/** The longest session the client keeps open. The server ends a session at the same limit. */
export const MAX_SESSION_SECONDS = 15 * 60;

/** Client-side error codes. A server error frame keeps its own code. */
export const VOICE_ERROR = {
  micDenied: 'VOICE_MIC_DENIED',
  micUnavailable: 'VOICE_MIC_UNAVAILABLE',
  /** The browser kept the audio context suspended, so the microphone gave no sound. */
  audioBlocked: 'VOICE_AUDIO_BLOCKED',
  connectionFailed: 'VOICE_CONNECTION_FAILED',
  connectionLost: 'VOICE_CONNECTION_LOST',
  /** A dictation was stopped, but its last transcript did not arrive. */
  dictationInterrupted: 'VOICE_DICTATION_INTERRUPTED',
} as const;

/** The end state and error code of a socket that closed for `reason`. */
function closeOutcome(reason: VoiceCloseReason): { state: 'idle' | 'error'; code: string | null } {
  switch (reason) {
    case 'finished':
      return { state: 'idle', code: null };
    case 'interrupted':
      return { state: 'error', code: VOICE_ERROR.dictationInterrupted };
    default:
      return { state: 'error', code: VOICE_ERROR.connectionLost };
  }
}

/** Why voice cannot start now, or `null` when it can. */
export type VoiceBlock = 'disabled' | 'paused' | 'assisted';

export function voiceStartBlock(capabilities: DeskCapabilities, marketSupportActive: boolean): VoiceBlock | null {
  if (!capabilities.voice_enabled) return 'disabled';
  if (capabilities.paused) return 'paused';
  if (marketSupportActive) return 'assisted';
  return null;
}

function startErrorCode(cause: unknown): string {
  if (cause instanceof AudioCaptureBlockedError) return VOICE_ERROR.audioBlocked;
  if (cause instanceof DOMException && (cause.name === 'NotAllowedError' || cause.name === 'SecurityError')) {
    return VOICE_ERROR.micDenied;
  }
  if (cause instanceof DOMException && (cause.name === 'NotFoundError' || cause.name === 'NotSupportedError')) {
    return VOICE_ERROR.micUnavailable;
  }
  if (cause instanceof DeskApiError && cause.code) return cause.code;
  return VOICE_ERROR.connectionFailed;
}

/** Adds an artifact, or replaces the earlier version with the same ID. */
function upsertArtifact(current: DeskArtifact[], artifact: DeskArtifact): DeskArtifact[] {
  const index = current.findIndex((item) => item.artifact_id === artifact.artifact_id);
  if (index === -1) return [...current, artifact];
  return current.map((item, position) => (position === index ? artifact : item));
}

interface UseDeskVoiceOptions {
  /** False while the Desk refuses voice; an open session then ends. */
  allowed: boolean;
  /** Gives the socket URL of a new session, with a thread and a new single-use voice ticket. */
  resolveUrl: (mode: VoiceMode) => Promise<string>;
  /** Receives each final dictated phrase. It only fills the draft; it never sends. */
  onDictation: (text: string) => void;
  /** Called when a session ends, so that the thread can load what the server saved. */
  onEnded: (mode: VoiceMode) => void;
  /** Receives each app view that a call shows. */
  onShowView?: (view: ScreenView, requested: boolean) => void;
  /**
   * Called when the server has finished a call turn, which it saves before it
   * answers. `clearCaptions` removes the words of that turn, for when the
   * thread shows them; words that came later stay.
   */
  onTurnSaved?: (clearCaptions: () => void) => void;
}

/**
 * A voice call or dictation over the Desk voice socket. The server runs the
 * model and its tools; voice cannot confirm a proposal or place an order.
 */
export function useDeskVoice({ allowed, resolveUrl, onDictation, onEnded, onShowView, onTurnSaved }: UseDeskVoiceOptions) {
  const [state, setState] = useState<VoiceState>('idle');
  const [mode, setMode] = useState<VoiceMode | null>(null);
  const [heard, setHeard] = useState('');
  const [said, setSaid] = useState('');
  /** The words that `heard` and `said` show, for the frame handler. */
  const captions = useRef({ heard: '', said: '' });
  /** The newest reply that came without speech. A new `id` marks a new reply, also when its text repeats. */
  const [unspoken, setUnspoken] = useState<{ id: number; text: string } | null>(null);
  /** True from the server's `speaking` state, which comes before the text of a spoken reply. */
  const replyIsSpoken = useRef(false);
  const nextUnspokenId = useRef(1);
  const [muted, setMuted] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [liveArtifacts, setLiveArtifacts] = useState<DeskArtifact[]>([]);
  const connection = useRef<VoiceConnection | null>(null);
  /** The dictation that the user has stopped. It stays `thinking` until it ends. */
  const finishing = useRef<VoiceConnection | null>(null);
  const latest = useRef({ resolveUrl, onDictation, onEnded, onShowView, onTurnSaved });

  useEffect(() => {
    latest.current = { resolveUrl, onDictation, onEnded, onShowView, onTurnSaved };
  });

  /** Ends the session of `current`, unless a newer session has replaced it. */
  const end = useCallback((current: VoiceConnection, nextState: 'idle' | 'error', code: string | null = null) => {
    if (connection.current !== current) return;
    connection.current = null;
    current.dispose();
    setState(nextState);
    setMicActive(false);
    setPlaying(false);
    setError(code);
    setMuted(false);
    setHeard('');
    setSaid('');
    setUnspoken(null);
    setStartedAt(null);
    latest.current.onEnded(current.mode);
  }, []);

  const handleFrame = useCallback((current: VoiceConnection, frame: ServerVoiceFrame) => {
    if (connection.current !== current) return;
    switch (frame.type) {
      case 'state':
        replyIsSpoken.current = frame.state === 'speaking';
        if (frame.state === 'ended') end(current, 'idle');
        // The server can report `listening` late, after the user stopped and the microphone closed.
        else if (finishing.current !== current) setState(frame.state);
        if (frame.state === 'listening' && current.mode === 'call') {
          const turn = captions.current;
          if (!turn.heard && !turn.said) return;
          captions.current = { heard: '', said: '' };
          latest.current.onTurnSaved?.(() => {
            setHeard((value) => (value === turn.heard ? '' : value));
            setSaid((value) => (value === turn.said ? '' : value));
          });
        }
        return;
      case 'transcript_in':
        if (current.mode === 'dictate' && frame.final) {
          if (frame.text.trim()) latest.current.onDictation(frame.text.trim());
          setHeard('');
        } else {
          captions.current = { ...captions.current, heard: frame.text };
          setHeard(frame.text);
        }
        return;
      case 'transcript_out':
        captions.current = { ...captions.current, said: frame.text };
        setSaid(frame.text);
        if (replyIsSpoken.current) setUnspoken(null);
        else setUnspoken({ id: nextUnspokenId.current++, text: frame.text });
        return;
      case 'artifact':
        setLiveArtifacts((items) => upsertArtifact(items, frame.artifact));
        return;
      case 'show_view':
        latest.current.onShowView?.(frame.view, frame.requested);
        return;
      case 'error':
        end(current, 'error', frame.code);
        return;
      default:
        // `barge_in`: the connection has already dropped the queued speech.
        return;
    }
  }, [end]);

  const start = useCallback(async (nextMode: VoiceMode) => {
    if (!allowed || connection.current) return;
    let current: VoiceConnection;
    try {
      current = new VoiceConnection(nextMode, {
        onFrame: (frame) => handleFrame(current, frame),
        onMicActive: (active) => {
          if (connection.current === current) setMicActive(active);
        },
        onPlaying: (active) => {
          if (connection.current === current) setPlaying(active);
        },
        onClosed: (reason: VoiceCloseReason) => {
          const outcome = closeOutcome(reason);
          end(current, outcome.state, outcome.code);
        },
      });
    } catch {
      setState('error');
      setError(VOICE_ERROR.micUnavailable);
      return;
    }
    connection.current = current;
    replyIsSpoken.current = false;
    captions.current = { heard: '', said: '' };
    setMode(nextMode);
    setState('connecting');
    setError(null);
    setHeard('');
    setSaid('');
    setUnspoken(null);
    setMuted(false);
    // A dictation sends no cards, so an order of the last call keeps waiting beside it.
    if (nextMode === 'call') setLiveArtifacts([]);
    setElapsedSeconds(0);
    setStartedAt(Date.now());
    try {
      await current.open(() => latest.current.resolveUrl(nextMode));
    } catch (cause) {
      end(current, 'error', startErrorCode(cause));
    }
  }, [allowed, end, handleFrame]);

  const hangup = useCallback(() => {
    const current = connection.current;
    if (!current) return;
    current.hangup();
    end(current, 'idle');
  }, [end]);

  const finishDictation = useCallback(() => {
    const current = connection.current;
    if (current?.mode !== 'dictate') return;
    finishing.current = current;
    // Set first: a dictation stopped before its socket opens ends at once, and that end must win.
    setState('thinking');
    current.finishDictation();
  }, []);

  const toggleMute = useCallback(() => {
    const next = !muted;
    connection.current?.setMuted(next);
    setMuted(next);
  }, [muted]);

  const dismissError = useCallback(() => {
    setError(null);
    setState((value) => (value === 'error' ? 'idle' : value));
  }, []);

  // The session timer, and the client side of the session limit.
  useEffect(() => {
    if (startedAt === null) return undefined;
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      setElapsedSeconds(seconds);
      if (seconds >= MAX_SESSION_SECONDS) hangup();
    }, 1000);
    return () => clearInterval(timer);
  }, [startedAt, hangup]);

  // A pause, an assisted workspace or a voice switch-off ends the session.
  useEffect(() => {
    if (!allowed) hangup();
  }, [allowed, hangup]);

  // A hidden tab must not keep the microphone open.
  useEffect(() => {
    const hangupWhenHidden = () => {
      if (document.visibilityState === 'hidden') hangup();
    };
    document.addEventListener('visibilitychange', hangupWhenHidden);
    return () => document.removeEventListener('visibilitychange', hangupWhenHidden);
  }, [hangup]);

  // Unmount (navigation, closed drawer, sign-out) releases everything without a state update.
  useEffect(() => () => {
    connection.current?.hangup();
    connection.current = null;
  }, []);

  const readPlaybackLevel = useCallback(() => connection.current?.readPlaybackLevel() ?? 0, []);

  return {
    state,
    mode,
    micActive,
    playing,
    readPlaybackLevel,
    heard,
    said,
    unspoken,
    muted,
    error,
    elapsedSeconds,
    liveArtifacts,
    active: state !== 'idle' && state !== 'error',
    start,
    hangup,
    finishDictation,
    toggleMute,
    dismissError,
  };
}

export type DeskVoice = ReturnType<typeof useDeskVoice>;
