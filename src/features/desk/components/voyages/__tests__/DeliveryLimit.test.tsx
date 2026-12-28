import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { DeliveryLimit, deliveryLimit } from '../DeliveryLimit';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const prices = { physical_ask_usd_per_mt: '908', exit_bid_usd_per_mt: '900', other_costs_usd_per_mt: '2' };

it.each([
  ['lt', '35.000000', 'below $25/MT ($6,262.50 for the whole stem)'],
  ['lte', '35', 'up to $25/MT ($6,262.50 for the whole stem)'],
  ['lt', '10.000001', 'below $0.000001/MT ($0.0002505 for the whole stem)'],
  ['lt', '10', 'even free delivery misses'],
  ['lte', '10', 'only a $0 delivery charge'],
  ['lte', '9.999999', 'even free delivery misses'],
] as const)('explains the %s delivery boundary at %s without rounding it into range', (comparator, target, message) => {
  const watch = { quantity_mt: '250.500000', target_usd_per_mt: target, comparator };
  render(<DeliveryLimit watch={watch} quote={prices} />);
  expect(screen.getByTestId('delivery-limit').textContent).toContain(message);
});

// Work independently in millionths of a dollar and millionths of a tonne.
const exact = (n: bigint, digits = 6) => {
  const s = (n < 0n ? -n : n).toString().padStart(digits + 1, '0');
  return (n < 0n ? '-' : '') + s.slice(0, -digits) + '.' + s.slice(-digits);
};

it('solves the spread inequality exactly across fractional, negative and extreme targets', () => {
  for (const comparator of ['lt', 'lte'] as const) {
    for (const target of [-100000000000n, -1n, 0n, 1n, 35000000n, 100000000000n]) {
      for (const [ask, bid, other] of [[1n, 1n, 0n], [1n, 100000000000n, 1n], [908000000n, 900000000n, 2000000n],
        [100000000000n, 1n, 100000000000n], [1988888888n, 2000000000n, 11111111n]]) {
        for (const tonnes of [1n, 250500000n, 99876543210n]) {
          const watch = { quantity_mt: exact(tonnes), target_usd_per_mt: exact(target), comparator };
          const result = deliveryLimit(watch, { physical_ask_usd_per_mt: exact(ask),
            exit_bid_usd_per_mt: exact(bid), other_costs_usd_per_mt: exact(other) });
          const boundary = target - (ask + other - bid);
          if (boundary < 0n || (comparator === 'lt' && boundary === 0n)) expect(result?.kind).toBe('deliveryMiss');
          else if (boundary === 0n) expect(result?.kind).toBe('deliveryZero');
          else expect(result).toEqual({ kind: comparator === 'lt' ? 'deliveryBelow' : 'deliveryUpTo',
            rate: exact(boundary), total: exact(boundary * tonnes, 12) });
        }
      }
    }
  }
});
