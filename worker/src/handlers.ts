import {
  POT_PALETTE,
  currencySymbol,
  getExpenseById,
  getSavingsDepositById,
  getSavingsPotAggregate,
  getSavingsPotById,
  getSavingsPotByName,
  getSettings,
  updateSettings,
  type Category,
  type CategoryRename,
  type ExpenseRow,
  type Preset,
  type SavingsDepositJoinedRow,
  type SavingsPotAggregateRow,
  type SavingsPotRow,
  type SettingsDTO,
  type SettingsUpdates,
} from "./db";
import {
  formatLocalDate,
  formatLocalDateTime,
  formatLocalTime,
  getDayBoundsUtc,
  getLocalParts,
  getMonthBoundsUtc,
  isValidTimeZone,
  parseSpentAt,
} from "./time";
import { getExchangeRate, normalizeRate } from "./fx";
import {
  MAX_AMOUNT_CENTS,
  MAX_POT_NAME_LENGTH,
  MAX_PRESET_LABEL_LENGTH,
  MAX_PRESETS,
  isValidHexColor,
  normalizeCategory,
  normalizeCurrency,
  normalizeDescription,
  normalizeEmoji,
  normalizePaymentMethod,
  normalizePotName,
  parseAmountToCents,
  parseCents,
  parseExchangeRate,
} from "./validate";

export interface Env {
  DB: D1Database;
  PERSONAL_API_KEY?: string;
  APP_TIMEZONE?: string;
}

type BindValue = string | number | null;

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

export function apiError(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return json({ error, ...extra }, status);
}

async function readJsonObject(request: Request): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return { ok: false, response: apiError(400, "Request body must be valid JSON") };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: apiError(400, "Request body must be a JSON object") };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

interface TodayStats {
  date: string;
  total_cents: number;
  count: number;
}

async function getDayStats(db: D1Database, timeZone: string, now = new Date()): Promise<TodayStats> {
  const date = formatLocalDate(now, timeZone);
  const bounds = getDayBoundsUtc(date, timeZone);
  if (!bounds) return { date, total_cents: 0, count: 0 };
  const row = await db
    .prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS count FROM expenses WHERE spent_at >= ? AND spent_at < ?",
    )
    .bind(bounds.startIso, bounds.endIso)
    .first<{ total: number; count: number }>();
  return { date, total_cents: row?.total ?? 0, count: row?.count ?? 0 };
}

function parseAmountField(
  b: Record<string, unknown>,
): { ok: true; cents: number } | { ok: false; error: string } {
  if (b.amount_cents !== undefined && b.amount_cents !== null) {
    return parseCents(b.amount_cents, "amount_cents");
  }
  if (b.amount !== undefined && b.amount !== null) {
    return parseAmountToCents(b.amount, "amount");
  }
  return { ok: false, error: "amount is required (positive number, e.g. 12.50)" };
}

function parseOriginalAmountField(
  b: Record<string, unknown>,
): { ok: true; cents: number } | { ok: false; error: string } {
  if (b.original_amount_cents !== undefined && b.original_amount_cents !== null) {
    return parseCents(b.original_amount_cents, "original_amount_cents");
  }
  if (b.original_amount !== undefined && b.original_amount !== null) {
    return parseAmountToCents(b.original_amount, "original_amount");
  }
  return parseAmountField(b);
}

// ---------------------------------------------------------------------------
// Live FX rate lookup
// ---------------------------------------------------------------------------

export async function getFxRateHandler(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const sp = new URL(request.url).searchParams;

  const rawFrom = sp.get("from");
  if (!rawFrom || !rawFrom.trim()) {
    return apiError(400, "from currency query parameter is required (e.g. ?from=SAR)");
  }
  const fromRes = normalizeCurrency(rawFrom);
  if (!fromRes.ok) return apiError(400, fromRes.error.replace("currency", "from"));

  const rawTo = sp.get("to");
  let to = settings.currency;
  if (rawTo && rawTo.trim()) {
    const toRes = normalizeCurrency(rawTo);
    if (!toRes.ok) return apiError(400, toRes.error.replace("currency", "to"));
    to = toRes.currency;
  }

  const refreshParam = (sp.get("refresh") ?? "").trim().toLowerCase();
  const forceRefresh = refreshParam === "1" || refreshParam === "true";

  const fx = await getExchangeRate(env.DB, fromRes.currency, to, { forceRefresh });
  if (!fx.ok) return apiError(502, fx.error);
  return json(fx.data);
}

// ---------------------------------------------------------------------------
// Expenses — CRUD
// ---------------------------------------------------------------------------

export async function createExpense(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  if (b.category !== undefined && b.category !== null && typeof b.category !== "string") {
    return apiError(400, "category must be a string");
  }
  const category = normalizeCategory(b.category) || "Other";

  if (b.description !== undefined && b.description !== null && typeof b.description !== "string") {
    return apiError(400, "description must be a string");
  }
  const description = normalizeDescription(b.description) || category;

  const baseCurrency = settings.currency;
  let cents: number;
  let originalAmountCents: number | null = null;
  let originalCurrency: string | null = null;
  let exchangeRate: number | null = null;

  let foreignCurrency: string | null = null;
  const hasExplicitOriginalCurrency =
    b.original_currency !== undefined && b.original_currency !== null && b.original_currency !== "";
  if (hasExplicitOriginalCurrency) {
    const res = normalizeCurrency(b.original_currency);
    if (!res.ok) return apiError(400, res.error.replace("currency", "original_currency"));
    if (res.currency !== baseCurrency) foreignCurrency = res.currency;
  }

  if (b.currency !== undefined && b.currency !== null && b.currency !== "") {
    const res = normalizeCurrency(b.currency);
    if (!res.ok) return apiError(400, res.error);
    if (!foreignCurrency && !hasExplicitOriginalCurrency && res.currency !== baseCurrency) {
      foreignCurrency = res.currency;
    }
  }

  if (foreignCurrency) {
    const origAmount = hasExplicitOriginalCurrency ? parseOriginalAmountField(b) : parseAmountField(b);
    if (!origAmount.ok) return apiError(400, origAmount.error);
    originalAmountCents = origAmount.cents;
    originalCurrency = foreignCurrency;

    if (b.exchange_rate !== undefined && b.exchange_rate !== null && b.exchange_rate !== "") {
      const rateRes = parseExchangeRate(b.exchange_rate);
      if (!rateRes.ok) return apiError(400, rateRes.error);
      exchangeRate = rateRes.rate;
    } else {
      const fx = await getExchangeRate(env.DB, foreignCurrency, baseCurrency);
      if (!fx.ok) return apiError(502, fx.error);
      exchangeRate = normalizeRate(fx.data.rate);
    }

    const converted = Math.max(1, Math.round(originalAmountCents * exchangeRate));
    if (converted > MAX_AMOUNT_CENTS) {
      return apiError(400, "Converted amount is too large");
    }
    cents = converted;
  } else {
    const amount = parseAmountField(b);
    if (!amount.ok) return apiError(400, amount.error);
    cents = amount.cents;
  }

  const pm = normalizePaymentMethod(b.payment_method);
  if (!pm.ok) return apiError(400, pm.error);

  const spent = parseSpentAt(b.spent_at, settings.timezone);
  if (!spent.ok) return apiError(400, spent.error);

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO expenses (id, amount_cents, currency, original_amount_cents, original_currency, exchange_rate, description, category, payment_method, spent_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      cents,
      baseCurrency,
      originalAmountCents,
      originalCurrency,
      exchangeRate,
      description,
      category,
      pm.method,
      spent.iso,
      nowIso,
      nowIso,
    )
    .run();

  const created = await getExpenseById(env.DB, id);
  const today = await getDayStats(env.DB, settings.timezone);
  return json({ ...created, today_total_cents: today.total_cents, today_count: today.count }, 201);
}

interface FilterResult {
  ok: boolean;
  error?: string;
  whereSql: string;
  binds: BindValue[];
}

function buildExpenseFilter(sp: URLSearchParams, timeZone: string): FilterResult {
  const where: string[] = [];
  const binds: BindValue[] = [];

  const month = sp.get("month")?.trim();
  if (month) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) return { ok: false, error: "month must be in YYYY-MM format", whereSql: "", binds: [] };
    const bounds = getMonthBoundsUtc(Number(m[1]), Number(m[2]), timeZone);
    where.push("spent_at >= ? AND spent_at < ?");
    binds.push(bounds.startIso, bounds.endIso);
  }

  const date = sp.get("date")?.trim();
  if (date) {
    const bounds = getDayBoundsUtc(date, timeZone);
    if (!bounds) return { ok: false, error: "date must be a valid YYYY-MM-DD local date", whereSql: "", binds: [] };
    where.push("spent_at >= ? AND spent_at < ?");
    binds.push(bounds.startIso, bounds.endIso);
  }

  const from = sp.get("from")?.trim();
  if (from) {
    const bounds = getDayBoundsUtc(from, timeZone);
    if (!bounds) return { ok: false, error: "from must be a valid YYYY-MM-DD local date", whereSql: "", binds: [] };
    where.push("spent_at >= ?");
    binds.push(bounds.startIso);
  }

  const to = sp.get("to")?.trim();
  if (to) {
    const bounds = getDayBoundsUtc(to, timeZone);
    if (!bounds) return { ok: false, error: "to must be a valid YYYY-MM-DD local date", whereSql: "", binds: [] };
    where.push("spent_at < ?");
    binds.push(bounds.endIso);
  }

  const category = normalizeCategory(sp.get("category"));
  if (category) {
    where.push("category = ?");
    binds.push(category);
  }

  const q = sp.get("q")?.trim();
  if (q) {
    const escaped = q.slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`);
    where.push("description LIKE ? ESCAPE '\\'");
    binds.push(`%${escaped}%`);
  }

  return {
    ok: true,
    whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
    binds,
  };
}

export async function listExpenses(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const sp = new URL(request.url).searchParams;
  const filter = buildExpenseFilter(sp, settings.timezone);
  if (!filter.ok) return apiError(400, filter.error ?? "Invalid filter");

  const rawLimit = sp.get("limit");
  const rawOffset = sp.get("offset");
  let limit = 100;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit)) return apiError(400, "limit must be a positive integer");
    const parsedLimit = Number(rawLimit);
    if (parsedLimit < 1) return apiError(400, "limit must be at least 1");
    limit = Math.min(parsedLimit, 1000);
  }
  let offset = 0;
  if (rawOffset !== null && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset)) return apiError(400, "offset must be a non-negative integer");
    offset = Number(rawOffset);
  }

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM expenses ${filter.whereSql}`)
    .bind(...filter.binds)
    .first<{ n: number }>();

  const { results } = await env.DB.prepare(
    `SELECT * FROM expenses ${filter.whereSql} ORDER BY spent_at DESC, created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...filter.binds, limit, offset)
    .all<ExpenseRow>();

  return json({
    expenses: results ?? [],
    total: countRow?.n ?? 0,
    limit,
    offset,
    timezone: settings.timezone,
  });
}

export async function getExpense(request: Request, env: Env, id: string): Promise<Response> {
  const row = await getExpenseById(env.DB, id);
  if (!row) return apiError(404, "Expense not found");
  return json(row);
}

export async function patchExpense(request: Request, env: Env, id: string): Promise<Response> {
  const settings = await getSettings(env.DB);
  const existing = await getExpenseById(env.DB, id);
  if (!existing) return apiError(404, "Expense not found");

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  const updates: string[] = [];
  const binds: BindValue[] = [];
  const baseCurrency = settings.currency;

  const hasMoneyPatch =
    b.amount !== undefined ||
    b.amount_cents !== undefined ||
    b.currency !== undefined ||
    b.original_amount !== undefined ||
    b.original_amount_cents !== undefined ||
    b.original_currency !== undefined ||
    b.exchange_rate !== undefined;

  if (hasMoneyPatch) {
    let validatedCurrency: string | null = null;
    if (b.currency !== undefined) {
      if (b.currency === null) return apiError(400, "currency cannot be null");
      const res = normalizeCurrency(b.currency);
      if (!res.ok) return apiError(400, res.error);
      validatedCurrency = res.currency;
    }

    let targetForeignCurrency: string | null = null;
    const clearingForeign = b.original_currency === null || b.original_currency === "";
    if (b.original_currency !== undefined && !clearingForeign) {
      const res = normalizeCurrency(b.original_currency);
      if (!res.ok) return apiError(400, res.error.replace("currency", "original_currency"));
      if (res.currency !== baseCurrency) targetForeignCurrency = res.currency;
    } else if (!clearingForeign && validatedCurrency && validatedCurrency !== baseCurrency) {
      targetForeignCurrency = validatedCurrency;
    } else if (
      !clearingForeign &&
      !validatedCurrency &&
      b.amount === undefined &&
      b.amount_cents === undefined &&
      existing.original_currency &&
      existing.original_currency !== baseCurrency
    ) {
      targetForeignCurrency = existing.original_currency;
    }

    if (targetForeignCurrency) {
      let origCents: number;
      if (b.original_amount_cents !== undefined) {
        if (b.original_amount_cents === null) return apiError(400, "original_amount_cents cannot be null");
        const res = parseCents(b.original_amount_cents, "original_amount_cents");
        if (!res.ok) return apiError(400, res.error);
        origCents = res.cents;
      } else if (b.original_amount !== undefined) {
        if (b.original_amount === null) return apiError(400, "original_amount cannot be null");
        const res = parseAmountToCents(b.original_amount, "original_amount");
        if (!res.ok) return apiError(400, res.error);
        origCents = res.cents;
      } else if (validatedCurrency && validatedCurrency !== baseCurrency && (b.amount !== undefined || b.amount_cents !== undefined)) {
        const res = parseAmountField(b);
        if (!res.ok) return apiError(400, res.error);
        origCents = res.cents;
      } else if (existing.original_amount_cents) {
        origCents = existing.original_amount_cents;
      } else {
        return apiError(400, "original_amount is required when setting a foreign currency");
      }

      let rate: number;
      if (b.exchange_rate !== undefined && b.exchange_rate !== null && b.exchange_rate !== "") {
        const rateRes = parseExchangeRate(b.exchange_rate);
        if (!rateRes.ok) return apiError(400, rateRes.error);
        rate = rateRes.rate;
      } else if (targetForeignCurrency === existing.original_currency && existing.exchange_rate) {
        rate = existing.exchange_rate;
      } else {
        const fx = await getExchangeRate(env.DB, targetForeignCurrency, baseCurrency);
        if (!fx.ok) return apiError(502, fx.error);
        rate = normalizeRate(fx.data.rate);
      }

      const converted = Math.max(1, Math.round(origCents * rate));
      if (converted > MAX_AMOUNT_CENTS) {
        return apiError(400, "Converted amount is too large");
      }

      updates.push(
        "amount_cents = ?",
        "currency = ?",
        "original_amount_cents = ?",
        "original_currency = ?",
        "exchange_rate = ?",
      );
      binds.push(converted, baseCurrency, origCents, targetForeignCurrency, rate);
    } else {
      let nextCents: number | null = null;
      if (b.amount_cents !== undefined) {
        if (b.amount_cents === null) return apiError(400, "amount_cents cannot be null");
        const res = parseCents(b.amount_cents, "amount_cents");
        if (!res.ok) return apiError(400, res.error);
        nextCents = res.cents;
      } else if (b.amount !== undefined) {
        if (b.amount === null) return apiError(400, "amount cannot be null");
        const res = parseAmountToCents(b.amount, "amount");
        if (!res.ok) return apiError(400, res.error);
        nextCents = res.cents;
      }

      if (nextCents !== null) {
        updates.push("amount_cents = ?");
        binds.push(nextCents);
      }
      updates.push("currency = ?", "original_amount_cents = ?", "original_currency = ?", "exchange_rate = ?");
      binds.push(baseCurrency, null, null, null);
    }
  }

  let nextCategory = existing.category;
  if (b.category !== undefined) {
    if (b.category === null || typeof b.category !== "string") return apiError(400, "category must be a string");
    nextCategory = normalizeCategory(b.category) || "Other";
    updates.push("category = ?");
    binds.push(nextCategory);
  }

  if (b.description !== undefined) {
    if (b.description === null || typeof b.description !== "string") return apiError(400, "description must be a string");
    const description = normalizeDescription(b.description) || nextCategory;
    updates.push("description = ?");
    binds.push(description);
  }

  if (b.payment_method !== undefined) {
    const pm = normalizePaymentMethod(b.payment_method);
    if (!pm.ok) return apiError(400, pm.error);
    updates.push("payment_method = ?");
    binds.push(pm.method);
  }

  if (b.spent_at !== undefined) {
    if (b.spent_at === null) return apiError(400, "spent_at cannot be null");
    const spent = parseSpentAt(b.spent_at, settings.timezone);
    if (!spent.ok) return apiError(400, spent.error);
    updates.push("spent_at = ?");
    binds.push(spent.iso);
  }

  if (updates.length === 0) {
    return apiError(
      400,
      "No valid fields to update (amount, description, category, currency, original_amount, original_currency, exchange_rate, payment_method, spent_at)",
    );
  }

  updates.push("updated_at = ?");
  binds.push(new Date().toISOString());

  await env.DB.prepare(`UPDATE expenses SET ${updates.join(", ")} WHERE id = ?`)
    .bind(...binds, id)
    .run();

  const updated = await getExpenseById(env.DB, id);
  const today = await getDayStats(env.DB, settings.timezone);
  return json({ ...updated, today_total_cents: today.total_cents, today_count: today.count });
}

export async function deleteExpense(_request: Request, env: Env, id: string): Promise<Response> {
  const settings = await getSettings(env.DB);
  const existing = await getExpenseById(env.DB, id);
  if (!existing) return apiError(404, "Expense not found");
  await env.DB.prepare("DELETE FROM expenses WHERE id = ?").bind(id).run();
  const today = await getDayStats(env.DB, settings.timezone);
  return json({ deleted: true, id, today_total_cents: today.total_cents, today_count: today.count });
}

// ---------------------------------------------------------------------------
// Savings — pots/goals + deposits
// ---------------------------------------------------------------------------

interface SavingsTotals {
  total_saved_cents: number;
  month_saved_cents: number;
}

async function getSavingsTotals(db: D1Database, timeZone: string, now = new Date()): Promise<SavingsTotals> {
  const local = getLocalParts(now, timeZone);
  const month = getMonthBoundsUtc(local.year, local.month, timeZone);
  const totalRow = await db
    .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits")
    .first<{ total: number }>();
  const monthRow = await db
    .prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits WHERE deposited_at >= ? AND deposited_at < ?",
    )
    .bind(month.startIso, month.endIso)
    .first<{ total: number }>();
  return {
    total_saved_cents: Number(totalRow?.total) || 0,
    month_saved_cents: Number(monthRow?.total) || 0,
  };
}

async function getPotSavedCents(db: D1Database, potId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits WHERE pot_id = ?")
    .bind(potId)
    .first<{ total: number }>();
  return Number(row?.total) || 0;
}

function toPotDTO(row: SavingsPotAggregateRow) {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    color: row.color,
    target_cents: row.target_cents === null || row.target_cents === undefined ? null : Number(row.target_cents),
    saved_cents: Number(row.saved_cents) || 0,
    deposit_count: Number(row.deposit_count) || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseTargetCents(value: unknown): { ok: true; target: number | null } | { ok: false; error: string } {
  if (value === null) return { ok: true, target: null };
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, error: "target_cents must be a positive integer number of cents or null" };
  }
  if (value <= 0) return { ok: false, error: "target_cents must be greater than 0 (or null to clear it)" };
  if (value > 99_999_999_999) return { ok: false, error: "target_cents is too large" };
  return { ok: true, target: value };
}

function parseLimitOffset(
  sp: URLSearchParams,
): { ok: true; limit: number; offset: number } | { ok: false; error: string } {
  const rawLimit = sp.get("limit");
  const rawOffset = sp.get("offset");
  let limit = 100;
  if (rawLimit !== null && rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit)) return { ok: false, error: "limit must be a positive integer" };
    const parsedLimit = Number(rawLimit);
    if (parsedLimit < 1) return { ok: false, error: "limit must be at least 1" };
    limit = Math.min(parsedLimit, 1000);
  }
  let offset = 0;
  if (rawOffset !== null && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset)) return { ok: false, error: "offset must be a non-negative integer" };
    offset = Number(rawOffset);
  }
  return { ok: true, limit, offset };
}

export async function listSavingsPots(_request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT p.*, COALESCE(SUM(d.amount_cents), 0) AS saved_cents, COUNT(d.id) AS deposit_count
     FROM savings_pots p
     LEFT JOIN savings_deposits d ON d.pot_id = p.id
     GROUP BY p.id
     ORDER BY p.created_at ASC, p.name ASC`,
  ).all<SavingsPotAggregateRow>();
  const pots = (results ?? []).map(toPotDTO);
  const month = await getSavingsTotals(env.DB, settings.timezone);
  return json({
    currency: settings.currency,
    currency_code: settings.currency,
    currency_symbol: currencySymbol(settings.currency),
    timezone: settings.timezone,
    total_saved_cents: pots.reduce((sum, p) => sum + p.saved_cents, 0),
    month_saved_cents: month.month_saved_cents,
    pots,
    generated_at: new Date().toISOString(),
  });
}

export async function getSavingsPot(_request: Request, env: Env, id: string): Promise<Response> {
  const pot = await getSavingsPotAggregate(env.DB, id);
  if (!pot) return apiError(404, "Savings pot not found");
  return json(toPotDTO(pot));
}

export async function createSavingsPot(request: Request, env: Env): Promise<Response> {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  if (typeof b.name !== "string") return apiError(400, "name is required");
  const name = normalizePotName(b.name);
  if (!name) return apiError(400, "name is required");
  if (b.emoji !== undefined && b.emoji !== null && typeof b.emoji !== "string") {
    return apiError(400, "emoji must be a string");
  }
  const emoji = normalizeEmoji(b.emoji, "🏦");

  let color: string;
  if (b.color !== undefined && b.color !== null && b.color !== "") {
    if (!isValidHexColor(b.color)) return apiError(400, "color must be a hex color like #22C55E");
    color = b.color;
  } else {
    const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM savings_pots").first<{ n: number }>();
    color = POT_PALETTE[(Number(countRow?.n) || 0) % POT_PALETTE.length] ?? "#22C55E";
  }

  let target: number | null = null;
  if (b.target_cents !== undefined) {
    const res = parseTargetCents(b.target_cents);
    if (!res.ok) return apiError(400, res.error);
    target = res.target;
  }

  const existing = await getSavingsPotByName(env.DB, name);
  if (existing) return apiError(409, `A savings pot named "${existing.name}" already exists.`);

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO savings_pots (id, name, emoji, color, target_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, name, emoji, color, target, nowIso, nowIso)
      .run();
  } catch {
    const raced = await getSavingsPotByName(env.DB, name);
    if (raced) return apiError(409, `A savings pot named "${raced.name}" already exists.`);
    throw new Error("Failed to insert savings pot");
  }

  const created = await getSavingsPotAggregate(env.DB, id);
  if (!created) return apiError(500, "Could not create the savings pot");
  return json(toPotDTO(created), 201);
}

export async function patchSavingsPot(request: Request, env: Env, id: string): Promise<Response> {
  const existing = await getSavingsPotById(env.DB, id);
  if (!existing) return apiError(404, "Savings pot not found");

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  const updates: string[] = [];
  const binds: BindValue[] = [];

  if (b.name !== undefined) {
    if (b.name === null || typeof b.name !== "string") return apiError(400, "name must be a string");
    const name = normalizePotName(b.name);
    if (!name) return apiError(400, "name cannot be empty");
    const dup = await env.DB.prepare("SELECT id FROM savings_pots WHERE lower(name) = lower(?) AND id <> ?")
      .bind(name, id)
      .first<{ id: string }>();
    if (dup) return apiError(409, `A savings pot named "${name}" already exists.`);
    updates.push("name = ?");
    binds.push(name);
  }

  if (b.emoji !== undefined) {
    if (typeof b.emoji !== "string") return apiError(400, "emoji must be a string");
    updates.push("emoji = ?");
    binds.push(normalizeEmoji(b.emoji, existing.emoji));
  }

  if (b.color !== undefined) {
    if (!isValidHexColor(b.color)) return apiError(400, "color must be a hex color like #22C55E");
    updates.push("color = ?");
    binds.push(b.color);
  }

  if (b.target_cents !== undefined) {
    const res = parseTargetCents(b.target_cents);
    if (!res.ok) return apiError(400, res.error);
    updates.push("target_cents = ?");
    binds.push(res.target);
  }

  if (updates.length === 0) {
    return apiError(400, "No valid fields to update (name, emoji, color, target_cents)");
  }

  updates.push("updated_at = ?");
  binds.push(new Date().toISOString());

  try {
    await env.DB.prepare(`UPDATE savings_pots SET ${updates.join(", ")} WHERE id = ?`)
      .bind(...binds, id)
      .run();
  } catch {
    return apiError(409, "A savings pot with that name already exists.");
  }

  const updated = await getSavingsPotAggregate(env.DB, id);
  if (!updated) return apiError(404, "Savings pot not found");
  return json(toPotDTO(updated));
}

export async function deleteSavingsPot(_request: Request, env: Env, id: string): Promise<Response> {
  const existing = await getSavingsPotById(env.DB, id);
  if (!existing) return apiError(404, "Savings pot not found");
  const settings = await getSettings(env.DB);
  const agg = await env.DB.prepare(
    "SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits WHERE pot_id = ?",
  )
    .bind(id)
    .first<{ count: number; total: number }>();
  const depositsDeleted = Number(agg?.count) || 0;
  const amountDeleted = Number(agg?.total) || 0;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM savings_deposits WHERE pot_id = ?").bind(id),
    env.DB.prepare("DELETE FROM savings_pots WHERE id = ?").bind(id),
  ]);
  const totals = await getSavingsTotals(env.DB, settings.timezone);
  return json({
    deleted: true,
    id,
    deposits_deleted: depositsDeleted,
    amount_deleted_cents: amountDeleted,
    ...totals,
  });
}

function buildSavingsDepositFilter(sp: URLSearchParams, timeZone: string): FilterResult {
  const where: string[] = [];
  const binds: BindValue[] = [];

  const month = sp.get("month")?.trim();
  if (month) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!m) return { ok: false, error: "month must be in YYYY-MM format", whereSql: "", binds: [] };
    const bounds = getMonthBoundsUtc(Number(m[1]), Number(m[2]), timeZone);
    where.push("d.deposited_at >= ? AND d.deposited_at < ?");
    binds.push(bounds.startIso, bounds.endIso);
  }

  const from = sp.get("from")?.trim();
  if (from) {
    const bounds = getDayBoundsUtc(from, timeZone);
    if (!bounds) return { ok: false, error: "from must be a valid YYYY-MM-DD local date", whereSql: "", binds: [] };
    where.push("d.deposited_at >= ?");
    binds.push(bounds.startIso);
  }

  const to = sp.get("to")?.trim();
  if (to) {
    const bounds = getDayBoundsUtc(to, timeZone);
    if (!bounds) return { ok: false, error: "to must be a valid YYYY-MM-DD local date", whereSql: "", binds: [] };
    where.push("d.deposited_at < ?");
    binds.push(bounds.endIso);
  }

  const potId = sp.get("pot_id")?.trim();
  if (potId) {
    where.push("d.pot_id = ?");
    binds.push(potId);
  }

  return {
    ok: true,
    whereSql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "",
    binds,
  };
}

async function resolvePotForDeposit(
  env: Env,
  b: Record<string, unknown>,
): Promise<{ ok: true; pot: SavingsPotRow } | { ok: false; response: Response }> {
  const hasPotId = b.pot_id !== undefined && b.pot_id !== null && b.pot_id !== "";
  if (hasPotId) {
    if (typeof b.pot_id !== "string") {
      return { ok: false, response: apiError(400, "pot_id must be a string") };
    }
    const id = b.pot_id.trim();
    if (!id) return { ok: false, response: apiError(400, "pot_id cannot be empty") };
    const pot = await getSavingsPotById(env.DB, id);
    if (!pot) return { ok: false, response: apiError(404, "Savings pot not found") };
    return { ok: true, pot };
  }

  if (b.pot !== undefined && b.pot !== null) {
    if (typeof b.pot !== "string") {
      return { ok: false, response: apiError(400, "pot must be a string (savings pot name)") };
    }
    const rawName = b.pot.trim().replace(/\s+/g, " ");
    if (!rawName) return { ok: false, response: apiError(400, "pot name cannot be empty") };
    if (rawName.length > MAX_POT_NAME_LENGTH) {
      return { ok: false, response: apiError(400, `pot name must be at most ${MAX_POT_NAME_LENGTH} characters`) };
    }
    const name = normalizePotName(rawName);

    const existing = await getSavingsPotByName(env.DB, name);
    if (existing) return { ok: true, pot: existing };

    if (b.emoji !== undefined && b.emoji !== null && typeof b.emoji !== "string") {
      return { ok: false, response: apiError(400, "emoji must be a string") };
    }
    let color = "";
    if (b.color !== undefined && b.color !== null && b.color !== "") {
      if (!isValidHexColor(b.color)) {
        return { ok: false, response: apiError(400, "color must be a hex color like #22C55E") };
      }
      color = b.color;
    }
    if (!color) {
      const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM savings_pots").first<{ n: number }>();
      color = POT_PALETTE[(Number(countRow?.n) || 0) % POT_PALETTE.length] ?? "#22C55E";
    }
    const emoji = normalizeEmoji(b.emoji, "🏦");
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    try {
      await env.DB.prepare(
        `INSERT INTO savings_pots (id, name, emoji, color, target_cents, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      )
        .bind(id, name, emoji, color, nowIso, nowIso)
        .run();
    } catch {
      // A concurrent request may have created the pot first — reuse it.
      const raced = await getSavingsPotByName(env.DB, name);
      if (raced) return { ok: true, pot: raced };
      return { ok: false, response: apiError(409, `A savings pot named "${name}" already exists.`) };
    }
    const created = await getSavingsPotById(env.DB, id);
    if (!created) return { ok: false, response: apiError(500, "Could not create the savings pot") };
    return { ok: true, pot: created };
  }

  return { ok: false, response: apiError(400, "pot or pot_id is required (which savings pot?)") };
}

function parseNoteField(b: Record<string, unknown>): { ok: true; note: string | null } | { ok: false; error: string } {
  if (b.note === undefined || b.note === null) return { ok: true, note: null };
  if (typeof b.note !== "string") return { ok: false, error: "note must be a string or null" };
  return { ok: true, note: normalizeDescription(b.note) || null };
}

async function depositResponse(env: Env, id: string, totals: SavingsTotals, status = 200): Promise<Response> {
  const deposit = await getSavingsDepositById(env.DB, id);
  if (!deposit) return apiError(404, "Savings deposit not found");
  const potSaved = await getPotSavedCents(env.DB, deposit.pot_id);
  return json({ ...deposit, pot_saved_cents: potSaved, ...totals }, status);
}

export async function listSavingsDeposits(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const sp = new URL(request.url).searchParams;
  const filter = buildSavingsDepositFilter(sp, settings.timezone);
  if (!filter.ok) return apiError(400, filter.error ?? "Invalid filter");
  const paging = parseLimitOffset(sp);
  if (!paging.ok) return apiError(400, paging.error);

  const summary = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(d.amount_cents), 0) AS total FROM savings_deposits d ${filter.whereSql}`,
  )
    .bind(...filter.binds)
    .first<{ n: number; total: number }>();

  const { results } = await env.DB.prepare(
    `SELECT d.*, p.name AS pot_name, p.emoji AS pot_emoji, p.color AS pot_color
     FROM savings_deposits d
     JOIN savings_pots p ON p.id = d.pot_id
     ${filter.whereSql}
     ORDER BY d.deposited_at DESC, d.created_at DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...filter.binds, paging.limit, paging.offset)
    .all<SavingsDepositJoinedRow>();

  return json({
    deposits: results ?? [],
    total: Number(summary?.n) || 0,
    total_cents: Number(summary?.total) || 0,
    limit: paging.limit,
    offset: paging.offset,
    timezone: settings.timezone,
    currency: settings.currency,
    currency_code: settings.currency,
    currency_symbol: currencySymbol(settings.currency),
    generated_at: new Date().toISOString(),
  });
}

export async function getSavingsDeposit(_request: Request, env: Env, id: string): Promise<Response> {
  const deposit = await getSavingsDepositById(env.DB, id);
  if (!deposit) return apiError(404, "Savings deposit not found");
  return json(deposit);
}

export async function createSavingsDeposit(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  const amount = parseAmountField(b);
  if (!amount.ok) return apiError(400, amount.error);

  const potRes = await resolvePotForDeposit(env, b);
  if (!potRes.ok) return potRes.response;
  const pot = potRes.pot;

  let currency = settings.currency;
  if (b.currency !== undefined && b.currency !== null && b.currency !== "") {
    const res = normalizeCurrency(b.currency);
    if (!res.ok) return apiError(400, res.error);
    currency = res.currency;
  }

  const noteRes = parseNoteField(b);
  if (!noteRes.ok) return apiError(400, noteRes.error);

  const deposited = parseSpentAt(b.deposited_at, settings.timezone, new Date(), "deposited_at");
  if (!deposited.ok) return apiError(400, deposited.error);

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO savings_deposits (id, pot_id, amount_cents, currency, note, deposited_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, pot.id, amount.cents, currency, noteRes.note, deposited.iso, nowIso, nowIso)
    .run();

  const totals = await getSavingsTotals(env.DB, settings.timezone);
  return depositResponse(env, id, totals, 201);
}

export async function patchSavingsDeposit(request: Request, env: Env, id: string): Promise<Response> {
  const settings = await getSettings(env.DB);
  const existing = await getSavingsDepositById(env.DB, id);
  if (!existing) return apiError(404, "Savings deposit not found");

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  const updates: string[] = [];
  const binds: BindValue[] = [];

  if (b.amount_cents !== undefined) {
    if (b.amount_cents === null) return apiError(400, "amount_cents cannot be null");
    const res = parseCents(b.amount_cents, "amount_cents");
    if (!res.ok) return apiError(400, res.error);
    updates.push("amount_cents = ?");
    binds.push(res.cents);
  } else if (b.amount !== undefined) {
    if (b.amount === null) return apiError(400, "amount cannot be null");
    const res = parseAmountToCents(b.amount, "amount");
    if (!res.ok) return apiError(400, res.error);
    updates.push("amount_cents = ?");
    binds.push(res.cents);
  }

  if (b.pot_id !== undefined || b.pot !== undefined) {
    const potRes = await resolvePotForDeposit(env, b);
    if (!potRes.ok) return potRes.response;
    if (potRes.pot.id !== existing.pot_id) {
      updates.push("pot_id = ?");
      binds.push(potRes.pot.id);
    }
  }

  if (b.note !== undefined) {
    const noteRes = parseNoteField(b);
    if (!noteRes.ok) return apiError(400, noteRes.error);
    updates.push("note = ?");
    binds.push(noteRes.note);
  }

  if (b.currency !== undefined) {
    if (b.currency === null) return apiError(400, "currency cannot be null");
    const res = normalizeCurrency(b.currency);
    if (!res.ok) return apiError(400, res.error);
    updates.push("currency = ?");
    binds.push(res.currency);
  }

  if (b.deposited_at !== undefined) {
    if (b.deposited_at === null) return apiError(400, "deposited_at cannot be null");
    const deposited = parseSpentAt(b.deposited_at, settings.timezone, new Date(), "deposited_at");
    if (!deposited.ok) return apiError(400, deposited.error);
    updates.push("deposited_at = ?");
    binds.push(deposited.iso);
  }

  if (updates.length === 0) {
    return apiError(400, "No valid fields to update (amount, pot_id or pot, note, currency, deposited_at)");
  }

  updates.push("updated_at = ?");
  binds.push(new Date().toISOString());

  await env.DB.prepare(`UPDATE savings_deposits SET ${updates.join(", ")} WHERE id = ?`)
    .bind(...binds, id)
    .run();

  const totals = await getSavingsTotals(env.DB, settings.timezone);
  return depositResponse(env, id, totals);
}

export async function deleteSavingsDeposit(_request: Request, env: Env, id: string): Promise<Response> {
  const settings = await getSettings(env.DB);
  const existing = await getSavingsDepositById(env.DB, id);
  if (!existing) return apiError(404, "Savings deposit not found");
  await env.DB.prepare("DELETE FROM savings_deposits WHERE id = ?").bind(id).run();
  const totals = await getSavingsTotals(env.DB, settings.timezone);
  const potSaved = await getPotSavedCents(env.DB, existing.pot_id);
  return json({ deleted: true, id, pot_id: existing.pot_id, pot_saved_cents: potSaved, ...totals });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getSettingsHandler(_request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  return json(settings);
}

function parseBudgetCents(value: unknown, fieldName: string): { ok: true; cents: number } | { ok: false; error: string } {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return { ok: false, error: `${fieldName} must be an integer number of cents (>= 0)` };
  }
  if (value < 0) return { ok: false, error: `${fieldName} cannot be negative` };
  if (value > 99_999_999_999) return { ok: false, error: `${fieldName} is too large` };
  return { ok: true, cents: value };
}

function parseCategoryList(value: unknown): { ok: true; categories: Category[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "categories must be an array" };
  if (value.length < 1 || value.length > 50) return { ok: false, error: "categories must contain 1-50 entries" };
  const seen = new Set<string>();
  const out: Category[] = [];
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `categories[${index}] must be an object with a name` };
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== "string" || !rec.name.trim()) {
      return { ok: false, error: `categories[${index}].name is required` };
    }
    const name = rec.name.trim().replace(/\s+/g, " ").slice(0, 40);
    const key = name.toLowerCase();
    if (seen.has(key)) return { ok: false, error: `duplicate category name: ${name}` };
    seen.add(key);
    const emoji =
      typeof rec.emoji === "string" && rec.emoji.trim() ? Array.from(rec.emoji.trim()).slice(0, 4).join("") : "📦";
    const color = isValidHexColor(rec.color) ? rec.color : "#9CA3AF";
    out.push({ name, emoji, color });
  }
  return { ok: true, categories: out };
}

function parsePresetList(value: unknown): { ok: true; presets: Preset[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "presets must be an array" };
  if (value.length > MAX_PRESETS) return { ok: false, error: `presets must contain 0-${MAX_PRESETS} entries` };
  const out: Preset[] = [];
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `presets[${index}] must be an object` };
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.label !== "string" || !rec.label.trim()) {
      return { ok: false, error: `presets[${index}].label is required` };
    }
    const label = rec.label.trim().replace(/\s+/g, " ").slice(0, MAX_PRESET_LABEL_LENGTH);
    if (
      typeof rec.amount_cents !== "number" ||
      !Number.isFinite(rec.amount_cents) ||
      !Number.isInteger(rec.amount_cents) ||
      rec.amount_cents <= 0
    ) {
      return { ok: false, error: `presets[${index}].amount_cents must be a positive integer number of cents` };
    }
    if (rec.amount_cents > 99_999_999_999) {
      return { ok: false, error: `presets[${index}].amount_cents is too large` };
    }
    if (rec.emoji !== undefined && rec.emoji !== null && typeof rec.emoji !== "string") {
      return { ok: false, error: `presets[${index}].emoji must be a string` };
    }
    if (rec.category !== undefined && rec.category !== null && typeof rec.category !== "string") {
      return { ok: false, error: `presets[${index}].category must be a string` };
    }
    out.push({
      label,
      emoji: normalizeEmoji(rec.emoji, "⚡"),
      amount_cents: rec.amount_cents,
      category: normalizeCategory(rec.category) || "Other",
    });
  }
  return { ok: true, presets: out };
}

function parseCategoryRenames(value: unknown): { ok: true; renames: CategoryRename[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "category_renames must be an array" };
  if (value.length > 100) return { ok: false, error: "category_renames must contain at most 100 entries" };
  const out: CategoryRename[] = [];
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `category_renames[${index}] must be an object with from and to` };
    }
    const rec = item as Record<string, unknown>;
    const from = normalizeCategory(rec.from);
    const to = normalizeCategory(rec.to);
    if (!from || !to) {
      return { ok: false, error: `category_renames[${index}] needs non-empty from and to names` };
    }
    if (from !== to) out.push({ from, to });
  }
  return { ok: true, renames: out };
}

export async function patchSettings(request: Request, env: Env): Promise<Response> {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;
  const b = parsed.body;

  const updates: SettingsUpdates = {};
  let renames: CategoryRename[] = [];

  if (b.currency !== undefined) {
    const res = normalizeCurrency(b.currency);
    if (!res.ok) return apiError(400, res.error);
    updates.currency = res.currency;
  }
  if (b.daily_budget_cents !== undefined) {
    const res = parseBudgetCents(b.daily_budget_cents, "daily_budget_cents");
    if (!res.ok) return apiError(400, res.error);
    updates.daily_budget_cents = res.cents;
  }
  if (b.monthly_budget_cents !== undefined) {
    const res = parseBudgetCents(b.monthly_budget_cents, "monthly_budget_cents");
    if (!res.ok) return apiError(400, res.error);
    updates.monthly_budget_cents = res.cents;
  }
  if (b.timezone !== undefined) {
    if (!isValidTimeZone(b.timezone)) {
      return apiError(400, "timezone must be a valid IANA timezone name (e.g. Asia/Kuala_Lumpur)");
    }
    updates.timezone = (b.timezone as string).trim();
  }
  if (b.categories !== undefined) {
    const res = parseCategoryList(b.categories);
    if (!res.ok) return apiError(400, res.error);
    updates.categories = res.categories;
  }
  if (b.presets !== undefined) {
    const res = parsePresetList(b.presets);
    if (!res.ok) return apiError(400, res.error);
    updates.presets = res.presets;
  }
  if (b.category_renames !== undefined) {
    const res = parseCategoryRenames(b.category_renames);
    if (!res.ok) return apiError(400, res.error);
    renames = res.renames;
  }

  if (Object.keys(updates).length === 0 && renames.length === 0) {
    return apiError(
      400,
      "No valid fields to update (currency, daily_budget_cents, monthly_budget_cents, timezone, categories, presets, category_renames)",
    );
  }
  const next = await updateSettings(env.DB, updates, renames);
  return json(next);
}

// ---------------------------------------------------------------------------
// Widget summary (ultra-lightweight)
// ---------------------------------------------------------------------------

const WIDGET_RECENT_DESCRIPTION_LIMIT = 48;
const WIDGET_RECENT_CATEGORY_LIMIT = 24;

export async function widgetSummary(_request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const tz = settings.timezone;
  const now = new Date();
  const today = formatLocalDate(now, tz);
  const day = getDayBoundsUtc(today, tz);
  const local = getLocalParts(now, tz);
  const month = getMonthBoundsUtc(local.year, local.month, tz);

  const todayRow = day
    ? await env.DB.prepare(
        "SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS count FROM expenses WHERE spent_at >= ? AND spent_at < ?",
      )
        .bind(day.startIso, day.endIso)
        .first<{ total: number; count: number }>()
    : null;

  const monthRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses WHERE spent_at >= ? AND spent_at < ?",
  )
    .bind(month.startIso, month.endIso)
    .first<{ total: number }>();

  const savingsTotalRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits",
  ).first<{ total: number }>();
  const savingsMonthRow = await env.DB.prepare(
    "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM savings_deposits WHERE deposited_at >= ? AND deposited_at < ?",
  )
    .bind(month.startIso, month.endIso)
    .first<{ total: number }>();

  const { results } = await env.DB.prepare(
    "SELECT description, category, amount_cents, spent_at FROM expenses ORDER BY spent_at DESC, created_at DESC LIMIT 3",
  ).all<{ description: string; category: string; amount_cents: number; spent_at: string }>();

  const emojiByCategory = new Map(settings.categories.map((c) => [c.name, c.emoji]));
  const recent = (results ?? []).map((row) => {
    const localDate = formatLocalDate(row.spent_at, tz);
    return {
      description:
        row.description.length > WIDGET_RECENT_DESCRIPTION_LIMIT
          ? `${row.description.slice(0, WIDGET_RECENT_DESCRIPTION_LIMIT - 3)}...`
          : row.description,
      category:
        row.category.length > WIDGET_RECENT_CATEGORY_LIMIT
          ? `${row.category.slice(0, WIDGET_RECENT_CATEGORY_LIMIT - 3)}...`
          : row.category,
      emoji: emojiByCategory.get(row.category) ?? "📦",
      amount_cents: row.amount_cents,
      time: formatLocalTime(row.spent_at, tz),
      date: localDate,
      is_today: localDate === today,
    };
  });

  return json({
    date: today,
    currency: currencySymbol(settings.currency),
    currency_code: settings.currency,
    today_total_cents: todayRow?.total ?? 0,
    daily_budget_cents: settings.daily_budget_cents,
    month_total_cents: monthRow?.total ?? 0,
    month_budget_cents: settings.monthly_budget_cents,
    savings_total_cents: Number(savingsTotalRow?.total) || 0,
    savings_month_cents: Number(savingsMonthRow?.total) || 0,
    today_count: todayRow?.count ?? 0,
    recent,
    generated_at: now.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  // Guard against spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function exportCsv(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const tz = settings.timezone;
  const sp = new URL(request.url).searchParams;
  const filter = buildExpenseFilter(sp, tz);
  if (!filter.ok) return apiError(400, filter.error ?? "Invalid filter");

  const { results } = await env.DB.prepare(
    `SELECT * FROM expenses ${filter.whereSql} ORDER BY spent_at ASC, created_at ASC LIMIT 100000`,
  )
    .bind(...filter.binds)
    .all<ExpenseRow>();

  const header = [
    "id",
    "spent_at_utc",
    "spent_at_local",
    "date_local",
    "time_local",
    "amount",
    "amount_cents",
    "currency",
    "category",
    "description",
    "payment_method",
    "created_at",
    "updated_at",
    "original_amount",
    "original_amount_cents",
    "original_currency",
    "exchange_rate",
  ];
  const lines = [header.join(",")];
  for (const row of results ?? []) {
    lines.push(
      [
        row.id,
        row.spent_at,
        formatLocalDateTime(row.spent_at, tz),
        formatLocalDate(row.spent_at, tz),
        formatLocalTime(row.spent_at, tz),
        (row.amount_cents / 100).toFixed(2),
        row.amount_cents,
        row.currency,
        row.category,
        row.description,
        row.payment_method ?? "",
        row.created_at,
        row.updated_at,
        row.original_amount_cents !== null && row.original_amount_cents !== undefined
          ? (row.original_amount_cents / 100).toFixed(2)
          : "",
        row.original_amount_cents ?? "",
        row.original_currency ?? "",
        row.exchange_rate ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
  }

  const month = sp.get("month")?.trim();
  const filename = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? `exptrack-${month}.csv` : "exptrack-expenses.csv";
  return new Response(`${lines.join("\r\n")}\r\n`, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function exportSavingsCsv(request: Request, env: Env): Promise<Response> {
  const settings = await getSettings(env.DB);
  const tz = settings.timezone;
  const sp = new URL(request.url).searchParams;
  const filter = buildSavingsDepositFilter(sp, tz);
  if (!filter.ok) return apiError(400, filter.error ?? "Invalid filter");

  const { results } = await env.DB.prepare(
    `SELECT d.*, p.name AS pot_name, p.emoji AS pot_emoji, p.color AS pot_color
     FROM savings_deposits d
     JOIN savings_pots p ON p.id = d.pot_id
     ${filter.whereSql}
     ORDER BY d.deposited_at ASC, d.created_at ASC
     LIMIT 100000`,
  )
    .bind(...filter.binds)
    .all<SavingsDepositJoinedRow>();

  const header = [
    "id",
    "pot_id",
    "pot_name",
    "deposited_at_utc",
    "deposited_at_local",
    "date_local",
    "time_local",
    "amount",
    "amount_cents",
    "currency",
    "note",
    "created_at",
    "updated_at",
  ];
  const lines = [header.join(",")];
  for (const row of results ?? []) {
    lines.push(
      [
        row.id,
        row.pot_id,
        row.pot_name,
        row.deposited_at,
        formatLocalDateTime(row.deposited_at, tz),
        formatLocalDate(row.deposited_at, tz),
        formatLocalTime(row.deposited_at, tz),
        (row.amount_cents / 100).toFixed(2),
        row.amount_cents,
        row.currency,
        row.note ?? "",
        row.created_at,
        row.updated_at,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  const month = sp.get("month")?.trim();
  const filename =
    month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
      ? `exptrack-savings-${month}.csv`
      : "exptrack-savings.csv";
  return new Response(`${lines.join("\r\n")}\r\n`, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
