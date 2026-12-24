import React, { useId, type Dispatch, type SetStateAction } from 'react';
import { Forward, Loader2, Mic, Phone, Send, Square, Type } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import { EMPTY_DRAFT, type ComposerDraft, type ComposerMode } from '../hooks/useDeskDraft';
import type { TurnRequest } from '../hooks/useDeskThread';

/** Longest typed instruction the composer accepts. */
export const MAX_TEXT_LENGTH = 4000;
/** Longest pasted email or chat the composer accepts. */
export const MAX_FORWARDED_LENGTH = 16000;

/** The voice buttons of the composer. Leave them out when voice is off for the user. */
export interface ComposerVoice {
  /** True while the Desk refuses to start voice, for example while it is paused. */
  blocked: boolean;
  /** True while a call or a dictation is open. */
  active: boolean;
  dictating: boolean;
  /** Words heard in the dictation that are not final yet. */
  interim: string;
  callButtonRef?: React.Ref<HTMLButtonElement>;
  dictateButtonRef?: React.Ref<HTMLButtonElement>;
  onStartCall: () => void;
  onToggleDictation: () => void;
}

interface DeskComposerProps {
  /** The draft message. Dictation adds its final phrases here for the user to edit. */
  draft: ComposerDraft;
  /**
   * Changes the draft. It gets updater functions, so that each change applies
   * to the newest draft, with any phrase dictated in the same render.
   */
  onDraftChange: Dispatch<SetStateAction<ComposerDraft>>;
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
 * The draft after a failed send. The sent fields come back only while every
 * field that the send cleared is still empty and the composer is still in the
 * mode of the send: a mode change during the send starts a new draft. A
 * forwarded turn comes back as a whole: its instruction must never return
 * beside a message pasted later, or alone in Type mode, where its pasted
 * message is hidden.
 */
function restoreFailedDraft(
  current: ComposerDraft,
  sent: ComposerDraft,
  sentAttachedText: boolean,
): ComposerDraft {
  if (current.mode !== sent.mode) return current;
  const textUntouched = current.text.trim() === '';
  if (!sentAttachedText) {
    // A typed turn did not send or clear the pasted text, so keep its newest value.
    return textUntouched ? { ...sent, attachedText: current.attachedText } : current;
  }
  const attachedTextUntouched = current.attachedText.trim() === '';
  return textUntouched && attachedTextUntouched ? sent : current;
}

/**
 * The message bar. In forwarded mode the user pastes an email or chat; it is
 * sent as untrusted quoted data, apart from the user's own instruction.
 */
export const DeskComposer: React.FC<DeskComposerProps> = ({
  draft,
  onDraftChange,
  onSend,
  sending,
  disabled = false,
  voice,
}) => {
  const { t } = useTranslation('desk');
  const { mode } = draft;
  const changeMode = (value: ComposerMode) => {
    onDraftChange((current) => ({ ...current, mode: value }));
  };
  const textId = useId();
  const reasonId = useId();
  const forwardedId = useId();

  const trimmedText = draft.text.trim();
  const trimmedForwarded = draft.attachedText.trim();
  /** The user can miss that a forwarded message belongs in the upper field. */
  const needsForwarded = mode === 'forwarded' && trimmedText !== '' && trimmedForwarded === '';
  const canSend = !sending && !disabled && (mode === 'type' ? trimmedText !== '' : trimmedForwarded !== '');

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    const request: TurnRequest = mode === 'type'
      ? { text: trimmedText, mode: draft.dictated ? 'dictate' : 'type' }
      : {
        text: trimmedText || t('composer.forwardedDefaultInstruction'),
        mode: 'forwarded',
        attached_untrusted_text: trimmedForwarded,
      };
    // The sent words leave the fields at once. Words typed or dictated while
    // the turn is in flight are a new draft, with their own dictated flag and
    // the whole length limit. Only a forwarded turn sends the pasted text.
    const sentDraft = draft;
    const sendsAttachedText = request.mode === 'forwarded';
    onDraftChange((current) => ({
      ...EMPTY_DRAFT,
      mode: current.mode,
      attachedText: sendsAttachedText ? '' : current.attachedText,
    }));
    const sent = await onSend(request);
    if (sent) return;
    // Put the failed turn back for a retry, unless the user has already started
    // a new one. Updater functions apply to the newest fields, not to this render's.
    onDraftChange((current) => restoreFailedDraft(current, sentDraft, sendsAttachedText));
  };

  const changeAttachedText = (attachedText: string) => {
    onDraftChange((current) => ({ ...current, attachedText }));
  };

  const changeText = (text: string) => {
    onDraftChange((current) => ({ ...current, text, dictated: current.dictated && text.trim() !== '' }));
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
      onClick={() => changeMode(value)}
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
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div role="radiogroup" aria-label={t('composer.modeLabel')} className="flex gap-1">
          {modeButton('type', <Type aria-hidden="true" className="h-3.5 w-3.5" />, t('composer.modeType'))}
          {modeButton('forwarded', <Forward aria-hidden="true" className="h-3.5 w-3.5" />, t('composer.modeForwarded'))}
        </div>
        {voice && <VoiceButtons voice={voice} />}
      </div>
      {mode === 'forwarded' && (
        <div className="mb-2">
          <div className="mb-1 flex items-center gap-1">
            <label htmlFor={forwardedId} className="text-xs text-slate-600 dark:text-slate-300">
              {t('composer.forwardedLabel')}
            </label>
            <InfoTip about={t('composer.forwardedLabel')} className="-my-1">{t('composer.forwardedNotice')}</InfoTip>
          </div>
          <textarea
            id={forwardedId}
            rows={4}
            maxLength={MAX_FORWARDED_LENGTH}
            value={draft.attachedText}
            disabled={disabled}
            onChange={(event) => changeAttachedText(event.target.value)}
            className={fieldClass}
          />
        </div>
      )}
      <label
        htmlFor={textId}
        className={mode === 'type' ? 'sr-only' : 'mb-1 block text-xs text-slate-600 dark:text-slate-300'}
      >
        {mode === 'type' ? t('composer.textLabel') : t('composer.instructionLabel')}
      </label>
      {needsForwarded && (
        <p id={reasonId} className="mb-1 text-xs text-amber-700 dark:text-amber-300">{t('composer.needsForwarded')}</p>
      )}
      <div className="flex items-end gap-2">
        <textarea
          id={textId}
          rows={2}
          maxLength={MAX_TEXT_LENGTH}
          value={draft.text}
          disabled={disabled}
          onChange={(event) => changeText(event.target.value)}
          onKeyDown={sendOnShortcut}
          placeholder={mode === 'type' ? t('composer.textPlaceholder') : t('composer.instructionPlaceholder')}
          className={fieldClass}
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t('composer.send')}
          aria-describedby={needsForwarded ? reasonId : undefined}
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
        ref={voice.dictateButtonRef}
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
        ref={voice.callButtonRef}
        onClick={voice.onStartCall}
        disabled={voice.blocked || voice.active}
        aria-label={t('voice.startCall')}
        className={`${voiceButtonClass} border-[#4248A6] text-[#4248A6] hover:bg-[#EEF0FF]
          dark:border-[#b4b9ff] dark:text-[#b4b9ff] dark:hover:bg-[#202345]`}
      >
        <Phone aria-hidden="true" className="h-3.5 w-3.5" />
        {t('voice.call')}
      </button>
    </div>
  );
};
