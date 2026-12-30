import React, { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { AlertTriangle, MessageSquare, Mic, MicOff, MonitorOff, MonitorPlay, PhoneOff, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconSwap } from '../../../components/motion/IconSwap';
import { TextMorph } from '../../../components/motion/TextMorph';
import { MARKET_SUPPORT_ACTIVE_CODE } from '../api/deskApi';
import { VOICE_ERROR, type DeskVoice } from '../voice/useDeskVoice';
import type { VelaScreen } from '../hooks/useVelaScreen';
import { NO_CALL_CARDS, type CallCards } from '../hooks/useCallCards';
import { ArtifactRenderer } from './artifacts/ArtifactRenderer';
import { ScreenViewStatus } from './ScreenViewStatus';
import { VelaFold } from './VelaFold';
import './velaVoice.css';
import './VoiceCallBar.css';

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
  DESK_ALREADY_STARTED: 'voice.errors.startedElsewhere',
  DESK_CONVERSATION_CHANGED: 'voice.errors.chatChanged',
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
  if (voice.state === 'speaking' || voice.state === 'thinking' || voice.state === 'finishing') return 'working';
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

/**
 * The voice status of the Desk: one row while a call or a dictation runs, and
 * nothing to see before and after it. Only something that needs the user adds
 * to it: an error, a view that waits, or the order cards of the call. The
 * words of a call are in the conversation above it, not here.
 */
export const VoiceCallBar: React.FC<{
  voice: DeskVoice;
  blocked?: boolean;
  focusOnStart?: boolean;
  screen?: VelaScreen;
  cards?: CallCards;
}> = ({ voice, blocked, focusOnStart, screen, cards = NO_CALL_CARDS }) => {
  const { t } = useTranslation('desk');
  const presence = voicePresence(voice);
  const status = useRef<HTMLDivElement>(null);
  const errorId = useId();
  const finishing = voice.state === 'finishing';

  // A short call remounts the composer. Find the fresh trigger in this chat
  // only after a keyboard activation, and leave focus alone on disconnect.
  const returnTo = useRef<HTMLElement | null>(null);
  const finish = (action: () => void) => (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail === 0 && event.currentTarget === document.activeElement) {
      returnTo.current = event.currentTarget.closest<HTMLElement>('.desk-session');
    }
    action();
  };
  useLayoutEffect(() => {
    const session = returnTo.current;
    if (!session) return;
    const cancel = () => { returnTo.current = null; };
    if (finishing) {
      // The final dictated phrase can take seconds. Respect further input.
      const controller = new AbortController();
      for (const event of ['pointerdown', 'focusin', 'blur']) {
        window.addEventListener(event, cancel, { signal: controller.signal });
      }
      return () => controller.abort();
    }
    cancel();
    if (document.activeElement === document.body && !document.hidden) {
      const mode = voice.mode ?? 'dictate';
      session.querySelector<HTMLButtonElement>(`[data-voice-start="${mode}"]`)?.focus({ preventScroll: true });
    }
  }, [finishing, voice.mode, voice.state, voice.error]);

  const isCall = voice.mode === 'call';
  const isError = presence === 'error';
  const mic = voice.micActive ? 'on' : voice.active && voice.muted ? 'muted' : 'off';
  const edgeRef = useVoiceEdge(presence === 'speaking', voice.readPlaybackLevel);
  const latestView = voice.active && isCall && screen?.latest ? screen.latest : null;

  let detail: string | null = null;
  if (voice.active && !isCall) detail = t('voice.dictationNotice');
  else if (blocked && !voice.active && !isError) detail = t('voice.blockedNotice');

  return (
    <section
      aria-label={t('voice.panelTitle')}
      data-testid="voice-call-bar"
      data-presence={presence}
      data-call={voice.active && isCall ? true : undefined}
      data-mic={mic}
      data-cards={cards.pinned.length > 0 || undefined}
      // At rest only a screen reader finds the row; the cards of an ended call can still wait below it.
      data-rest={presence === 'idle' && !blocked ? (cards.pinned.length > 0 ? 'cards' : 'empty') : undefined}
      data-playing={presence === 'speaking' || undefined}
      className={voice.active || isError ? 'vela-voice desk-voice' : 'vela-voice'}
    >
      <div ref={edgeRef} aria-hidden="true" className="vela-voice__edge" />
      <div className="vela-voice__body">
        <div className="vela-voice__row">
          <VelaFold className="vela-voice__mark h-5 w-5 shrink-0" />
          <span className="vela-voice__name font-serif text-base font-semibold leading-none">{t('vela.name')}</span>
          {voice.active && isCall && voice.interrupt && (
            <button
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={event => {
                if (event.currentTarget === document.activeElement) {
                  status.current?.focus({ preventScroll: true });
                }
                voice.interrupt?.();
              }}
              className={`${barButtonClass} vela-voice__interrupt`}
            >
              <Square aria-hidden="true" className="h-2.5 w-2.5 fill-current" />
              {t('voice.interrupt')}
            </button>
          )}
          <div className="vela-voice__lines">
            <div ref={status} role="status" tabIndex={-1} aria-atomic="true" className="vela-voice__status">
              <TextMorph text={t(finishing ? 'voice.states.finishing'
                : !isCall && presence === 'listening' ? 'voice.states.dictating' : `voice.states.${presence}`)} />
              <span className="vela-voice__mic">
                {mic === 'on' ? <Mic aria-hidden="true" className="h-3 w-3" /> : <MicOff aria-hidden="true" className="h-3 w-3" />}
                {t(`voice.mic.${mic}`)}
              </span>
            </div>
            {(voice.active || detail) && (
              <div className="vela-voice__detail">
                {voice.active && (
                  <span
                    role="timer"
                    aria-label={t('voice.elapsed', { time: formatElapsed(voice.elapsedSeconds) })}
                    className="font-mono tabular-nums"
                  >
                    {formatElapsed(voice.elapsedSeconds)}
                  </span>
                )}
                {detail && <p>{detail}</p>}
              </div>
            )}
          </div>
          <div className="vela-voice__controls">
            {voice.active && isCall && screen && (
                <button
                  type="button"
                  aria-pressed={screen.follow}
                  onClick={screen.toggleFollow}
                  aria-label={t('voice.screen.follow')}
                  title={t(screen.follow ? 'voice.screen.followOn' : 'voice.screen.followOff')}
                  className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
                >
                  <IconSwap
                    on={screen.follow}
                    whenOn={<MonitorPlay className="h-3.5 w-3.5" />}
                    whenOff={<MonitorOff className="h-3.5 w-3.5" />}
                  />
                </button>
            )}
            {voice.active && isCall && (
              <>
                <button
                  type="button"
                  autoFocus={focusOnStart}
                  aria-pressed={voice.muted}
                  onClick={voice.toggleMute}
                  aria-label={t('voice.mute')}
                  title={t(voice.muted ? 'voice.unmute' : 'voice.mute')}
                  className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
                >
                  <IconSwap
                    on={voice.muted}
                    whenOn={<MicOff className="h-3.5 w-3.5" />}
                    whenOff={<Mic className="h-3.5 w-3.5" />}
                  />
                  <span className="vela-voice__mute-label">{t(voice.muted ? 'voice.unmuteShort' : 'voice.muteShort')}</span>
                </button>
                <button
                  type="button"
                  aria-label={t('voice.hangup')}
                  onClick={finish(voice.hangup)}
                  className={`${barButtonClass} bg-[#eef0ff] text-[#202345] hover:bg-white`}
                >
                  <PhoneOff aria-hidden="true" className="h-3.5 w-3.5" />
                  {t('voice.endShort')}
                </button>
              </>
            )}
            {voice.active && !isCall && (
              <button
                type="button"
                autoFocus={focusOnStart}
                onClick={finishing ? undefined : finish(voice.finishDictation)}
                aria-disabled={finishing}
                className={`${barButtonClass} bg-[#eef0ff] text-[#202345] hover:bg-white`}
              >
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
                {t('voice.finishDictation')}
              </button>
            )}
            {isError && (
              <button
                type="button"
                aria-describedby={errorId}
                onClick={finish(voice.dismissError)}
                className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
                {t('voice.dismiss')}
              </button>
            )}
          </div>
        </div>

        {isError && (
          <p role="alert" id={errorId} className="vela-voice__alert">
            <AlertTriangle aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            {t(voiceErrorKey(voice.error))}
          </p>
        )}
        {presence === 'awaitingMic' && <p className="vela-voice__alert">{t('voice.micRecovery')}</p>}
        {isCall && presence === 'connecting' && <p className="text-xs">{t('voice.callNotice')}</p>}
        {latestView && screen && <ScreenViewStatus latest={latestView} onOpen={screen.openHeld} />}

        {/* Speech is never announced, so a screen reader does not talk over Vela. */}
        <div aria-live="polite" className="sr-only">
          {voice.active && isCall && voice.unspoken && (
            <p key={voice.unspoken.id}>{t('vela.name')}: {voice.unspoken.text}</p>
          )}
          {cards.newestId && <p key={cards.newestId}>{t('voice.cards.cardReady')}</p>}
        </div>

        {cards.pinned.length > 0 && (
          <div className="vela-voice__cards">
            <div className="flex items-center justify-between gap-2 text-xs">
              <p className="font-semibold">{t('voice.cards.cardsWaiting')}</p>
              <button
                type="button"
                onClick={() => cards.setPlacement('chat')}
                className={`${barButtonClass} border border-[#7a80a3] hover:bg-white/10`}
              >
                <MessageSquare aria-hidden="true" className="h-3.5 w-3.5" />
                {t('voice.cards.cardToChat')}
              </button>
            </div>
            <div className="vela-voice__card-list">
              {cards.pinned.map((artifact) => (
                <ArtifactRenderer key={artifact.artifact_id} artifact={artifact}
                  event={cards.orders.get(artifact.artifact_id)?.event} />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
