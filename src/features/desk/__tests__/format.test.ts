import { describe, expect, it } from 'vitest';
import { compareDecimals, formatDecimal, formatUsdDecimal, formatUsdDifference, sumDecimals, sumLadderValueUsd } from '../format';

describe('Desk decimal formatting', () => {
  it('groups the integer digits and keeps every fraction digit as sent', () => {
    expect(formatDecimal('1870000.00')).toBe('1,870,000.00');
    expect(formatDecimal('0.1000000000000000055511')).toBe('0.1000000000000000055511');
    expect(formatDecimal('12000.5')).toBe('12,000.5');
  });

  it('shows a missing value as a dash and an unexpected value as received', () => {
    expect(formatDecimal(null)).toBe('—');
    expect(formatDecimal('')).toBe('—');
    expect(formatDecimal('n/a')).toBe('n/a');
  });

  it('puts the dollar sign after a minus sign', () => {
    expect(formatUsdDecimal('748.00')).toBe('$748.00');
    expect(formatUsdDecimal('-5.10')).toBe('-$5.10');
  });

  it('marks a positive difference with a plus sign and leaves zero unsigned', () => {
    expect(formatUsdDifference('8.50')).toBe('+$8.50');
    expect(formatUsdDifference('-3.10')).toBe('-$3.10');
    expect(formatUsdDifference('0.00')).toBe('$0.00');
    expect(formatUsdDifference(null)).toBe('—');
  });

  it('adds decimal strings exactly, without floating-point error', () => {
    expect(sumDecimals(['0.1', '0.2'])).toBe('0.3');
    expect(sumDecimals(['1102500.10', '1105000.20'])).toBe('2207500.30');
    expect(sumDecimals(['9007199254740993', '1'])).toBe('9007199254740994');
    expect(sumDecimals(['1000.5', '250.25', '0.125'])).toBe('1250.875');
  });

  it('keeps the signs and the widest scale of the added values', () => {
    expect(sumDecimals(['-5.10', '2'])).toBe('-3.10');
    expect(sumDecimals(['-0.05', '0.02'])).toBe('-0.03');
    expect(sumDecimals(['+1.5', '-1.5'])).toBe('0.0');
    expect(sumDecimals([])).toBe('0');
  });

  it('gives no sum when a value is not a plain decimal', () => {
    expect(sumDecimals(['1.5', 'n/a'])).toBeNull();
    expect(sumDecimals(['1e3'])).toBeNull();
  });

  it('rounds a ladder total only after summing the exact products', () => {
    const row = (quantity_mt: string, limit_price_usd: string) => ({ quantity_mt, limit_price_usd });
    expect(sumLadderValueUsd([row('100.500', '100.010')])).toBe('10051.01');
    expect(sumLadderValueUsd([row('100.49', '100.01')])).toBe('10050.00');
    expect(sumLadderValueUsd([row('100.49', '100.01'), row('100.49', '100.03')])).toBe('20102.02');
    expect(sumLadderValueUsd(Array(24).fill(row('100000', '100000.00')))).toBe('240000000000.00');
    expect(sumLadderValueUsd([row('100.007', '1.00')])).toBeNull();
    expect(sumLadderValueUsd([row('100', 'n/a')])).toBeNull();
  });

  it('compares decimal strings exactly, beyond floating-point precision', () => {
    expect(compareDecimals('100000.000000000001', '100000')).toBe(1);
    expect(compareDecimals('100000.000', '100000')).toBe(0);
    expect(compareDecimals('99999.999999999999999', '100000')).toBe(-1);
    expect(compareDecimals('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareDecimals('-2.50', '-2.5')).toBe(0);
    expect(compareDecimals('-3', '2')).toBe(-1);
    expect(compareDecimals('+0', '-0')).toBe(0);
  });

  it('gives no comparison when a value is not a plain decimal', () => {
    expect(compareDecimals('1e3', '1000')).toBeNull();
    expect(compareDecimals('1000', '')).toBeNull();
  });
});
