import { describe, expect, it } from 'vitest';
import { isPositiveDecimalUpTo } from '../formParts';

describe('isPositiveDecimalUpTo', () => {
  it('accepts a decimal above 0 and up to the exact limit', () => {
    expect(isPositiveDecimalUpTo('100000', '100000')).toBe(true);
    expect(isPositiveDecimalUpTo('100000.000', '100000')).toBe(true);
    expect(isPositiveDecimalUpTo('0.000000000000000001', '100000')).toBe(true);
  });

  it('refuses a value a little above the limit that a floating-point number rounds down to it', () => {
    expect(Number.parseFloat('100000.000000000001') <= 100_000).toBe(true);
    expect(isPositiveDecimalUpTo('100000.000000000001', '100000')).toBe(false);
  });

  it('refuses 0, a negative value and a value that is not a plain decimal', () => {
    expect(isPositiveDecimalUpTo('0', '100000')).toBe(false);
    expect(isPositiveDecimalUpTo('0.000', '100000')).toBe(false);
    expect(isPositiveDecimalUpTo('-1', '100000')).toBe(false);
    expect(isPositiveDecimalUpTo('1e3', '100000')).toBe(false);
    expect(isPositiveDecimalUpTo('', '100000')).toBe(false);
  });
});
