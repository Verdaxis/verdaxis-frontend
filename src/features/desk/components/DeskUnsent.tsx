import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquare } from 'lucide-react';
import { formatMarketProduct } from '../../../utils/marketProduct';
import type { CompliantCostArtifact } from '../api/deskTypes';
import { formatDecimal, formatUsdDecimal } from '../format';
import type { Retry } from '../hooks/useReplyRecovery';
import { ConfirmDialog } from './artifacts/ConfirmDialog';

interface Props {
  messages: Retry[];
  disabled: boolean;
  alert?: boolean;
  allowPortRecheck?: boolean;
  reviewCards?: ReadonlyMap<string, CompliantCostArtifact>;
  canReview?: (id: string) => boolean;
  onRetry: (message: Retry) => void;
  onDismiss: (id: string) => void;
}

/** A newer draft occupies the fields. Let the user review the exact previous
 * request before retrying it, without putting either message into the other. */
export function DeskUnsent({ messages, disabled, onRetry, onDismiss, alert, reviewCards, canReview, allowPortRecheck }: Props) {
  const { t } = useTranslation('desk');
  const [selected, select] = useState<string>();
  const index = messages.findIndex((item) => item.clientTurnId === selected);
  const reviewing = messages[index];
  const planId = reviewing?.request.review_plan_id;
  const card = planId ? reviewCards?.get(planId) : undefined;
  const leg = card?.recommendation?.legs[0];
  const portUnavailable = !!reviewing?.request.port_comparison_id && !allowPortRecheck;
  const blocked = disabled || portUnavailable || (planId !== undefined && !canReview?.(planId));
  return (
    <>
      <div role={alert ? 'alert' : undefined} className="desk-recovery">
        <button type="button" data-desk-unsent="" className="desk-recover-message" aria-haspopup="dialog"
          onClick={() => select(messages[0].clientTurnId)}>
          <MessageSquare aria-hidden size={16} />
          {t('session.reviewMessage')}
          {messages.length > 1 && <span>({messages.length})</span>}
        </button>
      </div>
      {reviewing && (
        <ConfirmDialog key={selected}
          variant="retry"
          title={messages.length > 1
            ? t('session.reviewMessagePosition', { position: index + 1, total: messages.length })
            : t('session.reviewMessage')}
          description={t(portUnavailable ? 'portComparison.unavailable' : planId && !canReview?.(planId) ? 'procurement.reviewUnavailable' : 'session.keepDraft')}
          busy={false}
          confirmLabel={t('actions.retry')}
          confirmDisabled={blocked}
          onConfirm={() => {
            if (blocked) return;
            select(undefined);
            onRetry(reviewing);
          }}
          onCancel={() => select(undefined)}
        >
          <div className="desk-unsent-content">
            <p>{reviewing.request.text}</p>
            {card && leg && (
              <p>
                {t('compliant.subtitle', { product: formatMarketProduct(card.market_product),
                  window: card.availability_window, quantity: formatDecimal(card.quantity_mt) })}
                {' · '}{leg.delivery_point} · {formatUsdDecimal(leg.ask_usd_per_mt)}/MT
              </p>
            )}
            {reviewing.request.attached_untrusted_text && (
              <details>
                <summary>{t('feed.forwardedAttachment')}</summary>
                <p>{reviewing.request.attached_untrusted_text}</p>
              </details>
            )}
            <button type="button" data-desk-dismiss="" onClick={() => {
              select(undefined);
              onDismiss(reviewing.clientTurnId);
            }}>{t('session.discardCopy')}</button>
            {messages.length > 1 && (
              <button type="button" onClick={() => select(messages[(index + 1) % messages.length].clientTurnId)}>
                {t('session.nextMessage')}
              </button>
            )}
          </div>
        </ConfirmDialog>
      )}
    </>
  );
}
