import React, { useState } from 'react';
import { Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CompliantCostArtifact, CompliantCostAssumptions } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal, formatUsdDifference } from '../../format';
import { useDeskActions } from '../DeskActionsContext';
import { useFieldProblem } from '../fieldProblem';
import { ProcurementPlanPanel } from './ProcurementPlanPanel';
import {
  ArtifactFrame,
  ProvenanceBadge,
  TermList,
  cellClass,
  headerCellClass,
  numberCellClass,
  primaryButtonClass,
  secondaryButtonClass,
  tableClass,
} from './cardParts';

const POSITIVE_DECIMAL = /^\d+(\.\d+)?$/;

interface AssumptionDraft {
  vesselName: string;
  fromPort: string;
  toPort: string;
  etsPrice: string;
  eurToUsd: string;
}

const draftFrom = (assumptions: CompliantCostAssumptions): AssumptionDraft => ({
  vesselName: assumptions.vessel_name ?? '',
  fromPort: assumptions.from_port,
  toPort: assumptions.to_port,
  etsPrice: assumptions.ets_price_eur_per_tonne,
  eurToUsd: assumptions.eur_to_usd,
});

/** The first field that a recalculation cannot use, or null. */
function invalidField(draft: AssumptionDraft): keyof AssumptionDraft | null {
  if (draft.fromPort.trim() === '') return 'fromPort';
  if (draft.toPort.trim() === '') return 'toPort';
  if (!POSITIVE_DECIMAL.test(draft.etsPrice.trim())) return 'etsPrice';
  if (!POSITIVE_DECIMAL.test(draft.eurToUsd.trim())) return 'eurToUsd';
  return null;
}

const inputClass = 'mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm '
  + 'dark:border-slate-600 dark:bg-slate-950';

/**
 * Total compliant cost per delivery point: fuel price plus EU ETS cost plus the
 * FuelEU delta. Editing an assumption asks the Desk to recalculate; the client
 * does no arithmetic of its own.
 */
export const CompliantCostCard: React.FC<{ artifact: CompliantCostArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { sendText, sending } = useDeskActions();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AssumptionDraft>(() => draftFrom(artifact.assumptions));
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof AssumptionDraft>();
  const { assumptions, recommendation } = artifact;
  const product = formatMarketProduct(artifact.market_product);

  const updateDraft = (field: keyof AssumptionDraft) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: event.target.value }));
  };

  const recalculate = async (selected: AssumptionDraft, splitFee?: string) => {
    if (invalidField(selected)) return;
    const vessel = selected.vesselName.trim() || t('compliant.noVessel');
    const message = t('compliant.requeryMessage', {
      product,
      window: artifact.availability_window,
      quantity: artifact.quantity_mt,
      vessel,
      from: selected.fromPort.trim(),
      to: selected.toPort.trim(),
      ets: selected.etsPrice.trim(),
      fx: selected.eurToUsd.trim(),
    });
    const additions = recommendation && [
      recommendation.delivery_on && t('procurement.refreshDate', { date: recommendation.delivery_on }),
      recommendation.specification && t('procurement.refreshSpec', { spec: recommendation.specification }),
      recommendation.max_quote_age_minutes != null && t('procurement.refreshAge', { age: recommendation.max_quote_age_minutes }),
      recommendation.allow_split && t('procurement.refreshFloor', { value: recommendation.min_net_savings_usd }),
      (splitFee ?? recommendation.split_delivery_usd) != null
        && t('procurement.refreshFee', { value: splitFee ?? recommendation.split_delivery_usd }),
    ].filter(Boolean).join(' ');
    const constraints = recommendation ? t('procurement.refreshConstraints', {
      points: recommendation.searched_points.join(', '),
      split: String(recommendation.allow_split),
      additions,
    }) : '';
    const sent = await sendText(constraints ? `${message} ${constraints}` : message);
    if (sent) setEditing(false);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const field = invalidField(draft);
    setProblem(field && { field, key: 'compliant.errors.assumptions' });
    if (!field) void recalculate(draft);
  };

  const fields: Array<{ field: keyof AssumptionDraft; label: string; inputMode?: 'decimal' }> = [
    { field: 'vesselName', label: t('compliant.assumptions.vessel') },
    { field: 'fromPort', label: t('compliant.assumptions.from') },
    { field: 'toPort', label: t('compliant.assumptions.to') },
    { field: 'etsPrice', label: t('compliant.assumptions.etsPrice'), inputMode: 'decimal' },
    { field: 'eurToUsd', label: t('compliant.assumptions.eurToUsd'), inputMode: 'decimal' },
  ];

  return (
    <ArtifactFrame
      testId="artifact-compliant-cost"
      title={t('compliant.title')}
      subtitle={t('compliant.subtitle', {
        product,
        window: artifact.availability_window,
        quantity: formatDecimal(artifact.quantity_mt),
      })}
    >
      {recommendation && (
        <ProcurementPlanPanel artifact={artifact} plan={recommendation} refresh={(fee) => recalculate(draftFrom(assumptions), fee)} />
      )}
      <div className="mb-3 rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60">
        <div className="mb-1 flex items-center justify-between">
          <h4 className="text-xs font-semibold">{t('compliant.assumptions.title')}</h4>
          {!editing && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline
                dark:text-sky-300"
              onClick={() => setEditing(true)}
            >
              <Pencil aria-hidden="true" className="h-3 w-3" />
              {t('compliant.edit')}
            </button>
          )}
        </div>
        {editing ? (
          <form ref={formRef} data-desk-busy onSubmit={submit} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {fields.map(({ field, label, inputMode }) => (
              <div key={field}>
                <label className="text-xs text-slate-600 dark:text-slate-300">
                  {label}
                  <input
                    className={inputClass}
                    value={draft[field]}
                    inputMode={inputMode}
                    onChange={updateDraft(field)}
                    {...invalidProps(field)}
                  />
                </label>
                {problemText(field)}
              </div>
            ))}
            <div className="flex items-end justify-end gap-2 sm:col-span-2">
              <button type="button" className={secondaryButtonClass} onClick={() => {
                setProblem(null);
                setEditing(false);
              }}>
                {t('actions.cancel')}
              </button>
              <button type="submit" className={primaryButtonClass} disabled={sending}>
                {t('compliant.recalculate')}
              </button>
            </div>
          </form>
        ) : (
          <TermList
            terms={[
              { label: t('compliant.assumptions.vessel'), value: assumptions.vessel_name || t('compliant.noVessel') },
              { label: t('compliant.assumptions.route'), value: `${assumptions.from_port} → ${assumptions.to_port}` },
              { label: t('compliant.assumptions.year'), value: assumptions.reporting_year },
              {
                label: t('compliant.assumptions.etsPrice'),
                value: `€${formatDecimal(assumptions.ets_price_eur_per_tonne)}`,
              },
              { label: t('compliant.assumptions.eurToUsd'), value: assumptions.eur_to_usd },
              { label: t('compliant.assumptions.target'), value: assumptions.fueleu_target_gco2_mj },
            ]}
          />
        )}
      </div>
      <div className="overflow-x-auto fade-edges-x">
        <table className={tableClass}>
          <thead>
            <tr>
              <th scope="col" className={headerCellClass}>{t('compliant.columns.rank')}</th>
              <th scope="col" className={headerCellClass}>{t('compliant.columns.point')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('compliant.columns.fuel')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('compliant.columns.ets')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('compliant.columns.fueleu')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('compliant.columns.total')}</th>
              <th scope="col" className={`${headerCellClass} text-right`}>{t('compliant.columns.voyage')}</th>
              <th scope="col" className={headerCellClass}>{t('compliant.columns.source')}</th>
            </tr>
          </thead>
          <tbody>
            {artifact.options.map((option) => (
              <tr
                key={`${option.rank}-${option.delivery_point}`}
                className={!recommendation && option.rank === 1 ? 'bg-emerald-50 dark:bg-emerald-950/40' : undefined}
              >
                <td className={cellClass}>{option.rank}</td>
                <td className={cellClass}>
                  <span className="font-medium">{option.delivery_point}</span>
                  <span className="block text-[10px] text-slate-500 dark:text-slate-400">{option.reason}</span>
                  {option.covers_requested_quantity === false && option.available_quantity_mt && (
                    <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium
                      text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                      {t('compliant.partialCoverage', {
                        available: formatDecimal(option.available_quantity_mt),
                        requested: formatDecimal(artifact.quantity_mt),
                      })}
                    </span>
                  )}
                  {!option.executable && (
                    <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                      {t('offers.notExecutable')}
                    </span>
                  )}
                </td>
                <td className={numberCellClass}>{formatUsdDecimal(option.fuel_price_usd_per_mt)}</td>
                <td className={numberCellClass}>{formatUsdDecimal(option.ets_cost_usd_per_mt)}</td>
                <td className={numberCellClass}>{formatUsdDifference(option.fueleu_delta_usd_per_mt)}</td>
                <td className={`${numberCellClass} font-semibold`}>
                  {formatUsdDecimal(option.total_compliant_usd_per_mt)}
                </td>
                <td className={numberCellClass}>{option.covers_requested_quantity === false
                  ? '—' : formatUsdDecimal(option.total_voyage_compliant_usd)}</td>
                <td className={cellClass}><ProvenanceBadge provenance={option.provenance} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ArtifactFrame>
  );
};
