import React from 'react';
import { PauseCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskCapabilities } from '../api/deskTypes';

/** Shown while operations have paused the Desk; messages and confirmations are refused meanwhile. */
export const DeskPausedBanner: React.FC<{ capabilities: DeskCapabilities }> = ({ capabilities }) => {
  const { t } = useTranslation('desk');
  if (!capabilities.paused) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900
        dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
    >
      <PauseCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        {t('shell.paused')}
        {capabilities.pause_reason && ` ${capabilities.pause_reason}`}
      </span>
    </div>
  );
};
