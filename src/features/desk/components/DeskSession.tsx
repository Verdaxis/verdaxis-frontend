import React, { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { API_URL } from '../../../services/config';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import { useDeskThread } from '../hooks/useDeskThread';
import { useDeskVoice, voiceStartBlock } from '../voice/useDeskVoice';
import { voiceSocketUrl, type VoiceMode } from '../voice/voiceProtocol';
import { DeskActionsProvider, actionErrorKey, createExecutionActions, type DeskActions } from './DeskActionsContext';
import { DeskComposer, MAX_TEXT_LENGTH, type ComposerVoice } from './DeskComposer';
import { DeskFeed } from './DeskFeed';
import { VoiceCallBar } from './VoiceCallBar';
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

/** The message being written, and whether its words came from dictation. */
interface Draft {
  text: string;
  /** True when dictation filled the draft; its turn is then sent as dictated. An empty draft resets it. */
  dictated: boolean;
}

const EMPTY_DRAFT: Draft = { text: '', dictated: false };

/** The Desk conversation: the feed of the open thread, the voice status and the composer below it. */
export const DeskSession: React.FC<DeskSessionProps> = ({ api, capabilities }) => {
  const { t } = useTranslation('desk');
  const thread = useDeskThread(api);
  const { send, sending, ensureThread, refresh } = thread;
  // One state, so that every change applies to the newest text and dictated flag together.
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const callEndRecheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(callEndRecheck.current), []);

  const voiceBlock = voiceStartBlock(capabilities, getMarketSupportContextId() !== null);

  const resolveVoiceUrl = useCallback(async (mode: VoiceMode) => {
    const threadId = await ensureThread();
    const streamToken = await api.voice.streamToken();
    return voiceSocketUrl({ apiBase: API_URL, pageUrl: window.location.href, threadId, mode, streamToken });
  }, [api, ensureThread]);

  const voice = useDeskVoice({
    allowed: voiceBlock === null,
    resolveUrl: resolveVoiceUrl,
    onDictation: (phrase) => {
      setDraft((current) => ({ text: appendDictation(current.text, phrase), dictated: true }));
    },
    // A call saves its turns and artifacts on the server; dictation saves nothing until Send.
    onEnded: (mode) => {
      if (mode !== 'call') return;
      void refresh();
      clearTimeout(callEndRecheck.current);
      callEndRecheck.current = setTimeout(() => void refresh(), CALL_END_RECHECK_MS);
    },
  });

  const changeDraft = (change: SetStateAction<string>) => {
    setDraft((current) => {
      const text = typeof change === 'function' ? change(current.text) : change;
      return { text, dictated: current.dictated && text.trim() !== '' };
    });
  };

  const composerVoice: ComposerVoice | undefined = voiceBlock === 'disabled' ? undefined : {
    blocked: voiceBlock !== null,
    active: voice.active,
    dictating: voice.active && voice.mode === 'dictate',
    interim: voice.mode === 'dictate' ? voice.heard : '',
    onStartCall: () => void voice.start('call'),
    onToggleDictation: () => {
      if (voice.active) voice.finishDictation();
      else void voice.start('dictate');
    },
  };

  const actions = useMemo<DeskActions>(() => ({
    ...createExecutionActions({ api, hasPasskey: capabilities.has_passkey }),
    sendText: (text: string) => send({ text, mode: 'type' }),
    sending,
  }), [api, capabilities.has_passkey, send, sending]);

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
          <DeskFeed events={thread.events} sending={sending} liveArtifacts={voice.liveArtifacts} />
        </div>
        {thread.sendError !== null && (
          <p role="alert" className="px-3 pb-1 text-xs text-red-700 dark:text-red-300">
            {t(actionErrorKey(thread.sendError))}
          </p>
        )}
        <VoiceCallBar voice={voice} />
        <DeskComposer
          text={draft.text}
          onTextChange={changeDraft}
          dictated={draft.dictated}
          onSend={send}
          sending={sending}
          disabled={capabilities.paused}
          voice={composerVoice}
        />
      </div>
    </DeskActionsProvider>
  );
};
