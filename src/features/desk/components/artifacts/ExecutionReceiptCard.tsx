import React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ExecutionReceiptArtifact } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal } from '../../format';
import { ArtifactFrame, SideBadge, TermList } from './cardParts';

/** Proof that an order was placed, and through which channel. */
export const ExecutionReceiptCard: React.FC<{ artifact: ExecutionReceiptArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const quantity = t('terms.quantityMt', { quantity: formatDecimal(artifact.quantity_mt) });
  const price = t('proposal.perMt', { price: formatUsdDecimal(artifact.price_usd_per_mt) });
  return (
    <ArtifactFrame
      testId="artifact-execution-receipt"
      title={t('receipt.title')}
      subtitle={t(`receipt.via.${artifact.executed_via}`)}
      badge={<CheckCircle2 aria-hidden="true" className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />}
    >
      <TermList
        terms={[
          { label: t('receipt.side'), value: <SideBadge side={artifact.side} /> },
          { label: t('terms.product'), value: formatMarketProduct(artifact.market_product) },
          { label: t('terms.deliveryPoint'), value: artifact.delivery_point },
          { label: t('terms.window'), value: artifact.availability_window },
          { label: t('terms.quantity'), value: quantity },
          { label: t('receipt.price'), value: price },
          { label: t('receipt.orderId'), value: artifact.order_id },
        ]}
      />
    </ArtifactFrame>
  );
};
