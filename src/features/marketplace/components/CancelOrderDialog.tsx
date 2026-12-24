import { useEffect } from 'react';
import { OrderBookOrder } from '../../../types';
import { ConfirmModal } from '../../../components/ui/ConfirmModal';
import { getOrderDisplayName } from '../../../utils/marketProduct';
import { formatQuantity, formatUsd } from '../../../utils/numberFormat';


import type { TFunction } from 'i18next';

interface CancelOrderDialogProps {
    pendingCancellation: OrderBookOrder | null;
    closeCancellationModal: () => void;
    confirmCancelOrder: () => Promise<void>;
    t: TFunction;
    cancellationOutcomeUnknown: boolean;
    cancellationLoading: boolean;
    cancellationError: string | null;
    locale: string;
    cancellationReason: string;
    setCancellationReason: (reason: string) => void;
}

export function CancelOrderDialog({ pendingCancellation, closeCancellationModal, confirmCancelOrder, t, cancellationOutcomeUnknown, cancellationLoading, cancellationError, locale, cancellationReason, setCancellationReason }: CancelOrderDialogProps) {
    // A cancelled listing leaves the table just after the dialog closes, and
    // the focus goes with it.
    useEffect(() => {
        if (!pendingCancellation) return undefined;
        return () => {
            setTimeout(() => {
                if (document.activeElement !== document.body) return;
                document.querySelector<HTMLElement>('[data-tour="marketplace-tab-my-orders"]')?.focus({ preventScroll: true });
            });
        };
    }, [pendingCancellation]);

    return <>
            <ConfirmModal
                isOpen={Boolean(pendingCancellation)}
                onClose={closeCancellationModal}
                onConfirm={() => { void confirmCancelOrder(); }}
                title={t('marketplace.cancel.title')}
                message={t(cancellationOutcomeUnknown ? 'marketplace.cancel.outcomeUnknown' : 'marketplace.cancel.message')}
                confirmText={t(cancellationOutcomeUnknown ? 'marketplace.cancel.retrySafely' : 'marketplace.cancel.confirm')}
                cancelText={t(cancellationOutcomeUnknown ? 'marketplace.cancel.close' : 'marketplace.cancel.keep')}
                variant="danger"
                isLoading={cancellationLoading}
                confirmDisabled={!cancellationOutcomeUnknown && cancellationReason.trim().length < 3}
                confirmDisabledReason={t('marketplace.cancel.reasonTooShort')}
            >
                {pendingCancellation && <p className="my-4 text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {t('marketplace.cancel.summary', {
                        side: pendingCancellation.side,
                        product: getOrderDisplayName(pendingCancellation, t('marketplace.unknownProduct')),
                        quantity: formatQuantity(pendingCancellation.remaining_quantity_mt, locale),
                        price: formatUsd(pendingCancellation.price_per_mt_usd),
                    })}
                </p>}
                <label className="mb-2 block text-xs font-bold uppercase text-slate-500">
                    {t('marketplace.cancel.reasonLabel')}
                    <textarea
                        aria-label={t('marketplace.cancel.reasonLabel')}
                        rows={3}
                        maxLength={500}
                        value={cancellationReason}
                        disabled={cancellationLoading || cancellationOutcomeUnknown}
                        onChange={(event) => setCancellationReason(event.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900 dark:text-white"
                    />
                </label>
                {cancellationError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{cancellationError}</p>}
            </ConfirmModal>

    </>;
}
