// Parts of the message list that a voice call adds: the microphone mark of a call message, the
// compact rows of tool results, and the turn in progress.
import { Mic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { QueryScope } from '../../../lib/query/keys';
import { draftIdsOf, TOOL_LIMIT_ERROR_CODE, type CallToolRow, type CallTurn } from '../voice/callTurn';
import { DraftCard } from './DraftCard';

export const userBubbleStyle = 'ml-8 rounded-lg bg-verdaxis/10 p-3 dark:bg-verdaxis/20';
export const assistantBubbleStyle = 'mr-8 space-y-2 rounded-lg bg-slate-100 p-3 dark:bg-slate-800';

/** Marks a message that was spoken in a call. */
export function CallMark() {
    const { t } = useTranslation('agent');
    return (
        <Mic
            role="img"
            aria-label={t('call.mark')}
            size={14}
            className="float-right ml-2 mt-1 text-slate-500 dark:text-slate-400"
        />
    );
}

function toolRowText(row: CallToolRow, t: TFunction<'agent'>) {
    const tool = t(`call.tools.${row.tool}`, { defaultValue: row.tool });
    if (row.status === 'unavailable' && row.errorCode === TOOL_LIMIT_ERROR_CODE) return t('call.tool.limit', { tool });
    if (row.status === 'unavailable') return t('call.tool.unavailable', { tool });
    if (row.status === 'refused') return t('call.tool.refused', { tool });
    const provenance = row.provenance ?? '';
    const source = t(`call.source.${provenance}`, { defaultValue: provenance });
    return t('call.tool.ok', { tool, source });
}

export function ToolResultRows({ tools }: { tools: CallToolRow[] }) {
    const { t } = useTranslation('agent');
    if (tools.length === 0) return null;
    return (
        <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
            {tools.map(row => (
                <li key={row.callId} className="rounded border border-slate-200 px-2 py-1 dark:border-slate-600">
                    {toolRowText(row, t)}
                </li>
            ))}
        </ul>
    );
}

/** The call turn in progress, at the end of the message list. Empty until something is heard. */
export function LiveCallTurn({ turn, scope }: { turn: CallTurn; scope: QueryScope }) {
    const { t } = useTranslation('agent');
    const hasAnswer = turn.said !== '' || turn.tools.length > 0;
    return (
        <>
            {turn.heard !== '' && (
                <div className={userBubbleStyle}>
                    <span className="sr-only">{t('buyerRow')}</span>
                    <CallMark />
                    <p className="whitespace-pre-wrap">{turn.heard}</p>
                </div>
            )}
            {hasAnswer && (
                <div className={assistantBubbleStyle}>
                    <span className="sr-only">{t('assistantRow')}</span>
                    <CallMark />
                    {turn.said !== '' && <p className="whitespace-pre-wrap">{turn.said}</p>}
                    <ToolResultRows tools={turn.tools} />
                    {draftIdsOf(turn.tools).map(id => <DraftCard key={id} id={id} scope={scope} />)}
                </div>
            )}
        </>
    );
}
