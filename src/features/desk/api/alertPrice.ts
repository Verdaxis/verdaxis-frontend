import { utcInstant } from './utcInstant';
import { compareDecimals } from '../format';
import { isValidDeskArtifact } from './artifactValidation';
import type { AlertPriceCheck, PriceAlert, ProactiveOpportunityArtifact } from './deskTypes';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.trim() === value;
// The server sends positive rust_decimal values (96-bit coefficient, scale 0–28).
// Check the size before constructing scaled integers or formatting long strings.
const positive = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 30 || !/^\d+(?:\.\d{1,28})?$/.test(value)) return false;
  const units = BigInt(value.replace('.', ''));
  return units > 0n && units < (1n << 96n);
};

function meetsThreshold(alert: PriceAlert, price: string) {
  const comparison = compareDecimals(price, alert.threshold_usd_per_mt);
  return comparison === 0 || comparison === (alert.side === 'ASK' ? -1 : 1);
}

/** A saved alert remains readable even when it cannot support a new price check. */
export function validPriceAlert(artifact: ProactiveOpportunityArtifact):
  artifact is ProactiveOpportunityArtifact & { price_alert: PriceAlert } {
  const alert = artifact?.price_alert;
  return isValidDeskArtifact(artifact) && artifact.artifact_type === 'proactive_opportunity'
    && text(artifact.artifact_id) && artifact.provenance === 'LIVE'
    && artifact.recommended_proposal_id == null && artifact.savings_usd_per_mt == null
    && record(alert) && text(alert.market_product) && text(alert.delivery_point) && alert.availability_window === 'SPOT'
    && ((artifact.trigger_kind === 'price_below' && alert.side === 'ASK')
      || (artifact.trigger_kind === 'price_above' && alert.side === 'BID'))
    && positive(alert.threshold_usd_per_mt) && positive(alert.price_usd_per_mt) && positive(alert.quantity_mt)
    && meetsThreshold(alert, alert.price_usd_per_mt);
}

export { positive as positiveAmount, utcInstant };

/** Bind the fresh observation to the original card, including its exact decimal strings. */
export function matchesPriceCheck(
  value: unknown, eventId: string, artifactId: string, alert: PriceAlert,
): value is AlertPriceCheck {
  if (!record(value) || value.event_id !== eventId || value.artifact_id !== artifactId
    || !utcInstant(value.checked_at)) return false;
  const { price_alert: original, current } = value;
  if (!record(original) || Object.keys(original).length !== Object.keys(alert).length
    || !Object.entries(alert).every(([key, term]) => original[key] === term)) return false;
  return current === null || (record(current) && positive(current.price_usd_per_mt) && positive(current.quantity_mt)
    && current.meets_threshold === meetsThreshold(alert, current.price_usd_per_mt));
}
