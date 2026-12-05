import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ClarificationArtifact } from '../../api/deskTypes';
import { useDeskActions } from '../DeskActionsContext';
import { ArtifactFrame } from './cardParts';

/** A question from the Desk; each option sends that answer into the thread. */
export const ClarificationCard: React.FC<{ artifact: ClarificationArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { sendText, sending } = useDeskActions();
  const [answered, setAnswered] = useState<string | null>(null);

  const answer = async (option: string) => {
    setAnswered(option);
    const sent = await sendText(option);
    // A failed send lets the user choose again.
    if (!sent) setAnswered(null);
  };

  return (
    <ArtifactFrame
      testId="artifact-clarification"
      title={t('clarification.title')}
      badge={<HelpCircle aria-hidden="true" className="h-4 w-4 text-sky-600 dark:text-sky-300" />}
    >
      <p className="mb-2">{artifact.question}</p>
      <div role="group" aria-label={t('clarification.options')} className="flex flex-wrap gap-2">
        {artifact.options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={answered === option}
            disabled={answered !== null || sending}
            onClick={() => void answer(option)}
            className={`min-h-9 rounded-full border px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed
              ${answered === option
                ? 'border-sky-600 bg-sky-600 text-white'
                : 'border-slate-300 hover:border-sky-500 hover:text-sky-700 disabled:opacity-60 dark:border-slate-600 '
                  + 'dark:hover:text-sky-300'}`}
          >
            {option}
          </button>
        ))}
      </div>
    </ArtifactFrame>
  );
};
