/**
 * Timezone-safe date helpers.
 *
 * All timestamps in the DB are ISO-8601 UTC strings. Day/month boundaries are
 * computed in the user's configured IANA timezone (default Asia/Kuala_Lumpur,
 * UTC+8) so a 1:00 AM local expense is never counted on the previous day.
 */

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

export interface UtcBounds {
  /** Inclusive start, ISO-8601 UTC. */
  startIso: string;
  /** Exclusive end, ISO-8601 UTC. */
  endIso: string;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string") return false;
  const tz = timeZone.trim();
  if (!tz || tz.length > 80) return false;
  // IANA names only (reject raw numeric offsets like "+08:00").
  if (/^[+-]/.test(tz) || /^\d/.test(tz) || tz.includes(" ")) return false;
  try {
    partsFormatter(tz).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function getLocalParts(instant: Date | number | string, timeZone: string): LocalParts {
  const date = instant instanceof Date ? instant : new Date(instant);
  const parts = partsFormatter(timeZone).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  let hour = read("hour");
  if (hour === 24) hour = 0;
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour,
    minute: read("minute"),
    second: read("second"),
  };
}

/** Offset of `timeZone` from UTC at the given instant, in ms (e.g. +28800000 for UTC+8). */
export function getOffsetMs(instantMs: number, timeZone: string): number {
  const truncated = Math.floor(instantMs / 1000) * 1000;
  const p = getLocalParts(truncated, timeZone);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - truncated;
}

/**
 * Convert a wall-clock date/time in `timeZone` to a UTC epoch-milliseconds value.
 * Iterates to settle on the right offset even across DST transitions.
 */
export function zonedWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string,
): number {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") {
    return Date.UTC(year, month - 1, day, hour, minute, second, ms);
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  let utc = wall - getOffsetMs(wall, timeZone);
  for (let i = 0; i < 4; i += 1) {
    const next = wall - getOffsetMs(utc, timeZone);
    if (next === utc) break;
    utc = next;
  }
  return utc;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

/** Local calendar date as YYYY-MM-DD in `timeZone`. */
export function formatLocalDate(instant: Date | number | string, timeZone: string): string {
  const p = getLocalParts(instant, timeZone);
  return `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Local month as YYYY-MM in `timeZone`. */
export function formatLocalMonth(instant: Date | number | string, timeZone: string): string {
  const p = getLocalParts(instant, timeZone);
  return `${pad4(p.year)}-${pad2(p.month)}`;
}

/** Local time as HH:mm (24h) in `timeZone`. */
export function formatLocalTime(instant: Date | number | string, timeZone: string): string {
  const p = getLocalParts(instant, timeZone);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Local datetime as YYYY-MM-DD HH:mm:ss in `timeZone`. */
export function formatLocalDateTime(instant: Date | number | string, timeZone: string): string {
  const p = getLocalParts(instant, timeZone);
  return `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/**
 * Start (inclusive) and end (exclusive) UTC bounds for a local calendar day (YYYY-MM-DD).
 * Returns null for malformed/invalid dates.
 */
export function getDayBoundsUtc(localDate: string, timeZone: string): UtcBounds | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isValidCalendarDate(year, month, day)) return null;
  const start = zonedWallTimeToUtcMs(year, month, day, 0, 0, 0, 0, timeZone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const end = zonedWallTimeToUtcMs(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    0,
    0,
    timeZone,
  );
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString() };
}

/** Start (inclusive) and end (exclusive) UTC bounds for a local calendar month (month: 1-12). */
export function getMonthBoundsUtc(year: number, month: number, timeZone: string): UtcBounds {
  const start = zonedWallTimeToUtcMs(year, month, 1, 0, 0, 0, 0, timeZone);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const end = zonedWallTimeToUtcMs(nextYear, nextMonth, 1, 0, 0, 0, 0, timeZone);
  return { startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString() };
}

export type SpentAtResult =
  | { ok: true; iso: string; date: Date }
  | { ok: false; error: string };

const NAIVE_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

const EXPLICIT_DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):?(\d{2}))$/;

/**
 * Parse a `spent_at` value into a normalized ISO-8601 UTC string.
 * - missing/empty -> `fallback` (usually "now")
 * - ISO with Z or numeric offset -> honored as-is
 * - ISO-like without zone (e.g. "2026-12-23T08:30" from a datetime-local input)
 *   -> interpreted as wall time in the user's configured timezone
 */
export function parseSpentAt(
  input: unknown,
  timeZone: string,
  fallback: Date = new Date(),
  fieldName = "spent_at",
): SpentAtResult {
  if (input === undefined || input === null) {
    return { ok: true, iso: fallback.toISOString(), date: fallback };
  }
  if (typeof input !== "string") {
    return { ok: false, error: `${fieldName} must be an ISO-8601 date/time string` };
  }
  const raw = input.trim();
  if (!raw) {
    return { ok: true, iso: fallback.toISOString(), date: fallback };
  }

  const naive = NAIVE_DATETIME.exec(raw);
  if (naive) {
    const year = Number(naive[1]);
    const month = Number(naive[2]);
    const day = Number(naive[3]);
    const hour = Number(naive[4] ?? "0");
    const minute = Number(naive[5] ?? "0");
    const second = Number(naive[6] ?? "0");
    const ms = Number((naive[7] ?? "0").padEnd(3, "0"));
    if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
      return { ok: false, error: `${fieldName} is not a valid date/time` };
    }
    const utcMs = zonedWallTimeToUtcMs(year, month, day, hour, minute, second, ms, timeZone);
    const date = new Date(utcMs);
    return { ok: true, iso: date.toISOString(), date };
  }

  const explicit = EXPLICIT_DATETIME.exec(raw);
  if (!explicit) {
    return {
      ok: false,
      error: `${fieldName} must be ISO-8601, e.g. 2026-12-23T08:30:00+08:00 or 2026-12-23T00:30:00.000Z`,
    };
  }
  const year = Number(explicit[1]);
  const month = Number(explicit[2]);
  const day = Number(explicit[3]);
  const hour = Number(explicit[4]);
  const minute = Number(explicit[5]);
  const second = Number(explicit[6] ?? "0");
  const ms = Number((explicit[7] ?? "0").padEnd(3, "0").slice(0, 3));
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return { ok: false, error: `${fieldName} is not a valid date/time` };
  }
  let offsetMs = 0;
  if (explicit[8] !== "Z") {
    const sign = explicit[9] === "+" ? 1 : -1;
    const offHour = Number(explicit[10]);
    const offMinute = Number(explicit[11]);
    if (offHour > 14 || offMinute > 59 || (offHour === 14 && offMinute > 0)) {
      return { ok: false, error: `${fieldName} has an invalid UTC offset` };
    }
    offsetMs = sign * (offHour * 60 + offMinute) * 60_000;
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const date = new Date(wall - offsetMs);
  return { ok: true, iso: date.toISOString(), date };
}
