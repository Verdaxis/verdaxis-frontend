import { sameBookReference, validBookReference, validMonitor, type BookReference, type MonitorSnapshot } from './spreadMonitor';
import { withDeskDeadline } from './deskApi';
import { DESK_BASE_PATH, DeskApiError, deskFetch, UNEXPECTED_RESPONSE_CODE } from './deskTransport';
import { compareDecimals } from '../format';
import { validBookingAttention, type BookingAttention } from './voyageAttention';
import type { VoyageBalanceArtifact } from './deskTypes';
import {
  isReview, isWatch, voyageId, record, isRecap, validDraftTerms, matchesVoyageTerms, matchesCoverage, validVoyageBalance,
} from './voyageChecks';
export { matchesVoyageReview } from './voyageChecks';

interface BookingTerms {
  vessel: string;
  port: string;
  product: string;
  delivery_window: string;
  quantity_mt: string;
  cutoff_at: string;
  timezone: string;
  heads_up_hours?: number;
}

export interface HedgedVoyageTerms extends BookingTerms {
  objective?: never;
  entry_usd_per_mt: string;
  hedge_period: string;
  matched_long: true;
  target_usd_per_mt: string;
  comparator: 'lt' | 'lte';
}

// The absence of an objective is the original, explicitly matched swap.
// Physical bookings never carry any of the swap or spread fields.
export type VoyageTerms = HedgedVoyageTerms | (BookingTerms & { objective: 'physical' });

export interface OpenBalance {
  fuel_needed_mt: string;
  swap_open_mt: string;
}

interface WatchState {
  watch_id: string;
  revision: number;
  status: 'active' | 'paused' | 'stopped' | 'expired';
  /** Only a matched reminder whose two open quantities need confirmation. */
  coverage_hold_id?: string;
  /** Only the pending paired review may amend or release this hold. */
  balance_review_required?: true;
  /** A previously approved unequal pair. Never a quantity to price. */
  open_balance?: OpenBalance;
  remind_at: string;
  reminded_at: string | null;
  reminder_suppressed?: boolean;
}

export type VoyageWatch = VoyageTerms & WatchState;
export type HedgedVoyageWatch = HedgedVoyageTerms & WatchState;

export interface VoyageQuote {
  expected_revision: number;
  physical_ask_usd_per_mt: string;
  exit_bid_usd_per_mt: string;
  delivery_usd_per_mt: string;
  other_costs_usd_per_mt: string;
}

export interface VoyageReview {
  watch_id: string;
  revision: number;
  delivered_usd_per_mt: string;
  spread_usd_per_mt: string;
  effective_usd_per_mt: string;
  effective_total_usd: string;
  target_met: boolean;
  required_bid_usd_per_mt: string;
  comparator: 'lt' | 'lte';
}

export interface VoyageCheck {
  checked_at: string;
  spread_usd_per_mt: string;
  required_bid_usd_per_mt: string;
  target_met: boolean;
}

export interface PhysicalOffer {
  market_product: string;
  delivery_point: string;
  availability_window: string;
  quantity_mt: string;
  as_of: string;
  updated_at: string;
  expires_at: string;
  max_age_minutes: number;
  ask_usd_per_mt: string;
  available_mt: string;
}

export interface PhysicalRecap {
  watch_id: string;
  revision: number;
  objective: 'physical';
  last_check: null;
  physical_offer?: PhysicalOffer;
  physical_offer_status?: 'needs_window' | 'unsupported' | 'no_match' | 'unavailable';
}

export interface HedgedVoyageRecap {
  objective?: never;
  watch_id: string;
  revision: number;
  target_usd_per_mt: string;
  comparator: HedgedVoyageTerms['comparator'];
  last_check: VoyageCheck | null;
  physical_book?: {
    market_product: string;
    delivery_point: string;
    availability_window: string;
    observed_at: string;
    available_mt: string;
    ask_usd_per_mt: string;
    bid_before_charges_usd_per_mt: string;
  };
}

export interface CoverageRecap {
  objective?: never;
  watch_id: string;
  revision: number;
  coverage_hold_id: string;
  last_check: null;
}

export type VoyageRecap = PhysicalRecap | HedgedVoyageRecap | CoverageRecap;

// Invalidate open recaps without broadcasting prices or retaining them in a store.
type VoyageChange = (id: string, reason?: 'stopped') => void;
const listeners = new Set<VoyageChange>();
export function subscribeVoyageChanges(listener: VoyageChange) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function notifyVoyageChange(id: string, reason?: 'stopped') {
  // A confirmed stop is terminal. Other changes, including pauses, can
  // be superseded elsewhere and only warrant a private recheck.
  for (const listener of listeners) {
    if (reason) listener(id, reason);
    else listener(id);
  }
}

const invalid = (): never => {
  throw new DeskApiError('Unexpected voyage response.', 502, UNEXPECTED_RESPONSE_CODE);
};
const pathFor = (id: string) => voyageId.test(id) ? '/' + id : invalid();
const request = (path: string, body?: unknown, parent?: AbortSignal) =>
  withDeskDeadline(15_000, signal => deskFetch<unknown>(DESK_BASE_PATH + '/watches' + path, {
    cache: 'no-store', signal,
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  }), parent);

export const voyagesApi = {
  async attention(signal?: AbortSignal): Promise<BookingAttention> {
    const view = await request('?view=attention', undefined, signal);
    return validBookingAttention(view) ? view : invalid();
  },
  async list(signal?: AbortSignal, includePhysical = false): Promise<VoyageWatch[]> {
    const res = await request(includePhysical ? '?include_physical=true' : '', undefined, signal);
    if (!record(res) || !Array.isArray(res.watches) || !res.watches.every(isWatch)) return invalid();
    return res.watches;
  },
  async get(id: string, signal?: AbortSignal): Promise<VoyageWatch> {
    const v = await request(pathFor(id), undefined, signal);
    return isWatch(v) && v.watch_id === id ? v : invalid();
  },
  async monitor(id: string, signal?: AbortSignal, command?: {
    enabled: boolean; expected_revision: number; expected_version: number; expected_enabled?: true; reference?: BookReference;
    review_id?: string;
  }): Promise<MonitorSnapshot> {
    if (command?.review_id !== undefined && (!command.reference || !voyageId.test(command.review_id))) return invalid();
    if (command?.expected_enabled && !command.reference) return invalid();
    if (command?.reference && (!command.enabled || !validBookReference(command.reference))) return invalid();
    const v = await request(pathFor(id) + '/monitor', command, signal);
    if (!validMonitor(v) || v.watch_id !== id) return invalid();
    if (command?.enabled && v.state === 'coverage_hold') return invalid();
    if (command && (v.enabled !== command.enabled || v.revision !== command.expected_revision
      || v.version <= command.expected_version)) return invalid();
    if (command?.reference && (!v.reference || !sameBookReference(command.reference, v.reference))) return invalid();
    return v;
  },
  async recap(id: string, signal?: AbortSignal): Promise<VoyageRecap> {
    const v = await request(pathFor(id) + '/recap', undefined, signal);
    return isRecap(v) && v.watch_id === id ? v : invalid();
  },
  async create(terms: VoyageTerms, commandId: string): Promise<VoyageWatch> {
    if (!validDraftTerms(terms)) return invalid();
    const v = await request('', { ...terms, command_id: commandId });
    if (!isWatch(v) || !matchesVoyageTerms(terms, v)) return invalid();
    notifyVoyageChange(v.watch_id);
    return v;
  },
  async change(id: string, action: 'pause' | 'resume' | 'stop', revision: number, commandId: string): Promise<VoyageWatch> {
    const v = await request(pathFor(id) + '/' + action, { expected_revision: revision, command_id: commandId });
    const expectedStatus = action === 'stop' ? 'stopped' : action === 'pause' ? 'paused' : 'active';
    if (!isWatch(v) || v.watch_id !== id || v.revision <= revision || v.status !== expectedStatus) return invalid();
    notifyVoyageChange(id, v.status === 'stopped' ? 'stopped' : undefined);
    return v;
  },
  async confirmCoverage(watch: HedgedVoyageWatch): Promise<HedgedVoyageWatch> {
    if (!isWatch(watch) || watch.status !== 'active' || !watch.coverage_hold_id || watch.open_balance
      || watch.balance_review_required || Date.parse(watch.cutoff_at) <= Date.now()) {
      return invalid();
    }
    const v = await request(pathFor(watch.watch_id) + '/confirm-coverage', {
      expected_revision: watch.revision, coverage_hold_id: watch.coverage_hold_id, quantity_mt: watch.quantity_mt,
    });
    if (!isWatch(v) || v.watch_id !== watch.watch_id || v.revision !== watch.revision
      || v.status !== 'active' || v.objective === 'physical' || v.coverage_hold_id || !matchesVoyageTerms(watch, v)) return invalid();
    notifyVoyageChange(watch.watch_id);
    return v;
  },
  async confirmBalance(watch: HedgedVoyageWatch, review: VoyageBalanceArtifact): Promise<HedgedVoyageWatch> {
    if (!isWatch(watch) || !validVoyageBalance({ ...review }) || review.confirmed_revision
      || !matchesCoverage(review, watch) || Date.parse(watch.cutoff_at) <= Date.now()) return invalid();
    const { artifact_id, revision, coverage_hold_id, fuel_needed_mt, swap_open_mt } = review;
    const matched = compareDecimals(fuel_needed_mt, swap_open_mt) === 0;
    if (matched && (compareDecimals(fuel_needed_mt, '0') === 0
      || (!watch.open_balance && compareDecimals(fuel_needed_mt, watch.quantity_mt) === 0))) return invalid();
    const result = await request(pathFor(watch.watch_id) + '/confirm-balance', {
      artifact_id, expected_revision: revision, coverage_hold_id, fuel_needed_mt, swap_open_mt,
    });
    const expected = matched ? { ...watch, quantity_mt: fuel_needed_mt } : watch;
    if (!isWatch(result) || result.balance_review_required || result.watch_id !== watch.watch_id || result.revision !== watch.revision + 1
      || result.status !== 'active' || result.objective === 'physical' || !matchesVoyageTerms(expected, result)
      || result.remind_at !== watch.remind_at) return invalid();
    if (matched ? result.coverage_hold_id != null : (!result.open_balance || result.coverage_hold_id === coverage_hold_id
      || compareDecimals(result.open_balance.fuel_needed_mt, fuel_needed_mt) !== 0
      || compareDecimals(result.open_balance.swap_open_mt, swap_open_mt) !== 0)) return invalid();
    notifyVoyageChange(watch.watch_id);
    return result;
  },
  async review(id: string, input: VoyageQuote, signal?: AbortSignal): Promise<VoyageReview> {
    const v = await request(pathFor(id) + '/review', input, signal);
    return isReview(v) && v.watch_id === id && v.revision === input.expected_revision ? v : invalid();
  },
};
