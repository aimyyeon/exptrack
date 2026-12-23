/** Max amount: 999,999,999.99 in minor units. */
export const MAX_AMOUNT_CENTS = 99_999_999_999;
export const MAX_DESCRIPTION_LENGTH = 140;
export const MAX_NOTE_LENGTH = 140;
export const MAX_CATEGORY_LENGTH = 60;
export const MAX_PAYMENT_METHOD_LENGTH = 40;
export const MAX_POT_NAME_LENGTH = 40;
export const MAX_PRESET_LABEL_LENGTH = 40;
export const MAX_PRESETS = 20;

const DECIMAL_AMOUNT = /^\d+(?:\.\d+)?$/;

/** Parse a positive decimal `amount` (number or numeric string) into integer cents. */
export function parseAmountToCents(
  value: unknown,
  fieldName = "amount",
): { ok: true; cents: number } | { ok: false; error: string } {
  let numeric: number;
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_AMOUNT.test(trimmed)) {
      return { ok: false, error: `${fieldName} must be a positive number (e.g. 12.50)` };
    }
    numeric = Number(trimmed);
  } else {
    return { ok: false, error: `${fieldName} must be a positive number (e.g. 12.50)` };
  }
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return { ok: false, error: `${fieldName} must be greater than 0` };
  }
  const cents = Math.round(numeric * 100);
  if (cents <= 0) {
    return { ok: false, error: `${fieldName} is too small (minimum 0.01)` };
  }
  if (cents > MAX_AMOUNT_CENTS) {
    return { ok: false, error: `${fieldName} is too large` };
  }
  return { ok: true, cents };
}

/** Validate an integer `amount_cents` value. */
export function parseCents(
  value: unknown,
  fieldName = "amount_cents",
): { ok: true; cents: number } | { ok: false; error: string } {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: `${fieldName} must be an integer number of cents` };
    }
  } else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    value = Number(value.trim());
  } else {
    return { ok: false, error: `${fieldName} must be an integer number of cents` };
  }
  const cents = value as number;
  if (cents <= 0) return { ok: false, error: `${fieldName} must be greater than 0` };
  if (cents > MAX_AMOUNT_CENTS) return { ok: false, error: `${fieldName} is too large` };
  return { ok: true, cents };
}

export function normalizeDescription(value: unknown, maxLength = MAX_DESCRIPTION_LENGTH): string {
  if (typeof value !== "string") return "";
  // Trim leading/trailing whitespace, preserve the exact wording inside, cap at 140 chars.
  return value.trim().slice(0, maxLength).trim();
}

export function normalizeCategory(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_CATEGORY_LENGTH).trim();
}

export function normalizePotName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_POT_NAME_LENGTH).trim();
}

export function normalizeEmoji(value: unknown, fallback = "📦"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return Array.from(trimmed).slice(0, 4).join("");
}

export function normalizeCurrency(value: unknown): { ok: true; currency: string } | { ok: false; error: string } {
  if (typeof value !== "string" || !/^[A-Za-z]{3}$/.test(value.trim())) {
    return { ok: false, error: "currency must be a 3-letter ISO 4217 code (e.g. MYR)" };
  }
  return { ok: true, currency: value.trim().toUpperCase() };
}

export function normalizePaymentMethod(value: unknown): { ok: true; method: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, method: null };
  if (typeof value !== "string") return { ok: false, error: "payment_method must be a string or null" };
  const trimmed = value.trim().slice(0, MAX_PAYMENT_METHOD_LENGTH).trim();
  return { ok: true, method: trimmed.length > 0 ? trimmed : null };
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

/** Parse a positive decimal exchange rate (1 original_currency = rate base_currency). */
export function parseExchangeRate(
  value: unknown,
  fieldName = "exchange_rate",
): { ok: true; rate: number } | { ok: false; error: string } {
  let numeric: number;
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_AMOUNT.test(trimmed)) {
      return { ok: false, error: `${fieldName} must be a positive number (e.g. 1.12)` };
    }
    numeric = Number(trimmed);
  } else {
    return { ok: false, error: `${fieldName} must be a positive number (e.g. 1.12)` };
  }
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 1_000_000) {
    return { ok: false, error: `${fieldName} must be greater than 0 and at most 1,000,000` };
  }
  return { ok: true, rate: Math.round(numeric * 1_000_000) / 1_000_000 };
}
