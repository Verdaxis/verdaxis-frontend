import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import type { OrderBookOrder, OwnedOrderBookOrder } from '../../../types';
import type { QueryScope } from '../../../lib/query/keys';
import { ApiError, ApiOutcomeUnknownError } from '../../../services/api';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { createIdempotencyKey } from '../../../utils/idempotencyKey';
import { refusalReason } from '../../../utils/refusalReason';
import { marketplaceApi } from '../api/marketplaceApi';
import { marketplaceKeys } from '../api/marketplaceKeys';

interface FrozenCancelRequest {
    orderId: string;
    reason: string;
    etag?: string | null;
    idempotencyKey: string;
    authGeneration: number;
    supportContextId: string | null;
    /** The my-orders key that showed the row when the write started. */
    scope: QueryScope;
}

interface UseCancelOrderOptions {
    userId?: string | null;
    organizationId?: string | null;
    marketSupportContextId?: string | null;
    scope: QueryScope;
    isMarketSupportActive: boolean;
    readError: unknown;
    t: TFunction;
    fetchMyOrders: (force?: boolean) => Promise<void>;
}

export function useCancelOrder({
    userId, organizationId, marketSupportContextId, scope, isMarketSupportActive,
    readError, t, fetchMyOrders,
}: UseCancelOrderOptions) {
    const client = useQueryClient();
    const [pendingCancellation, setPendingCancellation] = useState<OrderBookOrder | null>(null);
    const [cancellationReason, setCancellationReason] = useState('');
    const [cancellationLoading, setCancellationLoading] = useState(false);
    const [cancellationOutcomeUnknown, setCancellationOutcomeUnknown] = useState(false);
    const [cancellationError, setCancellationError] = useState<string | null>(null);
    const [myOrdersError, setMyOrdersError] = useState<string | null>(null);
    const cancellationRequestRef = useRef<FrozenCancelRequest | null>(null);

    const cancellationScope = `${userId ?? ''}:${organizationId ?? ''}:${marketSupportContextId ?? 'direct'}`;
    const cancellationScopeRef = useRef(cancellationScope);
    const cancellationEpochRef = useRef(0);
    if (cancellationScopeRef.current !== cancellationScope) {
        cancellationScopeRef.current = cancellationScope;
        cancellationEpochRef.current += 1;
    }

    // One attempt per recorded request. An unknown outcome is retried only by
    // the user, with the frozen reason, version, and idempotency key.
    const cancelMutation = useMutation({
        mutationFn: (request: FrozenCancelRequest) => marketplaceApi.cancelOrder(request.orderId, {
            reason: request.reason, etag: request.etag, idempotencyKey: request.idempotencyKey,
        }),
        retry: false,
        // Send at once, as a direct call does. The default `online` mode holds
        // a write while the browser reports offline and sends it later, when
        // the user may no longer see this dialog.
        networkMode: 'always',
    });

    useEffect(() => {
        setMyOrdersError(readError ? t('marketplace.myOrders.error') : null);
    }, [readError, t]);

    useEffect(() => {
        cancellationRequestRef.current = null;
        setCancellationOutcomeUnknown(false);
        setCancellationLoading(false);
        setPendingCancellation(null);
        setMyOrdersError(null);
    }, [userId, organizationId, marketSupportContextId]);

    const handleCancelOrder = async (order: OrderBookOrder) => {
        cancellationRequestRef.current = null;
        setCancellationOutcomeUnknown(false);
        setCancellationError(null);
        setPendingCancellation(order);
        setCancellationReason(isMarketSupportActive ? t('marketplace.cancel.reason.assisted') : t('marketplace.cancel.reason.user'));
        setMyOrdersError(null);
    };

    const confirmCancelOrder = async () => {
        if (!pendingCancellation || !cancellationReason.trim()) return;
        const retainedRequest = cancellationOutcomeUnknown ? cancellationRequestRef.current : null;
        if (retainedRequest && (
            retainedRequest.authGeneration !== getAuthGeneration()
            || retainedRequest.supportContextId !== getMarketSupportContextId()
        )) {
            cancellationRequestRef.current = null;
            setCancellationOutcomeUnknown(false);
            setPendingCancellation(null);
            setMyOrdersError(t('marketplace.cancel.contextChanged'));
            return;
        }
        const executionEpoch = cancellationEpochRef.current;
        const authGeneration = retainedRequest?.authGeneration ?? getAuthGeneration();
        const supportContextId = retainedRequest ? retainedRequest.supportContextId : getMarketSupportContextId();
        const executionIsCurrent = () => (
            executionEpoch === cancellationEpochRef.current
            && authGeneration === getAuthGeneration()
            && supportContextId === getMarketSupportContextId()
        );
        if (isMarketSupportActive && pendingCancellation.creation_method === 'MARKET_SUPPORT' && !pendingCancellation.etag) {
            setMyOrdersError(t('marketplace.cancel.missingVersion'));
            await fetchMyOrders();
            if (!executionIsCurrent()) {
                if (executionEpoch === cancellationEpochRef.current) setPendingCancellation(null);
                return;
            }
            setPendingCancellation(null);
            return;
        }
        const request: FrozenCancelRequest = retainedRequest ?? {
            orderId: pendingCancellation.id,
            reason: cancellationReason.trim(),
            etag: pendingCancellation.etag,
            idempotencyKey: createIdempotencyKey('order-cancel'),
            authGeneration,
            supportContextId,
            scope,
        };
        cancellationRequestRef.current = request;
        setCancellationLoading(true);
        setCancellationError(null);
        try {
            await cancelMutation.mutateAsync(request);
            if (!executionIsCurrent()) {
                if (executionEpoch === cancellationEpochRef.current) {
                    cancellationRequestRef.current = null;
                    setCancellationOutcomeUnknown(false);
                    setPendingCancellation(null);
                }
                return;
            }
            // Immediate feedback on the key that showed the row; the write's
            // settlement invalidation reconciles it with the server.
            client.setQueryData(marketplaceKeys.myOrders(request.scope), (previous: OwnedOrderBookOrder[] | undefined) =>
                previous ? previous.filter(order => order.id !== request.orderId) : previous);
            cancellationRequestRef.current = null;
            setCancellationOutcomeUnknown(false);
            setPendingCancellation(null);
        } catch (error) {
            if (!executionIsCurrent()) {
                if (executionEpoch === cancellationEpochRef.current) {
                    cancellationRequestRef.current = null;
                    setCancellationOutcomeUnknown(false);
                    setPendingCancellation(null);
                }
                return;
            }
            if (error instanceof ApiOutcomeUnknownError) {
                setCancellationOutcomeUnknown(true);
                setMyOrdersError(null);
                return;
            }
            cancellationRequestRef.current = null;
            setCancellationOutcomeUnknown(false);
            if (error instanceof ApiError && (error.status === 412 || error.status === 428)) {
                await fetchMyOrders(true);
                if (!executionIsCurrent()) {
                    if (executionEpoch === cancellationEpochRef.current) setPendingCancellation(null);
                    return;
                }
                setMyOrdersError(t('marketplace.cancel.stale'));
                setPendingCancellation(null);
            } else {
                // A refused retry says nothing about the first request, which may have completed.
                if (retainedRequest) {
                    cancellationRequestRef.current = retainedRequest;
                    setCancellationOutcomeUnknown(true);
                }
                const reason = refusalReason(error);
                setCancellationError(t(retainedRequest ? 'marketplace.cancel.retryRefused' : 'marketplace.cancel.error')
                    + (reason && ` ${t('refusal.reason', { reason })}`));
            }
        } finally {
            if (executionEpoch === cancellationEpochRef.current) setCancellationLoading(false);
        }
    };

    const closeCancellationModal = () => {
        if (cancellationLoading) return;
        cancellationRequestRef.current = null;
        setCancellationOutcomeUnknown(false);
        setPendingCancellation(null);
    };

    return {
        pendingCancellation, cancellationReason, setCancellationReason,
        cancellationLoading, cancellationOutcomeUnknown, cancellationError, myOrdersError,
        handleCancelOrder, confirmCancelOrder, closeCancellationModal,
    };
}
