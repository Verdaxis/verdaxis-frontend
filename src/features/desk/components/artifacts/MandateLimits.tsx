import React from 'react';
import { useTranslation } from 'react-i18next';
import { hintClass } from '../formParts';
import { TermList } from './cardParts';
import { useMandateTerms, type MandateTermsSource } from './mandateTerms';

interface MandateLimitsProps {
  mandate: MandateTermsSource;
  showNote?: boolean;
  activationReview?: boolean;
}

/** A draft, its confirmation and the stored mandate all show the same limits. */
export const MandateLimits: React.FC<MandateLimitsProps> = ({ mandate, showNote = true, activationReview = false }) => {
  const { t } = useTranslation('desk');
  const { terms, lastLookNote } = useMandateTerms(mandate);
  return (
    <>
      <TermList terms={terms} />
      {showNote && lastLookNote && <p className={hintClass}>{lastLookNote}</p>}
      {activationReview && mandate.kind === 'supplier_quote_rule' && (
        <p className={hintClass}>{t('mandates.supplyProfileNote')}</p>
      )}
    </>
  );
};
