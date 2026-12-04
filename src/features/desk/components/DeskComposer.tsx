import React, { useId, useState, type Dispatch, type SetStateAction } from 'react';
import { Forward, Loader2, Mic, Phone, Send, Square, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TurnRequest } from '../hooks/useDeskThread';

/** Longest typed instruction the composer accepts. */
export const MAX_TEXT_LENGTH = 4000;
/** Longest pasted email or chat the composer accepts. */
export const MAX_FORWARDED_LENGTH = 16000;

type ComposerMode = 'type' | 'forwarded';

/**
 * The draft that remains after `sentText` was sent. Words added after the sent
 * text while the turn was in flight, for example by dictation, stay. A draft
 * that the user changed in another way stays whole, so no edit is lost.
 */
export function draftAfterSend(currentDraft: string, sentText: string): string {
  const draft = currentDraft.trimStart();
  if (!draft.startsWith(sentText)) return currentDraft;
  const rest = draft.slice(sentText.length);
  // "Buy 500" was sent but the draft is now "Buy 5000": the user edited the sent words.
  if (rest !== '' && !/^\s/.test(rest)) return currentDraft;
  return rest.trimStart();
}

/** The voice buttons of the composer. Leave them out when voice is off for the user. */
export interface ComposerVoice {
  /** True while the Desk refuses to start voice, for example while it is paused. */
  blocked: boolean;
  /** True while a call or a dictation is open. */
  active: boolean;
  dictating: boolean;
  /** Words heard in the dictation that are not final yet. */
  interim: string;
  onStartCall: () => void;
  onToggleDictation: () => void;
}

interface DeskComposerProps {
  /** The draft message. Dictation adds its final phrases here for the user to edit. */
  text: string;
  /**
   * Changes the draft. After a send it gets an updater function, so that it
   * applies to the newest draft, with any phrase dictated in the same render.
   */
  onTextChange: Dispatch<SetStateAction<string>>;
  /** True when the draft came from dictation; its turn is then sent as dictated. */
  dictated?: boolean;
  onSend: (request: TurnRequest) => Promise<boolean>;
  sending: boolean;
  disabled?: boolean;
  voice?: ComposerVoice;
}

const voiceButtonClass = 'inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium '
  + 'disabled:cursor-not-allowed disabled:opacity-50';

const fieldClass = 'w-full resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm '
  + 'placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 '
  + 'disabled:opacity-60 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100';

/**
 * The message bar. In forwarded mode the user pastes an email or chat; it is
 * sent as untrusted quoted data, apart from the user's own instruction.
 */
export const DeskComposer: React.FC<DeskComposerProps> = ({
  text,
  onTextChange,
  dictated = false,
  onSend,
  sending,
  disabled = false,
  voice,
}) => {
  const { t } = useTranslation('desk');
  const [mode, setMode] = useState<ComposerMode>('type');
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
      ? { text: trimmedText, mode: dictated ? 'dictate' : 'type' }
      : {
        text: trimmedText || t('composer.forwardedDefaultInstruction'),
        mode: 'forwarded',
        attached_untrusted_text: trimmedForwarded,
      };
    const sentForwarded = forwarded;
    const sent = await onSend(request);
    if (!sent) return;
    // Updater functions, not values from this render: the draft and the pasted
    // text can change while the turn is in flight, and up to the moment React applies them.
    onTextChange((current) => draftAfterSend(current, trimmedText));
    // Only a forwarded turn sent the pasted text; a typed turn leaves it for later.
    if (request.mode === 'forwarded') {
      setForwarded((current) => (current === sentForwarded ? '' : current));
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
        {voice && <VoiceButtons voice={voice} />}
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
          onChange={(event) => onTextChange(event.target.value)}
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
      {voice?.dictating && voice.interim && (
        <p aria-live="polite" className="mt-1 text-xs italic text-slate-500 dark:text-slate-400">
          {t('voice.hearing', { text: voice.interim })}
        </p>
      )}
    </form>
  );
};

/** Start a call, or start and finish a dictation into the draft. */
const VoiceButtons: React.FC<{ voice: ComposerVoice }> = ({ voice }) => {
  const { t } = useTranslation('desk');
  const dictateLabel = voice.dictating ? t('voice.finishDictation') : t('voice.dictate');
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={voice.onToggleDictation}
        disabled={voice.dictating ? false : voice.blocked || voice.active}
        className={`${voiceButtonClass} ${voice.dictating
          ? 'border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-200'
          : 'border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200'}`}
      >
        {voice.dictating
          ? <Square aria-hidden="true" className="h-3.5 w-3.5" />
          : <Mic aria-hidden="true" className="h-3.5 w-3.5" />}
        {dictateLabel}
      </button>
      <button
        type="button"
        onClick={voice.onStartCall}
        disabled={voice.blocked || voice.active}
        aria-label={t('voice.startCall')}
        className={`${voiceButtonClass} border-emerald-600 text-emerald-700 hover:bg-emerald-50
          dark:border-emerald-500 dark:text-emerald-300 dark:hover:bg-emerald-950/40`}
      >
        <Phone aria-hidden="true" className="h-3.5 w-3.5" />
        {t('voice.call')}
      </button>
    </div>
  );
};
