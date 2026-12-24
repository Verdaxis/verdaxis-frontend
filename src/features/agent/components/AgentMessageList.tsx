import type { QueryScope } from '../../../lib/query/keys';
import { DraftCard } from './DraftCard';
import { QuestionCard } from './QuestionCard';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentRow } from '../hooks/useAgentConversation';
import type { AgentMessageInput, AgentTurn } from '../api/agentTypes';
import type { AgentMessageMode } from '../api/voiceCallWire';
import type { CallToolRow } from '../voice/callTurn';
import { assistantBubbleStyle, CallMark, ToolResultRows, userBubbleStyle } from './CallRows';

type Retry = (input: AgentMessageInput) => Promise<boolean>;

interface RetryProps {
    hasDrafts: boolean;
    pending: boolean;
    resend: () => void;
}

function RetryAction({ hasDrafts, pending, resend }: RetryProps) {
    const { t } = useTranslation('agent');
    const [confirm, setConfirm] = useState(false);
    if (!confirm) {
        return (
            <button disabled={pending} onClick={() => hasDrafts ? setConfirm(true) : resend()} className="underline">
                {t('retry')}
            </button>
        );
    }
    return (
        <div className="space-y-2">
            <p>{t('retryWarning')}</p>
            <div className="flex justify-end gap-4">
                <button onClick={() => setConfirm(false)} className="underline">
                    {t('cancel')}
                </button>
                <button
                    disabled={pending}
                    onClick={() => {
                        setConfirm(false);
                        resend();
                    }}
                    className="font-semibold underline"
                >
                    {t('resend')}
                </button>
            </div>
        </div>
    );
}

interface ListProps {
    scope: QueryScope;
    rows: AgentRow[];
    pending: boolean;
    retry: Retry;
    /** Said in place of an empty list. */
    hint: 'loading' | 'empty' | null;
    /** Rows after the stored messages: the call turn in progress. */
    children?: ReactNode;
}
interface ReplyProps extends Pick<ListProps, 'pending' | 'retry' | 'scope'> {
    newest: boolean;
    turn: AgentTurn;
    input?: AgentMessageInput;
    mode?: AgentMessageMode;
    tools?: CallToolRow[];
}

function Reply({ turn, input, retry, pending, scope, newest, mode, tools = [] }: ReplyProps) {
    const { t } = useTranslation('agent');
    const draftCount = turn.draftIds.length;
    const showReply = turn.reply !== '' && turn.reply !== turn.question?.question;
    return (
        <div className={assistantBubbleStyle}>
            <span className="sr-only">{t('assistantRow')}</span>
            {mode === 'call' && <CallMark />}
            {showReply && <p className="max-w-prose whitespace-pre-wrap leading-relaxed">{turn.reply}</p>}
            <ToolResultRows tools={tools} />
            {turn.question && (
                <QuestionCard
                    question={turn.question}
                    active={newest && !pending}
                    answer={text => void retry({ text, untrusted: [] })}
                />
            )}
            {turn.stopped && <p>{t(`stop.${turn.stopped}`)}</p>}
            {turn.stopped && draftCount > 0 && <p>{t('saved', { count: draftCount })}</p>}
            {turn.draftIds.map(id => <DraftCard key={id} id={id} scope={scope} />)}
            {turn.stopped && input && (
                <RetryAction hasDrafts={draftCount > 0} pending={pending} resend={() => void retry(input)} />
            )}
        </div>
    );
}

/** How close to its end the list must be to follow new messages. */
const FOLLOW_DISTANCE_PX = 48;

export function AgentMessageList({ rows, pending, retry, scope, hint, children }: ListProps) {
    const { t } = useTranslation('agent');
    const log = useRef<HTMLDivElement>(null);
    const following = useRef(true);
    const lastTop = useRef(0);
    // The user's own message always shows. This effect must run before the next one.
    useEffect(() => {
        if (pending) following.current = true;
    }, [pending]);
    useEffect(() => {
        if (log.current && following.current) log.current.scrollTop = log.current.scrollHeight;
    }, [rows, pending, children]);
    return (
        <div
            role="log"
            aria-label={t('title')}
            ref={log}
            onScroll={({ currentTarget: list }) => {
                if (list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_DISTANCE_PX) {
                    following.current = true;
                } else if (list.scrollTop < lastTop.current) {
                    // Only a move up is the user's: a card that grows also leaves the end out of view.
                    following.current = false;
                }
                lastTop.current = list.scrollTop;
            }}
            className="min-h-0 flex-1 space-y-3 overflow-y-auto break-words p-4"
        >
            {hint && (
                <p
                    role={hint === 'loading' ? 'status' : undefined}
                    className="max-w-prose leading-relaxed text-slate-600 dark:text-slate-300"
                >
                    {t(hint)}
                </p>
            )}
            {rows.map((row, index) => row.role === 'user' ? (
                <div key={index} className={userBubbleStyle}>
                    <span className="sr-only">{t('buyerRow')}</span>
                    {row.mode === 'call' && <CallMark />}
                    <p className="max-w-prose whitespace-pre-wrap leading-relaxed">{row.text}</p>
                </div>
            ) : (
                <Reply
                    key={index}
                    turn={row.turn}
                    input={row.input}
                    retry={retry}
                    pending={pending}
                    scope={scope}
                    newest={index === rows.length - 1 && !row.hasLaterMessage}
                    mode={row.mode}
                    tools={row.tools}
                />
            ))}
            {children}
            {pending && <p aria-live="polite">{t('pending')}</p>}
        </div>
    );
}
