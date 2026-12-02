import { expect, it } from 'vitest';
import { multiplyToCents } from '../utils/decimalMath';

it.each([
    [0.29, 1080.5, 313.35],
    [3.3, 1090.05, 3597.17],
    [500, 1080, 540000],
    [-0.29, 1080.5, -313.35],
    [1e-7, 1e7, 1],
])('multiplies %f by %f to %f exactly', (left, right, expected) => {
    expect(multiplyToCents(left, right)).toBe(expected);
});

it('gives NaN for a value that is not finite', () => {
    expect(multiplyToCents(NaN, 2)).toBeNaN();
    expect(multiplyToCents(2, Infinity)).toBeNaN();
});
