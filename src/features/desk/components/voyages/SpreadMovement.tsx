import React from 'react';
import { useTranslation } from 'react-i18next';
import { compactMoney, compareDecimals, formatUsdDecimal, formatUsdDifference, multiplyDecimals, sumDecimals } from '../../format';

const charges = ['fuel', 'delivery', 'other', 'broker'] as const;
export type Charges = Record<typeof charges[number], string>;

interface Check {
  spread: string;
  requiredBid: string;
  charges?: Charges;
}

function difference(current: string, earlier: string) {
  return sumDecimals([current, earlier.startsWith('-') ? earlier.slice(1) : '-' + earlier]);
}

// Compare only the same watch revision. The fixed target cancels from
// required bid = physical + all fees − target. Manual receipts have only
// that sum. Two current private readings can also identify each cost.
export function compareChecks(earlier: Check, current: Check, quantity: string) {
  const costs = difference(current.requiredBid, earlier.requiredBid);
  const spread = difference(current.spread, earlier.spread);
  if (!costs || !spread || compareDecimals(quantity, '0') !== 1) return null;
  const bid = difference(costs, spread);
  const total = multiplyDecimals(spread, quantity);
  if (!bid || !total) return null;
  const costsFlat = compareDecimals(costs, '0') === 0;
  const bidFlat = compareDecimals(bid, '0') === 0;
  const changes = charges.flatMap(name => {
    if (!current.charges || !earlier.charges) return [];
    const amount = difference(current.charges[name], earlier.charges[name]);
    return amount && compareDecimals(amount, '0') !== 0 ? [{ name, amount }] : [];
  });
  // A cheaper offer and higher delivery can cancel exactly.
  if (costsFlat && bidFlat && !changes.length) return null;
  return { costs, spread, bid, total, costsFlat, bidFlat, changes };
}

export function SpreadMovement({ earlier, current, quantity }: {
  earlier: Check;
  current: Check;
  quantity: string;
}) {
  const change = compareChecks(earlier, current, quantity);
  return change && <MovementText change={change} />;
}

export function MovementText({ change, since, book }: {
  change: NonNullable<ReturnType<typeof compareChecks>>;
  since?: string;
  book?: boolean;
}) {
  const { t } = useTranslation('desk');
  const { costs, bid, total, costsFlat, bidFlat, changes } = change;
  const rate = (value: string) => t('voyages.perTonne', { amount: formatUsdDifference(compactMoney(value)) });
  const outcome = compareDecimals(total, '0') === 0 ? t('spreadMovement.flat')
    : t(total.startsWith('-') ? 'spreadMovement.less' : 'spreadMovement.more', {
      amount: formatUsdDecimal(compactMoney(total.replace(/^-/, ''))),
    });
  return (
    <small data-testid="spread-movement">
      {book !== undefined && <>{since ? t('spreadMovement.since', { time: since }) : t('spreadMovement.previous')} · </>}
      {changes.length ? changes.map(({ name, amount }) => t(`spreadMovement.${name}`, { rate: rate(amount) })).join(' · ')
        : costsFlat ? t('spreadMovement.costsFlat') : t('spreadMovement.costs', { rate: rate(costs) })} ·{' '}
      {book ? t('spreadMovement.assumed') : bidFlat ? t('spreadMovement.bidFlat') : t('spreadMovement.bid', { rate: rate(bid) })} · {outcome}
    </small>
  );
}
