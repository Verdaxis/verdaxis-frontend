// Hold to speak. The dictated text goes into the message field at the caret; the user edits it
// and presses Send. This button never sends a message. AgentComposer loads this file lazily, so
// the voice code is not part of the first load of the panel.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { Mic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api } from '../../../services/api';
import { Dictation, type DictationProblem, type DictationStatus } from '../voice/dictation';

interface Anchor {
    before: string;
    after: string;
}

function anchorAtSelection(field: HTMLTextAreaElement): Anchor {
    const value = field.value;
    return { before: value.slice(0, field.selectionStart), after: value.slice(field.selectionEnd) };
}

/** Puts the transcript between the text before and after the caret, with one space at each join. */
export function insertTranscript(anchor: Anchor, transcript: string) {
    const spaceBefore = anchor.before !== '' && !/\s$/u.test(anchor.before) ? ' ' : '';
    const spaceAfter = anchor.after !== '' && !/^\s/u.test(anchor.after) ? ' ' : '';
    const inserted = `${anchor.before}${spaceBefore}${transcript}`;
    return { value: `${inserted}${spaceAfter}${anchor.after}`, caret: inserted.length };
}

function problemText(problem: DictationProblem, t: TFunction<'agent'>) {
    if (problem.kind === 'rate_limited' && problem.retryAfterSeconds !== undefined) {
        return t('dictate.wait', { seconds: problem.retryAfterSeconds });
    }
    return t(`dictate.${problem.kind}`);
}

const STATUS_TEXT_KEYS = {
    connecting: 'dictate.starting',
    listening: 'dictate.listening',
    finishing: 'dictate.finishing',
} as const;

function isHoldKey(event: KeyboardEvent) {
    return event.key === ' ' || event.key === 'Enter';
}

const buttonStyle = [
    'flex shrink-0 select-none items-center justify-center rounded-full border p-2 touch-none',
    'transition-colors focus-visible:ring-2 focus-visible:ring-verdaxis disabled:opacity-50',
].join(' ');
const idleButtonStyle = 'border-slate-300 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800';
const activeButtonStyle = 'border-red-600 bg-red-600 text-white motion-safe:animate-pulse';

interface DictateButtonProps {
    field: RefObject<HTMLTextAreaElement | null>;
    disabled: boolean;
    /** Receives the new value of the message field. */
    onText: (value: string) => void;
    /** True from the press until the last words arrive. */
    onActiveChange: (active: boolean) => void;
}

export function DictateButton({ field, disabled, onText, onActiveChange }: DictateButtonProps) {
    const { t } = useTranslation('agent');
    const [status, setStatus] = useState<DictationStatus>('idle');
    const [problem, setProblem] = useState<DictationProblem | null>(null);
    const dictation = useRef<Dictation | null>(null);
    const anchor = useRef<Anchor | null>(null);
    const caretAfterDictation = useRef<number | null>(null);
    const latestOnText = useRef(onText);

    useEffect(() => {
        latestOnText.current = onText;
    }, [onText]);

    useEffect(() => {
        function showTranscript(transcript: string) {
            if (!anchor.current) return;
            const { value, caret } = insertTranscript(anchor.current, transcript);
            caretAfterDictation.current = caret;
            latestOnText.current(value);
        }
        const instance = new Dictation(
            () => api.agent.transcriptionToken(),
            { onStatus: setStatus, onTranscript: showTranscript, onProblem: setProblem },
        );
        dictation.current = instance;
        // The panel closed or the button went away: stop the microphone and close the session.
        return () => {
            instance.dispose();
            dictation.current = null;
        };
    }, []);

    const active = status !== 'idle';
    useEffect(() => {
        onActiveChange(active);
        return () => onActiveChange(false);
    }, [active, onActiveChange]);

    // When the last words are in, put the caret after them so that the user can edit at once.
    useEffect(() => {
        const caret = caretAfterDictation.current;
        if (active || caret === null || !field.current) return;
        caretAfterDictation.current = null;
        field.current.focus();
        field.current.setSelectionRange(caret, caret);
    }, [active, field]);

    function start() {
        if (disabled || active || !field.current) return;
        anchor.current = anchorAtSelection(field.current);
        caretAfterDictation.current = null;
        void dictation.current?.press();
    }

    function stop() {
        dictation.current?.release();
    }

    function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        // Keep the release on this button when the pointer moves off it.
        event.currentTarget.setPointerCapture?.(event.pointerId);
        start();
    }

    function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (!isHoldKey(event)) return;
        event.preventDefault();
        if (!event.repeat) start();
    }

    function handleKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
        if (!isHoldKey(event)) return;
        event.preventDefault();
        stop();
    }

    const statusText = status === 'idle' ? '' : t(STATUS_TEXT_KEYS[status]);
    return (
        <div className="flex min-w-0 items-center gap-2">
            <button
                type="button"
                aria-label={t('dictate.button')}
                aria-pressed={active}
                disabled={disabled && !active}
                className={`${buttonStyle} ${active ? activeButtonStyle : idleButtonStyle}`}
                onPointerDown={handlePointerDown}
                onPointerUp={stop}
                onPointerCancel={stop}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
                onBlur={stop}
                onContextMenu={event => event.preventDefault()}
            >
                <Mic size={18} aria-hidden="true" />
            </button>
            <p role="status" className="min-w-0 text-xs text-slate-600 dark:text-slate-300">{statusText}</p>
            {problem && (
                <p role="alert" className="min-w-0 text-xs text-amber-800 dark:text-amber-200">
                    {problemText(problem, t)}
                </p>
            )}
        </div>
    );
}
