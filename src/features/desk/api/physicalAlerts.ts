import { APPROVED_TRADING_PORTS } from '../../../data';
import { isOrderbookMarketProduct, LANE_RESTRICTED_MARKET_PRODUCTS } from '../../../utils/marketProduct';
import { compareDecimals } from '../format';
import type { DeskCapabilities } from './deskTypes';
import { instant, MAX_RATE, units } from './marketAsk';
import { type OneTimeAlert, validOneTimeAlert, validId } from './oneTimeAlerts';
import type { PhysicalOffer } from './voyages';
import { record, validPhysicalOffer } from './voyageChecks';

/** Creation and monitoring can be suspended independently of an owner's right
 * to inspect and cancel. Local call or composer state never pauses the watch. */
export function physicalAlertMode(caps: DeskCapabilities) {
  if (!caps.enabled || caps.paused || caps.role !== 'BUYER') return;
  if (caps.proactive_enabled && caps.procurement_enabled && caps.physical_offer_alerts === true) return 'active';
  return caps.manage_physical_offer_alerts === true ? 'paused' : undefined;
}

export interface PhysicalOfferTerms {
  watch_id: string;
  revision: number;
  vessel: string;
  market_product: string;
  delivery_point: string;
  availability_window: 'SPOT';
  quantity_mt: string;
  comparator: 'lt' | 'lte';
  target_usd_per_mt: string;
  expires_at: string;
  timezone: string;
}

export interface PhysicalOfferDraft {
  artifact_type: 'physical_offer_draft';
  artifact_id: string;
  terms: PhysicalOfferTerms;
}

export interface PhysicalOfferTrigger extends OneTimeAlert {
  kind: 'physical_offer';
  config: PhysicalOfferTerms;
}

export interface PhysicalOfferReceipt {
  trigger: PhysicalOfferTrigger;
  physical_offer?: PhysicalOffer | null;
}

export interface PhysicalOfferAlert {
  trigger_id: string;
  terms: PhysicalOfferTerms;
  physical_offer: PhysicalOffer;
}

const keys: (keyof PhysicalOfferTerms)[] = [
  'watch_id', 'revision', 'vessel', 'market_product', 'delivery_point', 'availability_window',
  'quantity_mt', 'comparator', 'target_usd_per_mt', 'expires_at', 'timezone',
];

export function validPhysicalTerms(v: unknown): v is PhysicalOfferTerms {
  if (!record(v) || Object.keys(v).length !== keys.length || !keys.every(key => Object.hasOwn(v, key))
    || !validId(v.watch_id) || !Number.isSafeInteger(v.revision) || Number(v.revision) < 1
    || typeof v.vessel !== 'string' || !v.vessel || v.vessel !== v.vessel.trim() || [...v.vessel].length > 120
    || /[\u0000-\u001f\u007f-\u009f]/.test(v.vessel)
    || typeof v.market_product !== 'string' || !isOrderbookMarketProduct(v.market_product)
    || LANE_RESTRICTED_MARKET_PRODUCTS.has(v.market_product)
    || !APPROVED_TRADING_PORTS.some(port => port === v.delivery_point) || v.availability_window !== 'SPOT'
    || !units(v.quantity_mt, MAX_RATE, 2) || (v.comparator !== 'lt' && v.comparator !== 'lte')
    || typeof v.target_usd_per_mt !== 'string' || !units(v.target_usd_per_mt, MAX_RATE, 2) || instant(v.expires_at) == null
    || typeof v.timezone !== 'string' || v.timezone.length > 120) return false;
  // A strict one-cent limit cannot match a positive whole-cent ASK.
  if (v.comparator === 'lt' && compareDecimals(v.target_usd_per_mt, '0.01') !== 1) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v.timezone });
    return true;
  } catch {
    return false;
  }
}

export function samePhysicalTerms(a: PhysicalOfferTerms, b: PhysicalOfferTerms) {
  return keys.every(key => {
    if (key === 'quantity_mt' || key === 'target_usd_per_mt') return compareDecimals(a[key], b[key]) === 0;
    if (key === 'expires_at') return instant(a[key]) === instant(b[key]);
    return a[key] === b[key];
  });
}

export function validPhysicalDraft(v: Record<string, unknown>) {
  return validId(v.artifact_id) && validPhysicalTerms(v.terms) && v.artifact_id !== v.terms.watch_id;
}

function validTrigger(v: unknown): v is PhysicalOfferTrigger {
  return record(v) && v.kind === 'physical_offer' && validOneTimeAlert(v) && validPhysicalTerms(v.config)
    && (v.watch_status === 'fired') === (v.last_fired_at != null)
    && v.id !== v.config.watch_id && instant(v.expires_at) === instant(v.config.expires_at);
}

export function activePhysicalTrigger(v: unknown): v is PhysicalOfferTrigger {
  return validTrigger(v) && v.watch_status === 'active';
}

function qualifies(offer: unknown, terms: PhysicalOfferTerms) {
  if (!validPhysicalOffer(offer) || offer.availability_window !== terms.availability_window
    || offer.market_product !== terms.market_product || offer.delivery_point !== terms.delivery_point
    || compareDecimals(offer.quantity_mt, terms.quantity_mt) !== 0
    || instant(offer.expires_at)! > instant(terms.expires_at)!) return false;
  const relation = compareDecimals(offer.ask_usd_per_mt, terms.target_usd_per_mt);
  return relation === -1 || (relation === 0 && terms.comparator === 'lte');
}

export function validPhysicalReceipt(value: unknown, draft: PhysicalOfferDraft): value is PhysicalOfferReceipt {
  if (!record(value) || !validTrigger(value.trigger) || value.trigger.id !== draft.artifact_id
    || !samePhysicalTerms(value.trigger.config, draft.terms)) return false;
  return value.trigger.watch_status === 'already_met' ? qualifies(value.physical_offer, draft.terms)
    : value.physical_offer == null;
}

export function validPhysicalAlert(card: Record<string, unknown>) {
  const value = card.physical_offer_alert;
  return card.trigger_kind === 'physical_offer' && validId(card.artifact_id) && card.provenance === 'LIVE'
    && card.recommended_proposal_id == null && card.savings_usd_per_mt == null && card.price_alert == null
    && card.morning_brief == null && card.annual_availability == null && card.port_savings == null
    && record(value) && validId(value.trigger_id) && value.trigger_id !== card.artifact_id
    && validPhysicalTerms(value.terms) && value.trigger_id !== value.terms.watch_id
    && qualifies(value.physical_offer, value.terms);
}
