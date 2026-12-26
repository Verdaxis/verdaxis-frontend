import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import type { ClarificationArtifact } from '../../api/deskTypes';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { useDeskActions } from '../DeskActionsContext';
import { ClarificationDraftContext, MAX_TEXT_LENGTH } from '../DeskComposer';
import { ArtifactFrame } from './cardParts';

/** Current options send a short answer. Older questions need a new follow-up. */
export const ClarificationCard: React.FC<{ artifact: ClarificationArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { sendText, sending, paused, clarificationAnswers, choiceMode, returnChoice } = useDeskActions();
  const prefill = useContext(ClarificationDraftContext);
  const account = useContext(DeskReloadOwner);
  const [generation] = useState(getAuthGeneration);
  const [hint, setHint] = useState<{ index: number; kind: 'busy' | 'tooLong' }>();
  const status = useRef<HTMLParagraphElement>(null);
  const statusId = useId();
  const questionId = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const stored = clarificationAnswers?.get(artifact.artifact_id);
  const modes = artifact.options.map((option, index) => choiceMode?.(artifact.artifact_id, index, option));
  // A replay can return a different saved binding. Release the optimistic
  // press as soon as this choice requires review, even if no answer matched.
  const review = selected !== null && modes[selected] === 'draft';
  const answered = stored ?? (review ? null : selected);
  useEffect(() => { if (stored !== undefined || review) setSelected(null); }, [stored, review]);
  const canAnswer = !paused && !sending && answered === null;
  const earlier = answered === null && modes.some(mode => mode === 'draft' || mode === 'retry');
  useEffect(() => {
    // A newly available editor resolves a busy state, never a length error.
    if (!earlier || (prefill && hint?.kind === 'busy')) setHint(undefined);
  }, [prefill, earlier, hint?.kind]);
  useLayoutEffect(() => {
    const message = status.current;
    if (!hint || !message) return;
    const option = message.previousElementSibling;
    const viewport = message.closest('[role="log"]')?.parentElement;
    // At 200% text the keyboard can leave less than a line for this hint.
    // Keep its button focused, then reveal both as the keyboard closes.
    if (!(option instanceof HTMLButtonElement)) return;
    option.focus({ preventScroll: true });
    message.scrollIntoView({ block: 'nearest' });
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    let top = viewport.scrollTop;
    const observer = new ResizeObserver(() => {
      // Don't pull the reader back after they move to a new option or scroll.
      if (document.activeElement !== option || Math.abs(viewport.scrollTop - top) > 1) {
        observer.disconnect();
        return;
      }
      message.scrollIntoView({ block: 'nearest' });
      if (message.getBoundingClientRect().bottom - option.getBoundingClientRect().top <= viewport.clientHeight) {
        option.scrollIntoView({ block: 'nearest' });
      }
      top = viewport.scrollTop;
    });
    const stop = () => observer.disconnect();
    observer.observe(viewport);
    option.addEventListener('blur', stop, { once: true });
    return () => {
      stop();
      option.removeEventListener('blur', stop);
    };
  }, [hint]);

  const answer = async (option: string, index: number) => {
    if (!canAnswer || account?.active === false || getMarketSupportContextId() || generation !== getAuthGeneration()) return;
    if (modes[index] === 'draft') {
      if (!prefill) return setHint({ index, kind: 'busy' });
      // Never replay old instructions, attachments or market prices from the
      // original user turn. Let the user supply current terms before Send.
      const draft = t('clarification.followUp', { question: artifact.question, answer: option });
      if (draft.length > MAX_TEXT_LENGTH) return setHint({ index, kind: 'tooLong' });
      setHint(undefined);
      prefill(draft);
      return;
    }
    setSelected(index);
    const sent = await sendText(option, artifact.artifact_id, index);
    // A failed send lets the user choose again.
    if (!sent) setSelected(null);
  };

  return (
    <ArtifactFrame
      testId="artifact-clarification"
      title={earlier ? t('clarification.draft') : artifact.question.trim() || t('clarification.title')}
      titleId={earlier ? undefined : questionId}
    >
      {earlier && <p id={questionId} className="mb-2">{artifact.question}</p>}
      <div role="group" tabIndex={-1} data-desk-clarification-id={artifact.artifact_id}
        aria-labelledby={artifact.question.trim() ? questionId : undefined}
        aria-label={artifact.question.trim() ? undefined : t('clarification.options')} className="flex flex-wrap gap-2">
        {artifact.options.map((option, index) => (
          <React.Fragment key={index}>
            <button
              ref={returnChoice?.card === artifact.artifact_id && returnChoice?.index === index ? returnChoice.ref : undefined}
              type="button"
              aria-pressed={answered === index}
              aria-describedby={earlier && hint?.index === index ? statusId : undefined}
              disabled={!canAnswer}
              onClick={() => void answer(option, index)}
              className={`min-h-9 rounded-full border px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed
                ${answered === index
                  ? 'border-[var(--desk-accent)] bg-[var(--desk-accent)] text-[var(--desk-surface)]'
                  : 'border-[var(--desk-line)] enabled:hover:border-[var(--desk-accent)] enabled:hover:text-[var(--desk-accent)] '
                    + 'disabled:text-[var(--desk-muted)]'}`}
            >
              {modes[index] === 'retry' && answered === null ? t('clarification.retry', { answer: option }) : option}
            </button>
            {earlier && hint?.index === index && (
              <p ref={status} id={statusId} className="w-full text-sm" role="status">
                {t(hint.kind === 'busy' ? 'clarification.busy' : 'clarification.tooLong')}
              </p>
            )}
          </React.Fragment>
        ))}
      </div>
    </ArtifactFrame>
  );
};
