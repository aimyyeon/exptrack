-- ExpTrack 0003_multicurrency_expenses.sql
-- Store optional original foreign currency + exchange rate on expenses while
-- keeping amount_cents in the user's base currency (settings.currency), plus
-- a lightweight D1 cache for live FX rates.

ALTER TABLE expenses ADD COLUMN original_amount_cents INTEGER CHECK (original_amount_cents IS NULL OR original_amount_cents > 0);
ALTER TABLE expenses ADD COLUMN original_currency TEXT;
ALTER TABLE expenses ADD COLUMN exchange_rate REAL CHECK (exchange_rate IS NULL OR exchange_rate > 0);

CREATE TABLE IF NOT EXISTS fx_rate_cache (
  pair TEXT PRIMARY KEY,
  rate REAL NOT NULL CHECK (rate > 0),
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
