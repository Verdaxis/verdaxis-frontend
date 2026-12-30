import { strategyError } from '../../api/accumulation';
import { useTranslation } from 'react-i18next';
import type { DeskMandate, MandateProposalArtifact, MandateTerms } from '../../api/deskTypes';
import { formatOrderExpiry } from '../../../../utils/fuel';
import { formatMarketProduct, isOrderbookMarketProduct } from '../../../../utils/marketProduct';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { isPositiveDecimalUpTo } from '../formParts';

export type MandateTermsSource = Omit<MandateTerms, 'label'> & Pick<DeskMandate, 'committed_qty_mt'>;

/** The catalog omits qualification_profile. These two products need typed
 * order terms Desk cannot provide. Ordinary B100 uses the scalar profile. */
export function isMandateProduct(product: string): boolean {
  return isOrderbookMarketProduct(product) && product !== 'UCOME_B100' && product !== 'BIO_LNG';
}

const MIN_ORDER_MT = '0.01';
const MIN_PRICE_USD = '0.01';
export const MAX_ORDER_QTY_MT = '100000';
const MAX_DAILY_QTY_MT = '500000';
const MAX_PRICE_USD = '100000';

/** Immutable order limits apply to new chat drafts and manual creation alike. */
export function newMandateOrderError(terms: MandateTermsSource): string | null {
  const product = terms.rules?.market_product;
  if (!product) return 'mandates.errors.product';
  if (!isMandateProduct(product)) return 'mandates.errors.unsupportedProduct';
  if (!terms.rules?.delivery_point?.trim()) return 'mandates.errors.hub';
  const maxOrder = terms.max_order_qty_mt;
  const maxDaily = terms.max_daily_qty_mt;
  const maxPrice = terms.max_price_usd;
  if (!isPositiveDecimalUpTo(maxOrder, MAX_ORDER_QTY_MT) || compareDecimals(maxOrder, MIN_ORDER_MT) === -1) {
    return 'mandates.errors.maxOrder';
  }
  if (!isPositiveDecimalUpTo(maxDaily, MAX_DAILY_QTY_MT)) return 'mandates.errors.maxDaily';
  if (compareDecimals(maxOrder, maxDaily) === 1) return 'mandates.errors.orderAboveDaily';
  if (terms.kind === 'buyer_mandate'
    && (!maxPrice || !isPositiveDecimalUpTo(maxPrice, MAX_PRICE_USD) || compareDecimals(maxPrice, MIN_PRICE_USD) === -1)) {
    return 'mandates.errors.maxPrice';
  }
  return strategyError(terms);
}

// The policy rounds quantity down to 0.01 MT before checking lot size or last look.
const orderQuantity = (cap: string) => cap?.replace(/(\.\d{2})\d+$/, '$1');

// A threshold can exceed the largest order even if the two raw decimals match.
function lastLookUnreachable(mandate: MandateTermsSource): boolean {
  const threshold = mandate.last_look_threshold_mt;
  const largest = orderQuantity(mandate.max_order_qty_mt);
  return Boolean(threshold && largest && compareDecimals(threshold, largest) === 1);
}

export function activationDescriptionKey(mandate: MandateTermsSource) {
  const threshold = mandate.last_look_threshold_mt;
  if (!threshold || lastLookUnreachable(mandate)) return 'mandate.activateDescription';
  return compareDecimals(threshold, MIN_ORDER_MT) === 1
    ? 'mandate.confirmFromThreshold'
    : 'mandate.confirmEveryOrder';
}

/** The lot can change, so a low cap is advisory and never changes the terms. */
export function belowCurrentLot(cap: string, minimumLot: string): boolean {
  return compareDecimals(cap, MIN_ORDER_MT) !== -1 && compareDecimals(orderQuantity(cap), minimumLot) === -1;
}

// Older UTC responses omit an all-zero fraction or use three decimals.
// Keep the server's full microseconds when two changes share a millisecond.
const revision = (time: string) => time.replace(/(?:\.(\d+))?Z$/, (_, digits = '') => `.${digits.padEnd(6, '0')}Z`);

export function keepMandateStatus(
  known: Pick<DeskMandate, 'status' | 'updated_at'>,
  incoming: Pick<MandateProposalArtifact, 'status' | 'updated_at'>,
): boolean {
  if (known.status === 'revoked' || known.status === 'expired' || incoming.status === 'proposed') return true;
  if (incoming.status === 'revoked' || incoming.status === 'expired') return false;
  return Boolean(known.updated_at && incoming.updated_at && revision(known.updated_at) > revision(incoming.updated_at));
}

/** Show every applicable limit on both the mandate card and the activation dialog. */
export function useMandateTerms(mandate: MandateTermsSource) {
  const { t, i18n } = useTranslation('desk');
  const quantity = (value: string) => t('terms.quantityMt', { quantity: formatDecimal(value) });
  const perMt = (value?: string | null) => t('proposal.perMt', { price: formatUsdDecimal(value) });
  const product = mandate.rules?.market_product;
  const terms = [
    { label: t('mandate.kind'), value: t(`mandate.kinds.${mandate.kind}`) },
    { label: t('terms.product'), value: product ? formatMarketProduct(product) : t('mandate.anyProduct') },
    { label: t('terms.deliveryPoint'), value: mandate.rules?.delivery_point || t('mandate.anyHub') },
    // Both buyer and supplier mandates use the engine's fixed SPOT window.
    { label: t('terms.window'), value: 'SPOT' },
    { label: t('mandate.maxOrder'), value: quantity(mandate.max_order_qty_mt) },
    { label: t('mandate.maxDaily'), value: quantity(mandate.max_daily_qty_mt) },
  ];
  const isBuyer = mandate.kind === 'buyer_mandate';
  if (isBuyer) {
    terms.push({ label: t('mandate.maxPrice'), value: perMt(mandate.max_price_usd) });
  }
  const strategy = mandate.rules?.accumulation;
  if (strategy && !strategyError(mandate)) {
    terms.push(
      { label: t('mandate.target'), value: quantity(strategy.target_mt) },
      { label: t('mandate.pacing'), value: t(`mandate.${strategy.pacing}`) },
      { label: t('mandate.participation'), value: `${strategy.participation_pct}%` },
    );
    if (typeof mandate.committed_qty_mt === 'string' && /^\d+(?:\.\d+)?$/.test(mandate.committed_qty_mt)) {
      terms.push({ label: t('mandate.committed'), value: quantity(mandate.committed_qty_mt) });
    }
  }
  if (!isBuyer || mandate.spread_over_index_usd != null) {
    terms.push({
      label: t(isBuyer ? 'mandate.maxSpread' : 'mandate.minSpread'),
      value: perMt(mandate.spread_over_index_usd),
    });
  }
  if (mandate.last_look_threshold_mt) {
    terms.push({ label: t('mandate.lastLook'), value: quantity(mandate.last_look_threshold_mt) });
  }
  terms.push({ label: t('terms.expires'), value: formatOrderExpiry(mandate.expires_at, i18n.language, '—', true) });
  const lastLookNote = lastLookUnreachable(mandate) ? t('mandates.unreachableLastLook') : null;
  return { terms, lastLookNote };
}
