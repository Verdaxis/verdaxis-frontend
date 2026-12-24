import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import { ConfirmModal } from '../../../components/ui/ConfirmModal';
import type { QueryScope } from '../../../lib/query/keys';
import { api } from '../../../services/api';
import { formatQuantity, formatUsd } from '../../../utils/numberFormat';
import { agentKeys } from '../api/agentKeys';
import { DraftRefusedError, type AgentDraft, type DraftRefusalCode } from '../api/agentTypes';
import { formatOrderExpiry } from '../../../utils/fuel';
import { ConfirmDraftDialog } from './ConfirmDraftDialog';
import { SourceTextDialog } from './SourceTextDialog';

const cardStyle = 'space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-600 dark:bg-slate-900';

const valueStyle = 'font-medium text-slate-900 dark:text-slate-100';
// A missing limit price must stand out: the order would take any price.
const missingValueStyle = 'font-semibold text-amber-700 dark:text-amber-300';

interface Term {
    label: string;
    value: string;
    missing?: boolean;
}

function priceTerm(draft: AgentDraft, t: TFunction<'agent'>): Term {
    const label = t('draft.price');
    if (draft.limitPriceUsd === null) {
        return { label, value: t('draft.noLimit'), missing: true };
    }
    return { label, value: formatUsd(draft.limitPriceUsd) };
}

// The expiry rule of the other order screens: date and time in UTC.
function expiryTerm(draft: AgentDraft, t: TFunction<'agent'>, locale: string): Term {
    const expiry = formatOrderExpiry(draft.expiresAt ?? undefined, locale, t('draft.noExpiry'), true);
    return { label: t('draft.expiry'), value: expiry };
}

function DraftTerms({ draft }: { draft: AgentDraft }) {
    const { t, i18n } = useTranslation('agent');
    const terms: Term[] = [
        { label: t('draft.side'), value: t(`draft.${draft.side}`) },
        { label: t('draft.product'), value: draft.marketProduct },
        { label: t('draft.port'), value: draft.deliveryPoint },
        { label: t('draft.window'), value: draft.availabilityWindow },
        { label: t('draft.quantity'), value: formatQuantity(draft.quantityMt, i18n.language) },
        priceTerm(draft, t),
        expiryTerm(draft, t, i18n.language),
    ];
    return (
        <dl className="space-y-1 text-sm">
            {terms.map(term => (
                <div key={term.label} className="flex flex-wrap justify-between gap-x-2">
                    <dt className="text-slate-600 dark:text-slate-300">{term.label}</dt>
                    <dd className={term.missing ? missingValueStyle : valueStyle}>{term.value}</dd>
                </div>
            ))}
        </dl>
    );
}

/** Why a confirm failed: a refusal code of the confirm route, or `failed` for any other error. */
interface ConfirmFailure {
    code: DraftRefusalCode | 'failed';
    orderMessage: string | null;
}

function confirmFailure(error: unknown): ConfirmFailure {
    if (error instanceof DraftRefusedError) {
        return { code: error.code, orderMessage: error.orderMessage };
    }
    return { code: 'failed', orderMessage: null };
}

function confirmFailureLine(failure: ConfirmFailure, t: TFunction<'agent'>): string {
    if (failure.code !== 'ORDER_REFUSED') {
        return t(`confirm.refusal.${failure.code}`);
    }
    if (failure.orderMessage === null) {
        return t('confirm.refusal.orderRefusedWithoutMessage');
    }
    return t('confirm.refusal.ORDER_REFUSED', { message: failure.orderMessage });
}

// The trading page has no page for one order; My orders on the draft's product lists it.
const myOrdersPath = (draft: AgentDraft) =>
    `/app/marketplace?product=${encodeURIComponent(draft.marketProduct)}&view=my_orders`;

function PlacedOrder({ draft }: { draft: AgentDraft }) {
    const { t } = useTranslation('agent');
    return (
        <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
            {t('confirm.placed')}{' '}
            <Link to={myOrdersPath(draft)} className="underline">{t('confirm.viewOrder')}</Link>
        </p>
    );
}

export function DraftCard({ id, scope }: { id: string; scope: QueryScope }) {
    const { t } = useTranslation('agent');
    const client = useQueryClient();
    const queryKey = agentKeys.draft(scope, id);
    const query = useQuery({
        queryKey,
        queryFn: () => api.agent.draft(id),
        staleTime: Infinity,
        retry: false,
        retryOnMount: false,
    });
    const [dialog, setDialog] = useState<'source' | 'discard' | 'confirm' | null>(null);
    const [discarding, setDiscarding] = useState(false);
    const [discardFailed, setDiscardFailed] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [failure, setFailure] = useState<ConfirmFailure | null>(null);
    const needsLimitId = useId();
    const card = useRef<HTMLElement>(null);
    /** This card settled its draft, so the button that opened the dialog goes away. */
    const settledHere = useRef(false);
    // A ref, not state: a second click in the same render must not send a second request.
    const confirmRunning = useRef(false);
    async function discard() {
        if (discarding) return;
        setDiscarding(true);
        setDiscardFailed(false);
        try {
            const updated = await api.agent.discardDraft(id);
            // Update an existing private entry only; logout may have removed it during the request.
            client.setQueriesData({ queryKey, exact: true }, updated);
            settledHere.current = true;
        } catch {
            setDiscardFailed(true);
        } finally {
            setDialog(null);
            setDiscarding(false);
        }
    }
    async function confirm() {
        if (confirmRunning.current) return;
        confirmRunning.current = true;
        setConfirming(true);
        setFailure(null);
        try {
            const result = await api.agent.confirmDraft(id);
            client.setQueriesData({ queryKey, exact: true }, result.draft);
            settledHere.current = true;
        } catch (error) {
            setFailure(confirmFailure(error));
        } finally {
            setDialog(null);
            setConfirming(false);
            confirmRunning.current = false;
        }
    }
    const draft = query.data;
    const isOpen = draft?.status === 'draft';
    useEffect(() => {
        if (!settledHere.current || isOpen || dialog !== null) return;
        settledHere.current = false;
        if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
    }, [isOpen, dialog]);
    if (!draft) {
        return (
            <div className="space-y-1 rounded-lg border p-3" aria-busy={query.isFetching}>
                {query.isError ? <>
                    <p role="alert">{t('draft.loadError')}</p>
                    <button onClick={() => void query.refetch()} className="underline">{t('retry')}</button>
                </> : t('draft.loading')}
            </div>
        );
    }
    const needsLimit = isOpen && draft.limitPriceUsd === null;
    return (
        <article ref={card} tabIndex={-1} className={cardStyle}>
            <h3 className="font-semibold">{t(draft.side === 'ASK' ? 'draft.titleAsk' : 'draft.titleBid')}</h3>
            <span className="inline-flex rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold dark:bg-slate-700">
                {t(`draft.status.${draft.status}`)}
            </span>
            <DraftTerms draft={draft} />
            {needsLimit && (
                <p id={needsLimitId} className="text-sm text-amber-700 dark:text-amber-300">{t('confirm.needsLimit')}</p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-3">
                {isOpen && (
                    <button
                        onClick={() => setDialog('discard')}
                        className="mr-auto text-red-700 underline dark:text-red-300"
                    >
                        {t('draft.discard')}
                    </button>
                )}
                <button onClick={() => setDialog('source')} className="underline">{t('draft.source')}</button>
                {isOpen && (
                    <button
                        onClick={() => setDialog('confirm')}
                        disabled={needsLimit}
                        aria-describedby={needsLimit ? needsLimitId : undefined}
                        className="rounded-lg bg-verdaxis px-4 py-1.5 font-semibold text-white focus-visible:ring-2 disabled:opacity-50"
                    >
                        {t('confirm.button')}
                    </button>
                )}
            </div>
            {draft.status === 'confirmed' && draft.orderId !== null && <PlacedOrder draft={draft} />}
            {discardFailed && <p role="alert">{t('draft.discardError')}</p>}
            {failure && <p role="alert">{confirmFailureLine(failure, t)}</p>}
            {dialog === 'source' && <SourceTextDialog text={draft.sourceText} close={() => setDialog(null)} />}
            {dialog === 'confirm' && (
                <ConfirmDraftDialog
                    draft={draft}
                    scope={scope}
                    placing={confirming}
                    close={() => setDialog(null)}
                    place={() => void confirm()}
                />
            )}
            {dialog === 'discard' && (
                <ConfirmModal
                    isOpen
                    compact
                    variant="danger"
                    title={t('draft.discardTitle')}
                    message={t('draft.discardMessage')}
                    confirmText={t('draft.discard')}
                    cancelText={t('cancel')}
                    isLoading={discarding}
                    onClose={() => setDialog(null)}
                    onConfirm={() => void discard()}
                />
            )}
        </article>
    );
}
