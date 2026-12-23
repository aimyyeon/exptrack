-- ExpTrack 0002_savings_and_presets.sql
-- Savings pots/goals + deposits, and editable quick presets in settings.

CREATE TABLE IF NOT EXISTS savings_pots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🏦',
  color TEXT NOT NULL DEFAULT '#22C55E',
  target_cents INTEGER CHECK (target_cents IS NULL OR target_cents > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_savings_pots_name_ci ON savings_pots(lower(name));

CREATE TABLE IF NOT EXISTS savings_deposits (
  id TEXT PRIMARY KEY,
  pot_id TEXT NOT NULL REFERENCES savings_pots(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'MYR',
  note TEXT,
  deposited_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_savings_deposits_deposited_at ON savings_deposits(deposited_at DESC);
CREATE INDEX IF NOT EXISTS idx_savings_deposits_pot_id ON savings_deposits(pot_id);

ALTER TABLE settings ADD COLUMN presets TEXT NOT NULL DEFAULT '[{"label":"Coffee","emoji":"☕","amount_cents":800,"category":"Food & Drink"},{"label":"Parking","emoji":"🅿️","amount_cents":300,"category":"Transport"}]';

-- Starter pots so the Savings tab is usable immediately; fully editable/deletable in the app.
INSERT OR IGNORE INTO savings_pots (id, name, emoji, color, target_cents, created_at, updated_at) VALUES
  ('pot-emergency-fund', 'Emergency Fund', '🛟', '#22C55E', NULL, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'),
  ('pot-general-savings', 'General Savings', '🏦', '#3B82F6', NULL, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z');
