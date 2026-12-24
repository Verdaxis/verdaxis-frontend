import React from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ProactiveOpportunityArtifact } from '../../api/deskTypes';
import { formatUsdDecimal } from '../../format';
import { ArtifactFrame, ProvenanceBadge } from './cardParts';

/** A market opportunity that the Desk found while watching for the user. */
export const ProactiveOpportunityCard: React.FC<{ artifact: ProactiveOpportunityArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  return (
    <ArtifactFrame
      testId="artifact-proactive-opportunity"
      title={artifact.headline}
      subtitle={t('opportunity.subtitle')}
      badge={<ProvenanceBadge provenance={artifact.provenance} />}
    >
      <p className="flex gap-1.5">
        <Sparkles aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <span className="max-w-prose leading-relaxed">{artifact.summary}</span>
      </p>
      {artifact.savings_usd_per_mt && (
        <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
          {t('opportunity.savings', { savings: formatUsdDecimal(artifact.savings_usd_per_mt) })}
        </p>
      )}
      {artifact.recommended_proposal_id && (
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{t('opportunity.proposalReady')}</p>
      )}
    </ArtifactFrame>
  );
};
