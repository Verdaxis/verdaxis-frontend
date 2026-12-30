import { isLegacyInterruption } from './legacyInterruption';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { DeskReloadOwner, type DeskAccount } from '../hooks/pendingTurn';
import { DeskApiError } from '../api/deskApi';
import type { DeskArtifact, DeskCapabilities, OrderProposalArtifact } from '../api/deskTypes';
import { AudioCaptureBlockedError } from './pcmAudio';
import { VoiceConnection, type VoiceCloseReason } from './voiceConnection';
import type { ScreenView } from './screenView';
import { interruptsAnswer, type ServerVoiceFrame, type VoiceMode } from './voiceProtocol';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'finishing' | 'error';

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

/** The end state and error code of a session that closed for `reason`. */
function closeOutcome(reason: VoiceCloseReason): { state: 'idle' | 'error'; code: string | null } {
  switch (reason) {
    case 'finished':
      return { state: 'idle', code: null };
    case 'interrupted':
      return { state: 'error', code: VOICE_ERROR.dictationInterrupted };
    case 'mic_lost':
      return { state: 'error', code: VOICE_ERROR.micUnavailable };
    case 'failed':
      return { state: 'error', code: VOICE_ERROR.connectionFailed };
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

interface CallArtifacts {
  live: DeskArtifact[];
  priorOrders: ReadonlyMap<string, OrderProposalArtifact>;
}
const EMPTY_ARTIFACTS: CallArtifacts = { live: [], priorOrders: new Map() };

/** Only the newest call can pin cards. Earlier withdrawals and terms still
 * matter when the server sends the saved turn late, even after a retry. */
function beginCall(current: CallArtifacts): CallArtifacts {
  if (!current.live.length) return current;
  const priorOrders = new Map(current.priorOrders);
  for (const card of current.live) {
    if (card.artifact_type === 'order_proposal') priorOrders.set(card.artifact_id, card);
  }
  return { live: [], priorOrders };
}

/** Adds an artifact, or replaces the earlier version with the same ID. */
function upsertArtifact(current: CallArtifacts, artifact: DeskArtifact): CallArtifacts {
  const index = current.live.findIndex((item) => item.artifact_id === artifact.artifact_id);
  const previous = current.live[index] ?? current.priorOrders.get(artifact.artifact_id);
  // A duplicate pending frame cannot bring a settled approval back.
  if (previous?.artifact_type === 'order_proposal' && artifact.artifact_type === 'order_proposal'
    && previous.proposal_id === artifact.proposal_id && previous.status !== 'pending'
    && previous.status !== 'unknown' && artifact.status === 'pending') return current;
  const live = [...current.live];
  live[index === -1 ? live.length : index] = artifact;
  return { ...current, live };
}

// The same conversation can remount after a drawer close or a trip to
// Orders. Remember only which calls were muted, never audio or a ticket.
// The account object is replaced on sign-out, profile and workspace changes.
const mutedChats = new WeakMap<DeskAccount, {
  generation: number;
  ids: Set<string>;
  blanks: WeakSet<object>;
}>();

// A blank chat can finish saving after the call or even the drawer closes.
// Transfer only its own mute choice, once, while the same account is active.
export function bindMutedChat(owner: DeskAccount | undefined, blank: object, threadId: string) {
  if (!owner?.active) return;
  const saved = mutedChats.get(owner);
  if (saved?.generation === getAuthGeneration() && saved.blanks.delete(blank)) saved.ids.add(threadId);
}

interface UseDeskVoiceOptions {
  threadId?: string | null;
  /** Stable identity of the unsaved conversation, replaced on New chat. */
  blankChat?: object;
  /** False while the Desk refuses voice; an open session then ends. */
  allowed: boolean;
  /** The shared create was refused while a blank chat was opening. */
  creationConflict?: boolean;
  /** Gives the socket URL of a new session, with a thread and a new single-use voice ticket. */
  resolveUrl: (mode: VoiceMode, isActive?: () => boolean) => Promise<string>;
  /** Receives each final dictated phrase. It only fills the draft; it never sends. */
  onDictation: (text: string) => void;
  /** When supplied, the draft owns this warning until dismissal or submission. */
  onDictationInterrupted?: () => void;
  /** Called when a session ends, so that the thread can load what the server saved. */
  onEnded: (mode: VoiceMode, conflict?: 'DESK_ALREADY_STARTED' | 'DESK_CONVERSATION_CHANGED') => void;
  /** Receives each app view that a call shows. */
  onShowView?: (view: ScreenView, requested: boolean) => void;
  /**
   * Called when the server has finished a call turn, which it saves before it
   * answers. `clearCaptions` removes only this turn's live words. A checked
   * reply can hand off immediately to its copy in the conversation.
   */
  onTurnSaved?: (clearCaptions: () => void, checked: boolean) => void;
  /** Hold a complete answer across sessions until its saved row appears.
   * An interruption releases the previous answer before new words arrive. */
  onCheckedReply?: (reply?: { heard: string; said: string }) => void;
}

// A fresh object identifies each caption, including a repeated question or price.
interface Caption { text: string; final: boolean }
interface CallTurn { heard?: Caption; said?: Caption }

function checkedReply(turn: CallTurn) {
  if (!turn.said?.final || !turn.said.text.trim()) return;
  return { heard: turn.heard?.final ? turn.heard.text : '', said: turn.said.text };
}

/**
 * A voice call or dictation over the Desk voice socket. The server runs the
 * model and its tools; voice cannot confirm a proposal or place an order.
 */
export function useDeskVoice({
  allowed, creationConflict, resolveUrl, onDictation, onDictationInterrupted, onEnded, onShowView,
  onTurnSaved, onCheckedReply, threadId, blankChat,
}: UseDeskVoiceOptions) {
  const owner = useContext(DeskReloadOwner);
  const generation = getAuthGeneration();
  const [state, setState] = useState<VoiceState>('idle');
  const [mode, setMode] = useState<VoiceMode | null>(null);
  const [heard, setHeard] = useState<Caption>();
  const [said, setSaid] = useState<Caption>();
  // A native socket callback and a tap can precede the same React commit.
  // Never let Send use an editor from before the newest dictated words.
  const latestDictation = useRef(0);
  const [shownDictation, setShownDictation] = useState(0);
  const captions = useRef<CallTurn>({});
  const played = useRef<Caption | undefined>(undefined);
  /** The newest reply that came without speech. A new `id` marks a new reply, also when its text repeats. */
  const [unspoken, setUnspoken] = useState<{ id: number; text: string } | null>(null);
  const nextUnspokenId = useRef(1);
  const [micActive, setMicActive] = useState(false);
  const finalReply = useRef('');
  // Remember the caller's choice for retries in this conversation. A
  // separate, deliberate dictation has no mute control of its own.
  const callMuted = useRef(false);
  const [muted, setMuted] = useState(false);
  const [interrupt, setInterrupt] = useState<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [artifacts, setArtifacts] = useState(EMPTY_ARTIFACTS);
  const connection = useRef<VoiceConnection | null>(null);
  const latest = useRef({ onDictation, onDictationInterrupted, onEnded, onShowView, onTurnSaved, onCheckedReply });

  useEffect(() => {
    latest.current = { onDictation, onDictationInterrupted, onEnded, onShowView, onTurnSaved, onCheckedReply };
  });

  const rememberMute = useCallback((value: boolean) => {
    callMuted.current = value;
    if (!owner?.active || generation !== getAuthGeneration()) return;
    let saved = mutedChats.get(owner);
    if (saved?.generation !== generation) {
      saved = { generation, ids: new Set(), blanks: new WeakSet() };
      mutedChats.set(owner, saved);
    }
    if (threadId) {
      if (value) saved.ids.add(threadId);
      else saved.ids.delete(threadId);
    } else if (blankChat) {
      if (value) saved.blanks.add(blankChat);
      else saved.blanks.delete(blankChat);
    }
  }, [blankChat, generation, owner, threadId]);

  // Sign-out can precede unmount or a queued socket event. Do not refresh
  // the old chat or append a transcript to the next account's draft.
  const scope = useRef({ generation, owner, threadId });
  const leaveConversation = useCallback(() => {
    connection.current?.dispose();
    connection.current = null;
    callMuted.current = false;
    played.current = undefined;
    finalReply.current = '';
    setHeard(undefined);
    setSaid(undefined);
    setArtifacts(EMPTY_ARTIFACTS);
    setMuted(false);
    setMicActive(false);
    setInterrupt(null);
    setUnspoken(null);
    captions.current = {};
    setMode(null);
    setState('idle');
    setError(null);
    setStartedAt(null);
  }, []);

  const invalidate = useCallback(() => {
    if (scope.current.owner) mutedChats.delete(scope.current.owner);
    leaveConversation();
  }, [leaveConversation]);

  useLayoutEffect(() => {
    const previous = scope.current;
    if (previous.owner !== owner || previous.generation !== generation) {
      invalidate();
    } else if (previous.threadId && previous.threadId !== threadId) {
      leaveConversation();
    } else if (!previous.threadId && threadId && connection.current?.mode === 'call') {
      // A first call can be muted while its blank chat is still being created.
      rememberMute(callMuted.current);
    }
    scope.current = { generation, owner, threadId };
  }, [generation, invalidate, leaveConversation, owner, rememberMute, threadId]);

  useLayoutEffect(() => {
    window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, invalidate);
    window.addEventListener('verdaxis:auth-logout', invalidate);
    return () => {
      window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, invalidate);
      window.removeEventListener('verdaxis:auth-logout', invalidate);
    };
  }, [invalidate]);

  /** Ends the session of `current`, unless a newer session has replaced it. */
  const end = useCallback((current: VoiceConnection, nextState: 'idle' | 'error', code: string | null = null) => {
    if (connection.current !== current) return;
    connection.current = null;
    current.dispose();
    // The draft survives tab and drawer changes. Avoid a second local
    // error that would remain on screen after the draft was submitted.
    const warn = code === VOICE_ERROR.dictationInterrupted ? latest.current.onDictationInterrupted : undefined;
    // The gateway sends all the text before the audio. A hangup after the
    // first PCM packet may beat “listening”. A final text frame on its own
    // can still be missing the last digits of a price.
    if (played.current && played.current === captions.current.said) {
      latest.current.onCheckedReply?.(checkedReply(captions.current));
    }
    played.current = undefined;
    setState(warn ? 'idle' : nextState);
    setError(warn ? null : code);
    setMuted(false);
    setMicActive(false);
    setInterrupt(null);
    setUnspoken(null);
    captions.current = {};
    setHeard(undefined);
    setSaid(undefined);
    finalReply.current = '';
    setStartedAt(null);
    warn?.();
    if (code === 'DESK_ALREADY_STARTED' || code === 'DESK_CONVERSATION_CHANGED') {
      latest.current.onEnded(current.mode, code);
    } else latest.current.onEnded(current.mode);
  }, []);

  const handleFrame = useCallback((current: VoiceConnection, frame: ServerVoiceFrame) => {
    if (connection.current !== current) return;
    if (current.mode === 'call' && interruptsAnswer(frame)) {
      latest.current.onCheckedReply?.();
      played.current = undefined;
      captions.current.said = undefined;
      finalReply.current = '';
      setSaid(undefined);
      setUnspoken(null);
    }
    switch (frame.type) {
      case 'state':
        if (frame.state === 'listening' && current.mode === 'call') {
          const turn = captions.current;
          // A price may be split over several final frames. Never speak
          // an interim preview, even if it follows a checked prefix.
          const checked = checkedReply(turn);
          if (checked) {
            latest.current.onCheckedReply?.(checked);
            current.readTextReply(checked.said);
          }
          played.current = undefined;
          if (turn.heard?.text || turn.said?.text) {
            captions.current = {};
            latest.current.onTurnSaved?.(() => {
              if (connection.current !== current) return;
              setHeard(value => value === turn.heard ? undefined : value);
              setSaid(value => value === turn.said ? undefined : value);
            }, !!checked);
          }
        }
        // Leave a finished answer visible while the caller reads it.
        if (frame.state === 'listening') finalReply.current = '';
        if (frame.state === 'ended') end(current, 'idle');
        else {
          // A listening frame already in flight must not reopen Send while
          // the server is returning the last words after Stop.
          const next = frame.state;
          setState(previous => previous === 'finishing' ? previous : next);
        }
        return;
      case 'transcript_in':
        if (current.mode === 'dictate') setShownDictation(++latestDictation.current);
        if (current.mode === 'dictate' && frame.final) {
          if (frame.text.trim()) latest.current.onDictation(frame.text.trim());
          setHeard(undefined);
        } else {
          captions.current.heard = { text: frame.text, final: frame.final };
          setHeard(captions.current.heard);
        }
        return;
      case 'transcript_out': {
        if (current.mode !== 'call') return;
        // The gateway splits at 2,000 characters, even mid-price. Only
        // append final chunks. Interim text can change on the next frame.
        if (!finalReply.current && frame.final && isLegacyInterruption(frame.text)) return;
        const text = finalReply.current + frame.text;
        if (frame.final) finalReply.current = text;
        captions.current.said = { text, final: frame.final };
        setUnspoken(null);
        setSaid(captions.current.said);
        return;
      }
      case 'artifact':
        if (current.mode === 'call') setArtifacts((items) => upsertArtifact(items, frame.artifact));
        return;
      case 'show_view':
        if (current.mode === 'call') latest.current.onShowView?.(frame.view, frame.requested);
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
    const hasAccess = () => generation === getAuthGeneration() && owner?.active !== false && !getMarketSupportContextId();
    if (!allowed || connection.current || document.visibilityState === 'hidden' || !hasAccess()) return;
    let current: VoiceConnection;
    const stillAllowed = () => {
      if (connection.current !== current) return false;
      if (hasAccess()) return true;
      invalidate();
      return false;
    };
    try {
      current = new VoiceConnection(nextMode, {
        stillAllowed,
        onFrame: (frame) => handleFrame(current, frame),
        onMicActive: (active) => {
          if (connection.current === current) setMicActive(active);
        },
        onPlayback: (active) => {
          if (connection.current !== current) return;
          if (!active) {
            setInterrupt(null);
            return;
          }
          played.current = captions.current.said;
          const stop = current.playbackStopper();
          const interruptReply = () => {
            // The mic is already open. Don't flash "Working" as the final
            // packets of an interrupted answer drain on the socket.
            if (stop()) setState(state => state === 'speaking' ? 'listening' : state);
          };
          setInterrupt(() => interruptReply);
        },
        onUnspoken: (text) => {
          if (connection.current === current) setUnspoken({ id: nextUnspokenId.current++, text });
        },
        onDictationFinishing: () => setState('finishing'),
        onClosed: (reason: VoiceCloseReason) => {
          if (!stillAllowed()) return;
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
    captions.current = {};
    if (nextMode === 'call' && owner && (threadId || blankChat)) {
      const saved = mutedChats.get(owner);
      callMuted.current = saved?.generation === generation
        && (threadId ? saved.ids.has(threadId) : !!blankChat && saved.blanks.has(blankChat));
    }
    const initiallyMuted = nextMode === 'call' && callMuted.current;
    current.setMuted(initiallyMuted);
    setMode(nextMode);
    setState('connecting');
    setError(null);
    setHeard(undefined);
    setSaid(undefined);
    setUnspoken(null);
    setMuted(initiallyMuted);
    // A dictation sends no cards, so an order of the last call keeps waiting beside it.
    if (nextMode === 'call') setArtifacts(beginCall);
    setElapsedSeconds(0);
    setStartedAt(Date.now());
    try {
      const isActive = () => stillAllowed() && document.visibilityState !== 'hidden';
      // Keep the chat precondition from the click. A background read can
      // finish during mic permission. Access and cancellation stay live.
      await current.open(() => resolveUrl(nextMode, isActive));
    } catch (cause) {
      if (stillAllowed()) end(current, 'error', startErrorCode(cause));
    }
  }, [allowed, blankChat, end, generation, handleFrame, invalidate, owner, resolveUrl, threadId]);

  const hangup = useCallback(() => {
    const current = connection.current;
    if (!current) return;
    const outcome = closeOutcome(current.hangup());
    end(current, outcome.state, outcome.code);
  }, [end]);

  const finishDictation = useCallback(() => {
    const current = connection.current;
    if (current?.mode !== 'dictate') return;
    current.finishDictation();
  }, []);

  const toggleMute = useCallback(() => {
    const current = connection.current;
    if (current?.mode !== 'call') return;
    rememberMute(!callMuted.current);
    current.setMuted(callMuted.current);
    setMuted(callMuted.current);
  }, [rememberMute]);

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
  useLayoutEffect(() => {
    // Loading the winning chat can revoke access before the rejected
    // promise reaches start(). Preserve the reason and release the mic now.
    if (creationConflict && connection.current) end(connection.current, 'error', 'DESK_ALREADY_STARTED');
    else if (!allowed) hangup();
  }, [allowed, creationConflict, end, hangup]);

  // A hidden tab must not keep the microphone open.
  useEffect(() => {
    const hangupWhenHidden = () => {
      if (document.visibilityState === 'hidden') hangup();
    };
    document.addEventListener('visibilitychange', hangupWhenHidden);
    window.addEventListener('pagehide', hangup);
    return () => {
      document.removeEventListener('visibilitychange', hangupWhenHidden);
      window.removeEventListener('pagehide', hangup);
    };
  }, [hangup]);

  // Leaving Desk releases the microphone immediately. Only the enclosing
  // draft can still warn about a last phrase that did not arrive.
  useLayoutEffect(() => () => {
    if (connection.current?.hangup() === 'interrupted') latest.current.onDictationInterrupted?.();
    connection.current = null;
  }, []);

  const readPlaybackLevel = useCallback(() => connection.current?.readPlaybackLevel() ?? 0, []);

  return {
    state,
    mode,
    micActive,
    playing: interrupt !== null,
    interrupt,
    readPlaybackLevel,
    heard: heard?.text ?? '',
    said: said?.text ?? '',
    dictationShown: () => latestDictation.current === shownDictation,
    unspoken,
    muted,
    error,
    elapsedSeconds,
    liveArtifacts: artifacts.live,
    priorOrders: artifacts.priorOrders,
    active: state !== 'idle' && state !== 'error',
    start,
    hangup,
    finishDictation,
    toggleMute,
    dismissError,
  };
}

export type DeskVoice = ReturnType<typeof useDeskVoice>;
