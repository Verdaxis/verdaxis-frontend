import { expect, it } from 'vitest';
import { validMonitor } from '../../../api/spreadMonitor';
import { compareChecks } from '../SpreadMovement';

// Independent integer oracle. Inputs are millionths of a dollar or tonne.
// Their product has twelve places, including when the net cost is negative.
function decimal(units: bigint, scale = 6) {
  const divisor = 10n ** BigInt(scale);
  const abs = units < 0n ? -units : units;
  return `${units < 0n ? '-' : ''}${abs / divisor}.${String(abs % divisor).padStart(scale, '0')}`;
}

const watch = {
  watch_id: '75d00323-22ba-49a0-97e7-11acaaf9af01', revision: 2, version: 1,
  enabled: true, vessel: 'Aurora', port: 'Rotterdam', timezone: 'Europe/Amsterdam',
  cutoff_at: '2042-01-10T13:00:00Z', product: 'BIO_METHANOL', delivery_window: '2042-01',
  hedge_period: 'Jan 2042', observed_at: '2042-01-08T13:00:15Z',
  server_time: '2042-01-08T13:00:16Z', valid_until: '2042-01-08T13:00:30Z',
};

it.each(['book', 'firm'])('preserves the exact target, total and fee treatment for %s prices', mode => {
  for (const quantity of [1n, 1_000_001n, 250_500_000n, 100_000_000_000n]) {
    for (const spread of [-99_999_999_999n, -1n, 0n, 1n, 35_000_000n, 99_999_999_999n]) {
      const bid = spread < 0n ? 100_000_000_000n : 1n;
      const delivered = bid + spread;
      const delivery = delivered / 5n;
      const fees = delivered / 7n;
      const reference = {
        exit_bid_usd_per_mt: decimal(bid), delivery_usd_per_mt: decimal(delivery),
        other_costs_usd_per_mt: decimal(fees),
      };
      const source = mode === 'book'
        ? { book_supported: true, available_mt: decimal(quantity), reference, reference_until: '2042-01-08T13:15:16Z' }
        : { swap_at: watch.observed_at, supply_at: '2042-01-08T13:00:00Z', broker_fees_usd_per_mt: decimal(fees / 2n) };
      for (const entry of [1n, 100_000_000_000n]) {
        const total = (entry + spread) * quantity;
        for (const offset of [-1n, 0n, 1n]) {
          for (const comparator of ['lt', 'lte']) {
            const inside = offset > 0n || (comparator === 'lte' && offset === 0n);
            const pair = {
              ...watch, ...source, ...reference, mode, comparator, state: inside ? 'inside' : 'outside',
              quantity_mt: decimal(quantity), entry_usd_per_mt: decimal(entry),
              physical_ask_usd_per_mt: decimal(delivered - delivery - fees),
              target_usd_per_mt: decimal(spread + offset), spread_usd_per_mt: decimal(spread),
              effective_usd_per_mt: decimal(entry + spread), effective_total_usd: decimal(total, 12),
            };
            expect(validMonitor(pair), JSON.stringify(pair)).toBe(true);
            expect(validMonitor({ ...pair, state: inside ? 'outside' : 'inside' })).toBe(false);
            expect(validMonitor({ ...pair, effective_total_usd: decimal(total + 1n, 12) })).toBe(false);
          }
        }
      }
    }
  }
});

it('attributes each move to the two legs, even when they cancel or move against the physical price', () => {
  const moves = [-22_000_000n, -1n, 0n, 1n, 8_000_000n, 22_000_000n];
  const quantity = 250_500_001n;
  for (const costs of moves) {
    for (const bid of moves) {
      const change = compareChecks(
        { requiredBid: '2053', spread: '0' },
        { requiredBid: decimal(2_053_000_000n + costs), spread: decimal(costs - bid) },
        decimal(quantity),
      );
      expect(change).toEqual(costs === 0n && bid === 0n ? null : {
        costs: decimal(costs), bid: decimal(bid), spread: decimal(costs - bid),
        total: decimal((costs - bid) * quantity, 12), costsFlat: costs === 0n, bidFlat: bid === 0n, changes: [],
      });
    }
  }
});
