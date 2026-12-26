// A buyer's booking deadline is a wall-clock time in the selected port zone.
// Parsing datetime-local as a Date would silently apply the device zone.
export function bookingInstants(local: string, timeZone: string): string[] {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) || !timeZone) return [];
  const wall = Date.parse(local + ':00Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== local) return [];
  let zone: Intl.DateTimeFormat;
  try {
    zone = new Intl.DateTimeFormat('en-GB', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return [];
  }
  const localMinute = (instant: number) => {
    const parts = Object.fromEntries(zone.formatToParts(instant).map(({ type, value }) => [type, value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  };
  // Probe both sides of a clock transition. A skipped time has no exact
  // round trip. A repeated time has two and the buyer must choose one.
  const day = 86_400_000;
  const offsets = new Set([wall - day, wall, wall + day].map(t => localMinute(t) - t));
  return Array.from(offsets, offset => wall - offset)
    .filter(t => localMinute(t) === wall)
    .map(t => new Date(t).toISOString()).sort();
}

export function bookingLabel(instant: string, timeZone: string, language: string, seconds = false, timeOnly = false) {
  return zonedLabel(instant, timeZone, language, seconds, timeOnly ? 'time' : 'full');
}

/** A short notification still needs its own date and port offset. */
export function alertLabel(instant: string, timeZone: string, language: string, seconds = false) {
  return zonedLabel(instant, timeZone, language, seconds, 'compact');
}

function zonedLabel(instant: string, timeZone: string, language: string, seconds: boolean, style: 'full' | 'compact' | 'time') {
  const options: Intl.DateTimeFormatOptions = {
    ...(style !== 'time' && { year: 'numeric', month: 'short', day: 'numeric' }), hourCycle: 'h23',
    hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, timeZoneName: 'shortOffset',
  };
  const date = new Date(instant);
  try {
    if (style === 'compact') {
      const year = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric' });
      if (year.format(date) === year.format(Date.now())) options.year = undefined;
    }
    // Browsers use GMT, GMT+0 or GMT+00:00 for the same zero offset.
    return date.toLocaleString(language, { ...options, timeZone })
      .replace(/GMT(?:[+−-]00?(?::00)?)?(?![+−\d:-])/, 'UTC');
  } catch {
    return date.toISOString().slice(0, seconds ? 19 : 16).replace('T', ' ') + ' UTC';
  }
}

/** Shorten only times shown beside a full booking deadline. The year and
 * offset must match in the port zone, including across a DST change. */
export function relatedBookingLabel(instant: string, cutoff: string, timeZone: string, language: string,
  seconds = false, precedingReminder?: number) {
  const date = new Date(instant);
  try {
    const context = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', timeZoneName: 'shortOffset' });
    if (context.format(date) === context.format(new Date(cutoff))) {
      // Share the preceding reminder’s date only when both are actually
      // displayed and there has been no intervening clock change.
      const day = precedingReminder == null ? undefined : new Intl.DateTimeFormat('en', {
        timeZone, year: 'numeric', month: 'numeric', day: 'numeric', timeZoneName: 'shortOffset',
      });
      const shareDate = day && day.format(precedingReminder) === day.format(date);
      return date.toLocaleString(language, {
        timeZone, ...(!shareDate && { month: 'short', day: 'numeric' }), hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
        second: seconds ? '2-digit' : undefined,
      });
    }
  } catch {
    // The same UTC fallback as the adjacent deadline.
  }
  return bookingLabel(instant, timeZone, language, seconds);
}
