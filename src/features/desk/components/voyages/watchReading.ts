import { createContext } from 'react';
import type { MonitorPair, MonitorTerms } from '../../api/spreadMonitor';
import { sumDecimals } from '../../format';
import { compareChecks, type Charges } from './SpreadMovement';

// An absent comparison has no baseline. Null means two observations matched.
export type PriceChange = null | {
  since?: string;
  change: NonNullable<ReturnType<typeof compareChecks>>;
};

export interface Reading {
  scope: string;
  observed: string;
  expires: number;
  wall: number;
  spread: string;
  requiredBid: string;
  charges: Charges;
  movement?: PriceChange;
}

// A crossing moves the visible watch to a new message in one React commit.
// Hand off one still-current observation within that feed only. Nothing
// survives a gap between mounts, a thread change, or closing the chat.
export const WatchHandoff = createContext<Map<string, Reading> | null>(null);

export function nextReading(
  data: MonitorTerms & MonitorPair, owner: number, ttl: number, previous?: Reading,
): Reading | undefined {
  const target = data.target_usd_per_mt;
  const requiredBid = sumDecimals([data.spread_usd_per_mt, data.exit_bid_usd_per_mt,
    target.startsWith('-') ? target.slice(1) : '-' + target]);
  // Other costs already include the swap dealer's fee. Split it out once
  // so a revised dealer fee cannot look like a change to delivery.
  const broker = data.broker_fees_usd_per_mt ?? '0';
  const other = sumDecimals([data.other_costs_usd_per_mt, '-' + broker]);
  if (!requiredBid || !other || ttl <= 0) return;
  const scope = JSON.stringify([owner, data.watch_id, data.revision, data.version, data.mode, data.quantity_mt,
    data.entry_usd_per_mt, target, data.comparator, data.reference_until]);
  const now = performance.now();
  const wall = Date.now();
  const current: Reading = {
    scope, observed: data.observed_at, expires: now + ttl, wall: wall + ttl,
    spread: data.spread_usd_per_mt, requiredBid,
    charges: { fuel: data.physical_ask_usd_per_mt, delivery: data.delivery_usd_per_mt, other, broker },
  };
  if (previous?.scope === scope && previous.expires > now && previous.wall > wall
    && Date.parse(previous.observed) <= Date.parse(current.observed)) {
    const change = compareChecks(previous, current, data.quantity_mt);
    // Re-reading the same prices must not erase the reason for an alert.
    // Only the physical offer moves under a fixed book assumption.
    if (!change) {
      current.movement = previous.movement;
      if (current.movement === undefined && Date.parse(current.observed) > Date.parse(previous.observed)) {
        current.movement = null;
      }
    } else if (data.mode !== 'book' || (change.bidFlat && change.changes.every(item => item.name === 'fuel'))) {
      // A pair is dated by its newer leg. The other quote can arrive late,
      // even with an observation before that time. Only say “since” when
      // both legs advanced past the previous time at display precision.
      const second = (stamp: string) => Math.floor(Date.parse(stamp) / 1000);
      const advanced = [data.supply_at, data.swap_at, data.observed_at]
        .every(at => !at || second(at) > second(previous.observed));
      current.movement = { since: advanced ? previous.observed : undefined, change };
    }
  }
  return current;
}
