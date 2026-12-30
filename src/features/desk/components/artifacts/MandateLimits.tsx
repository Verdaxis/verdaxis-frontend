import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDecimal, formatUsdDecimal, formatUsdDifference } from '../../format';
import { strategyError } from '../../api/accumulation';
import { StrategyPreview } from './StrategyPreview';
import { hintClass } from '../formParts';
import { TermList } from './cardParts';
import { useMandateTerms, type MandateTermsSource } from './mandateTerms';

interface MandateLimitsProps {
  mandate: MandateTermsSource;
  showNote?: boolean;
  activationReview?: boolean;
  preview?: boolean;
}

/** A draft, its confirmation and the stored mandate all show the same limits. */
export const MandateLimits: React.FC<MandateLimitsProps> = ({ mandate, showNote = true, activationReview = false, preview = activationReview }) => {
  const { t } = useTranslation('desk');
  const { terms, lastLookNote } = useMandateTerms(mandate);
  const plan = mandate.rules?.accumulation;
  const invalid = strategyError(mandate);
  const compact = preview && !activationReview && plan && !invalid;
  return (
    <>
      {compact ? <>
        <p className="mb-2">{t('simulation.summary', {
          quantity: formatDecimal(plan.target_mt), share: plan.participation_pct,
          cap: formatUsdDecimal(mandate.max_price_usd), pace: t('mandate.' + plan.pacing),
        })} {mandate.spread_over_index_usd != null && t('simulation.bound', {
          spread: formatUsdDifference(mandate.spread_over_index_usd),
        })}</p>
        <details>
          <summary className="cursor-pointer font-semibold">{t('simulation.limits')}</summary>
          <TermList terms={terms} />
          <p className={hintClass}>{t('mandate.strategyHint')}</p>
        </details>
      </> : <TermList terms={terms} />}
      {invalid ? <p role="alert">{t(invalid)}</p> : mandate.rules?.accumulation && (
        <>
          {showNote && !compact && <p className={hintClass}>{t('mandate.strategyHint')}</p>}
          {preview && <StrategyPreview terms={mandate} />}
        </>
      )}
      {showNote && lastLookNote && <p className={hintClass}>{lastLookNote}</p>}
      {activationReview && mandate.kind === 'supplier_quote_rule' && (
        <p className={hintClass}>{t('mandates.supplyProfileNote')}</p>
      )}
    </>
  );
};
