export interface Category {
  name: string;
  emoji: string;
  color: string;
}

export interface Preset {
  label: string;
  emoji: string;
  amount_cents: number;
  category: string;
}

export interface ExpenseRow {
  id: string;
  amount_cents: number;
  currency: string;
  original_amount_cents: number | null;
  original_currency: string | null;
  exchange_rate: number | null;
  description: string;
  category: string;
  payment_method: string | null;
  spent_at: string;
  created_at: string;
  updated_at: string;
}

export interface SavingsPotRow {
  id: string;
  name: string;
  emoji: string;
  color: string;
  target_cents: number | null;
  created_at: string;
  updated_at: string;
}

export interface SavingsPotAggregateRow extends SavingsPotRow {
  saved_cents: number;
  deposit_count: number;
}

export interface SavingsDepositRow {
  id: string;
  pot_id: string;
  amount_cents: number;
  currency: string;
  note: string | null;
  deposited_at: string;
  created_at: string;
  updated_at: string;
}

export interface SavingsDepositJoinedRow extends SavingsDepositRow {
  pot_name: string;
  pot_emoji: string;
  pot_color: string;
}

export interface CategoryRename {
  from: string;
  to: string;
}

export interface SettingsDTO {
  id: number;
  currency: string;
  daily_budget_cents: number;
  monthly_budget_cents: number;
  timezone: string;
  categories: Category[];
  presets: Preset[];
}

interface SettingsRow {
  id: number;
  currency: string;
  daily_budget_cents: number;
  monthly_budget_cents: number;
  timezone: string;
  categories: string;
  presets: string | null;
}

export const DEFAULT_CATEGORIES: Category[] = [
  { name: "Food & Drink", emoji: "🍜", color: "#F97316" },
  { name: "Transport", emoji: "🚗", color: "#3B82F6" },
  { name: "Groceries", emoji: "🛒", color: "#22C55E" },
  { name: "Shopping", emoji: "🛍️", color: "#EC4899" },
  { name: "Bills & Subscriptions", emoji: "🧾", color: "#8B5CF6" },
  { name: "Health & Personal Care", emoji: "💊", color: "#14B8A6" },
  { name: "Entertainment & Social", emoji: "🎮", color: "#EAB308" },
  { name: "Education & Work", emoji: "📚", color: "#6366F1" },
  { name: "Other", emoji: "📦", color: "#9CA3AF" },
];

export const DEFAULT_PRESETS: Preset[] = [
  { label: "Coffee", emoji: "☕", amount_cents: 800, category: "Food & Drink" },
  { label: "Parking", emoji: "🅿️", amount_cents: 300, category: "Transport" },
];

export const DEFAULT_SETTINGS: SettingsDTO = {
  id: 1,
  currency: "MYR",
  daily_budget_cents: 5000,
  monthly_budget_cents: 150000,
  timezone: "Asia/Kuala_Lumpur",
  categories: DEFAULT_CATEGORIES,
  presets: DEFAULT_PRESETS,
};

export const POT_PALETTE = [
  "#22C55E",
  "#3B82F6",
  "#8B5CF6",
  "#EC4899",
  "#F59E0B",
  "#14B8A6",
  "#F97316",
  "#6366F1",
  "#9CA3AF",
];

function defaultPresets(): Preset[] {
  return DEFAULT_PRESETS.map((p) => ({ ...p }));
}

export function parseCategories(raw: string): Category[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_CATEGORIES;
    const out: Category[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.name !== "string" || !rec.name.trim()) continue;
      out.push({
        name: rec.name.trim(),
        emoji: typeof rec.emoji === "string" && rec.emoji.trim() ? rec.emoji.trim() : "📦",
        color: typeof rec.color === "string" && /^#[0-9a-fA-F]{6}$/.test(rec.color) ? rec.color : "#9CA3AF",
      });
    }
    return out.length > 0 ? out : DEFAULT_CATEGORIES;
  } catch {
    return DEFAULT_CATEGORIES;
  }
}

/** Parse the presets JSON column. A valid `[]` means the user removed every preset. */
export function parsePresets(raw: string | null | undefined): Preset[] {
  if (raw === null || raw === undefined) return defaultPresets();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaultPresets();
    const out: Preset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const label = typeof rec.label === "string" ? rec.label.trim() : "";
      const cents = rec.amount_cents;
      if (!label || typeof cents !== "number" || !Number.isInteger(cents) || cents <= 0) continue;
      out.push({
        label: label.slice(0, 40),
        emoji: typeof rec.emoji === "string" && rec.emoji.trim() ? Array.from(rec.emoji.trim()).slice(0, 4).join("") : "⚡",
        amount_cents: cents,
        category: typeof rec.category === "string" && rec.category.trim() ? rec.category.trim().slice(0, 60) : "Other",
      });
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return defaultPresets();
  }
}

function toSettingsDTO(row: SettingsRow): SettingsDTO {
  return {
    id: row.id,
    currency: row.currency,
    daily_budget_cents: row.daily_budget_cents,
    monthly_budget_cents: row.monthly_budget_cents,
    timezone: row.timezone,
    categories: parseCategories(row.categories),
    presets: parsePresets(row.presets),
  };
}

export async function getSettings(db: D1Database): Promise<SettingsDTO> {
  const row = await db.prepare("SELECT * FROM settings WHERE id = 1").first<SettingsRow>();
  if (row) return toSettingsDTO(row);

  // Self-heal: the singleton row should exist from migrations, but recreate it if missing.
  await db
    .prepare(
      `INSERT OR IGNORE INTO settings (id, currency, daily_budget_cents, monthly_budget_cents, timezone, categories, presets)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      DEFAULT_SETTINGS.currency,
      DEFAULT_SETTINGS.daily_budget_cents,
      DEFAULT_SETTINGS.monthly_budget_cents,
      DEFAULT_SETTINGS.timezone,
      JSON.stringify(DEFAULT_CATEGORIES),
      JSON.stringify(DEFAULT_PRESETS),
    )
    .run();
  return {
    ...DEFAULT_SETTINGS,
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    presets: defaultPresets(),
  };
}

export type SettingsUpdates = Partial<
  Pick<SettingsDTO, "currency" | "daily_budget_cents" | "monthly_budget_cents" | "timezone" | "categories" | "presets">
>;

export async function updateSettings(
  db: D1Database,
  updates: SettingsUpdates,
  renames: CategoryRename[] = [],
): Promise<SettingsDTO> {
  const current = await getSettings(db);
  const next: SettingsDTO = {
    ...current,
    ...updates,
    categories: updates.categories ?? current.categories,
    presets: updates.presets ?? current.presets,
  };

  const settingsStmt = db
    .prepare(
      `UPDATE settings
       SET currency = ?, daily_budget_cents = ?, monthly_budget_cents = ?, timezone = ?, categories = ?, presets = ?
       WHERE id = 1`,
    )
    .bind(
      next.currency,
      next.daily_budget_cents,
      next.monthly_budget_cents,
      next.timezone,
      JSON.stringify(next.categories),
      JSON.stringify(next.presets),
    );

  const effectiveRenames = renames.filter((r) => r.from && r.to && r.from !== r.to);
  if (effectiveRenames.length === 0) {
    await settingsStmt.run();
    return next;
  }

  // Single CASE statement so category swaps (A->B and B->A) move the right rows,
  // and apply it atomically with the settings update via D1 batch().
  const cases = effectiveRenames.map(() => "WHEN ? THEN ?").join(" ");
  const placeholders = effectiveRenames.map(() => "?").join(", ");
  const renameStmt = db
    .prepare(
      `UPDATE expenses
       SET category = CASE category ${cases} ELSE category END, updated_at = ?
       WHERE category IN (${placeholders})`,
    )
    .bind(
      ...effectiveRenames.flatMap((r) => [r.from, r.to]),
      new Date().toISOString(),
      ...effectiveRenames.map((r) => r.from),
    );
  await db.batch([settingsStmt, renameStmt]);
  return next;
}

export async function getExpenseById(db: D1Database, id: string): Promise<ExpenseRow | null> {
  return await db.prepare("SELECT * FROM expenses WHERE id = ?").bind(id).first<ExpenseRow>();
}

export async function getSavingsPotById(db: D1Database, id: string): Promise<SavingsPotRow | null> {
  return await db.prepare("SELECT * FROM savings_pots WHERE id = ?").bind(id).first<SavingsPotRow>();
}

export async function getSavingsPotByName(db: D1Database, name: string): Promise<SavingsPotRow | null> {
  return await db
    .prepare("SELECT * FROM savings_pots WHERE lower(name) = lower(?) LIMIT 1")
    .bind(name)
    .first<SavingsPotRow>();
}

export async function getSavingsPotAggregate(db: D1Database, id: string): Promise<SavingsPotAggregateRow | null> {
  return await db
    .prepare(
      `SELECT p.*, COALESCE(SUM(d.amount_cents), 0) AS saved_cents, COUNT(d.id) AS deposit_count
       FROM savings_pots p
       LEFT JOIN savings_deposits d ON d.pot_id = p.id
       WHERE p.id = ?
       GROUP BY p.id`,
    )
    .bind(id)
    .first<SavingsPotAggregateRow>();
}

export async function getSavingsDepositById(db: D1Database, id: string): Promise<SavingsDepositJoinedRow | null> {
  return await db
    .prepare(
      `SELECT d.*, p.name AS pot_name, p.emoji AS pot_emoji, p.color AS pot_color
       FROM savings_deposits d
       JOIN savings_pots p ON p.id = d.pot_id
       WHERE d.id = ?`,
    )
    .bind(id)
    .first<SavingsDepositJoinedRow>();
}

const CURRENCY_SYMBOLS: Record<string, string> = {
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

export function currencySymbol(code: string): string {
  return CURRENCY_SYMBOLS[code.toUpperCase()] ?? `${code.toUpperCase()} `;
}
