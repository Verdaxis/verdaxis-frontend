const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/;

export function utcInstant(value: unknown) {
  if (typeof value !== 'string' || !UTC_TIMESTAMP.test(value)) return false;
  const date = new Date(value);
  // Date parsing can silently roll February 30 into March.
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}
