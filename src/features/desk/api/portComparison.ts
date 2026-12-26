import { APPROVED_TRADING_PORTS } from '../../../data';
import { isOrderbookMarketProduct, LANE_RESTRICTED_MARKET_PRODUCTS } from '../../../utils/marketProduct';
import { utcInstant } from './utcInstant';
import { record, voyageId } from './voyageChecks';

/** Only these buyer-supplied terms may be reused for a new market check. */
export interface PortComparisonTerms {
  market_product: string;
  planned_port: string;
  alternate_port: string;
  quantity_mt: string;
  planned_delivery_usd_per_mt: string;
  alternate_delivery_usd_per_mt: string;
  extra_fuel_usd: string;
  extra_port_fees_usd: string;
  extra_hours: string;
  hourly_cost_usd: string;
  min_net_savings_usd?: string | null;
}

export interface PortAsk {
  ask_usd_per_mt: string;
  available_mt: string;
  updated_at: string;
  expires_at: string;
}

export interface PortResult {
  planned_delivered_usd_per_mt: string;
  alternate_delivered_usd_per_mt: string;
  planned_total_usd: string;
  alternate_total_usd: string;
  time_cost_usd: string;
  deviation_cost_usd: string;
  /** Positive when the alternate is cheaper, after the deviation. */
  net_savings_usd: string;
  meets_target: boolean;
  max_alternate_ask_usd_per_mt: string | null;
}

export interface PortComparisonEvidence {
  terms: PortComparisonTerms;
  availability_window: 'SPOT';
  as_of: string;
  max_age_minutes: number;
  planned: PortAsk | null;
  alternate: PortAsk | null;
  result: PortResult | null;
}

export interface PortComparisonArtifact {
  artifact_type: 'port_comparison';
  voyage_linked?: boolean;
  artifact_id: string;
  comparison: PortComparisonEvidence;
}

// Inputs use at most six decimal places. Products are checked in trillionths
// of a dollar, so a small gain cannot be rounded into a tie or vice versa.
const UNIT = 1_000_000n;
const MAX_RATE = 100_000n;
const MAX_COST = MAX_RATE * MAX_RATE;

function units(raw: unknown, maximum: bigint, places = 6) {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d{0,10})(?:\.\d{1,6})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  if (fraction.length > places) return null;
  const amount = BigInt(whole + fraction.padEnd(6, '0'));
  return amount <= maximum * UNIT ? amount : null;
}

const port = (value: unknown) => APPROVED_TRADING_PORTS.some(name => value === name);
// Keep this aligned with the buyer terms the service accepts. An unknown
// cost must not silently disappear from an editable recheck.
const termKeys: (keyof PortComparisonTerms)[] = [
  'market_product', 'planned_port', 'alternate_port', 'quantity_mt', 'planned_delivery_usd_per_mt',
  'alternate_delivery_usd_per_mt', 'extra_fuel_usd', 'extra_port_fees_usd', 'extra_hours',
  'hourly_cost_usd', 'min_net_savings_usd',
];

function inputs(value: unknown) {
  if (!record(value) || typeof value.market_product !== 'string' || !isOrderbookMarketProduct(value.market_product)
    || LANE_RESTRICTED_MARKET_PRODUCTS.has(value.market_product) || !port(value.planned_port)
    || !port(value.alternate_port) || value.planned_port === value.alternate_port
    || !Object.keys(value).every(key => termKeys.includes(key as keyof PortComparisonTerms))) return;
  const quantity = units(value.quantity_mt, MAX_RATE, 2);
  const plannedDelivery = units(value.planned_delivery_usd_per_mt, MAX_RATE);
  const alternateDelivery = units(value.alternate_delivery_usd_per_mt, MAX_RATE);
  const fuel = units(value.extra_fuel_usd, MAX_COST);
  const fees = units(value.extra_port_fees_usd, MAX_COST);
  const hours = units(value.extra_hours, 8784n);
  const hourly = units(value.hourly_cost_usd, MAX_COST);
  const floor = units(value.min_net_savings_usd ?? '0', MAX_COST, 2);
  if (!quantity || plannedDelivery == null || alternateDelivery == null || fuel == null || fees == null
    || hours == null || hourly == null || floor == null) return;
  return { quantity, plannedDelivery, alternateDelivery, fuel, fees, hours, hourly, floor };
}

export function validPortTerms(value: unknown): value is PortComparisonTerms {
  return !!inputs(value);
}

// Date.parse truncates sub-millisecond precision. Preserve the rest when
// checking an offer that expired on the exact boundary of a book read.
function instant(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 35 || !utcInstant(raw)) return;
  const fraction = /\.(\d+)/.exec(raw)?.[1] ?? '';
  if (fraction.length > 9) return;
  return BigInt(Date.parse(raw)) * 1_000_000n + BigInt(fraction.padEnd(9, '0').slice(3));
}

function ask(row: unknown, quantity: bigint, observed: bigint, age: bigint) {
  if (row === null) return null;
  if (!record(row)) return;
  const price = units(row.ask_usd_per_mt, MAX_RATE, 2);
  const size = units(row.available_mt, MAX_RATE, 2);
  const updated = instant(row.updated_at);
  const expires = instant(row.expires_at);
  if (!price || !size || size < quantity || updated == null || expires == null || updated > observed
    || expires <= observed || expires > updated + age) return;
  return price;
}

function matches(raw: unknown, expected: bigint) {
  if (typeof raw !== 'string' || !/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,12})?$/.test(raw)) return false;
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole + fraction.padEnd(12, '0')) === expected;
}

// Find the last whole cent that meets the goal. With no positive floor
// the alternate must strictly beat the planned port, even at an exact tick.
function ceiling(budget: bigint, quantity: bigint, floor: bigint) {
  const tick = quantity * (UNIT / 100n);
  const cents = (budget - (floor === 0n ? 1n : 0n)) / tick;
  if (cents <= 0n) return null;
  const capped = cents > MAX_RATE * 100n ? MAX_RATE * 100n : cents;
  return String(capped / 100n) + '.' + String(capped % 100n).padStart(2, '0');
}

/** Check quotes at observation time. Saved comparisons remain dated
 * evidence after expiry, and the only available action reads a fresh book. */
export function validPortEvidence(value: unknown): value is PortComparisonEvidence {
  if (!record(value) || value.availability_window !== 'SPOT') return false;
  const terms = inputs(value.terms);
  const observed = instant(value.as_of);
  const minutes = value.max_age_minutes;
  if (!terms || observed == null || typeof minutes !== 'number' || !Number.isInteger(minutes)
    || minutes < 1 || minutes > 15) return false;
  const { quantity, plannedDelivery, alternateDelivery, fuel, fees, hours, hourly, floor } = terms;
  const age = BigInt(minutes) * 60_000_000_000n;
  const planned = ask(value.planned, quantity, observed, age);
  const alternate = ask(value.alternate, quantity, observed, age);
  if (planned === undefined || alternate === undefined) return false;
  if (planned === null || alternate === null) return value.result === null;
  const r = value.result;
  if (!record(r)) return false;
  const time = hours * hourly;
  const deviation = (fuel + fees) * UNIT + time;
  const plannedTotal = (planned + plannedDelivery) * quantity;
  const alternateTotal = (alternate + alternateDelivery) * quantity + deviation;
  const savings = plannedTotal - alternateTotal;
  const budget = plannedTotal - deviation - alternateDelivery * quantity - floor * UNIT;
  return matches(r.planned_delivered_usd_per_mt, (planned + plannedDelivery) * UNIT)
    && matches(r.alternate_delivered_usd_per_mt, (alternate + alternateDelivery) * UNIT)
    && matches(r.time_cost_usd, time) && matches(r.deviation_cost_usd, deviation)
    && matches(r.planned_total_usd, plannedTotal) && matches(r.alternate_total_usd, alternateTotal)
    && matches(r.net_savings_usd, savings) && r.meets_target === (savings > 0n && savings >= floor * UNIT)
    && r.max_alternate_ask_usd_per_mt === ceiling(budget, quantity, floor);
}

export function validPortComparison(card: Record<string, unknown>): boolean {
  return (card.voyage_linked === undefined || typeof card.voyage_linked === 'boolean')
    && typeof card.artifact_id === 'string' && voyageId.test(card.artifact_id)
    && card.artifact_id !== '00000000-0000-0000-0000-000000000000' && validPortEvidence(card.comparison);
}

export function samePortTerms(a: PortComparisonTerms, b: PortComparisonTerms) {
  return termKeys.every(key => (a[key] ?? null) === (b[key] ?? null));
}

/** Archived when the alert is accepted, which may be later than the chat. */
export interface PortBaseline {
  as_of: string;
  planned_ask_usd_per_mt: string | null;
  alternate_ask_usd_per_mt: string | null;
  net_savings_usd: string | null;
}

/** Missing or contradictory prior evidence must never change a verified
 * crossing into a story about why an offer moved. */
export function validPortBaseline(raw: unknown, current: PortComparisonEvidence): raw is PortBaseline {
  if (!record(raw)) return false;
  const before = instant(raw.as_of);
  const after = instant(current.as_of);
  const terms = inputs(current.terms);
  if (before == null || after == null || before > after || after - before >= 86_400_000_000_000n || !terms) return false;
  const planned = units(raw.planned_ask_usd_per_mt, MAX_RATE, 2);
  const alternate = units(raw.alternate_ask_usd_per_mt, MAX_RATE, 2);
  if (!planned || !alternate) {
    return raw.net_savings_usd === null && (!!planned || raw.planned_ask_usd_per_mt === null)
      && (!!alternate || raw.alternate_ask_usd_per_mt === null);
  }
  const { quantity, plannedDelivery, alternateDelivery, fuel, fees, hours, hourly, floor } = terms;
  const prior = (planned + plannedDelivery - alternate - alternateDelivery) * quantity
    - (fuel + fees) * UNIT - hours * hourly;
  return prior < floor * UNIT && matches(raw.net_savings_usd, prior);
}
