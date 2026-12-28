import React from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { MonitorPair, MonitorTerms, SpreadQuestion } from '../../../api/spreadMonitor';
import { compareDecimals, multiplyDecimals, sumDecimals } from '../../../format';
import { SpreadAnswer } from '../SpreadAnswer';
import { nextReading } from '../watchReading';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

function pair(spread = '28', target = '35', comparator: 'lt' | 'lte' = 'lt', quantity = '500'): MonitorTerms & MonitorPair {
  const effective = sumDecimals(['2000', spread])!;
  const position = compareDecimals(spread, target);
  return {
    watch_id: crypto.randomUUID(), revision: 2, vessel: 'Aurora', port: 'Rotterdam',
    timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00Z',
    product: 'BIO_METHANOL', hedge_period: 'Jan 2042', delivery_window: '2042-01', quantity_mt: quantity,
    entry_usd_per_mt: '2000', target_usd_per_mt: target, comparator,
    version: 1, enabled: true, mode: 'firm', server_time: '2042-01-08T13:00:06Z',
    state: position === -1 || (position === 0 && comparator === 'lte') ? 'inside' : 'outside',
    physical_ask_usd_per_mt: sumDecimals([spread, '2040'])!, delivery_usd_per_mt: '18',
    other_costs_usd_per_mt: '2', broker_fees_usd_per_mt: '1.5', exit_bid_usd_per_mt: '2060',
    spread_usd_per_mt: spread, effective_usd_per_mt: effective, effective_total_usd: multiplyDecimals(effective, quantity)!,
    swap_at: '2042-01-08T13:00:04Z', supply_at: '2042-01-08T13:00:02Z',
    observed_at: '2042-01-08T13:00:04Z', valid_until: '2042-01-08T13:01:02Z',
  };
}

function answer(question: SpreadQuestion, data = pair()) {
  render(<SpreadAnswer data={data} question={question} />);
  return screen.getByTestId('monitor-answer').textContent;
}

it.each([
  ['en', 'Compared with the previous quotes'],
  ['zh', '与上组报价相比'],
])('avoids dating a late fuel revision after a newer swap quote in %s', async (language, label) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  const first = pair();
  const late = { ...pair('24'), watch_id: first.watch_id, supply_at: '2042-01-08T13:00:03Z',
    server_time: '2042-01-08T13:00:08Z' };
  const prior = nextReading(first, 1, 15000);
  const current = nextReading(late, 1, 15000, prior);
  render(<SpreadAnswer data={late} question={{ kind: 'movement' }} movement={current?.movement} />);
  const text = screen.getByTestId('spread-movement').textContent;
  expect(text).toContain(label);
  expect(text).toContain('-$4');
  expect(text).not.toContain('14:00:04');
});

it('dates the move when both quotes advance past the earlier comparison', () => {
  const first = pair();
  const second = { ...pair('24'), watch_id: first.watch_id, supply_at: '2042-01-08T13:00:05Z',
    observed_at: '2042-01-08T13:00:06Z', swap_at: '2042-01-08T13:00:06Z' };
  const current = nextReading(second, 1, 15000, nextReading(first, 1, 15000));
  render(<SpreadAnswer data={second} question={{ kind: 'movement' }} movement={current?.movement} />);
  expect(screen.getByTestId('spread-movement').textContent).toContain('Since 14:00:04');
});

it.each([
  ['lt', '28', 'Delivery can rise by less than $7/MT ($3,500 total).'],
  ['lte', '28.000000', 'Delivery can rise by up to $7/MT ($3,500 total).'],
  ['lt', '35', 'You’re at the limit. Delivery needs to come down.'],
  ['lte', '35', 'You’re on target. Any increase in delivery would put you over.'],
  ['lt', '40', 'Delivery needs to fall by more than $5/MT ($2,500 total).'],
  ['lte', '40', 'Delivery needs to fall by at least $5/MT ($2,500 total).'],
  ['lt', '53', 'Even free delivery would miss your target.'],
  ['lte', '53', 'Only free delivery works. That’s a cut of $18/MT ($9,000 total).'],
  ['lte', '53.000001', 'Even free delivery would miss your target.'],
] as const)('answers for %s at %s without confusing an increment with the full delivery fee', (comparator, spread, text) => {
  expect(answer({ kind: 'delivery' }, pair(spread, '35', comparator))).toBe(text);
});

it('does not suggest cutting a zero delivery charge to get under a strict target', () => {
  const data = { ...pair('35'), delivery_usd_per_mt: '0', physical_ask_usd_per_mt: '2093' };
  expect(answer({ kind: 'delivery' }, data)).toContain('Even free delivery');
});

it.each([
  ['lt', 'Below $2,093/MT delivered. With $18/MT for delivery, fuel needs to be below $2,075/MT.'],
  ['lte', 'Up to $2,093/MT delivered. With $18/MT for delivery, fuel can cost up to $2,075/MT.'],
] as const)('solves the %s supplier limit without charging the broker twice', (comparator, expected) => {
  expect(answer({ kind: 'offer' }, pair('28', '35', comparator))).toBe(expected);
});

it('keeps the delivered boundary unchanged as the ask, delivery and entry move', () => {
  const revised = { ...pair('36'), physical_ask_usd_per_mt: '2064', delivery_usd_per_mt: '30',
    entry_usd_per_mt: '1950', effective_usd_per_mt: '1986', effective_total_usd: '993000' };
  expect(answer({ kind: 'offer' }, revised))
    .toBe('Below $2,093/MT delivered. With $30/MT for delivery, fuel needs to be below $2,063/MT.');
});

it('quotes a single delivered limit when delivery is included', () => {
  const included = { ...pair('28', '-0.000001'), delivery_usd_per_mt: '0', physical_ask_usd_per_mt: '2086' };
  expect(answer({ kind: 'offer' }, included)).toBe('Below $2,057.999999/MT delivered.');
});

it('does not suggest a zero or negative fuel price when delivery exhausts the allowance', () => {
  expect(answer({ kind: 'offer' }, pair('28', '-2040')))
    .toBe('Below $18/MT delivered. Delivery alone leaves no room for fuel.');
});

it.each(['-2058', '-2059'])('explains when no positive supplier price works for target %s', target => {
  expect(answer({ kind: 'offer' }, pair('28', target, 'lte')))
    .toBe('At this bid, no positive delivered price meets your target.');
});

it('distinguishes the delivered and fuel-only prices in Chinese', async () => {
  await i18n.changeLanguage('zh');
  await loadNamespace('desk');
  expect(answer({ kind: 'offer' })).toBe('到船价须低于 $2,093/公吨。按 $18/公吨 的配送费算，燃料价须低于 $2,075/公吨。');
});

it.each([
  ['lt', '6.999999', 'At $34.999999/MT, you’d meet your target.'],
  ['lt', '7', 'At $35/MT, you’d hit the limit and miss your target.'],
  ['lte', '7.0000', 'At $35/MT, you’d meet your target.'],
  ['lte', '7.000001', 'At $35.000001/MT, you’d be over target.'],
] as const)('checks a %s target with an additional %s per tonne', (comparator, increase, text) => {
  expect(answer({ kind: 'delivery_increase', usd_per_mt: increase }, pair('28', '35', comparator))).toContain(text);
});

it('preserves all twelve digits of the whole-stem change on a negative spread', () => {
  expect(answer({ kind: 'delivery_increase', usd_per_mt: '0.000001' }, pair('-2.000001', '-2', 'lte', '1.000001')))
    .toBe('An extra $0.000001/MT for delivery adds $0.000001000001. At -$2/MT, you’d meet your target.');
});

it.each(['0', '-1', '2e2', '0.0000001', '100000.000001'])('does not display an invalid increment of %s', usd_per_mt => {
  render(<SpreadAnswer data={pair()} question={{ kind: 'delivery_increase', usd_per_mt }} />);
  expect(screen.queryByTestId('monitor-answer')).toBeNull();
});

it.each([
  ['lt', '28', '35', 'Your spread is $7/MT below target ($3,500 total).'],
  ['lt', '-3', '-5', 'Your spread is $2/MT above target ($1,000 total).'],
  ['lt', '-5', '-3', 'Your spread is $2/MT below target ($1,000 total).'],
  ['lt', '0', '0', 'Your spread is exactly $0/MT. You need it lower.'],
  ['lte', '-2', '-2', 'Your spread is exactly -$2/MT. That meets your target.'],
] as const)('compares %s spread %s with target %s rather than a previous price', (comparator, spread, target, expected) => {
  expect(answer({ kind: 'margin' }, pair(spread, target, comparator))).toBe(expected);
});

it.each([
  ['lt', '28', '35', 'You need a swap bid above $2,053/MT.'],
  ['lte', '28', '35', 'You need a swap bid of at least $2,053/MT.'],
  ['lt', '-2', '-5', 'You need a swap bid above $2,063/MT.'],
  ['lt', '-2025', '35', 'Any positive swap bid would meet your target.'],
  ['lte', '-2026', '35', 'Any positive swap bid would meet your target.'],
] as const)('includes broker fees exactly once for %s spread %s against %s', (comparator, spread, target, expected) => {
  expect(answer({ kind: 'bid' }, pair(spread, target, comparator))).toBe(expected);
});

it('updates a book estimate in Chinese when prices move', async () => {
  await i18n.changeLanguage('zh');
  await loadNamespace('desk');
  const show = (spread: string) => <SpreadAnswer data={{ ...pair(spread), mode: 'book', broker_fees_usd_per_mt: undefined }}
    question={{ kind: 'delivery' }} />;
  const { rerender } = render(show('28'));
  expect(screen.getByTestId('monitor-answer').textContent).toBe('配送费涨幅须低于 $7/公吨（整船 $3,500）。');
  rerender(show('35'));
  expect(screen.getByTestId('monitor-answer').textContent).toBe('价差刚好触及上限，配送费还得降一点。');
});

it.each([
  ['lt', '3499.99', '$1,017,499.99', 'That’s $0.01 below target.'],
  ['lt', '3500', '$1,017,500', 'That hits the limit, so you’d miss your target.'],
  ['lte', '3500.000000', '$1,017,500', 'That meets your target exactly.'],
  ['lte', '3500.01', '$1,017,500.01', 'That’s $0.01 over target.'],
] as const)('applies the %s comparison to a whole-stem increase of $%s', (comparator, usd_total, total, result) => {
  const text = answer({ kind: 'delivery_total_increase', usd_total }, pair('28', '35', comparator));
  expect(text).toContain('An extra $');
  expect(text).toContain('the hedged total to ' + total + '. ' + result);
});

it('compares a $1 increase on 3 MT without rounding the recurring per-tonne rate', () => {
  const text = answer({ kind: 'delivery_total_increase', usd_total: '1' }, pair('28', '28.333333', 'lte', '3'));
  expect(text).toBe('An extra $1 for delivery brings the hedged total to $6,085. That’s $0.000001 over target.');
});

it('preserves a twelve-place remaining gap with fractional tonnes', () => {
  const text = answer({ kind: 'delivery_total_increase', usd_total: '0.000001' }, pair('28', '28.000001', 'lt', '1.000001'));
  expect(text).toContain('$2,028.002029. That’s $0.000000000001 below target.');
});

it('keeps the direction of signed spreads and targets for a whole-stem increase', () => {
  const text = answer({ kind: 'delivery_total_increase', usd_total: '500.999999' }, pair('-5', '-3', 'lt', '250.5'));
  expect(text).toContain('$500,248.499999. That’s $0.000001 below target.');
});

it('handles the maximum allowed increase without losing a fraction', () => {
  const text = answer({ kind: 'delivery_total_increase', usd_total: '10000000000' }, pair('28', '35', 'lt', '0.000001'));
  expect(text).toContain('$10,000,000,000.002028. That’s $9,999,999,999.999993 over target.');
});

it('explains a whole-stem increase at the strict boundary in Chinese', async () => {
  await i18n.changeLanguage('zh');
  await loadNamespace('desk');
  expect(answer({ kind: 'delivery_total_increase', usd_total: '3500' }))
    .toBe('配送费多付 $3,500，对冲后总成本为 $1,017,500。正好触及上限，还得再低一点才达标。');
});

it('classifies an equivalent increase the same way in dollars per tonne and dollars per stem', async () => {
  // Test the decisions independently of the wording in either locale.
  const labels = createInstance();
  await labels.init({ lng: 'en', resources: { en: { desk: { spreadAnswer: {
    increase: '', meets: 'inside', hits: 'equality', misses: 'outside',
    totalIncrease: '{{outcome}}', totalBelow: 'inside', totalMeets: 'inside',
    totalHits: 'equality', totalAbove: 'outside',
  } } } } });
  const view = render(<></>);
  function decision(data: ReturnType<typeof pair>, question: SpreadQuestion) {
    view.rerender(<I18nextProvider i18n={labels}><SpreadAnswer data={data} question={question} /></I18nextProvider>);
    return view.getByTestId('monitor-answer').textContent?.match(/inside|outside|equality/)?.[0];
  }
  for (const [quantity, usd_per_mt, usd_total] of [
    ['500', '7', '3500'], ['250.5', '7', '1753.5'], ['1.000001', '1', '1.000001'],
    ['500', '0.000001', '0.0005'], ['0.000001', '1000', '0.001'],
  ]) {
    for (const spread of ['-10', '0', '28']) {
      for (const comparator of ['lt', 'lte'] as const) {
        for (const delta of ['-0.000001', '0', '0.000001']) {
          const target = sumDecimals([spread, usd_per_mt, delta])!;
          const data = pair(spread, target, comparator, quantity);
          const expected = delta.startsWith('-') ? 'outside' : delta === '0' && comparator === 'lt' ? 'equality' : 'inside';
          expect(decision(data, { kind: 'delivery_increase', usd_per_mt })).toBe(expected);
          expect(decision(data, { kind: 'delivery_total_increase', usd_total })).toBe(expected);
        }
      }
    }
  }
});

it.each([
  ['delivered', '2086', '$2,086/MT delivered, $2/MT in fees and a $2,060/MT swap bid.'],
  ['before_delivery', '2068', '$2,068/MT plus $18/MT delivery and $2/MT in fees against a $2,060/MT swap bid.'],
] as const)('checks the %s price without counting delivery or broker fees twice', (basis, usd_per_mt, explanation) => {
  const text = answer({ kind: 'supplier_offer', basis, usd_per_mt });
  expect(text).toBe('Yes. The spread would be $28/MT. You’d pay $1,014,000 after hedging.');
  expect(screen.getByTestId('monitor-offer-basis').textContent).toBe(explanation);
});

it.each([
  ['lt', '2093', 'No. The spread would hit $35/MT exactly. You’d pay $1,017,500 after hedging.'],
  ['lte', '2093', 'Yes. The spread would match your $35/MT limit. You’d pay $1,017,500 after hedging.'],
  ['lt', '2092.999999', 'Yes. The spread would be $34.999999/MT. You’d pay $1,017,499.9995 after hedging.'],
  ['lte', '2093.000001', 'No. A $35.000001/MT spread would be over your limit. You’d pay $1,017,500.0005 after hedging.'],
] as const)('checks the %s target with a delivered offer of %s', (comparator, usd_per_mt, expected) => {
  const text = answer({ kind: 'supplier_offer', basis: 'delivered', usd_per_mt }, pair('28', '35', comparator));
  expect(text).toBe(expected);
});

it('uses a signed target and multiplies the full fractional spread before displaying the total', () => {
  const text = answer({ kind: 'supplier_offer', basis: 'before_delivery', usd_per_mt: '2034.999999' },
    pair('28', '-5', 'lt', '1.000001'));
  expect(text).toContain('Yes. The spread would be -$5.000001/MT');
  expect(text).toContain('$1,995.001993999999');
});

it('describes the entered basis and the unchanged inputs in Chinese', async () => {
  await i18n.changeLanguage('zh');
  await loadNamespace('desk');
  expect(answer({ kind: 'supplier_offer', basis: 'before_delivery', usd_per_mt: '2068' }))
    .toBe('可以。价差将为 $28/公吨，对冲后总成本为 $1,014,000。');
  expect(screen.getByTestId('monitor-offer-basis').textContent)
    .toBe('燃料价 $2,068/公吨，另加配送费 $18/公吨和其他费用 $2/公吨，掉期买价为 $2,060/公吨。');
});

it('makes the same decision for equivalent delivered and fuel-only quotes across the limit', async () => {
  // Generate both quotes independently in millionths of a dollar. A
  // separate broker line is part of the $2 in fees for every price.
  const labels = createInstance();
  await labels.init({ lng: 'en', resources: { en: { desk: {
    voyages: { perTonne: '{{amount}}' },
    spreadAnswer: {
      supplierYes: 'inside {{spread}} {{total}}', supplierNo: 'outside {{spread}} {{total}}',
      supplierStrict: 'strict {{spread}} {{total}}', supplierExact: 'exact {{spread}} {{total}}',
    },
  } } } });
  const view = render(<></>);
  const rate = (micros: number) => (micros / 1_000_000).toFixed(6);
  for (const [delivery, quantity] of [[0, '500'], [1, '0.000001'], [18_000_000, '250.5'],
    [30_000_000, '1.000001'], [25_125_125, '99999.999999']] as const) {
    for (const target of [-5, 0, 35]) {
      for (const comparator of ['lt', 'lte'] as const) {
        const data = { ...pair('28', String(target), comparator, quantity),
          physical_ask_usd_per_mt: rate(2_086_000_000 - delivery), delivery_usd_per_mt: rate(delivery) };
        for (const delta of [-1, 0, 1]) {
          const delivered = (2060 + target - 2) * 1_000_000 + delta;
          const result = (basis: 'delivered' | 'before_delivery', price: number) => {
            const question = { kind: 'supplier_offer' as const, basis, usd_per_mt: rate(price) };
            view.rerender(<I18nextProvider i18n={labels}><SpreadAnswer data={data} question={question} /></I18nextProvider>);
            return view.getByTestId('monitor-answer').textContent;
          };
          const expected = delta < 0 ? 'inside' : delta > 0 ? 'outside' : comparator === 'lt' ? 'strict' : 'exact';
          const answer = result('delivered', delivered);
          expect(answer).toContain(expected);
          expect(result('before_delivery', delivered - delivery)).toBe(answer);
        }
      }
    }
  }
});
