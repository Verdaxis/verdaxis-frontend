import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { SpreadMovement } from '../SpreadMovement';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const earlier = { spread: '42.000000', requiredBid: '2045' };
const current = { spread: '28', requiredBid: '2053.00' };

it.each([
  ['en', 'Physical incl. all fees +$8/MT · Swap bid +$22/MT · $7,000 less after hedging'],
  ['zh', '现货价（含全部费用）+$8/公吨 · 掉期买价 +$22/公吨 · 对冲后总成本少 $7,000'],
])('shows how a stronger bid outweighed higher combined costs in %s', async (language, expected) => {
  await i18n.changeLanguage(language);
  await loadNamespace('desk');
  render(<SpreadMovement earlier={earlier} current={current} quantity="500.00" />);
  expect(screen.getByTestId('spread-movement').textContent).toBe(expected);
});

it('reverses all directions when the order of checks is reversed', () => {
  render(<SpreadMovement earlier={current} current={earlier} quantity="500" />);
  expect(screen.getByTestId('spread-movement').textContent)
    .toBe('Physical incl. all fees -$8/MT · Swap bid -$22/MT · $7,000 more after hedging');
});

it('keeps the signed bid boundary even when both required bids are negative', () => {
  render(<SpreadMovement earlier={{ spread: '-2', requiredBid: '-1' }}
    current={{ spread: '-5', requiredBid: '-4' }} quantity="250.5" />);
  expect(screen.getByTestId('spread-movement').textContent)
    .toBe('Physical incl. all fees -$3/MT · Swap bid unchanged · $751.50 less after hedging');
});

it('preserves all twelve fractional digits when only the bid moves across the spread boundary', () => {
  render(<SpreadMovement earlier={{ spread: '-0.000001', requiredBid: '1500' }}
    current={{ spread: '0', requiredBid: '1500.0' }} quantity="1.000001" />);
  expect(screen.getByTestId('spread-movement').textContent)
    .toBe('Physical incl. all fees unchanged · Swap bid -$0.000001/MT · $0.000001000001 more after hedging');
});

it('shows offsetting movements but omits a completely unchanged pair', () => {
  const { rerender } = render(<SpreadMovement earlier={earlier}
    current={{ spread: '42', requiredBid: '2045.50' }} quantity="500" />);
  expect(screen.getByTestId('spread-movement').textContent)
    .toBe('Physical incl. all fees +$0.50/MT · Swap bid +$0.50/MT · Same cost after hedging');
  rerender(<SpreadMovement earlier={earlier} current={{ spread: '42', requiredBid: '2045.0' }} quantity="500" />);
  expect(screen.queryByTestId('spread-movement')).toBeNull();
});

it.each(['0', '-1', 'n/a'])('omits a comparison for invalid quantity %s', quantity => {
  render(<SpreadMovement earlier={earlier} current={current} quantity={quantity} />);
  expect(screen.queryByTestId('spread-movement')).toBeNull();
});
