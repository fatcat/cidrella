/**
 * A time as SQLite's datetime('now') writes it: 'YYYY-MM-DD HH:MM:SS', UTC.
 * Takes anything Date does (epoch milliseconds, an ISO string, a Date); null
 * for what is not a time.
 */
export function sqlTime(value) {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Milliseconds since the epoch for a time as SQLite writes it, which carries
 * no zone and is UTC by convention, or for an ISO string with its own zone.
 * NaN for anything else. Date.parse alone would read the first as local time.
 */
export function sqlTimeMs(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return NaN;
  const withT = raw.replace(' ', 'T');
  return Date.parse(/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(withT) ? withT : `${withT}Z`);
}
