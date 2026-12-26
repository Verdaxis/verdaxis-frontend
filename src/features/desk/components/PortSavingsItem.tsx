import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../utils/marketProduct';
import type { DeskApi } from '../api/deskApi';
import { type PortSavingsTrigger, validActiveWatch } from '../api/portSavings';
import { formatDecimal, formatUsdDecimal } from '../format';
import { useDeadlinePassed } from '../hooks/useDeadlinePassed';
import { watchTime } from './artifacts/PortSavingsAction';
import { CancelAlert } from './CancelAlert';
import { bookingLabel } from './voyages/bookingTime';

/** One-shot alerts retain the original comparison's costs. Editing or
 * re-enabling a trigger would detach it from the buyer's consent. */
export function PortSavingsItem({ trigger, api, onRemoved, paused }: {
  trigger: PortSavingsTrigger;
  api: DeskApi;
  onRemoved: (id: string) => void;
  paused?: boolean;
}) {
  const { t, i18n } = useTranslation('desk');
  const valid = validActiveWatch(trigger);
  const expiry = valid ? Date.parse(trigger.expires_at) : undefined;
  const expired = useDeadlinePassed(expiry);
  if (!valid || expiry === undefined) return <li>{t('portSavings.unknown')}</li>;
  const { config: terms, voyage } = trigger;
  const values = {
    planned: terms.planned_port, alternate: terms.alternate_port,
    quantity: formatDecimal(terms.quantity_mt), product: formatMarketProduct(terms.market_product),
    goal: formatUsdDecimal(terms.min_net_savings_usd), until: watchTime(expiry, i18n.language, voyage),
    vessel: voyage?.vessel, nest: false,
  };
  return (
    <li data-testid="desk-port-savings" className="min-w-0 space-y-1 rounded-lg border border-slate-200 p-2 text-sm [overflow-wrap:anywhere] dark:border-slate-700">
      <p className="font-semibold">{voyage && <>{voyage.vessel} · </>}{t('portSavings.route', values)}</p>
      <p>{t(expired ? 'portSavings.expired' : paused ? 'portVoyage.paused' : 'portSavings.setting', values)}</p>
      <details className="desk-reply-detail">
        <summary>{t('portSavings.costs')}</summary>
        {voyage && <p>{t('portVoyage.cutoff', { time: bookingLabel(voyage.cutoff_at, voyage.timezone, i18n.language, true) })}
          {' '}{t('portVoyage.ends')}</p>}
        <p>{t('portSavings.delivery', {
          ...values, plannedFee: formatUsdDecimal(terms.planned_delivery_usd_per_mt),
          alternateFee: formatUsdDecimal(terms.alternate_delivery_usd_per_mt),
        })}</p>
        <p>{t('portComparison.deviation', {
          fuel: formatUsdDecimal(terms.extra_fuel_usd), fees: formatUsdDecimal(terms.extra_port_fees_usd),
          hours: formatDecimal(terms.extra_hours), hourly: formatUsdDecimal(terms.hourly_cost_usd),
        })}</p>
      </details>
      {!expired && <CancelAlert triggers={api.triggers} id={trigger.id}
        label={t(voyage ? 'portVoyage.cancel' : 'portSavings.cancelRoute', values)} onRemoved={onRemoved} />}
    </li>
  );
}
