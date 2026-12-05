import { useTranslation } from 'react-i18next';
import type { DeskMandate } from '../../api/deskTypes';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { formatDateTime, formatDecimal, formatUsdDecimal } from '../../format';

/** The fields that a stored mandate and a mandate proposal share. */
export type MandateTermsSource = Pick<
  DeskMandate,
  'kind' | 'max_order_qty_mt' | 'max_daily_qty_mt' | 'max_price_usd' | 'spread_over_index_usd'
  | 'last_look_threshold_mt' | 'expires_at'
> & { rules?: DeskMandate['rules'] | null };

/**
 * The terms of a mandate or quote rule as label and value pairs. A buyer
 * mandate shows its highest price; a supplier quote rule shows its spread
 * over the index and, when set, its last-look threshold.
 */
export function useMandateTerms(mandate: MandateTermsSource) {
  const { t, i18n } = useTranslation('desk');
  const quantity = (value: string) => t('terms.quantityMt', { quantity: formatDecimal(value) });
  const product = mandate.rules?.market_product;
  const terms = [
    { label: t('mandate.kind'), value: t(`mandate.kinds.${mandate.kind}`) },
    { label: t('terms.product'), value: product ? formatMarketProduct(product) : t('mandate.anyProduct') },
    { label: t('terms.deliveryPoint'), value: mandate.rules?.delivery_point || t('mandate.anyHub') },
    { label: t('mandate.maxOrder'), value: quantity(mandate.max_order_qty_mt) },
    { label: t('mandate.maxDaily'), value: quantity(mandate.max_daily_qty_mt) },
  ];
  if (mandate.kind === 'buyer_mandate') {
    terms.push({ label: t('mandate.maxPrice'), value: formatUsdDecimal(mandate.max_price_usd) });
  } else {
    terms.push({ label: t('mandate.spreadOverIndex'), value: formatUsdDecimal(mandate.spread_over_index_usd) });
    if (mandate.last_look_threshold_mt) {
      terms.push({ label: t('mandate.lastLook'), value: quantity(mandate.last_look_threshold_mt) });
    }
  }
  terms.push({ label: t('terms.expires'), value: formatDateTime(mandate.expires_at, i18n.language) });
  return terms;
}
