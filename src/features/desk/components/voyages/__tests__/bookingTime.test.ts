import { describe, expect, it } from 'vitest';
import { bookingInstants, bookingLabel, relatedBookingLabel } from '../bookingTime';

describe('a port-local booking deadline', () => {
  it.each([
    ['2027-01-08T15:00', 'Europe/Amsterdam', '2027-01-08T14:00:00.000Z'],
    ['2027-07-08T15:00', 'Europe/Amsterdam', '2027-07-08T13:00:00.000Z'],
    ['2027-01-08T00:00', 'Asia/Singapore', '2027-01-07T16:00:00.000Z'],
    ['2027-01-08T00:45', 'Asia/Kolkata', '2027-01-07T19:15:00.000Z'],
    ['2027-01-08T15:00', 'UTC', '2027-01-08T15:00:00.000Z'],
  ])('maps %s in %s to UTC', (local, zone, expected) => {
    expect(bookingInstants(local, zone)).toEqual([expected]);
  });

  it('offers both occurrences of a repeated time with distinct offsets', () => {
    const zone = 'Europe/Amsterdam';
    const times = bookingInstants('2027-10-31T02:30', zone);
    expect(times).toEqual(['2027-10-31T00:30:00.000Z', '2027-10-31T01:30:00.000Z']);
    expect(bookingLabel(times[0], zone, 'en')).not.toBe(bookingLabel(times[1], zone, 'en'));
  });

  it.each(['en', 'zh'])('shortens only when the port-local year and offset match in %s', language => {
    const cutoff = '2027-01-02T14:00:00Z';
    const previous = '2026-12-31T15:45:00Z';
    const zone = 'Asia/Singapore';
    const sameYear = relatedBookingLabel('2026-12-31T16:05:00Z', cutoff, zone, language);
    expect(sameYear).toContain('00:05');
    expect(sameYear).not.toMatch(/202[67]|GMT/);
    expect(relatedBookingLabel(previous, cutoff, zone, language)).toBe(bookingLabel(previous, zone, language));
    const before = '2027-10-31T00:30:00Z';
    const after = '2027-10-31T01:30:00Z';
    const early = relatedBookingLabel(before, after, 'Europe/Amsterdam', language);
    expect(early).toBe(bookingLabel(before, 'Europe/Amsterdam', language));
    expect(early).not.toBe(bookingLabel(after, 'Europe/Amsterdam', language));
  });

  it('never normalizes a skipped time, invalid calendar date or unknown zone', () => {
    for (const local of ['2027-03-28T02:30', '2027-02-29T02:30', '2027-01-01T24:00', '']) {
      expect(bookingInstants(local, 'Europe/Amsterdam')).toEqual([]);
    }
    expect(bookingInstants('2027-01-01T03:12', 'Missing/Port')).toEqual([]);
  });
});
