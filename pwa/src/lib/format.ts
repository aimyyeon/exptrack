import type { Category } from "./types";

export const CURRENCY_SYMBOLS: Record<string, string> = {
  MYR: "RM",
  SAR: "SAR",
  SGD: "S$",
  USD: "$",
  AED: "AED",
  QAR: "QAR",
  EUR: "€",
  GBP: "£",
  IDR: "Rp",
  THB: "฿",
  JPY: "¥",
  CNY: "¥",
  KRW: "₩",
  TRY: "₺",
  INR: "₹",
  HKD: "HK$",
  TWD: "NT$",
  AUD: "A$",
  CAD: "C$",
};

export const CURRENCY_OPTIONS = [
  "MYR",
  "SAR",
  "SGD",
  "USD",
  "AED",
  "GBP",
  "EUR",
  "THB",
  "IDR",
  "JPY",
  "CNY",
  "KRW",
  "QAR",
  "TRY",
  "AUD",
  "CAD",
  "HKD",
  "TWD",
  "INR",
];

export const CURRENCY_LABELS: Record<string, string> = {
  MYR: "Malaysian Ringgit",
  SAR: "Saudi Riyal",
  SGD: "Singapore Dollar",
  USD: "US Dollar",
  AED: "UAE Dirham",
  GBP: "British Pound",
  EUR: "Euro",
  THB: "Thai Baht",
  IDR: "Indonesian Rupiah",
  JPY: "Japanese Yen",
  CNY: "Chinese Yuan",
  KRW: "South Korean Won",
  QAR: "Qatari Riyal",
  TRY: "Turkish Lira",
  AUD: "Australian Dollar",
  CAD: "Canadian Dollar",
  HKD: "Hong Kong Dollar",
  TWD: "Taiwan Dollar",
  INR: "Indian Rupee",
};

export const TIMEZONE_OPTIONS = [
  "Asia/Kuala_Lumpur",
  "Asia/Riyadh",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Australia/Sydney",
  "UTC",
];

export const PAYMENT_METHODS = ["Cash", "DuitNow QR", "Card", "E-Wallet", "Bank Transfer"];

export const COLOR_PALETTE = [
  "#F97316",
  "#3B82F6",
  "#22C55E",
  "#EC4899",
  "#8B5CF6",
  "#14B8A6",
  "#EAB308",
  "#6366F1",
  "#9CA3AF",
];

export function currencySymbol(code: string): string {
  return CURRENCY_SYMBOLS[code.toUpperCase()] ?? `${code.toUpperCase()} `;
}

/** Format integer cents for display, e.g. 2850 -> "RM 28.50". */
export function formatMoney(cents: number, currency = "MYR"): string {
  const sym = currencySymbol(currency);
  const value = (Math.abs(cents) / 100).toLocaleString("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = cents < 0 ? "-" : "";
  const needsSpace = /[A-Za-z]$/.test(sym);
  return `${sign}${sym}${needsSpace ? " " : ""}${value}`;
}

/** Format integer cents as raw decimal amount, e.g. 2850 -> "28.50". */
export function centsToAmountString(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** Parse user-typed amount into integer cents; null if invalid or not positive. */
export function parseAmountInput(input: string): number | null {
  const trimmed = input.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  const cents = Math.round(value * 100);
  return cents > 0 ? cents : null;
}

export function statusColor(percent: number): string {
  if (percent < 80) return "#22C55E";
  if (percent <= 100) return "#F59E0B";
  return "#EF4444";
}

export function statusLabel(percent: number): string {
  if (percent < 80) return "On track";
  if (percent <= 100) return "Near limit";
  return "Over budget";
}

export function budgetPercent(spentCents: number, budgetCents: number): number {
  if (budgetCents <= 0) return spentCents > 0 ? 999 : 0;
  return (spentCents / budgetCents) * 100;
}

// ---------------------------------------------------------------------------
// Timezone-aware date helpers (all boundaries follow settings.timezone)
// ---------------------------------------------------------------------------

export function localDateInTz(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  }
}

export function localMonthInTz(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function localPartsInTz(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const num = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  let hour = num("hour");
  if (hour === 24) hour = 0;
  return { year: num("year"), month: num("month"), day: num("day"), hour, minute: num("minute") };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** ISO instant -> "YYYY-MM-DDTHH:mm" in the configured timezone (for datetime-local inputs). */
export function toDatetimeLocalValue(iso: string, timeZone: string): string {
  const p = localPartsInTz(new Date(iso), timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Current time as "YYYY-MM-DDTHH:mm" in the configured timezone. */
export function nowDatetimeLocalValue(timeZone: string): string {
  return toDatetimeLocalValue(new Date().toISOString(), timeZone);
}

/** ISO instant -> "HH:mm" local time. */
export function formatLocalTime(iso: string, timeZone: string): string {
  const p = localPartsInTz(new Date(iso), timeZone);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** Local calendar date string of an ISO instant in the configured timezone. */
export function localDateOfIso(iso: string, timeZone: string): string {
  return localDateInTz(new Date(iso), timeZone);
}

function dateFromYmd(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** "Wednesday, 23 December" for a YYYY-MM-DD local date. */
export function formatLongDate(dateStr: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(dateFromYmd(dateStr));
}

/** "Wed, 23 Dec" for a YYYY-MM-DD local date. */
export function formatShortDate(dateStr: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(dateFromYmd(dateStr));
}

/** "Today" / "Yesterday" / "Wed, 23 Dec". */
export function dayHeading(dateStr: string, todayStr: string): string {
  if (dateStr === todayStr) return "Today";
  const d = dateFromYmd(dateStr).getTime();
  const t = dateFromYmd(todayStr).getTime();
  if (t - d === 86_400_000) return "Yesterday";
  return formatShortDate(dateStr);
}

/** "December 2026" for YYYY-MM. */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)),
  );
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}`;
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, m ?? 1, 0)).getUTCDate();
}

export function categoryMeta(categories: Category[], name: string): Category {
  const found = categories.find((c) => c.name === name);
  if (found) return found;
  return { name, emoji: "📦", color: "#9CA3AF" };
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}
