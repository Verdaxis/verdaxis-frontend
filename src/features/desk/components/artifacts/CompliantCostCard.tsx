import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { positiveAmount } from '../../api/alertPrice';
import type { CompliantCostArtifact, CompliantCostAssumptions } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDecimal, formatUsdDecimal, formatUsdDifference } from '../../format';
import { useCostActions } from '../DeskActionsContext';
import { CostAssumptions, costPort, isCostAmount, isCostName } from './CostAssumptions';
import { ProcurementPlanPanel } from './ProcurementPlanPanel';
import { isPartialOption, validFee } from './procurementPlan';
import { marketTerms, MarketQuestion } from './MarketQuestion';
import { ArtifactFrame, ProvenanceBadge, TermList, cellClass, headerCellClass, numberCellClass, tableClass } from './cardParts';

export const CompliantCostCard: React.FC<{ artifact: CompliantCostArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const actions = useCostActions();
  const [editing, setEditing] = useState(false);
  const [opened, setOpened] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const { assumptions, recommendation: plan, quantity_mt: quantity } = artifact;
  const product = formatMarketProduct(artifact.market_product);
  const market = marketTerms(artifact.market_product, artifact.availability_window,
    plan?.searched_points ?? artifact.options.map(option => option.delivery_point));

  // Reuse only structured terms in a new turn. Keep the complete search,
  // even ports that returned no quotes. Never include a supplier's commentary.
  function question(a: CompliantCostAssumptions, fee?: string) {
    const from = costPort(a.from_port);
    const to = costPort(a.to_port);
    if (!market || !positiveAmount(quantity) || !Number.isSafeInteger(a.reporting_year)
      || !isCostAmount(a.eur_to_usd) || !isCostAmount(a.ets_price_eur_per_tonne)
      || !isCostAmount(a.fueleu_target_gco2_mj) || !from || !to
      || (a.vessel_name && !isCostName(a.vessel_name))) return;
    const route = t(a.vessel_name ? 'marketChat.vesselRoute' : 'marketChat.route', {
      vessel: a.vessel_name, from, to,
    });
    const message = t('marketChat.cost', {
      ...market, quantity, route, year: a.reporting_year, target: a.fueleu_target_gco2_mj,
      ets: a.ets_price_eur_per_tonne, fx: a.eur_to_usd,
    });
    if (!plan) return message;
    const charge = fee ?? plan.split_delivery_usd;
    if ((plan.delivery_on && !/^\d{4}-\d{2}-\d{2}$/.test(plan.delivery_on))
      || (plan.specification && (!/^[\p{L}\p{N} .%/()_:-]{1,120}$/u.test(plan.specification)
        || /(?:^|\D):|:(?:\D|$)/.test(plan.specification)))
      || (plan.max_quote_age_minutes != null && (!Number.isSafeInteger(plan.max_quote_age_minutes)
        || plan.max_quote_age_minutes < 1 || plan.max_quote_age_minutes > 10_080))
      || (plan.allow_split && !validFee(plan.min_net_savings_usd))
      || (charge != null && !validFee(charge))) return;
    return [
      message,
      t(plan.allow_split ? 'procurement.splitAllowed' : 'procurement.singleOnly'),
      plan.delivery_on && t('procurement.refreshDate', { date: plan.delivery_on }),
      plan.specification && t('procurement.refreshSpec', { spec: plan.specification }),
      plan.max_quote_age_minutes != null && t('procurement.refreshAge', { age: plan.max_quote_age_minutes }),
      plan.allow_split && t('procurement.refreshFloor', { value: plan.min_net_savings_usd }),
      plan.allow_split && charge != null && t('procurement.refreshFee', { value: charge }),
    ].filter(Boolean).join(' ');
  }

  const draft = actions && question(assumptions);
  const recalculate = async (selected: CompliantCostAssumptions, fee?: string) => {
    const message = question(selected, fee);
    if (!actions || actions.sending || !message) return false;
    const sent = await actions.sendText(message, artifact.artifact_id);
    if (sent && editing) setEditing(false);
    return sent;
  };

  // The server ranks by unit cost. For a purchase show full coverage first,
  // retaining the server's price order within each group and in older rankings.
  const options = plan && opened
    ? [...artifact.options].sort((left, right) =>
      Number(isPartialOption(left, quantity)) - Number(isPartialOption(right, quantity)))
    : artifact.options;
  // Keep unopened historical plans light. Once seen, retain the comparison
  // and any unsent cost edits when the buyer folds it away.
  const comparison = (!plan || opened) && (
    <>
      {options.length > 0 && <div className="desk-costs overflow-x-auto fade-edges-x" data-plan-costs={plan ? true : undefined}>
        <table className={tableClass}>
          <thead>
            <tr>
              {!plan && <th scope="col" className={headerCellClass}>{t('compliant.columns.rank')}</th>}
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
            {options.map((option) => {
              const available = option.available_quantity_mt;
              const partial = isPartialOption(option, quantity);
              return (
                <tr
                  key={`${option.rank}-${option.delivery_point}`}
                  className={!plan && !partial && option.rank === 1 ? 'bg-emerald-50 dark:bg-emerald-950/40' : undefined}
                >
                  {!plan && <td className={cellClass} data-rank>{option.rank}</td>}
                  <td className={cellClass}>
                    <span className="font-medium">{option.delivery_point}</span>
                    {!partial && <span className="block text-[10px] text-slate-500 dark:text-slate-400">{option.reason}</span>}
                    {partial && (
                      <span className="mt-0.5 block w-fit rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium
                        text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                        {available ? t('compliant.partialCoverage', {
                          available: formatDecimal(available), requested: formatDecimal(quantity),
                        }) : t('compliant.partialUnknown')}
                      </span>
                    )}
                    {!option.executable && (
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                        {t('offers.notExecutable')}
                      </span>
                    )}
                  </td>
                  <td data-cost={t('compliant.columns.fuel')} className={numberCellClass}>{formatUsdDecimal(option.fuel_price_usd_per_mt)}</td>
                  <td data-cost={t('compliant.columns.ets')} className={numberCellClass}>{formatUsdDecimal(option.ets_cost_usd_per_mt)}</td>
                  <td data-cost={t('compliant.columns.fueleu')} className={numberCellClass}>{formatUsdDifference(option.fueleu_delta_usd_per_mt)}</td>
                  <td data-cost={t('compliant.columns.total')} className={`${numberCellClass} font-semibold`}>
                    {formatUsdDecimal(option.total_compliant_usd_per_mt)}
                  </td>
                  <td data-cost={t('compliant.columns.voyage')} className={numberCellClass}>{partial ? '—' : formatUsdDecimal(option.total_voyage_compliant_usd)}</td>
                  <td className={cellClass}><ProvenanceBadge provenance={option.provenance} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>}
      <div className="desk-cost-actions">
        <details>
          <summary>{t('compliant.assumptions.title')}</summary>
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
        </details>
        {draft && !editing && (
          <>
            <button ref={edit} type="button" className="desk-market-question" disabled={actions.sending} onClick={() => setEditing(true)}>
              {t('compliant.edit')}
            </button>
            <MarketQuestion label={t('marketChat.changeCost')} question={draft} />
          </>
        )}
      </div>
      {actions && editing && (
        <CostAssumptions assumptions={assumptions} sending={actions.sending}
          submit={next => void recalculate(next)}
          cancel={() => {
            setEditing(false);
            requestAnimationFrame(() => edit.current?.focus());
          }} />
      )}
    </>
  );

  if (plan) {
    return (
      <section data-testid="artifact-compliant-cost" className="min-w-0 text-sm">
        <ProcurementPlanPanel key={plan.observed_at} artifact={artifact} plan={plan} editing={editing}
          refresh={draft ? fee => recalculate(assumptions, fee) : undefined} />
        <details className="desk-plan-comparison" onToggle={event => {
          if (event.currentTarget.open) setOpened(true);
        }}>
          <summary>{t(options.length ? 'procurement.compare' : 'procurement.terms')}</summary>
          {comparison}
        </details>
      </section>
    );
  }

  return (
    <ArtifactFrame testId="artifact-compliant-cost" title={t('compliant.title')}
      subtitle={t('compliant.subtitle', { product, window: artifact.availability_window, quantity: formatDecimal(quantity) })}>
      {comparison}
    </ArtifactFrame>
  );
};
