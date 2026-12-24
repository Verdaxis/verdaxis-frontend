import React from 'react';
import { useTranslation } from 'react-i18next';
import { secondaryButtonClass } from './artifacts/cardParts';

/** Says what did not load, with a button that loads it again. */
export const LoadError: React.FC<{ message: string; onRetry: () => Promise<void> }> = ({ message, onRetry }) => {
  const { t } = useTranslation('desk');
  return (
    <div role="alert" className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
      {message}
      <button type="button" className={secondaryButtonClass} onClick={() => void onRetry()}>{t('actions.retry')}</button>
    </div>
  );
};
