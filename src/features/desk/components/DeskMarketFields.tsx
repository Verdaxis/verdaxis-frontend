import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../services/api';
import { formatMarketProduct, isOrderbookProduct, LANE_RESTRICTED_MARKET_PRODUCTS } from '../../../utils/marketProduct';
import { useDeskResource } from '../hooks/useDeskResource';
import { PRODUCT_CODES, fieldLabelClass, inputClass } from './formParts';
import type { useFieldProblem } from './fieldProblem';
import { ErrorText } from './artifacts/cardParts';
import { isMandateProduct } from './artifacts/mandateTerms';

type Field = 'product' | 'hub';
type MarketDraft = Record<Field, string>;
interface MarketNeeds {
  product: boolean;
  hub: boolean;
  mandate?: boolean;
}

/** Read catalog references only for an open form. The app cache coalesces
 * concurrent reads and reuses the marketplace's product and point lists. */
export function useDeskMarket(draft: MarketDraft, needs: MarketNeeds) {
  const { product: withProduct, hub: withHub } = needs;
  const read = useCallback(async () => {
    if (!withProduct) return null;
    const [products, points] = await Promise.all([
      api.catalog.products(),
      withHub ? api.catalog.deliveryPoints() : null,
    ]);
    const active = points?.filter((point) => point.is_active);
    const markets = new Map<string, { hubs: string[]; minimumLot: string | null }>();
    for (const item of products) {
      const code = item.market_product;
      if (!code || !isOrderbookProduct(item)) continue;
      const lanes = item.available_delivery_point_ids;
      // Legacy alcohol products can omit coverage. Restricted products
      // always need an explicitly listed lane.
      const names = active?.filter((point) => (
        lanes ? lanes.includes(point.id) : !LANE_RESTRICTED_MARKET_PRODUCTS.has(code)
      )).map((point) => point.name);
      if (names?.length === 0) continue;
      const lot = item.min_lot_size;
      const minimumLot = Number.isFinite(lot) && lot > 0 ? String(lot) : null;
      markets.set(code, { hubs: names ?? [], minimumLot });
    }
    return { markets, points: active?.map((point) => point.name) };
  }, [withProduct, withHub]);
  const { data } = useDeskResource(read);
  const product = withProduct ? draft.product : undefined;
  const hub = withHub ? draft.hub : undefined;
  // Keep the original controls usable if the reference service is unavailable.
  const available = data ? [...data.markets.keys()] : PRODUCT_CODES;
  const products = needs.mandate ? available.filter(isMandateProduct) : available;
  const market = product ? data?.markets.get(product) : undefined;
  const hubs = product && data?.points ? market?.hubs ?? [] : data?.points;
  const badProduct = Boolean(product && data && !products.includes(product));
  const badHub = Boolean(hub && hubs && !hubs.includes(hub));
  const issue = badProduct ? 'mandates.errors.unavailableProduct' : badHub ? 'mandates.errors.unavailableMarket' : null;
  return { product, hub, products, hubs, issue, minimumLot: market?.minimumLot };
}

interface MarketFieldsProps extends Pick<ReturnType<typeof useFieldProblem<Field>>, 'invalidProps' | 'problemText'> {
  market: ReturnType<typeof useDeskMarket>;
  section: 'triggers' | 'mandates';
  onChange: (field: Field, value: string) => void;
}

export const DeskMarketFields: React.FC<MarketFieldsProps> = ({ market, section, onChange, invalidProps, problemText }) => {
  const { t } = useTranslation('desk');
  const issueId = React.useId();
  const field = (key: Field, value: string, choices?: string[]) => {
    const label = key === 'product' ? formatMarketProduct : (name: string) => name;
    const unmatched = Boolean(value && choices && !choices.includes(value));
    return (
      <div>
        <label className={fieldLabelClass}>
          {t(`${section}.fields.${key}`)}
          {choices ? (
            <select
              className={inputClass}
              value={value}
              aria-invalid={unmatched || undefined}
              aria-describedby={unmatched ? issueId : undefined}
              {...invalidProps(key)}
              onChange={(event) => onChange(key, event.target.value)}
            >
              <option value="">{t(key === 'product' ? 'mandates.chooseProduct' : 'mandates.chooseHub')}</option>
              {/* A catalog update or product change must never silently move a user's order to another port. */}
              {unmatched && <option disabled value={value}>{label(value)}</option>}
              {choices.map((choice) => <option key={choice} value={choice}>{label(choice)}</option>)}
            </select>
          ) : (
            <input className={inputClass} value={value} {...invalidProps(key)} onChange={(event) => onChange(key, event.target.value)} />
          )}
        </label>
        {problemText(key)}
      </div>
    );
  };
  return (
    <>
      {market.product !== undefined && field('product', market.product, market.products)}
      {market.hub !== undefined && field('hub', market.hub, market.hubs)}
      <ErrorText id={issueId} message={market.issue ? t(market.issue) : null} />
    </>
  );
};
