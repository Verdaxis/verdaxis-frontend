import React, { useEffect, useRef, useState } from 'react';
import { ConfirmModal } from '../ui/ConfirmModal';
import { useTranslation } from 'react-i18next';
import { formatAvailabilityWindow } from '../../utils/availabilityWindow';
import { formatOrderExpiry } from '../../utils/fuel';
import { useNamespace } from '../../hooks/useNamespace';
import type { FameOrderTerms } from '../../types/fameOrder';
import { FameOrderTermsDetails } from '../fame/FameOrderTermsDetails';
import type { LngOrderTerms } from '../../types/lngOrder';
import { LngOrderTermsDetails } from '../lng/LngOrderTermsDetails';

export interface MarketSupportConfirmation {
  external_instruction_reference: string;
  instruction_at: string;
  acknowledge_exact_terms: boolean;
  acknowledge_executable_standing_order: boolean;
}

export interface MarketSupportDraftSummary {
  side: 'BID' | 'ASK';
  product: string;
  deliveryPoint: string;
  availabilityWindow: string;
  quantityMt: number;
  pricePerMtUsd: number;
  expiresAt: string;
  certificationScheme: string;
  specificationStandard: string;
  msdsAvailable: boolean;
  carbonIntensity: number | null;
  carbonIntensityMethod?: string | null;
  feedstock: string;
  origin: string;
  fameTerms?: FameOrderTerms;
  lngTerms?: LngOrderTerms;
}

interface MarketSupportFinalConfirmationProps {
  organizationName: string;
  supportReference: string;
  draft: MarketSupportDraftSummary;
  onBack: () => void;
  onConfirm: (confirmation: MarketSupportConfirmation) => void;
}

export const MarketSupportFinalConfirmation: React.FC<MarketSupportFinalConfirmationProps> = ({
  organizationName,
  supportReference,
  draft,
  onBack,
  onConfirm,
}) => {
  const { t, i18n } = useTranslation('common');
  const { t: rfq, ready: rfqReady } = useNamespace('rfq');
  const { ready: tradingReady } = useNamespace('trading');
  const [externalReference, setExternalReference] = useState(supportReference);
  const referenceRef = useRef<HTMLInputElement>(null);
  // The dialog focuses its first control, which can be an info tip in the terms above.
  useEffect(() => { referenceRef.current?.focus(); }, []);
  const [instructionTime, setInstructionTime] = useState(() => {
    const date = new Date();
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [exactTerms, setExactTerms] = useState(false);
  const [standingOrder, setStandingOrder] = useState(false);
  const termsReady = (!draft.fameTerms || (rfqReady && tradingReady)) && (!draft.lngTerms || tradingReady);
  const complete = Boolean(externalReference.trim() && instructionTime && exactTerms && standingOrder);
  const valid = termsReady && complete;
  const sideLabel = t(`marketSupport.confirm.side.${draft.side.toLowerCase()}`);

  const submit = () => {
    if (!valid) return;
    onConfirm({
      external_instruction_reference: externalReference.trim(),
      instruction_at: new Date(instructionTime).toISOString(),
      acknowledge_exact_terms: exactTerms,
      acknowledge_executable_standing_order: standingOrder,
    });
  };

  const summaryRows = [
    [t('marketSupport.confirm.side'), sideLabel],
    [t('marketSupport.confirm.product'), draft.product],
    [t('marketSupport.confirm.deliveryPoint'), draft.deliveryPoint],
    [t('marketSupport.confirm.availabilityWindow'), formatAvailabilityWindow(draft.availabilityWindow, i18n.language)],
    [t('marketSupport.confirm.quantity'), `${draft.quantityMt.toLocaleString(i18n.language)} MT`],
    [t('marketSupport.confirm.price'), `$${draft.pricePerMtUsd.toFixed(2)}/MT`],
    [t('marketSupport.confirm.expiry'), formatOrderExpiry(draft.expiresAt, i18n.language, t('marketSupport.confirm.goodTillCancelled'), true)],
    ...(draft.side === 'ASK' && !draft.fameTerms && !draft.lngTerms ? [
      [t('marketSupport.confirm.certification'), draft.certificationScheme],
      [t('marketSupport.confirm.specification'), draft.specificationStandard],
      [t('marketSupport.confirm.msds'), t(draft.msdsAvailable ? 'status.available' : 'status.notAvailable')],
      [t('marketSupport.confirm.carbonIntensity'), draft.carbonIntensity == null ? rfq('notSupplied') : `${draft.carbonIntensity} gCO₂e/MJ${draft.carbonIntensityMethod ? ` · ${draft.carbonIntensityMethod}` : ''}`],
      [t('marketSupport.confirm.feedstock'), draft.feedstock],
      [t('marketSupport.confirm.origin'), draft.origin],
    ] : []),
  ];

  return (
    <ConfirmModal
      isOpen
      onClose={onBack}
      onConfirm={submit}
      title={t('marketSupport.confirm.title')}
      message={t('marketSupport.confirm.message', { side: sideLabel, organization: organizationName })}
      confirmText={t('marketSupport.confirm.submit', { side: sideLabel })}
      cancelText={t('marketSupport.confirm.back')}
      variant="warning"
      confirmDisabled={!valid}
      confirmDisabledReason={complete ? '' : t('marketSupport.confirm.missing')}
      maxWidth="lg"
      compact
    >
      <div className="mb-4 mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-950 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-100">
        <p className="text-sm font-bold">{t('marketSupport.confirm.frozenTerms')}</p>
        <dl className="mt-2.5 grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
          {summaryRows.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[10px] font-bold uppercase tracking-wide opacity-70">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] font-semibold leading-4">{value}</dd>
            </div>
          ))}
        </dl>
        {draft.fameTerms && <div className="mt-4 border-t border-amber-200 pt-4 dark:border-amber-700/50"><FameOrderTermsDetails terms={draft.fameTerms} /></div>}
        {draft.lngTerms && <div className="mt-4 border-t border-amber-200 pt-4 dark:border-amber-700/50"><LngOrderTermsDetails terms={draft.lngTerms} /></div>}
      </div>
      <div className="space-y-3.5">
        <label className="block text-xs font-bold uppercase text-slate-500">
          {t('marketSupport.confirm.externalReference')}
          <input ref={referenceRef} aria-label={t('marketSupport.confirm.externalReference')} value={externalReference} onChange={(event) => setExternalReference(event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm normal-case dark:border-slate-600 dark:bg-slate-900 dark:text-white" />
        </label>
        <label className="block text-xs font-bold uppercase text-slate-500">
          {t('marketSupport.confirm.instructionTime')}
          <input type="datetime-local" aria-label={t('marketSupport.confirm.instructionTime')} max={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)} value={instructionTime} onChange={(event) => setInstructionTime(event.target.value)} className="mt-1.5 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm normal-case dark:border-slate-600 dark:bg-slate-900 dark:text-white" />
        </label>
        <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/60">
          <label className="flex items-start gap-2 text-sm leading-5 text-slate-700 dark:text-slate-200"><input type="checkbox" aria-label={t('marketSupport.confirm.exactTerms')} checked={exactTerms} onChange={(event) => setExactTerms(event.target.checked)} className="mt-0.5" /> {t('marketSupport.confirm.exactTerms')}</label>
          <label className="flex items-start gap-2 text-sm leading-5 text-slate-700 dark:text-slate-200"><input type="checkbox" aria-label={t('marketSupport.confirm.standingOrder')} checked={standingOrder} onChange={(event) => setStandingOrder(event.target.checked)} className="mt-0.5" /> {t('marketSupport.confirm.standingOrder')}</label>
        </div>
      </div>
    </ConfirmModal>
  );
};
