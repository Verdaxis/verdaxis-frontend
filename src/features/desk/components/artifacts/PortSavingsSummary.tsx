import React from 'react';
import { Trans, useTranslation } from 'react-i18next';
import type { PortBaseline, PortComparisonEvidence, PortVoyage } from '../../api/portComparison';
import { compactMoney, compareDecimals, formatDecimal, formatUsdDecimal, sumDecimals } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { relatedBookingLabel } from '../voyages/bookingTime';

/** A crossing is an observation, not a fill. The seller quotes and the
 * booking window can close independently of this one-shot alert. */
function VoyageSavings({ evidence, voyage, history, change }: {
  evidence: PortComparisonEvidence; voyage: PortVoyage; history?: 'reviewed' | 'updated'; change: string;
}) {
  const { t, i18n } = useTranslation('desk');
  const { result, terms, as_of, planned, alternate } = evidence;
  const observed = Date.parse(as_of);
  const offersEnd = planned && alternate
    ? Math.min(Date.parse(planned.expires_at), Date.parse(alternate.expires_at)) : 0;
  const cutoff = Date.parse(voyage.cutoff_at);
  const until = Math.min(offersEnd, cutoff);
  const started = useDeadlinePassed(history ? undefined : observed);
  const ended = useDeadlinePassed(history ? undefined : until);
  const goal = terms.min_net_savings_usd;
  if (!result || !goal) return null;
  const current = !history && started && !ended;
  const exact = compareDecimals(result.net_savings_usd, goal) === 0;
  const timing = history === 'reviewed' ? t('portVoyage.reviewed', { quantity: formatDecimal(terms.quantity_mt) })
    : history === 'updated' ? t('portVoyage.updated')
    : !started ? t('portVoyage.recorded')
      : ended ? t(cutoff <= offersEnd ? 'portVoyage.closed' : 'portVoyage.lapsed')
        : t(cutoff <= offersEnd ? 'portVoyage.cutoff' : 'portVoyage.valid', {
          time: relatedBookingLabel(new Date(until).toISOString(), as_of, voyage.timezone, i18n.language, true, observed),
        });
  return <>
    <p>
      <Trans ns="desk" i18nKey={current ? 'portVoyage.estimate' : 'portVoyage.crossed'}
        components={{
          vessel: <bdi>{voyage.vessel}</bdi>, planned: <bdi>{terms.planned_port}</bdi>,
          alternate: <bdi>{terms.alternate_port}</bdi>, amount: <strong>{formatUsdDecimal(result.net_savings_usd)}</strong>,
        }} />
    </p>
    <p className="mt-1 text-sm">{t(exact ? 'portVoyage.exact' : 'portVoyage.above', {
      goal: formatUsdDecimal(goal),
    })}{change && <> {change}</>}</p>
    <p className="text-sm text-[var(--desk-muted)] tabular-nums" data-testid="port-savings-validity">{timing}</p>
  </>;
}

/** Describe a single price only if the other one stayed still. Otherwise
 * compare the change in the two asks' gap, not one port's partial effect. */
export function PortSavingsSummary({ evidence, baseline, voyage, history }: {
  evidence: PortComparisonEvidence; baseline?: PortBaseline; voyage?: PortVoyage; history?: 'reviewed' | 'updated';
}) {
  const { t } = useTranslation('desk');
  const { terms, result } = evidence;
  const goal = terms.min_net_savings_usd;
  if (!result || !goal) return null;
  const planned = terms.planned_port;
  const alternate = terms.alternate_port;
  let change = '';
  let mentioned: 'planned' | 'alternate' | undefined;
  if (baseline && evidence.planned && evidence.alternate) {
    const before = baseline.planned_ask_usd_per_mt;
    const other = baseline.alternate_ask_usd_per_mt;
    if (before && other) {
      const now = evidence.planned.ask_usd_per_mt;
      const current = evidence.alternate.ask_usd_per_mt;
      const shift = sumDecimals([now, '-' + before, other, '-' + current]);
      if (shift && compareDecimals(shift, '0') === 1) {
        const amount = formatUsdDecimal(compactMoney(shift));
        if (compareDecimals(current, other) === 0) {
          change = t('portSavings.rose', { planned, amount });
          mentioned = 'planned';
        } else {
          change = t(compareDecimals(now, before) === 0 ? 'portSavings.fell' : 'portSavings.gap',
            { alternate, amount });
          mentioned = 'alternate';
        }
      }
    } else {
      const quantity = formatDecimal(terms.quantity_mt);
      if (!before && !other) change = t('portSavings.bothCovered', { quantity });
      else {
        mentioned = before ? 'alternate' : 'planned';
        change = t('portSavings.covered', { port: before ? alternate : planned, quantity });
      }
    }
  }
  if (voyage) return <VoyageSavings evidence={evidence} voyage={voyage} change={change} history={history} />;
  const target = compareDecimals(result.net_savings_usd, goal) === 0 ? t('portSavings.exact')
    : t('portSavings.above', { goal: formatUsdDecimal(goal) });
  const line = mentioned === 'planned' ? 'portSavings.fromPlanned'
    : mentioned === 'alternate' ? 'portSavings.toAlternate' : 'portSavings.crossed';
  return <p>{change && <>{change} </>}{t(line, {
    planned, alternate, amount: formatUsdDecimal(result.net_savings_usd), target,
  })}</p>;
}
