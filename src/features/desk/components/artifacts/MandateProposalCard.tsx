import React from 'react';
import { useTranslation } from 'react-i18next';
import type { MandateProposalArtifact } from '../../api/deskTypes';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';
import { ArtifactFrame, StatusBadge, TermList } from './cardParts';

/** Limits for autonomous execution. Activation needs a separate, signed confirmation. */
export const MandateProposalCard: React.FC<{ artifact: MandateProposalArtifact }> = ({ artifact }) => {
  const { t, i18n } = useTranslation('desk');
  const quantity = (value: string) => t('terms.quantityMt', { quantity: formatDecimal(value) });

  const terms = [
    { label: t('mandate.kind'), value: t(`mandate.kinds.${artifact.kind}`) },
    { label: t('mandate.maxOrder'), value: quantity(artifact.max_order_qty_mt) },
    { label: t('mandate.maxDaily'), value: quantity(artifact.max_daily_qty_mt) },
    { label: t('mandate.maxPrice'), value: formatUsdDecimal(artifact.max_price_usd) },
    { label: t('mandate.spreadOverIndex'), value: formatUsdDecimal(artifact.spread_over_index_usd) },
    { label: t('terms.expires'), value: formatDateTime(artifact.expires_at, i18n.language) },
  ];

  return (
    <ArtifactFrame
      testId="artifact-mandate-proposal"
      title={artifact.label}
      subtitle={t('mandate.title')}
      badge={<StatusBadge status={artifact.status} />}
    >
      <TermList terms={terms} />
      {artifact.status === 'proposed' && (
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{t('mandate.activationNote')}</p>
      )}
    </ArtifactFrame>
  );
};
