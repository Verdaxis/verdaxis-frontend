import { Suspense, useId, useRef, useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAbility } from '../../../context/AbilitiesContext';
import { lazyWithRetry } from '../../../utils/lazyWithRetry';
import type { AgentMessageInput } from '../api/agentTypes';

// The voice code loads only for users with the voice ability, after the panel has loaded.
const DictateButton = lazyWithRetry(() => import('./DictateButton')
    .then(module => ({ default: module.DictateButton })));

// Long or multiline pasted text comes from another source. Send it as untrusted content.
const MAX_INLINE_PASTE_CHARACTERS = 200;
function requiresForwardedField(value: string) {
    let count = 0;
    for (const character of value) {
        count += 1;
        if (count > MAX_INLINE_PASTE_CHARACTERS || /[\r\n\u2028\u2029]/u.test(character)) return true;
    }
    return false;
}

const fieldStyle = [
    'mt-1 w-full resize-y rounded-md border border-slate-300 bg-white p-2',
    'focus-visible:ring-2 focus-visible:ring-verdaxis dark:border-slate-600 dark:bg-slate-900',
].join(' ');
const primaryButtonStyle = [
    'ml-auto shrink-0 rounded-lg bg-verdaxis px-5 py-2 text-sm font-bold text-white shadow-sm',
    'transition-colors hover:bg-verdaxis/90 focus-visible:ring-2 disabled:opacity-50',
].join(' ');

interface ComposerProps {
    disabled: boolean;
    pending: boolean;
    send: (input: AgentMessageInput) => Promise<boolean>;
}

export function AgentComposer({ disabled, pending, send }: ComposerProps) {
    const { t } = useTranslation('agent');
    const [text, setText] = useState('');
    const [forwarded, setForwarded] = useState('');
    const [expanded, setExpanded] = useState(false);
    const [dictating, setDictating] = useState(false);
    const reasonId = useId();
    const needsMessage = forwarded.trim() !== '' && !text.trim();
    const messageField = useRef<HTMLTextAreaElement>(null);
    const voiceAllowed = useAbility('use_agent_voice')?.allowed === true;

    function handleTransfer(event: SyntheticEvent, value: string) {
        if (!requiresForwardedField(value)) return;
        event.preventDefault();
        if (pending) return;
        setExpanded(true);
        setForwarded(previous => previous ? `${previous}\n${value}` : value);
    }

    async function submit() {
        if (disabled || dictating || !text.trim()) return;
        const untrusted = forwarded ? [{ label: 'Forwarded requirement', text: forwarded }] : [];
        if (await send({ text, untrusted })) {
            setText('');
            setForwarded('');
            setExpanded(false);
        }
    }

    return (
        <form
            className="shrink-0 space-y-2 border-t border-slate-200 p-4 dark:border-slate-700"
            onSubmit={event => {
                event.preventDefault();
                void submit();
            }}
        >
            <label className="block">
                {t('message')}
                <textarea
                    ref={messageField}
                    autoFocus
                    rows={2}
                    className={fieldStyle}
                    readOnly={pending || dictating}
                    value={text}
                    onChange={event => setText(event.target.value)}
                    onPaste={event => handleTransfer(event, event.clipboardData.getData('text/plain'))}
                    onDrop={event => handleTransfer(event, event.dataTransfer.getData('text/plain'))}
                    onKeyDown={event => {
                        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                        event.preventDefault();
                        void submit();
                    }}
                />
            </label>
            <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                className="block underline focus-visible:ring-2"
            >
                {t('paste')}
            </button>
            {expanded && (
                <label className="block">
                    {t('forwarded')}
                    <textarea
                        rows={2}
                        className={fieldStyle}
                        value={forwarded}
                        readOnly={pending}
                        onChange={event => setForwarded(event.target.value)}
                    />
                </label>
            )}
            {needsMessage && <p id={reasonId} className="text-amber-800 dark:text-amber-200">{t('needsMessage')}</p>}
            <div className="flex items-center gap-3">
                {voiceAllowed && (
                    <Suspense fallback={null}>
                        <DictateButton
                            field={messageField}
                            disabled={disabled}
                            onText={setText}
                            onActiveChange={setDictating}
                        />
                    </Suspense>
                )}
                <button
                    type="submit"
                    disabled={disabled || dictating || !text.trim()}
                    aria-describedby={needsMessage ? reasonId : undefined}
                    className={primaryButtonStyle}
                >
                    {t('send')}
                </button>
            </div>
        </form>
    );
}
