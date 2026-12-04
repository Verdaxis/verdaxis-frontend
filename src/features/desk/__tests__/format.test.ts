import { describe, expect, it } from 'vitest';
import { formatDecimal, formatUsdDecimal, formatUsdDifference } from '../format';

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
});
