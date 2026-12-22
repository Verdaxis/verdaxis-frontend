import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Mic, MicOff, PhoneOff, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MARKET_SUPPORT_ACTIVE_CODE } from '../api/deskApi';
import { VOICE_ERROR, type DeskVoice } from '../voice/useDeskVoice';
import { VelaFold } from './VelaFold';
import './velaVoice.css';

const ERROR_KEYS: Record<string, string> = {
  [VOICE_ERROR.micDenied]: 'voice.errors.micDenied',
  [VOICE_ERROR.micUnavailable]: 'voice.errors.micUnavailable',
  [VOICE_ERROR.audioBlocked]: 'voice.errors.audioBlocked',
  [VOICE_ERROR.connectionFailed]: 'voice.errors.connectionFailed',
  [VOICE_ERROR.connectionLost]: 'voice.errors.connectionLost',
  [VOICE_ERROR.dictationInterrupted]: 'voice.errors.dictationInterrupted',
  // A refused ticket: the next start gets a new ticket, so trying again can work.
  VOICE_TICKET_INVALID: 'voice.errors.connectionFailed',
  VOICE_TICKET_USED: 'voice.errors.connectionFailed',
  // The server cannot issue or accept tickets now.
  VOICE_UNAVAILABLE: 'voice.errors.unavailable',
  VOICE_BUSY: 'voice.errors.unavailable',
  [MARKET_SUPPORT_ACTIVE_CODE]: 'voice.errors.assisted',
  DESK_PAUSED: 'errors.paused',
  TRADER_REQUIRED: 'errors.forbidden',
};

/** The translation key of a voice error code. An unknown server code gets the general message. */
export const voiceErrorKey = (code: string | null): string => (code && ERROR_KEYS[code]) || 'voice.errors.generic';

/** Formats seconds as minutes and seconds, for example 125 as "2:05". */
export function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}


/** Presentation follows actual browser capture/playback, never only the model's reported state. */
export function voicePresence(voice: DeskVoice) {
  if (voice.state === 'idle' || voice.state === 'error') return voice.state;
  if (voice.mode === 'call' && voice.playing) return 'speaking';
  if (voice.state === 'speaking' || voice.state === 'thinking') return 'working';
  if (voice.state === 'connecting') return 'connecting';
  if (voice.muted) return 'ready';
  return voice.micActive ? 'listening' : 'awaitingMic';
}

/** Modulate just the decorative edge. No React updates, input samples or readings when motion is reduced. */
function useVoiceEdge(playing: boolean, readLevel: DeskVoice['readPlaybackLevel']) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing || !ref.current) return;
    const edge = ref.current;
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let frame: number | undefined;
    let previous = -1;
    const tick = () => {
      const level = readLevel();
      if (Math.abs(previous - level) > 0.015) {
        edge.style.setProperty('--vela-level', level.toFixed(3));
        previous = level;
      }
      frame = window.requestAnimationFrame(tick);
    };
    const sync = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      previous = -1;
      edge.style.removeProperty('--vela-level');
      if (!preference?.matches) frame = window.requestAnimationFrame(tick);
    };
    if (preference?.addEventListener) preference.addEventListener('change', sync);
    else preference?.addListener(sync);
    sync();
    return () => {
      if (preference?.removeEventListener) preference.removeEventListener('change', sync);
      else preference?.removeListener(sync);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      edge.style.removeProperty('--vela-level');
    };
  }, [playing, readLevel]);
  return ref;
}

const barButtonClass = 'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-semibold '
  + 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#91DCC9]';

const TranscriptLine: React.FC<{ speaker: string; text: string; className: string }> = ({ speaker, text, className }) => (
  text ? (
    <p className={className} title={text}>
      <span className="font-semibold">{speaker}: </span>
      {text}
    </p>
  ) : null
);

/**
 * One fixed voice slot on the Desk; do not move the feed or composer as status and audio change.
 * On short screens the idle slot is one row, and an open session has one fixed height of its own.
 */
export const VoiceCallBar: React.FC<{
  voice: DeskVoice;
  blocked?: boolean;
  panelRef?: React.Ref<HTMLElement>;
  onDismiss?: () => void;
}> = ({ voice, blocked, panelRef, onDismiss }) => {
  const { t } = useTranslation('desk');
  const presence = voicePresence(voice);
  const isCall = voice.mode === 'call';
  const isError = presence === 'error';
  const mic = voice.micActive ? 'on' : voice.active && voice.muted ? 'muted' : 'off';
  const edgeRef = useVoiceEdge(presence === 'speaking', voice.readPlaybackLevel);
  const idleNotice = blocked ? 'voice.blockedNotice' : 'voice.offNotice';

  return (
    <section
      aria-label={t('voice.panelTitle')}
      data-testid="voice-call-bar"
      data-presence={presence}
      data-mic={mic}
      ref={panelRef}
      tabIndex={-1}
      className="vela-voice"
    >
      <div ref={edgeRef} aria-hidden="true" className="vela-voice__edge" />
      <div className="vela-voice__header">
        <span className="vela-voice__brand">
          <VelaFold className="h-4 w-4 shrink-0" />
          <span className="font-serif text-base font-semibold leading-none">{t('vela.name')}</span>
        </span>
        <div role="status" aria-atomic="true" className="vela-voice__status">
          <span>{t(!isCall && presence === 'listening' ? 'voice.states.dictating' : `voice.states.${presence}`)}</span>
          <span className="vela-voice__mic">
            {mic === 'on' ? <Mic aria-hidden="true" className="h-3 w-3" /> : <MicOff aria-hidden="true" className="h-3 w-3" />}
            {t(`voice.mic.${mic}`)}
          </span>
        </div>
      </div>

      <div className="vela-voice__body" tabIndex={isError ? 0 : undefined}>
        {isError ? (
          <p role="alert" className="flex items-start gap-1.5 text-[#ffdbdc]">
            <AlertTriangle aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            {t(voiceErrorKey(voice.error))}
          </p>
        ) : voice.active && isCall ? (
          <>
            <div className="vela-voice__transcript">
              {presence === 'awaitingMic' && <p>{t('voice.micRecovery')}</p>}
              <TranscriptLine speaker={t('voice.you')} text={voice.heard} className="truncate" />
              <TranscriptLine speaker={t('vela.name')} text={voice.said} className="vela-voice__reply line-clamp-2" />
            </div>
            {/* Only a reply without speech is announced, so a screen reader never talks over Vela. */}
            <div aria-live="polite" className="sr-only">
              {voice.unspoken && <p key={voice.unspoken.id}>{t('vela.name')}: {voice.unspoken.text}</p>}
            </div>
            <p className="vela-voice__notice">{t('voice.callNotice')}</p>
          </>
        ) : presence === 'awaitingMic' ? (
          <p>{t('voice.micRecovery')}</p>
        ) : (
          <p>{t(voice.active ? 'voice.dictationNotice' : idleNotice)}</p>
        )}
      </div>

      <div className="vela-voice__controls">
        {voice.active && (
          <span
            aria-label={t('voice.elapsed', { time: formatElapsed(voice.elapsedSeconds) })}
            className="mr-auto font-mono text-[11px] tabular-nums"
          >
            {formatElapsed(voice.elapsedSeconds)}
          </span>
        )}
        {voice.active && isCall && (
          <>
            <button
              type="button"
              aria-pressed={voice.muted}
              onClick={voice.toggleMute}
              aria-label={t('voice.mute')}
              className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
            >
              {voice.muted
                ? <MicOff aria-hidden="true" className="h-3.5 w-3.5" />
                : <Mic aria-hidden="true" className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={voice.hangup}
              className={`${barButtonClass} bg-[#eef0ff] text-[#202345] hover:bg-white`}
            >
              <PhoneOff aria-hidden="true" className="h-3.5 w-3.5" />
              {t('voice.hangup')}
            </button>
          </>
        )}
        {voice.active && !isCall && (
          <button
            type="button"
            onClick={presence === 'working' ? undefined : voice.finishDictation}
            aria-disabled={presence === 'working'}
            className={`${barButtonClass} bg-[#eef0ff] text-[#202345] hover:bg-white`}
          >
            <Square aria-hidden="true" className="h-3.5 w-3.5" />
            {t('voice.finishDictation')}
          </button>
        )}
        {isError && (
          <button
            type="button"
            onClick={onDismiss ?? voice.dismissError}
            className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
            {t('voice.dismiss')}
          </button>
        )}
      </div>
    </section>
  );
};
