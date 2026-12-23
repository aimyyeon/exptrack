-- ExpTrack 0001_init.sql
-- All monetary values are stored as integers in minor units (sen/cents).
-- All timestamps (spent_at, created_at, updated_at) are ISO-8601 UTC strings.

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'MYR',
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  payment_method TEXT,
  spent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_spent_at ON expenses(spent_at DESC);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  currency TEXT NOT NULL DEFAULT 'MYR',
  daily_budget_cents INTEGER NOT NULL DEFAULT 5000,
  monthly_budget_cents INTEGER NOT NULL DEFAULT 150000,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  categories TEXT NOT NULL
);

INSERT OR IGNORE INTO settings (id, currency, daily_budget_cents, monthly_budget_cents, timezone, categories)
VALUES (
  1,
  'MYR',
  5000,
  150000,
  'Asia/Kuala_Lumpur',
  '[{"name":"Food & Drink","emoji":"🍜","color":"#F97316"},{"name":"Transport","emoji":"🚗","color":"#3B82F6"},{"name":"Groceries","emoji":"🛒","color":"#22C55E"},{"name":"Shopping","emoji":"🛍️","color":"#EC4899"},{"name":"Bills & Subscriptions","emoji":"🧾","color":"#8B5CF6"},{"name":"Health & Personal Care","emoji":"💊","color":"#14B8A6"},{"name":"Entertainment & Social","emoji":"🎮","color":"#EAB308"},{"name":"Education & Work","emoji":"📚","color":"#6366F1"},{"name":"Other","emoji":"📦","color":"#9CA3AF"}]'
);
