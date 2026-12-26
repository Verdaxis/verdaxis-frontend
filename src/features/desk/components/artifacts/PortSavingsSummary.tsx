import React from 'react';
import { useTranslation } from 'react-i18next';
import type { PortBaseline, PortComparisonEvidence, PortVoyage } from '../../api/portComparison';
import { compactMoney, compareDecimals, formatDecimal, formatUsdDecimal, sumDecimals } from '../../format';

/** Describe a single price only if the other one stayed still. Otherwise
 * compare the change in the two asks' gap, not one port's partial effect. */
export function PortSavingsSummary({ evidence, baseline, voyage }: {
  evidence: PortComparisonEvidence; baseline?: PortBaseline; voyage?: PortVoyage;
}) {
  const { t } = useTranslation('desk');
  const { terms, result } = evidence;
  const goal = terms.min_net_savings_usd;
  if (!result || !goal) return null;
  const planned = terms.planned_port;
  const alternate = terms.alternate_port;
  const target = compareDecimals(result.net_savings_usd, goal) === 0 ? t('portSavings.exact')
    : t('portSavings.above', { goal: formatUsdDecimal(goal) });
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
  if (voyage) return <p>{t('portVoyage.crossed', {
    planned, alternate, amount: formatUsdDecimal(result.net_savings_usd), target, vessel: voyage.vessel, nest: false,
  })}{change && <> {change}</>}</p>;
  const line = mentioned === 'planned' ? 'portSavings.fromPlanned'
    : mentioned === 'alternate' ? 'portSavings.toAlternate' : 'portSavings.crossed';
  return <p>{change && <>{change} </>}{t(line, {
    planned, alternate, amount: formatUsdDecimal(result.net_savings_usd), target,
  })}</p>;
}
