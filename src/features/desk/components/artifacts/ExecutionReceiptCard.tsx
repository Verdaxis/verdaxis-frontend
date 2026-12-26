import React, { createContext, useContext } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskEvent, ExecutionReceiptArtifact, MandateKind } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { utcInstant } from '../../api/alertPrice';
import { isMandateProduct } from './mandateTerms';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { ArtifactFrame, SideBadge, TermList } from './cardParts';

export type ReceiptRule = { id: string; eventId: string; kind: MandateKind; market_product: string; delivery_point: string };
export type OpenReceiptRule = (rule: ReceiptRule) => void;
export const ReceiptRuleContext = createContext<OpenReceiptRule | undefined>(undefined);

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function automaticKind(card: ExecutionReceiptArtifact, event?: DeskEvent): MandateKind | undefined {
  const { executed_via: kind, side } = card;
  if (event?.kind !== 'system_event' || event.mode !== 'proactive' || event.artifacts.length !== 1
    || event.artifacts[0] !== card || card.reconciled
    || card.availability_window !== 'SPOT' || !card.market_product || !card.delivery_point) return;
  if ((kind === 'buyer_mandate' && side === 'BID') || (kind === 'supplier_quote_rule' && side === 'ASK')) return kind;
}

// Match confirm.rs::receipt_text verbatim. Keep corrections, extra notes,
// unfamiliar terms and even differences in decimal precision in the timeline.
export function repeatedReceipt(event: DeskEvent): ExecutionReceiptArtifact | undefined {
  const [card] = event.artifacts;
  if (card?.artifact_type !== 'execution_receipt' || !automaticKind(card, event)
    || !uuid.test(card.order_id) || !isMandateProduct(card.market_product)
    || !/^\d+(?:\.\d+)?$/.test(card.quantity_mt) || !/^\d+\.\d{2}$/.test(card.price_usd_per_mt)) return;
  const text = `Your mandate placed a ${card.side} order: ${card.quantity_mt} t of ${card.market_product} at ${card.delivery_point}, ${card.price_usd_per_mt} USD/t.`;
  if (event.content.text === text) return card;
}

function receiptRule(card: ExecutionReceiptArtifact, event?: DeskEvent): ReceiptRule | undefined {
  const { mandate_id: id, market_product, delivery_point } = card;
  const kind = automaticKind(card, event);
  if (event && kind && typeof id === 'string' && uuid.test(id)) {
    return { id, eventId: event.id, kind, market_product, delivery_point };
  }
}

/** A later verification can use a different credential than the original placement. */
export const ExecutionReceiptCard: React.FC<{
  artifact: ExecutionReceiptArtifact;
  event?: DeskEvent;
  compact?: boolean;
}> = ({ artifact, event, compact }) => {
  const open = useContext(ReceiptRuleContext);
  const rule = receiptRule(artifact, event);
  const { t, i18n } = useTranslation('desk');
  const product = formatMarketProduct(artifact.market_product);
  const quantity = t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) });
  const price = t('proposal.perMt', { price: formatUsdDecimal(artifact.price_usd_per_mt) });
  const orderId = <code className="select-all text-xs font-medium" dir="ltr">{artifact.order_id}</code>;
  const badge = <CheckCircle2 aria-hidden="true" className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  const viewRule = open && rule && (
    <button type="button" data-desk-receipt-rule="" style={{ scrollMarginBlock: 6 }}
      className="min-h-11 text-sm font-semibold text-[var(--desk-accent)] hover:underline" onClick={() => open(rule)}>
      {t(rule.kind === 'buyer_mandate' ? 'receipt.viewMandate' : 'receipt.viewRule')}
    </button>
  );
  // Only the exact proactive notification has a known SPOT window and
  // execution method. Keep the limit explicit even on this short update.
  if (compact) {
    // Timestamp the receipt, which can arrive after placement.
    const recorded = event && utcInstant(event.created_at) ? event.created_at : undefined;
    return (
      <section data-testid="artifact-execution-receipt" className="min-w-0 text-sm [overflow-wrap:anywhere]">
        <h3 className="flex items-center gap-2 font-semibold">
          {badge}
          {t(artifact.side === 'BID' ? 'receipt.autoBid' : 'receipt.autoAsk')}
        </h3>
        <p className="mt-1">{t('priceCheck.market', { product, point: artifact.delivery_point })}</p>
        <dl className="mt-1 flex flex-wrap gap-x-4 font-semibold tabular-nums">
          <div><dt className="sr-only">{t('terms.quantity')}</dt><dd>{quantity}</dd></div>
          <div className="flex gap-1">
            <dt className="font-normal">{t('terms.limitPrice')}</dt><dd>{price}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-x-4 text-xs text-slate-600 dark:text-slate-400">
          {recorded && (
            <time dateTime={recorded}>
              {t('receipt.recorded', { time: formatDateTime(recorded, i18n.language) })}
            </time>
          )}
          <details className="min-w-0 open:w-full">
            <summary className="cursor-pointer py-3">{t('receipt.orderId')}</summary>
            {orderId}
          </details>
          {viewRule}
        </div>
      </section>
    );
  }
  const subtitle = artifact.reconciled
    ? artifact.executed_via === 'passkey_confirm' ? t('receipt.linkedPasskey') : undefined
    : t(`receipt.via.${artifact.executed_via}`);
  return (
    <ArtifactFrame
      testId="artifact-execution-receipt"
      title={t(artifact.reconciled ? 'receipt.linked' : 'receipt.title')}
      subtitle={subtitle}
      badge={badge}
    >
      <TermList
        terms={[
          { label: t('receipt.side'), value: <SideBadge side={artifact.side} /> },
          { label: t('terms.product'), value: product },
          { label: t('terms.deliveryPoint'), value: artifact.delivery_point },
          { label: t('terms.window'), value: artifact.availability_window },
          { label: t('terms.quantity'), value: quantity },
          { label: t('terms.limitPrice'), value: price },
          { label: t('receipt.orderId'), value: orderId },
        ]}
      />
      {viewRule}
    </ArtifactFrame>
  );
};
