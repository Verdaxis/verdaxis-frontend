import React from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { UrgentUpdate } from '../api/updates';

/**
 * A short note under the Vela button for an update that cannot wait. It never
 * takes focus, and it stays until the user opens or closes it. The text names
 * no price or counterparty, because others may see the screen.
 */
export const DeskUpdatePopup: React.FC<{
  kind: UrgentUpdate;
  onOpen: () => void;
  onDismiss: () => void;
}> = ({ kind, onOpen, onDismiss }) => {
  const { t } = useTranslation('desk');
  return (
    <div
      role="status"
      data-testid="desk-update-popup"
      className="absolute right-0 top-full z-10 mt-3 w-72 rounded-xl border border-slate-200 bg-white p-4 text-slate-900
        shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
    >
      <p className="pr-7 text-sm font-semibold">{t(`updates.${kind}`)}</p>
      <button
        type="button"
        onClick={onOpen}
        className="mt-3 rounded-lg bg-[#087669] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#065f55]
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087669] focus-visible:ring-offset-2
          dark:focus-visible:ring-offset-slate-900"
      >
        {t('updates.open')}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('updates.dismiss')}
        className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087669] dark:text-slate-300 dark:hover:bg-slate-800"
      >
        <X aria-hidden="true" size={16} />
      </button>
    </div>
  );
};
