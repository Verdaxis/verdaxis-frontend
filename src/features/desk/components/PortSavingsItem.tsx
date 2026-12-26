import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../utils/marketProduct';
import { type DeskApi, DeskApiError, withDeskDeadline } from '../api/deskApi';
import { type PortSavingsTrigger, validActiveWatch } from '../api/portSavings';
import { formatDecimal, formatUsdDecimal } from '../format';
import { useDeadlinePassed } from '../hooks/useDeadlinePassed';
import { actionErrorKey } from './DeskActionsContext';
import { useSettingsEdit } from './SettingsScope';
import { watchRemoved, watchTime } from './artifacts/PortSavingsAction';
import { dangerSecondaryButtonClass, ErrorText, secondaryButtonClass } from './artifacts/cardParts';

/** One-shot alerts retain the original comparison's costs. Editing or
 * re-enabling a trigger would detach it from the buyer's consent. */
export function PortSavingsItem({ trigger, api, onRemoved }: {
  trigger: PortSavingsTrigger;
  api: DeskApi;
  onRemoved: (id: string) => void;
}) {
  const { t, i18n } = useTranslation('desk');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const guard = useRef(false);
  const valid = validActiveWatch(trigger);
  const expiry = valid ? Date.parse(trigger.expires_at) : undefined;
  const expired = useDeadlinePassed(expiry);
  useSettingsEdit((confirm || busy) && !expired);
  if (!valid || expiry === undefined) return <li>{t('portSavings.unknown')}</li>;
  const { config: terms } = trigger;
  const values = {
    planned: terms.planned_port, alternate: terms.alternate_port,
    quantity: formatDecimal(terms.quantity_mt), product: formatMarketProduct(terms.market_product),
    goal: formatUsdDecimal(terms.min_net_savings_usd), until: watchTime(expiry, i18n.language),
  };
  const remove = async () => {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await withDeskDeadline(12_000, () => api.triggers.remove(trigger.id));
    } catch (cause) {
      if (!(cause instanceof DeskApiError && cause.code === 'TRIGGER_NOT_FOUND')) {
        setError(actionErrorKey(cause));
        guard.current = false;
        setBusy(false);
        return;
      }
    }
    watchRemoved(api.triggers, trigger.id);
    onRemoved(trigger.id);
  };
  return (
    <li data-testid="desk-port-savings" className="min-w-0 space-y-1 rounded-lg border border-slate-200 p-2 text-sm [overflow-wrap:anywhere] dark:border-slate-700">
      <p className="font-semibold">{t('portSavings.route', values)}</p>
      <p>{t(expired ? 'portSavings.expired' : 'portSavings.setting', values)}</p>
      <details className="desk-reply-detail">
        <summary>{t('portSavings.costs')}</summary>
        <p>{t('portSavings.delivery', {
          ...values, plannedFee: formatUsdDecimal(terms.planned_delivery_usd_per_mt),
          alternateFee: formatUsdDecimal(terms.alternate_delivery_usd_per_mt),
        })}</p>
        <p>{t('portComparison.deviation', {
          fuel: formatUsdDecimal(terms.extra_fuel_usd), fees: formatUsdDecimal(terms.extra_port_fees_usd),
          hours: formatDecimal(terms.extra_hours), hourly: formatUsdDecimal(terms.hourly_cost_usd),
        })}</p>
      </details>
      {!expired && <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={secondaryButtonClass}
          aria-label={confirm ? undefined : t('portSavings.cancelRoute', values)}
          onClick={() => { setConfirm(!confirm); setError(undefined); }}>
          {t(confirm ? 'portSavings.keep' : 'portSavings.cancel')}
        </button>
        {confirm && <button type="button" disabled={busy} className={dangerSecondaryButtonClass} onClick={remove}>
          {t('portSavings.confirm')}
        </button>}
      </div>}
      {error && <ErrorText message={t(error)} />}
    </li>
  );
}
