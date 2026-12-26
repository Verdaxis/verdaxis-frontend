import React from 'react';
import { useTranslation } from 'react-i18next';
import type { VoyageQuote, HedgedVoyageTerms } from '../../api/voyages';
import { compareDecimals, formatUsdDecimal, multiplyDecimals, sumDecimals } from '../../format';

type Watch = Pick<HedgedVoyageTerms, 'target_usd_per_mt' | 'comparator' | 'quantity_mt'>;
type Prices = Pick<VoyageQuote, 'physical_ask_usd_per_mt' | 'exit_bid_usd_per_mt' | 'other_costs_usd_per_mt'>;

// This is the entire excluded delivery charge, not an additional allowance
// on top of the quoted delivery. "Other costs" already includes unwind fees.
export function deliveryLimit(watch: Watch, quote: Prices) {
  const rate = sumDecimals([quote.exit_bid_usd_per_mt, watch.target_usd_per_mt,
    '-' + quote.physical_ask_usd_per_mt, '-' + quote.other_costs_usd_per_mt]);
  if (!rate) return null;
  const sign = compareDecimals(rate, '0');
  if (sign === -1 || (sign === 0 && watch.comparator === 'lt')) return { kind: 'deliveryMiss' } as const;
  if (sign === 0) return { kind: 'deliveryZero' } as const;
  const total = multiplyDecimals(rate, watch.quantity_mt);
  if (!total) return null;
  return { kind: watch.comparator === 'lt' ? 'deliveryBelow' : 'deliveryUpTo', rate, total } as const;
}

export function DeliveryLimit({ watch, quote }: { watch: Watch; quote: Prices }) {
  const { t } = useTranslation('desk', { keyPrefix: 'voyages' });
  const limit = deliveryLimit(watch, quote);
  if (!limit) return null;
  const amount = (value: string) => {
    const plain = value.replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
    return formatUsdDecimal(/\.\d$/.test(plain) ? plain + '0' : plain);
  };
  return <p data-testid="delivery-limit">{limit.rate ? t(limit.kind, {
    rate: t('perTonne', { amount: amount(limit.rate) }), total: amount(limit.total),
  }) : t(limit.kind)}</p>;
}
