import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { API_URL } from '../../../services/config';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import { useDeskLive } from '../hooks/useDeskLive';
import { useDeskThread } from '../hooks/useDeskThread';
import { mergeFeedEvents } from '../liveUpdates';
import { useDeskVoice, voiceStartBlock } from '../voice/useDeskVoice';
import { voiceSocketUrl, type VoiceMode } from '../voice/voiceProtocol';
import { DeskActionsProvider, actionErrorKey, createExecutionActions, type DeskActions } from './DeskActionsContext';
import {
  DeskComposer,
  EMPTY_DRAFT,
  MAX_TEXT_LENGTH,
  type ComposerDraft,
  type ComposerVoice,
} from './DeskComposer';
import { DeskFeed } from './DeskFeed';
import { VoiceCallBar } from './VoiceCallBar';
import { createMandateActions } from './mandateActions';
import { secondaryButtonClass } from './artifacts/cardParts';

interface DeskSessionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
}

/**
 * How long after a call ends the thread loads again. The server can finish
 * saving the last turn of a call shortly after the socket closes, so one
 * later reload catches a turn that the first reload missed.
 */
export const CALL_END_RECHECK_MS = 1500;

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
export const DeskSession: React.FC<DeskSessionProps> = ({ api, capabilities }) => {
  const { t } = useTranslation('desk');
  const thread = useDeskThread(api);
  const { send, sending, ensureThread, refresh } = thread;
  // The proactive cards and receipts that the live feed stream delivered, shown in time order with the thread.
  const { feedEvents } = useDeskLive();
  const events = useMemo(() => mergeFeedEvents(thread.events, feedEvents), [thread.events, feedEvents]);
  const [linkedId] = useState(() => deepLinkedEventId(window.location.search));
  // One state, so that every change applies to the newest text and dictated flag together.
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const callEndRecheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const voicePanel = useRef<HTMLElement>(null);
  const callButton = useRef<HTMLButtonElement>(null);
  const dictateButton = useRef<HTMLButtonElement>(null);
  const focusFrame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    clearTimeout(callEndRecheck.current);
    if (focusFrame.current !== undefined) window.cancelAnimationFrame(focusFrame.current);
  }, []);

  const restoreVoiceFocus = (mode: VoiceMode | null) => {
    if (!voicePanel.current?.contains(document.activeElement) || document.visibilityState === 'hidden') return;
    if (focusFrame.current !== undefined) window.cancelAnimationFrame(focusFrame.current);
    focusFrame.current = window.requestAnimationFrame(() => {
      focusFrame.current = undefined;
      const active = document.activeElement;
      if (active !== document.body && !voicePanel.current?.contains(active)) return;
      const button = mode === 'dictate' ? dictateButton.current : callButton.current;
      if (button?.disabled === false) button.focus();
    });
  };

  const voiceBlock = voiceStartBlock(capabilities, getMarketSupportContextId() !== null);

  const resolveVoiceUrl = useCallback(async (mode: VoiceMode) => {
    const threadId = await ensureThread();
    // A ticket admits one socket, so each session start gets a new one.
    const { ticket } = await api.voice.ticket(threadId, mode);
    return voiceSocketUrl({ apiBase: API_URL, pageUrl: window.location.href, threadId, mode, ticket });
  }, [api, ensureThread]);

  const voice = useDeskVoice({
    allowed: voiceBlock === null,
    resolveUrl: resolveVoiceUrl,
    onDictation: (phrase) => {
      setDraft((current) => ({ ...current, text: appendDictation(current.text, phrase), dictated: true }));
    },
    // A call saves its turns and artifacts on the server; dictation saves nothing until Send.
    onEnded: (mode) => {
      restoreVoiceFocus(mode);
      if (mode !== 'call') return;
      void refresh();
      clearTimeout(callEndRecheck.current);
      callEndRecheck.current = setTimeout(() => void refresh(), CALL_END_RECHECK_MS);
    },
  });

  const startVoice = (mode: VoiceMode) => {
    const launcher = mode === 'dictate' ? dictateButton.current : callButton.current;
    const wasFocused = launcher !== null && document.activeElement === launcher;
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
        <div className="min-h-0 flex-1 overflow-y-auto">
          <DeskFeed events={events} sending={sending} liveArtifacts={voice.liveArtifacts} linkedId={linkedId} />
        </div>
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
