/**
 * Exact money arithmetic on values that crossed the decimal boundary.
 *
 * `src/api/` turns each wire decimal into a number one time. A number keeps
 * the wire's digits in its shortest text ("12.5" for "12.50"), but a product
 * of two binary floats does not: 0.29 x 1080.5 gives 313.34499..., not
 * 313.345. These helpers read the digits back, multiply them as integers and
 * round once.
 */

/** A decimal as integer digits and a power-of-ten scale: 12.5 is 125 at scale 1. */
interface ScaledDecimal {
    digits: bigint;
    scale: number;
}

const centsScale = 2;

/** The decimal that a finite number's shortest text names, also for exponent text such as "1e-7". */
function toScaledDecimal(value: number): ScaledDecimal {
    const [mantissa, exponentText = '0'] = String(value).split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    const digits = BigInt(whole + fraction);
    const scale = fraction.length - Number(exponentText);
    if (scale >= 0) {
        return { digits, scale };
    }
    return { digits: digits * 10n ** BigInt(-scale), scale: 0 };
}

/** Integer division that rounds a half away from zero, the rounding of `formatUsd`. */
function divideRoundingHalfAway(numerator: bigint, divisor: bigint): bigint {
    const half = divisor / 2n;
    if (numerator < 0n) {
        return -((-numerator + half) / divisor);
    }
    return (numerator + half) / divisor;
}

/** The exact product rounded to whole cents, as an integer count of cents. */
function productInCents(left: ScaledDecimal, right: ScaledDecimal): bigint {
    const digits = left.digits * right.digits;
    const scale = left.scale + right.scale;
    if (scale <= centsScale) {
        return digits * 10n ** BigInt(centsScale - scale);
    }
    return divideRoundingHalfAway(digits, 10n ** BigInt(scale - centsScale));
}

/**
 * `left` times `right`, rounded to cents from the exact product. The result is
 * a number whose two-decimal text is exact, so `formatUsd` shows it as is,
 * for totals below 2^53 cents (about 90 trillion USD).
 * A non-finite input gives NaN, which `formatUsd` shows as empty text.
 */
export function multiplyToCents(left: number, right: number): number {
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
        return NaN;
    }
    const cents = productInCents(toScaledDecimal(left), toScaledDecimal(right));
    return Number(cents) / 100;
}
