import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmModal } from '../../../components/ui/ConfirmModal';
import type { QueryScope } from '../../../lib/query/keys';
import type { OwnedOrderBookOrder } from '../../../types';
import { formatQuantity, formatUsd } from '../../../utils/numberFormat';
import { marketplaceQueries } from '../../marketplace/api/marketplaceQueries';
import type { AgentDraft } from '../api/agentTypes';
import { formatOrderExpiry } from '../../../utils/fuel';
import { draftTotalUsd } from '../draftFormat';

const openStatuses: ReadonlySet<string> = new Set(['OPEN', 'PARTIALLY_FILLED']);

/** An open order of the user on the draft's side, product, place and window. */
function isOpenOrderOnDraftMarket(order: OwnedOrderBookOrder, draft: AgentDraft): boolean {
    return openStatuses.has(order.status)
        && order.side === draft.side
        && order.market_product === draft.marketProduct
        && order.delivery_point_name === draft.deliveryPoint
        && order.availability_window === draft.availabilityWindow;
}

interface ConfirmDraftDialogProps {
    draft: AgentDraft;
    scope: QueryScope;
    placing: boolean;
    close: () => void;
    place: () => void;
}

export function ConfirmDraftDialog({ draft, scope, placing, close, place }: ConfirmDraftDialogProps) {
    const { t, i18n } = useTranslation('agent');
    const myOrders = useQuery(marketplaceQueries.myOrders(scope));
    const openOrders = (myOrders.data ?? []).filter(order => isOpenOrderOnDraftMarket(order, draft));
    const expiry = formatOrderExpiry(draft.expiresAt ?? undefined, i18n.language, t('draft.noExpiry'), true);
    const terms = [
        { label: t('draft.side'), value: t(`draft.${draft.side}`) },
        { label: t('draft.product'), value: draft.marketProduct },
        { label: t('draft.port'), value: draft.deliveryPoint },
        { label: t('draft.window'), value: draft.availabilityWindow },
        { label: t('draft.quantity'), value: formatQuantity(draft.quantityMt, i18n.language) },
        { label: t('draft.price'), value: formatUsd(draft.limitPriceUsd) },
        { label: t('confirm.total'), value: formatUsd(draftTotalUsd(draft)) },
        { label: t('draft.expiry'), value: expiry },
    ];
    return (
        <ConfirmModal
            isOpen
            compact
            variant="warning"
            title={t('confirm.title')}
            message={t('confirm.liveOrder')}
            confirmText={t('confirm.place')}
            cancelText={t('cancel')}
            isLoading={placing}
            onClose={close}
            onConfirm={place}
        >
            <dl className="space-y-1 text-sm">
                {terms.map(term => (
                    <div key={term.label} className="flex flex-wrap justify-between gap-x-2">
                        <dt className="text-slate-600 dark:text-slate-300">{term.label}</dt>
                        <dd className="font-medium text-slate-900 dark:text-slate-100">{term.value}</dd>
                    </div>
                ))}
            </dl>
            {openOrders.map(order => (
                <p key={order.id} className="mt-2 text-sm font-medium text-amber-700 dark:text-amber-300">
                    {t(`confirm.openOrder${order.side}`, {
                        quantity: formatQuantity(order.remaining_quantity_mt, i18n.language),
                        price: formatUsd(order.price_per_mt_usd),
                    })}
                </p>
            ))}
        </ConfirmModal>
    );
}
