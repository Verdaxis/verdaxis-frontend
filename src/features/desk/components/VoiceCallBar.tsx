import React from 'react';
import { AlertTriangle, Loader2, Mic, MicOff, Phone, PhoneOff, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MARKET_SUPPORT_ACTIVE_CODE } from '../api/deskApi';
import { VOICE_ERROR, type DeskVoice } from '../voice/useDeskVoice';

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

const barButtonClass = 'inline-flex h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold';

const TranscriptLine: React.FC<{ speaker: string; text: string }> = ({ speaker, text }) => (
  text ? (
    <p className="truncate text-xs text-slate-700 dark:text-slate-200">
      <span className="font-semibold">{speaker}: </span>
      {text}
    </p>
  ) : null
);

/**
 * The status of an open call or dictation: its state, its time, what the Desk
 * heard and said, and the controls to mute or end it. It also shows why a
 * session failed. It renders nothing while no session is open.
 */
export const VoiceCallBar: React.FC<{ voice: DeskVoice }> = ({ voice }) => {
  const { t } = useTranslation('desk');

  if (voice.state === 'error') {
    return (
      <div
        role="alert"
        className="flex items-start gap-2 border-t border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800
          dark:border-red-900 dark:bg-red-950/50 dark:text-red-200"
      >
        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <p className="flex-1">{t(voiceErrorKey(voice.error))}</p>
        <button
          type="button"
          onClick={voice.dismissError}
          aria-label={t('voice.dismiss')}
          className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900/50"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    );
  }

  if (!voice.active) return null;

  const isCall = voice.mode === 'call';
  return (
    <section
      aria-label={t(isCall ? 'voice.callTitle' : 'voice.dictationTitle')}
      data-testid="voice-call-bar"
      className="border-t border-emerald-200 bg-emerald-50/70 px-3 py-2 dark:border-emerald-900 dark:bg-emerald-950/30"
    >
      <div className="flex items-center gap-2">
        {voice.state === 'connecting' && (
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-emerald-700" />
        )}
        {voice.state !== 'connecting' && (isCall
          ? <Phone aria-hidden="true" className="h-4 w-4 text-emerald-700 dark:text-emerald-300" />
          : <Mic aria-hidden="true" className="h-4 w-4 text-emerald-700 dark:text-emerald-300" />)}
        <p role="status" className="flex-1 text-sm font-medium text-slate-900 dark:text-slate-100">
          {t(`voice.states.${voice.state}`)}
        </p>
        <span
          aria-label={t('voice.elapsed', { time: formatElapsed(voice.elapsedSeconds) })}
          className="font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300"
        >
          {formatElapsed(voice.elapsedSeconds)}
        </span>
        {isCall && (
          <button
            type="button"
            aria-pressed={voice.muted}
            onClick={voice.toggleMute}
            aria-label={t(voice.muted ? 'voice.unmute' : 'voice.mute')}
            className={`${barButtonClass} border border-slate-300 bg-white text-slate-700 dark:border-slate-600
              dark:bg-slate-900 dark:text-slate-200`}
          >
            {voice.muted
              ? <MicOff aria-hidden="true" className="h-4 w-4" />
              : <Mic aria-hidden="true" className="h-4 w-4" />}
          </button>
        )}
        {isCall ? (
          <button
            type="button"
            onClick={voice.hangup}
            className={`${barButtonClass} bg-red-600 text-white hover:bg-red-700`}
          >
            <PhoneOff aria-hidden="true" className="h-4 w-4" />
            {t('voice.hangup')}
          </button>
        ) : (
          <button
            type="button"
            onClick={voice.finishDictation}
            className={`${barButtonClass} bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900`}
          >
            <Square aria-hidden="true" className="h-3.5 w-3.5" />
            {t('voice.finishDictation')}
          </button>
        )}
      </div>
      {isCall && (
        <div className="mt-1 space-y-0.5" aria-live="polite">
          <TranscriptLine speaker={t('voice.you')} text={voice.heard} />
          <TranscriptLine speaker={t('voice.desk')} text={voice.said} />
        </div>
      )}
      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
        {t(isCall ? 'voice.callNotice' : 'voice.dictationNotice')}
      </p>
    </section>
  );
};
