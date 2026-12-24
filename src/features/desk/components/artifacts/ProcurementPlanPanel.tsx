import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CompliantCostArtifact, ProcurementPlan } from '../../api/deskTypes';
import { formatDecimal, formatUsdDecimal, formatUsdDifference } from '../../format';
import { useDeskActions } from '../DeskActionsContext';
import { VelaFold } from '../VelaFold';
import { useFieldProblem } from '../fieldProblem';
import { primaryButtonClass, secondaryButtonClass } from './cardParts';

const usd = (amount: string | null) => (amount === null ? '—' : formatUsdDecimal(amount));

export const ProcurementPlanPanel: React.FC<{
  artifact: CompliantCostArtifact;
  plan: ProcurementPlan;
  refresh: (fee?: string) => Promise<void>;
}> = ({ artifact, plan, refresh }) => {
  const { t, i18n } = useTranslation('desk');
  const { prepareReviewBid, sending } = useDeskActions();
  const [clock, setClock] = React.useState(Date.now);
  const [requested, setRequested] = React.useState(false);
  const [splitFee, setSplitFee] = React.useState(plan.split_delivery_usd ?? '');
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<'fee'>();
  const verifiedFee = splitFee.trim();
  const validFee = /^\d+(\.\d{1,2})?$/.test(verifiedFee) && Number(verifiedFee) <= 1_000_000;
  const showSplitFee = plan.allow_split && (plan.max_split_delivery_for_savings_usd !== null
    || plan.split_delivery_usd !== null || plan.reason === 'split_charges_unknown');
  const reviewBy = Date.parse(plan.review_by);
  const stale = !Number.isFinite(reviewBy) || clock >= reviewBy;
  React.useEffect(() => {
    if (!Number.isFinite(reviewBy)) return;
    const wait = reviewBy - Date.now();
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setClock(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [reviewBy]);
  const observedAt = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(plan.observed_at));
  const canReview = !stale && plan.action !== 'wait' && plan.can_prepare_bid && prepareReviewBid;
  const requestReview = async () => {
    if (!canReview || requested || Date.now() >= reviewBy) return;
    const sent = await prepareReviewBid(artifact.artifact_id);
    if (sent) setRequested(true);
  };

  return (
    <section className="mb-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60"
      aria-label={t('procurement.label')} data-testid="desk-procurement-plan">
      {!stale && (
        <p className="flex items-center gap-1 text-[11px] font-semibold text-[#4248A6]
          dark:text-[#b4b9ff] dark:[--vela-fold-main:#b4b9ff] dark:[--vela-fold-secondary:#91dcc9]">
          <VelaFold className="h-3.5 w-3.5 shrink-0" />
          {t('vela.suggests')}
        </p>
      )}
      <h4 className="text-sm font-semibold">{t(stale ? 'procurement.stale' : 'procurement.actions.' + plan.action)}</h4>
      <p className="text-xs">
        {t('procurement.reasons.' + plan.reason, {
          quantity: formatDecimal(artifact.quantity_mt),
          covered: formatDecimal(plan.max_covered_mt),
          point: plan.legs[0]?.delivery_point ?? '',
        })}
      </p>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {t('procurement.checked', { observed: observedAt, points: plan.searched_points.join(', ') || '—' })}
      </p>
      {(plan.delivery_on || plan.specification || plan.max_quote_age_minutes != null) && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {plan.delivery_on && <li>{t('procurement.delivery', { value: plan.delivery_on })}</li>}
          {plan.specification && <li>{t('procurement.specification', { value: plan.specification })}</li>}
          {plan.max_quote_age_minutes != null && <li>{t('procurement.quoteAge', { value: plan.max_quote_age_minutes })}</li>}
        </ul>
      )}
      {plan.legs.length > 0 && (
        <>
          <ul className="space-y-1 text-xs">
            {plan.legs.map((leg) => (
              <li key={leg.offer_id}>{t('procurement.leg', {
                point: leg.delivery_point,
                size: formatDecimal(leg.size_mt),
                price: formatUsdDecimal(leg.ask_usd_per_mt),
                compliant: formatUsdDecimal(leg.estimated_compliant_usd_per_mt),
              })}</li>
            ))}
          </ul>
          <p className="text-xs font-medium">{t('procurement.total', {
            compliant: usd(plan.estimated_total_compliant_usd), fuel: usd(plan.estimated_total_fuel_usd),
          })}</p>
          <p className="text-xs text-slate-600 dark:text-slate-300">{t('procurement.disclosure')}</p>
          {!plan.can_prepare_bid && <p className="text-xs">{t('procurement.manualReview')}</p>}
        </>
      )}
      {plan.considered_split_net_savings_usd !== null && (
        <p className="text-xs">{t('procurement.netSavings', {
          net: formatUsdDifference(plan.considered_split_net_savings_usd), floor: formatUsdDecimal(plan.min_net_savings_usd),
        })}</p>
      )}
      {plan.split_delivery_usd === null && plan.max_split_delivery_for_savings_usd !== null && (
        <p className="text-xs">{t('procurement.breakEven', {
          max: formatUsdDecimal(plan.max_split_delivery_for_savings_usd), floor: formatUsdDecimal(plan.min_net_savings_usd),
        })}</p>
      )}
      {showSplitFee && (
        <form ref={formRef} onSubmit={(event) => {
          event.preventDefault();
          if (validFee) void refresh(verifiedFee);
          else setProblem({ field: 'fee', key: 'procurement.badSavings' });
        }}>
          <div className="flex items-end gap-2">
            <label className="text-xs">{t('procurement.fee')}
              <input inputMode="decimal" className="mt-1 block max-w-full rounded border border-slate-300 px-2 py-1 dark:bg-slate-900"
                value={splitFee} onChange={(event) => {
                  setProblem(null);
                  setSplitFee(event.target.value);
                }} {...invalidProps('fee')} />
            </label>
            <button type="submit" className={secondaryButtonClass} disabled={sending}>
              {t('procurement.checkFees')}
            </button>
          </div>
          {problemText('fee')}
        </form>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButtonClass} disabled={sending} onClick={() => void refresh()}>
          {t('procurement.refresh')}
        </button>
        {canReview && (
          <button type="button" className={primaryButtonClass} disabled={sending || requested}
            onClick={() => void requestReview()}>
            {t('procurement.prepare')}
          </button>
        )}
      </div>
    </section>
  );
};
