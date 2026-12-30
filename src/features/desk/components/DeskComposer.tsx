import React, { useCallback, useId, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { ArrowUp, CornerUpLeft, Loader2, MailPlus, Mic, Phone, Plus, Ship, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDeskDisclosure } from '../hooks/useDeskDisclosure';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import type { TurnRequest } from '../hooks/useDeskThread';
import { isNetVolume, type BriefReference } from '../api/annualReply';
import type { SpreadAlertReference } from '../api/spreadAlert';
import type { Retry } from '../hooks/useReplyRecovery';
import './DeskComposer.css';

/** Longest typed instruction the composer accepts. */
export const MAX_TEXT_LENGTH = 4000;
/** Longest pasted email or chat the composer accepts. */
export const MAX_FORWARDED_LENGTH = 16000;
/** The key code of a key press that an input method (for example Pinyin) handles. */
const INPUT_METHOD_KEY_CODE = 229;

// Subscribe only the cards that can draft a follow-up. Including this in
// the shared actions would rerender order cards when the editor changes.
export const ClarificationDraftContext = React.createContext<((text: string) => void) | null>(null);

type ComposerMode = 'type' | 'forwarded';

/**
 * Everything the composer holds: the message being written, whether its words
 * came from dictation, and the pasted forwarded message. One state keeps them
 * together, so that a failed forwarded turn can be put back as one pair.
 */
export interface ComposerDraft {
  priceReply?: { port: string; price: string; quote: string };
  mode: ComposerMode;
  text: string;
  /** True when dictation filled the draft; its turn is then sent as dictated. An empty draft resets it. */
  dictated: boolean;
  /** The last words may be missing. Never fill them from unconfirmed speech. */
  dictationInterrupted?: boolean;
  /** The pasted email or chat. Only a forwarded turn sends it. */
  attachedText: string;
  /** The last brief visible when an empty editor received the first keystroke. */
  brief?: BriefReference;
  /** An unfinished dictation can own the cleared fields before any words arrive. */
  pendingSend?: 'waiting' | 'dictating';
  /** Only an unedited draft restored after a failed send owns the original request. */
  retry?: Retry;
  /** Failed sends that couldn't be restored because another draft had started. */
  unsent?: Retry[];
}

export const PriceReplyContext = React.createContext<((reply: NonNullable<ComposerDraft['priceReply']>) => void) | null>(null);

export const EMPTY_DRAFT: ComposerDraft = { mode: 'type', text: '', dictated: false, attachedText: '' };

/** A typed turn leaves the hidden forwarded message alone. */
export function clearSubmittedDraft(current: ComposerDraft): ComposerDraft {
  return {
    ...EMPTY_DRAFT,
    mode: current.mode,
    unsent: current.unsent,
    attachedText: current.mode === 'forwarded' ? '' : current.attachedText,
  };
}

/** The voice buttons of the composer. Leave them out when voice is off for the user. */
export interface ComposerVoice {
  /** True while the Desk refuses to start voice, for example while it is paused. */
  blocked: boolean;
  /** True while a call or a dictation is open. */
  active: boolean;
  dictating: boolean;
  /** Capture has stopped but the final words are still on the way. */
  finishing: boolean;
  /** Words heard in the dictation that are not final yet. */
  interim: string;
  /** False when a microphone update has not yet reached this render. */
  dictationShown: () => boolean;
  onStartCall: React.MouseEventHandler<HTMLButtonElement>;
  onToggleDictation: React.MouseEventHandler<HTMLButtonElement>;
}

interface DeskComposerProps {
  textRef: React.Ref<HTMLTextAreaElement>;
  hedgeHint?: boolean;
  /** The draft message. Dictation adds its final phrases here for the user to edit. */
  draft: ComposerDraft;
  brief?: BriefReference;
  spreadContext?: { scope: string; target?: SpreadAlertReference };
  briefChanged?: boolean;
  /**
   * Changes the draft. It gets updater functions, so that each change applies
   * to the newest draft, with any phrase dictated in the same render.
   */
  onDraftChange: Dispatch<SetStateAction<ComposerDraft>>;
  onSend: (request: TurnRequest, clientTurnId: string) => Promise<boolean>;
  /** A typed request for a saved bid follows the same review path as its button. */
  onReview?: (text: string) => 'blocked' | { planId: string; result: Promise<boolean> } | undefined;
  sending: boolean;
  disabled?: boolean;
  voice?: ComposerVoice;
  openVoyages?: () => void;
}

/**
 * The draft after a failed send. The sent fields come back only while every
 * field that the send cleared is still empty and the composer is still in the
 * mode of the send: a mode change during the send starts a new draft. A
 * forwarded turn comes back as a whole: its instruction must never return
 * beside a message pasted later, or alone in Type mode, where its pasted
 * message is hidden.
 */
function restoreFailedDraft(current: ComposerDraft, sent: ComposerDraft, retry?: Retry): ComposerDraft {
  const editable = current.pendingSend !== 'dictating' && !current.dictationInterrupted
    && current.mode === sent.mode && !current.text.trim()
    && (sent.mode === 'type' || !current.attachedText.trim());
  if (editable) {
    return {
      ...sent, retry, unsent: current.unsent,
      attachedText: sent.mode === 'type' ? current.attachedText : sent.attachedText,
    };
  }
  // A bid review manages its own retry. Never queue a plain-text copy.
  if (!retry) return current;
  // Keep both questions. The original request owns its attachment and ID,
  // even when a delayed failure arrives after this chat has been closed.
  const unsent = current.unsent ?? [];
  if (unsent.some((item) => item.clientTurnId === retry.clientTurnId)) return current;
  return { ...current, unsent: [...unsent, retry] };
}

// A phone keyboard can reduce the visible call drawer without changing
// focus. Follow a field only when the resize itself hides it. Someone who
// already scrolled it out of view may be reading the other half of a quote.
function keepCallFieldVisible(drawer: HTMLDetailsElement | null) {
  if (!drawer || typeof ResizeObserver === 'undefined') return;
  let height = drawer.clientHeight;
  const observer = new ResizeObserver(() => {
    const previous = height;
    height = drawer.clientHeight;
    const field = document.activeElement;
    if (!height || height >= previous || !(field instanceof HTMLTextAreaElement) || !drawer.contains(field)) return;
    const pane = drawer.getBoundingClientRect();
    const box = field.getBoundingClientRect();
    if (box.top >= pane.top && box.bottom <= pane.top + previous + 1 && box.bottom > pane.bottom) {
      drawer.scrollTop += box.bottom - pane.bottom;
    }
  });
  observer.observe(drawer);
  return () => observer.disconnect();
}

/** Opening the actions must not change a restored draft or its retry ID. */
function DraftActions({ voice, forward, openVoyages }: {
  voice?: ComposerVoice;
  forward: React.MouseEventHandler<HTMLButtonElement>;
  openVoyages?: () => void;
}) {
  const { t } = useTranslation('desk');
  const { open, setOpen, trigger, container, panelId, onKeyDown } = useDeskDisclosure();

  return (
    <div ref={container} className="desk-draft-actions" onKeyDown={onKeyDown}>
      <button ref={trigger} type="button" data-composer-more="" data-voice-start={voice ? 'call' : undefined}
        aria-label={t('composer.moreActions')} title={t('composer.moreActions')}
        aria-expanded={open} aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}>
        <Plus aria-hidden size={22} />
      </button>
      {open && (
        <div id={panelId} className="desk-draft-options">
          <button type="button" className="desk-quote-toggle" aria-pressed="false" onClick={forward}>
            <MailPlus aria-hidden size={18} />
            {t('composer.modeForwarded')}
          </button>
          {openVoyages && (
            <button type="button" data-testid="voyage-open" onClick={() => {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
              openVoyages();
            }}>
              <Ship aria-hidden size={18} />
              {t('voyages.open')}
            </button>
          )}
          {voice && <button type="button" aria-label={t('voice.startCall')} disabled={voice.blocked || voice.active}
            onClick={event => { voice.onStartCall(event); setOpen(false); }}>
            <Phone aria-hidden size={18} />
            {t('voice.call')}
          </button>}
        </div>
      )}
    </div>
  );
}

// A collapsed chat can still intersect a tall card as the keyboard opens.
function visibleInLog(note: Element | null | undefined) {
  const view = note?.closest('[role="log"]')?.parentElement?.getBoundingClientRect();
  const box = note?.getBoundingClientRect();
  return box && view && Math.min(box.bottom, view.bottom, window.innerHeight) > Math.max(box.top, view.top, 0)
    && Math.min(box.right, view.right, window.innerWidth) > Math.max(box.left, view.left, 0);
}

/**
 * The message bar. In forwarded mode the user pastes an email or chat; it is
 * sent as untrusted quoted data, apart from the user's own instruction.
 */
export const DeskComposer: React.FC<DeskComposerProps> = ({
  textRef,
  hedgeHint,
  draft,
  brief,
  spreadContext,
  briefChanged,
  onDraftChange,
  onSend,
  onReview,
  sending,
  disabled = false,
  voice,
  openVoyages,
}) => {
  const { t, i18n } = useTranslation('desk');
  const { mode } = draft;
  const textId = useId();
  const replyId = useId();
  const forwardedId = useId();
  const missingForwardId = useId();
  const submitting = useRef(false);
  // Keep the first visible event if another notice arrives mid-sentence.
  // A new owner, conversation or input mode starts without that context.
  const [crossing, setCrossing] = React.useState<SpreadAlertReference>();
  useLayoutEffect(() => { setCrossing(undefined); }, [spreadContext?.scope, mode, voice?.active]);
  React.useEffect(() => {
    if (!crossing || !Number.isFinite(crossing.validUntil)) return;
    const timer = window.setTimeout(() => setCrossing(undefined), Math.max(0, crossing.validUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [crossing]);
  const shortScreen = useMediaQuery('(max-height: 640px)');
  const touchKeyboard = useMediaQuery('(hover: none) and (pointer: coarse)');

  // Moving the form into or out of the short-call disclosure remounts
  // both fields. Restore only the field that was actively being edited.
  const editor = useRef<Pick<HTMLTextAreaElement,
    'id' | 'selectionStart' | 'selectionEnd' | 'selectionDirection' | 'scrollTop'
  > | null>(null);
  const keepEditor = useCallback((form: HTMLFormElement | null) => {
    if (!form) return;
    const previous = editor.current;
    editor.current = null;
    if (previous && document.activeElement === document.body && !document.hidden) {
      const field = form.elements.namedItem(previous.id);
      if (field instanceof HTMLTextAreaElement && !field.disabled) {
        const drawer = form.closest('details');
        if (drawer) drawer.open = true;
        field.focus({ preventScroll: true });
        field.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
        field.scrollTop = previous.scrollTop;
      }
    }
    return () => {
      const field = document.activeElement;
      if (!(field instanceof HTMLTextAreaElement) || !form.contains(field)) return;
      const { id, selectionStart, selectionEnd, selectionDirection, scrollTop } = field;
      editor.current = { id, selectionStart, selectionEnd, selectionDirection, scrollTop };
    };
  }, []);

  const trimmedText = draft.text.trim();
  const trimmedForwarded = draft.attachedText.trim();
  // Never send a quote without the condition still being transcribed.
  // Confirmed phrases can still be sent during an ongoing dictation.
  const waitingForWords = voice?.dictating && (voice.finishing || voice.interim.trim() !== '');
  const missingForward = mode === 'forwarded' && trimmedText !== '' && !trimmedForwarded;
  const priceReply = mode === 'type' ? draft.priceReply : undefined;
  // The quoted level is visible in the editor and in sent history. It is
  // historical context only, never a listing ID or an instruction to trade.
  const outgoing = priceReply ? priceReply.quote + '\n' + trimmedText : trimmedText;
  const reply = !priceReply && mode === 'type' && !draft.dictated && !draft.dictationInterrupted && !draft.attachedText
    && !voice?.active && draft.brief && isNetVolume(trimmedText) ? draft.brief : undefined;
  const alertReply = !priceReply && !reply && spreadContext && mode === 'type' && trimmedText && !voice?.active
    && !draft.dictated && !draft.dictationInterrupted && !draft.attachedText && !draft.retry ? crossing : undefined;
  // A new alert must never retarget what the buyer already typed. An
  // uncertain network retry keeps the exact original server reference.
  const stale = reply && (briefChanged || (!draft.retry
    && (brief?.id !== reply.id || Date.now() >= reply.validUntil)));
  const canSend = outgoing.length <= MAX_TEXT_LENGTH && !sending && !disabled && !waitingForWords && !stale
    && (mode === 'type' ? trimmedText !== '' : trimmedForwarded !== '');

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    // Two submits can arrive before the button re-renders as disabled. The
    // second one would look like a failed send and restore a duplicate draft.
    if (!canSend || submitting.current || (voice && !voice.dictationShown())) return;
    const review = !priceReply && mode === 'type' && !draft.retry && !draft.dictated && !draft.dictationInterrupted
      && !draft.attachedText && !voice?.active ? onReview?.(trimmedText) : undefined;
    if (review === 'blocked') return;
    const hint = !review && alertReply && Date.now() < alertReply.validUntil ? alertReply.id : undefined;
    const request: TurnRequest = draft.retry?.request ?? (mode === 'type'
      ? { text: outgoing, mode: draft.dictated ? 'dictate' : 'type', ...(hint && { spread_alert_id: hint }), ...(reply && {
        annual_brief_id: reply.id,
        ...(i18n.language.startsWith('zh') && /^[\d,.\s]+mt[.。]?$/i.test(trimmedText)
          && { annual_brief_language: 'zh' as const }),
      }) }
      : {
        text: trimmedText || t('composer.forwardedDefaultInstruction'),
        mode: 'forwarded',
        attached_untrusted_text: trimmedForwarded,
      });
    const clientTurnId = draft.retry?.clientTurnId ?? crypto.randomUUID();
    // The sent words leave the fields at once. Words typed or dictated while
    // the turn is in flight are a new draft, with their own dictated flag and
    // the whole length limit. Only a forwarded turn sends the pasted text.
    submitting.current = true;
    setCrossing(undefined);
    try {
      onDraftChange((current) => ({
        ...clearSubmittedDraft(current), pendingSend: voice?.dictating ? 'dictating' : 'waiting',
      }));
      const accepted = await (review?.result ?? onSend(request, clientTurnId));
      onDraftChange((current) => {
        const queued = review && current.unsent?.some(item => item.request.review_plan_id === review.planId);
        const next = accepted || queued ? current
          : restoreFailedDraft(current, draft, review ? undefined : { request, clientTurnId });
        return next.pendingSend ? { ...next, pendingSend: undefined } : next;
      });
    } finally {
      submitting.current = false;
    }
  };

  const changeAttachedText = (attachedText: string) => {
    onDraftChange((current) => ({ ...current, attachedText }));
  };

  const changeText = (field: HTMLTextAreaElement) => {
    const text = field.value;
    const spreadAlert = spreadContext?.target;
    let start: BriefReference | undefined;
    if (!text.trim() || !draft.text.trim()) setCrossing(undefined);
    if (!priceReply && (brief || spreadAlert) && !draft.text.trim() && text.trim() && mode === 'type' && !draft.retry && !draft.unsent?.length
      && !draft.attachedText && !draft.pendingSend && !draft.dictated && !draft.dictationInterrupted) {
      const session = field.closest('.desk-session');
      if (brief && visibleInLog(session?.querySelector(
        `[data-desk-event-id="${brief.id}"] [data-testid="annual-availability"]`))) start = brief;
      if (spreadAlert && session && !document.hidden && !voice?.active && Date.now() < spreadAlert.validUntil) {
        const visible = Array.from(session.querySelectorAll('[data-desk-spread-crossing]')).filter(visibleInLog);
        if ((spreadAlert.linked || visible.length === 1)
          && visible.some(row => row.getAttribute('data-desk-spread-crossing') === spreadAlert.id)) setCrossing(spreadAlert);
      }
    }
    onDraftChange((current) => ({
      ...current, text, dictated: current.dictated && text.trim() !== '',
      brief: !text.trim() ? undefined : current.text.trim() ? current.brief : start,
    }));
  };

  // Ctrl or Cmd with Enter sends from either field. An Enter that confirms an
  // input-method choice never sends. Safari reports it after composition ends,
  // with only the key code to tell it apart.
  const isEnter = (event: React.KeyboardEvent<HTMLTextAreaElement>) => event.key === 'Enter'
    && !event.nativeEvent.isComposing && event.keyCode !== INPUT_METHOD_KEY_CODE;
  const sendOnShortcut = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isEnter(event) && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  // In the message field a plain Enter also sends, and Shift+Enter adds a line.
  // Touch keyboards have no practical Shift+Enter, so there Enter adds a line.
  const sendOnEnter = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isEnter(event) && !event.shiftKey && !event.altKey && !touchKeyboard) {
      event.preventDefault();
      void submit();
      return;
    }
    sendOnShortcut(event);
  };

  const callPrimary = voice && !voice.active && mode === 'type' && !trimmedText && !sending;
  const tools = useRef<HTMLDivElement>(null);
  const followToggle = useRef(false);
  const toggleForward = (event: React.MouseEvent<HTMLButtonElement>) => {
    followToggle.current = event.detail === 0 && document.activeElement === event.currentTarget;
    onDraftChange(current => ({ ...current, priceReply: undefined, brief: undefined, mode: current.mode === 'type' ? 'forwarded' : 'type' }));
  };
  useLayoutEffect(() => {
    if (followToggle.current) {
      tools.current?.querySelector<HTMLButtonElement>('.desk-quote-toggle, [data-composer-more]')?.focus();
      followToggle.current = false;
    }
  }, [mode]);

  const form = (
    <form
      ref={keepEditor}
      onSubmit={submit}
      data-dictated={draft.dictated && !voice?.active ? 'true' : undefined}
      className={`desk-composer${mode === 'forwarded' ? ' desk-forward' : ''}`}
    >
      {priceReply && (
        <div className="desk-brief-link flex w-full min-w-0 items-center gap-2 rounded-xl bg-[var(--desk-mint)] pl-2 text-sm">
          <CornerUpLeft size={16} className="shrink-0" aria-hidden />
          <details className="desk-quoted-price" key={priceReply.quote}>
            <summary>{priceReply.port} · {t('proposal.perMt', { price: priceReply.price })}</summary>
            <span id={replyId}>{priceReply.quote}</span>
          </details>
          <button type="button" aria-label={t('insight.detach')} className="grid h-11 w-11 shrink-0 place-items-center"
            onClick={event => {
              onDraftChange(current => ({ ...current, priceReply: undefined, retry: undefined }));
              setCrossing(undefined);
              event.currentTarget.form?.querySelector<HTMLTextAreaElement>('.desk-instruction textarea')?.focus();
            }}>
            <X size={16} aria-hidden />
          </button>
        </div>
      )}
      {(reply || alertReply) && (
        <div className="desk-brief-link flex w-full min-w-0 items-center gap-2 rounded-xl bg-[var(--desk-mint)] pl-2 text-sm">
          <CornerUpLeft size={16} className="shrink-0" aria-hidden />
          <div id={replyId} role="status" data-annual-reply={reply ? '' : undefined} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {alertReply ? t(alertReply.kind === 'book_crossing' ? 'bookMonitor.crossing' : 'monitor.crossing', {
              vessel: alertReply.vessel, port: alertReply.port,
            }) : reply && (stale ? t('briefing.stale') : t('briefing.reply', { year: reply.year, product: reply.product, port: reply.point }))}
          </div>
          <button type="button" aria-label={t(alertReply ? 'monitor.detach' : 'briefing.detach')} disabled={sending}
            className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-full focus-visible:ring-2"
            onClick={event => {
              const field = event.currentTarget.form?.querySelector<HTMLTextAreaElement>('.desk-instruction textarea');
              if (alertReply) setCrossing(undefined);
              else onDraftChange(current => ({ ...current, brief: undefined, retry: undefined }));
              field?.focus({ preventScroll: true });
            }}>
            <X size={16} aria-hidden />
          </button>
        </div>
      )}
      {mode === 'forwarded' && (
        <div className="desk-quote">
          <label htmlFor={forwardedId} className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
            {t('composer.forwardedLabel')}
          </label>
          <textarea
            id={forwardedId}
            rows={4}
            maxLength={MAX_FORWARDED_LENGTH}
            value={draft.attachedText}
            disabled={disabled}
            onChange={(event) => changeAttachedText(event.target.value)}
            onKeyDown={sendOnShortcut}
            placeholder={t('composer.forwardedPlaceholder')}
            className="desk-field"
          />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('composer.forwardedNotice')}</p>
        </div>
      )}
      <div className="desk-instruction">
        <label htmlFor={textId} className="sr-only">
          {mode === 'type' ? t('composer.textLabel') : t('composer.instructionLabel')}
        </label>
        <textarea
          ref={textRef}
          id={textId}
          aria-describedby={priceReply || reply || alertReply ? replyId : undefined}
          rows={mode === 'forwarded' ? 2 : 1}
          maxLength={MAX_TEXT_LENGTH}
          value={draft.text}
          disabled={disabled}
          onChange={(event) => changeText(event.target)}
          onKeyDown={sendOnEnter}
          placeholder={mode === 'type' ? t(hedgeHint ? 'composer.hedgePlaceholder' : 'composer.textPlaceholder')
            : t('composer.instructionPlaceholder')}
          className="desk-field"
        />
      </div>
      {missingForward && (
        <p id={missingForwardId} role="status" className="col-span-full px-2 pb-1 text-xs text-amber-800 dark:text-amber-200">
          {t('composer.needsForwarded')}
        </p>
      )}
      {voice?.dictating && voice.interim && (
        <p aria-live="polite" className="max-h-12 overflow-y-auto px-2 [overflow-wrap:anywhere] text-sm italic">
          {t('voice.hearing', { text: voice.interim })}
        </p>
      )}
      {(outgoing.length >= MAX_TEXT_LENGTH || draft.text.length >= MAX_TEXT_LENGTH
        || (mode === 'forwarded' && draft.attachedText.length >= MAX_FORWARDED_LENGTH)) && (
        <p role="status" className="col-span-full px-2 pb-1 text-xs text-amber-800 dark:text-amber-200">
          {t('composer.atLimit')}
        </p>
      )}
      <div ref={tools} className="desk-tools">
        {mode === 'type' && (openVoyages || (voice && !voice.active && !voice.blocked && trimmedText)) ? (
          <DraftActions voice={trimmedText ? voice : undefined} forward={toggleForward} openVoyages={openVoyages} />
        ) : (
          <button
            type="button"
            className="desk-quote-toggle"
            aria-label={t('composer.modeForwarded')}
            title={t('composer.modeForwarded')}
            aria-pressed={mode === 'forwarded'}
            onClick={toggleForward}
          >
            {mode === 'forwarded'
              ? <><MailPlus aria-hidden size={20} /><span>{t('composer.modeForwardedShort')}</span><X aria-hidden size={16} /></>
              : <Plus aria-hidden size={22} />}
          </button>
        )}
        {voice && !voice.active && (
          <>
            <button
              type="button"
              data-voice-start="dictate"
              onClick={(event) => {
                // Keep the earlier request separate even if Stop returns
                // nothing, or the drawer reopens before the send finishes.
                if (sending) onDraftChange(current => current.pendingSend === 'waiting'
                  ? { ...current, pendingSend: 'dictating' } : current);
                voice.onToggleDictation(event);
              }}
              disabled={voice.blocked || voice.active}
              aria-label={t('voice.dictate')}
              title={t('voice.dictate')}
            >
              <Mic aria-hidden size={19} />
              <span className="desk-dictate-label">{t('voice.dictate')}</span>
            </button>
            {(callPrimary || mode === 'forwarded') && (
              <button
                type="button"
                data-voice-start="call"
                className={callPrimary ? 'desk-primary' : undefined}
                onClick={voice.onStartCall}
                disabled={voice.blocked || voice.active}
                aria-label={t('voice.startCall')}
                title={t('voice.startCall')}
              >
                <Phone aria-hidden size={19} />
                <span className="desk-call-label">{t('voice.call')}</span>
              </button>
            )}
          </>
        )}
        {!callPrimary && (
          <button type="submit" className="desk-primary" disabled={!canSend}
            aria-describedby={missingForward ? missingForwardId : undefined}
            aria-label={t('composer.send')} title={t('composer.send')}>
            {sending
              ? <Loader2 aria-hidden size={19} className="animate-spin" />
              : <ArrowUp aria-hidden size={21} strokeWidth={2.5} />}
          </button>
        )}
      </div>
    </form>
  );

  // On short screens the call controls and a forwarded draft can displace
  // the entire feed. Keep the draft accessible while the call is open.
  if (shortScreen && voice?.active && !voice.dictating) {
    return (
      <details ref={keepCallFieldVisible} className="min-h-0 max-h-[40dvh] overflow-y-auto">
        <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200">
          {t(mode === 'forwarded' ? 'composer.modeForwarded' : 'composer.textLabel')}
        </summary>
        {form}
      </details>
    );
  }
  return form;
};
