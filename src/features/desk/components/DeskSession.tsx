import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { API_URL } from '../../../services/config';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import type { DeskArtifact, DeskCapabilities } from '../api/deskTypes';
import { useDeskLive } from '../hooks/useDeskLive';
import { useDeskDraft, type DeskDraft } from '../hooks/useDeskDraft';
import { useDeskThread } from '../hooks/useDeskThread';
import { useCallCards } from '../hooks/useCallCards';
import type { VelaScreen } from '../hooks/useVelaScreen';
import { mergeFeedEvents } from '../liveUpdates';
import { useDeskVoice, voiceStartBlock } from '../voice/useDeskVoice';
import { voiceSocketUrl, type VoiceMode } from '../voice/voiceProtocol';
import { DeskActionsProvider, actionErrorKey, createExecutionActions, type DeskActions } from './DeskActionsContext';
import { DeskComposer, MAX_TEXT_LENGTH, type ComposerVoice } from './DeskComposer';
import { DeskFeed } from './DeskFeed';
import { VoiceCallBar } from './VoiceCallBar';
import { createMandateActions } from './mandateActions';
import { secondaryButtonClass } from './artifacts/cardParts';

interface DeskSessionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  /** The workspace that a call can move. The mobile Desk has none. */
  screen?: VelaScreen;
  /** The unsent message, held by a parent that outlives this view. Without it, the message ends with the view. */
  heldDraft?: DeskDraft;
}

/**
 * How long after a call ends the thread loads again. The server can finish
 * saving the last turn of a call shortly after the socket closes, so one
 * later reload catches a turn that the first reload missed.
 */
export const CALL_END_RECHECK_MS = 1500;

/** How long a saved turn waits before it tries again while the user works in a card. */
const CARD_IN_USE_RETRY_MS = 500;

/**
 * True while a confirmation is open, or a card of the call holds input or runs
 * an action. The saved turn mounts its cards again, which would discard that.
 */
const cardInUse = () => document.querySelector(
  '[role="dialog"][aria-modal="true"], [data-testid="desk-live-artifacts"] [data-desk-busy]',
) !== null;

const NO_ARTIFACTS: DeskArtifact[] = [];

/**
 * Adds a dictated phrase to the draft, with a space between it and the text
 * before it. The result is cut to the composer's limit, as typing would be.
 */
export const appendDictation = (draft: string, phrase: string): string => {
  const joined = draft.trim() ? `${draft.trimEnd()} ${phrase}` : phrase;
  return joined.slice(0, MAX_TEXT_LENGTH);
};

/** The event or artifact that the page URL links to, such as `/m/desk?event=<id>` from a push notification. */
export function deepLinkedEventId(search: string): string | null {
  const id = new URLSearchParams(search).get('event');
  return id && id.trim() !== '' ? id : null;
}

/** The Desk conversation: the feed of the open thread, the voice status and the composer below it. */
export const DeskSession: React.FC<DeskSessionProps> = ({ api, capabilities, screen, heldDraft }) => {
  const { t } = useTranslation('desk');
  const ownDraft = useDeskDraft();
  // One state, so that every change applies to the newest text and dictated flag together.
  const { draft, setDraft, pendingTurn } = heldDraft ?? ownDraft;
  const thread = useDeskThread(api, pendingTurn);
  const { send, sending, ensureThread, refresh } = thread;
  // The proactive cards and receipts that the live feed stream delivered, shown in time order with the thread.
  const { feedEvents } = useDeskLive();
  const events = useMemo(() => mergeFeedEvents(thread.events, feedEvents), [thread.events, feedEvents]);
  const [linkedId] = useState(() => deepLinkedEventId(window.location.search));
  const callEndRecheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savedTurnRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Clears the captions of the saved turns that the thread does not show yet. */
  const captionClears = useRef<(() => void)[]>([]);
  const voicePanel = useRef<HTMLElement>(null);
  const callButton = useRef<HTMLButtonElement>(null);
  const dictateButton = useRef<HTMLButtonElement>(null);
  const focusFrame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    clearTimeout(callEndRecheck.current);
    clearTimeout(savedTurnRetry.current);
    if (focusFrame.current !== undefined) window.cancelAnimationFrame(focusFrame.current);
  }, []);

  /** Loads the turns that a call saved, once no card is in use. */
  const loadSavedTurns = useCallback(async () => {
    clearTimeout(savedTurnRetry.current);
    const clears = [...captionClears.current];
    const loaded = !cardInUse() && await refresh(() => !cardInUse());
    if (loaded) {
      clears.forEach((clear) => clear());
      captionClears.current = captionClears.current.filter((clear) => !clears.includes(clear));
    } else if (cardInUse()) {
      clearTimeout(savedTurnRetry.current);
      savedTurnRetry.current = setTimeout(() => void loadSavedTurns(), CARD_IN_USE_RETRY_MS);
    }
  }, [refresh]);

  /** A voice control, which can go away with the session. An order card stays. */
  const onVoiceControl = (element: Element | null) => (
    element !== null && voicePanel.current?.contains(element) === true && !element.closest('.vela-voice__cards')
  );
  const restoreVoiceFocus = (mode: VoiceMode | null) => {
    if (!onVoiceControl(document.activeElement) || document.visibilityState === 'hidden') return;
    if (focusFrame.current !== undefined) window.cancelAnimationFrame(focusFrame.current);
    focusFrame.current = window.requestAnimationFrame(() => {
      focusFrame.current = undefined;
      const active = document.activeElement;
      if (active !== document.body && !onVoiceControl(active)) return;
      const button = mode === 'dictate' ? dictateButton.current : callButton.current;
      if (button?.disabled === false) button.focus();
    });
  };

  const voiceBlock = voiceStartBlock(capabilities, getMarketSupportContextId() !== null);

  const hasScreen = screen !== undefined;
  const resolveVoiceUrl = useCallback(async (mode: VoiceMode) => {
    const threadId = await ensureThread();
    // A ticket admits one socket, so each session start gets a new one.
    const { ticket } = await api.voice.ticket(threadId, mode);
    return voiceSocketUrl({ apiBase: API_URL, pageUrl: window.location.href, threadId, mode, ticket, screen: hasScreen && mode === 'call' });
  }, [api, ensureThread, hasScreen]);

  const voice = useDeskVoice({
    allowed: voiceBlock === null,
    resolveUrl: resolveVoiceUrl,
    onDictation: (phrase) => {
      setDraft((current) => ({ ...current, text: appendDictation(current.text, phrase), dictated: true }));
    },
    // A call saves its turns and artifacts on the server; dictation saves nothing until Send.
    onEnded: (mode) => {
      restoreVoiceFocus(mode);
      screen?.reset();
      if (mode !== 'call') return;
      captionClears.current = [];
      void loadSavedTurns();
      clearTimeout(callEndRecheck.current);
      callEndRecheck.current = setTimeout(() => void loadSavedTurns(), CALL_END_RECHECK_MS);
    },
    onShowView: screen?.show,
    // The conversation grows during the call: the saved turn replaces its captions.
    onTurnSaved: (clearCaptions) => {
      captionClears.current.push(clearCaptions);
      void loadSavedTurns();
    },
  });
  // Without the call bar, the cards wait in the conversation.
  const cards = useCallCards(voiceBlock === 'disabled' ? NO_ARTIFACTS : voice.liveArtifacts);
  const inCall = voice.active && voice.mode === 'call';

  const startVoice = (mode: VoiceMode) => {
    const launcher = mode === 'dictate' ? dictateButton.current : callButton.current;
    const wasFocused = launcher !== null && document.activeElement === launcher;
    // A call that ended with its view, for example on a tab change, leaves its last app view behind.
    screen?.reset();
    void voice.start(mode);
    // The dictation button stays enabled as the Stop toggle, so it keeps its focus. The call button is disabled.
    if (!wasFocused || mode === 'dictate') return;
    if (focusFrame.current !== undefined) window.cancelAnimationFrame(focusFrame.current);
    focusFrame.current = window.requestAnimationFrame(() => {
      focusFrame.current = undefined;
      const active = document.activeElement;
      if (active !== document.body && active !== launcher) return;
      const panel = voicePanel.current;
      if (panel && panel.dataset.presence !== 'idle') panel.focus({ preventScroll: true });
    });
  };

  const composerVoice: ComposerVoice | undefined = voiceBlock === 'disabled' ? undefined : {
    blocked: voiceBlock !== null,
    active: voice.active,
    dictating: voice.active && voice.mode === 'dictate',
    interim: voice.mode === 'dictate' ? voice.heard : '',
    callButtonRef: callButton,
    dictateButtonRef: dictateButton,
    onStartCall: () => startVoice('call'),
    onToggleDictation: () => {
      if (voice.active) voice.finishDictation();
      else startVoice('dictate');
    },
  };

  const actions = useMemo<DeskActions>(() => {
    const mandates = createMandateActions({ api, hasPasskey: capabilities.has_passkey });
    return {
      ...createExecutionActions({ api, hasPasskey: capabilities.has_passkey }),
      activateMandateProposal: mandates.activateMandateProposal,
      discardMandateProposal: mandates.discardMandateProposal,
      sendText: (text: string) => send({ text, mode: 'type' }),
      prepareReviewBid: (id: string) => send({ text: t('procurement.reviewMessage'), mode: 'type', review_plan_id: id }),
      sending,
    };
  }, [api, capabilities.has_passkey, send, sending, t]);

  if (thread.loadState === 'loading') {
    return (
      <div role="status" className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-slate-500">
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        {t('session.loading')}
      </div>
    );
  }

  if (thread.loadState === 'error') {
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
        <p>{t('session.loadError')}</p>
        <button type="button" className={secondaryButtonClass} onClick={() => void thread.reload()}>
          {t('actions.retry')}
        </button>
      </div>
    );
  }

  return (
    <DeskActionsProvider value={actions}>
      <div className="flex min-h-0 flex-1 flex-col">
        <DeskFeed
          events={events}
          sending={sending}
          liveArtifacts={voice.liveArtifacts}
          linkedId={linkedId}
          inCall={inCall}
          captions={inCall ? voice : undefined}
          cards={cards}
        />
        {thread.sendError !== null && (
          <p role="alert" className="px-3 pb-1 text-xs text-red-700 dark:text-red-300">
            {t(actionErrorKey(thread.sendError))}
          </p>
        )}
        {voiceBlock !== 'disabled' && (
          <VoiceCallBar
            voice={voice}
            blocked={voiceBlock !== null}
            panelRef={voicePanel}
            screen={screen}
            cards={cards}
            onDismiss={() => {
              restoreVoiceFocus(voice.mode);
              voice.dismissError();
            }}
          />
        )}
        <DeskComposer
          draft={draft}
          onDraftChange={setDraft}
          onSend={send}
          sending={sending}
          disabled={capabilities.paused}
          voice={composerVoice}
        />
      </div>
    </DeskActionsProvider>
  );
};
