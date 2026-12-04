import React, { useId, useState } from 'react';
import { Forward, Loader2, Send, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TurnRequest } from '../hooks/useDeskThread';

/** Longest typed instruction the composer accepts. */
export const MAX_TEXT_LENGTH = 4000;
/** Longest pasted email or chat the composer accepts. */
export const MAX_FORWARDED_LENGTH = 16000;

type ComposerMode = 'type' | 'forwarded';

interface DeskComposerProps {
  onSend: (request: TurnRequest) => Promise<boolean>;
  sending: boolean;
  disabled?: boolean;
  /** Voice controls (dictate and call) are added here by the voice feature. */
  voiceControls?: React.ReactNode;
}

const fieldClass = 'w-full resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm '
  + 'placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 '
  + 'disabled:opacity-60 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100';

/**
 * The message bar. In forwarded mode the user pastes an email or chat; it is
 * sent as untrusted quoted data, apart from the user's own instruction.
 */
export const DeskComposer: React.FC<DeskComposerProps> = ({ onSend, sending, disabled = false, voiceControls }) => {
  const { t } = useTranslation('desk');
  const [mode, setMode] = useState<ComposerMode>('type');
  const [text, setText] = useState('');
  const [forwarded, setForwarded] = useState('');
  const textId = useId();
  const forwardedId = useId();

  const trimmedText = text.trim();
  const trimmedForwarded = forwarded.trim();
  const canSend = !sending && !disabled && (mode === 'type' ? trimmedText !== '' : trimmedForwarded !== '');

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    const request: TurnRequest = mode === 'type'
      ? { text: trimmedText, mode: 'type' }
      : {
        text: trimmedText || t('composer.forwardedDefaultInstruction'),
        mode: 'forwarded',
        attached_untrusted_text: trimmedForwarded,
      };
    const sent = await onSend(request);
    if (sent) {
      setText('');
      setForwarded('');
    }
  };

  // Ctrl or Cmd with Enter sends; a plain Enter adds a line, which suits phones.
  const sendOnShortcut = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      void submit();
    }
  };

  const modeButton = (value: ComposerMode, icon: React.ReactNode, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      onClick={() => setMode(value)}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${mode === value
        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <form
      onSubmit={submit}
      className="border-t border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div role="radiogroup" aria-label={t('composer.modeLabel')} className="flex gap-1">
          {modeButton('type', <Type aria-hidden="true" className="h-3.5 w-3.5" />, t('composer.modeType'))}
          {modeButton('forwarded', <Forward aria-hidden="true" className="h-3.5 w-3.5" />, t('composer.modeForwarded'))}
        </div>
        {voiceControls && <div className="flex items-center gap-1">{voiceControls}</div>}
      </div>
      {mode === 'forwarded' && (
        <div className="mb-2">
          <label htmlFor={forwardedId} className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
            {t('composer.forwardedLabel')}
          </label>
          <textarea
            id={forwardedId}
            rows={4}
            maxLength={MAX_FORWARDED_LENGTH}
            value={forwarded}
            disabled={disabled}
            onChange={(event) => setForwarded(event.target.value)}
            placeholder={t('composer.forwardedPlaceholder')}
            className={fieldClass}
          />
          <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{t('composer.forwardedNotice')}</p>
        </div>
      )}
      <div className="flex items-end gap-2">
        <label htmlFor={textId} className="sr-only">
          {mode === 'type' ? t('composer.textLabel') : t('composer.instructionLabel')}
        </label>
        <textarea
          id={textId}
          rows={2}
          maxLength={MAX_TEXT_LENGTH}
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={sendOnShortcut}
          placeholder={mode === 'type' ? t('composer.textPlaceholder') : t('composer.instructionPlaceholder')}
          className={fieldClass}
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t('composer.send')}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-verdaxis text-slate-950
            hover:bg-verdaxis-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sending
            ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            : <Send aria-hidden="true" className="h-4 w-4" />}
        </button>
      </div>
    </form>
  );
};
