import React from 'react';
import { useTranslation } from 'react-i18next';
import type { CompliantCostArtifact, ProcurementPlan } from '../../api/deskTypes';
import { compareDecimals, formatDecimal, formatUsdDecimal, formatUsdDifference } from '../../format';
import { useCostActions } from '../DeskActionsContext';
import { coversRequest, hasBidTerms, reviewDeadline, validFee } from './procurementPlan';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { useFieldProblem } from '../fieldProblem';
import { primaryButtonClass, secondaryButtonClass } from './cardParts';

const usd = (amount: string | null) => (amount === null ? '—' : formatUsdDecimal(amount));

export const ProcurementPlanPanel: React.FC<{
  artifact: CompliantCostArtifact;
  plan: ProcurementPlan;
  editing: boolean;
  refresh?: (fee?: string) => Promise<boolean>;
}> = ({ artifact, plan, refresh, editing }) => {
  const { t, i18n } = useTranslation('desk');
  const actions = useCostActions();
  const [clock, setClock] = React.useState(Date.now);
  const [requested, setRequested] = React.useState(false);
  const [working, setWorking] = React.useState(false);
  const [splitFee, setSplitFee] = React.useState(plan.split_delivery_usd ?? '');
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<'fee'>();
  const verifiedFee = splitFee.trim();
  const editingFee = verifiedFee !== (plan.split_delivery_usd ?? '');
  const showSplitFee = plan.allow_split && (plan.max_split_delivery_for_savings_usd != null
    || plan.split_delivery_usd != null || plan.reason === 'split_charges_unknown');
  const reviewBy = reviewDeadline(plan);
  const observed = Date.parse(plan.observed_at);
  const stale = clock >= reviewBy || clock < observed;
  React.useEffect(() => {
    if (stale) return;
    const update = () => setClock(Date.now());
    const timer = window.setTimeout(update, Math.min(2_000_000_000, Math.max(0, reviewBy - Date.now())));
    window.addEventListener('pageshow', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [clock, reviewBy, stale]);
  const observedAt = Number.isFinite(observed) ? new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC',
  }).format(observed) : '—';
  const covered = coversRequest(plan, artifact.quantity_mt);
  const invalid = plan.action !== 'wait' && !covered;
  const review = !stale && covered && hasBidTerms(plan) && actions?.canReviewPlan?.(artifact.artifact_id) !== false
    && actions?.prepareReviewBid;
  const busy = working || editing || actions?.sending;
  const requestReview = async () => {
    if (!review || requested || busy || editingFee) return;
    const now = Date.now();
    if (now >= reviewBy || now < observed) {
      setClock(now);
      return;
    }
    setWorking(true);
    try {
      if (await review(artifact.artifact_id)) setRequested(true);
    } finally {
      setWorking(false);
    }
  };

  const compareFee = async () => {
    if (!refresh || busy) return;
    if (!validFee(verifiedFee)) {
      setProblem({ field: 'fee', key: 'procurement.badSavings' });
      return;
    }
    setWorking(true);
    try {
      if (await refresh(verifiedFee)) {
        // The comparison will arrive as a new card. Keep this one tied to its saved charge.
        setSplitFee(plan.split_delivery_usd ?? '');
        setRequested(true);
      }
    } finally {
      setWorking(false);
    }
  };

  const point = !invalid && plan.legs[0]?.delivery_point;
  const split = plan.action === 'review_split';
  const showFuel = plan.estimated_total_fuel_usd != null && plan.estimated_total_compliant_usd != null
    && compareDecimals(plan.estimated_total_fuel_usd, plan.estimated_total_compliant_usd) !== 0;
  const otherPorts = plan.searched_points.some(port => port !== artifact.assumptions.from_port);
  const budget = plan.port_comparison;
  const showBudget = budget && !split && point && point !== budget.origin
    && budget.origin === artifact.assumptions.from_port && plan.searched_points.includes(budget.origin);
  const terms = [point, formatMarketProduct(artifact.market_product), artifact.availability_window,
    plan.delivery_on, plan.specification].filter(Boolean).join(' · ');

  return (
    <section className="desk-plan-quote space-y-2 text-sm"
      aria-label={t('procurement.label')} data-testid="desk-procurement-plan" data-desk-plan={artifact.artifact_id}
      tabIndex={-1} data-desk-busy={working || undefined}>
      <h3 className="font-semibold">{terms}</h3>
      {stale || invalid ? (
        <p>{t(stale ? 'procurement.stale' : 'procurement.incomplete')}</p>
      ) : covered ? (
        <>
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong className="text-2xl font-semibold tracking-tight">{usd(plan.estimated_total_compliant_usd)}</strong>
            <small>{t('procurement.total')}</small>
          </p>
          {split && <p>{t('procurement.reasons.' + plan.reason, {
            quantity: formatDecimal(artifact.quantity_mt),
          })}</p>}
          <ul className="space-y-0.5">
            {plan.legs.map(leg => (
              <li key={leg.offer_id}>
                {t('procurement.leg', { size: formatDecimal(leg.size_mt), price: formatUsdDecimal(leg.ask_usd_per_mt) })}
                {compareDecimals(leg.estimated_compliant_usd_per_mt, leg.ask_usd_per_mt) !== 0 && (
                  <small> · {t('procurement.adjusted', { price: formatUsdDecimal(leg.estimated_compliant_usd_per_mt) })}</small>
                )}
              </li>
            ))}
          </ul>
          {showFuel && <p>{t('procurement.fuel', { amount: usd(plan.estimated_total_fuel_usd) })}</p>}
          {split && <p>{t('procurement.includesFee', { amount: usd(plan.split_delivery_usd) })}</p>}
          {plan.reason === 'split_for_coverage' && compareDecimals(plan.min_net_savings_usd, '0') === 1 && (
            <p>{t('procurement.unverifiedSavings', { floor: formatUsdDecimal(plan.min_net_savings_usd) })}</p>
          )}
          {showBudget ? (
            <p>{t(budget.break_even_usd ? 'procurement.extraBelow' : 'procurement.extraUpTo', {
              port: budget.origin, base: usd(budget.origin_total_usd), amount: usd(budget.break_even_usd ?? budget.max_extra_usd),
            })}</p>
          ) : otherPorts && <p>{t('procurement.detour')}</p>}
          <p>{t(hasBidTerms(plan) ? 'procurement.disclosure' : 'procurement.manualReview')}</p>
        </>
      ) : (
        <p>{t('procurement.reasons.' + plan.reason, {
          quantity: formatDecimal(artifact.quantity_mt), covered: formatDecimal(plan.max_covered_mt),
        })}</p>
      )}
      <small className="block">
        {t('procurement.checked', { observed: observedAt })}
        {(!point || plan.searched_points.length > 1) && ' · ' + plan.searched_points.join(', ')}
        {plan.max_quote_age_minutes != null && ' · ' + t('procurement.quoteAge', { value: plan.max_quote_age_minutes })}
      </small>
      {!stale && !invalid && plan.considered_split_net_savings_usd != null && (
        <p>{t('procurement.netSavings', {
          net: formatUsdDifference(plan.considered_split_net_savings_usd), floor: formatUsdDecimal(plan.min_net_savings_usd),
        })}</p>
      )}
      {!stale && !invalid && plan.split_delivery_usd == null && plan.max_split_delivery_for_savings_usd != null && (
        <p>{t('procurement.breakEven', {
          max: formatUsdDecimal(plan.max_split_delivery_for_savings_usd), floor: formatUsdDecimal(plan.min_net_savings_usd),
        })}</p>
      )}
      {refresh && showSplitFee && (
        <details className="desk-plan-fee" onToggle={event => {
          if (!event.currentTarget.open) {
            setSplitFee(plan.split_delivery_usd ?? '');
            setProblem(null);
          }
        }}>
          <summary>{t('procurement.changeFee')}</summary>
          <form ref={formRef} data-desk-busy={editingFee || undefined} onSubmit={(event) => {
            event.preventDefault();
            void compareFee();
          }}>
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-auto text-sm">{t('procurement.fee')}
                <input inputMode="decimal" className="mt-1 block min-h-10 w-full rounded border border-slate-300 px-2 py-1 dark:bg-slate-900"
                  value={splitFee} disabled={busy} onChange={(event) => {
                    setProblem(null);
                    setSplitFee(event.target.value);
                  }} {...invalidProps('fee')} />
              </label>
              <button type="submit" className={secondaryButtonClass} disabled={busy}>
                {t('procurement.checkFees')}
              </button>
            </div>
            {problemText('fee')}
          </form>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {review && (
          <button type="button" data-review-plan={artifact.artifact_id} className={primaryButtonClass} disabled={busy || requested || editingFee}
            onClick={() => void requestReview()}>
            {t('procurement.prepare')}
          </button>
        )}
        {refresh && (
          <button type="button" data-refresh-plan="" className="desk-market-question disabled:opacity-50"
            disabled={busy || editingFee} onClick={() => void refresh()}>
            {t('procurement.refresh')}
          </button>
        )}
      </div>
    </section>
  );
};
