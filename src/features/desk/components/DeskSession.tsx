import React, { useMemo } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import { useDeskThread } from '../hooks/useDeskThread';
import { DeskActionsProvider, actionErrorKey, createExecutionActions, type DeskActions } from './DeskActionsContext';
import { DeskComposer } from './DeskComposer';
import { DeskFeed } from './DeskFeed';
import { secondaryButtonClass } from './artifacts/cardParts';

interface DeskSessionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  /** Voice controls added by the voice feature. */
  voiceControls?: React.ReactNode;
}

/** The Desk conversation: the feed of the open thread and the composer below it. */
export const DeskSession: React.FC<DeskSessionProps> = ({ api, capabilities, voiceControls }) => {
  const { t } = useTranslation('desk');
  const thread = useDeskThread(api);
  const { send, sending } = thread;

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
          <DeskFeed events={thread.events} sending={sending} />
        </div>
        {thread.sendError !== null && (
          <p role="alert" className="px-3 pb-1 text-xs text-red-700 dark:text-red-300">
            {t(actionErrorKey(thread.sendError))}
          </p>
        )}
        <DeskComposer
          onSend={send}
          sending={sending}
          disabled={capabilities.paused}
          voiceControls={voiceControls}
        />
      </div>
    </DeskActionsProvider>
  );
};
