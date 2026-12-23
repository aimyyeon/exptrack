# ExpTrack — Setup, Verification & Handoff

ExpTrack is a daily expense tracker built from the PRD in [`README.md`](./README.md):

- **API** — Cloudflare Worker (TypeScript) + D1 (SQLite) with bearer-token auth, strict validation, UTC+8-safe day/month aggregation, savings pots/deposits, editable categories/presets, and a lightweight widget endpoint.
- **PWA** — mobile-first React + Vite + Tailwind app (OLED dark, tabular numerals, custom brand logo/icons, 4 tabs: Today / History / Savings / Summary).
- **iPhone** — Scriptable widget (Small & Medium, including savings totals & custom category emojis) + Apple Shortcut setup with an offline queue for logging expenses.

Everything can run locally against a **real local D1 database** via Wrangler, or deploy cleanly to your own free Cloudflare account (Worker + D1 + Pages). Your personal `PERSONAL_API_KEY` and `worker/wrangler.jsonc` live only in gitignored local files and Cloudflare secrets — never in Git.

---

## 1. Quick start

Requirements: Node.js 20+ (tested on Node 22), npm, and a terminal.

```bash
# from the repo root
npm install        # installs root, worker and pwa workspaces
npm run setup      # creates .env, worker/.dev.vars, pwa/.env*, and applies local D1 migrations
npm run dev        # starts the Worker on :8787 and the PWA on :5173 together
```

Then open:

- **PWA:** http://localhost:5173 — in `vite dev` the app logs itself in with the local dev key, so you land straight on Today.
- **API health:** http://localhost:8787/api/health
- **Widget summary (needs auth):** `curl -H "Authorization: Bearer $(grep ^PERSONAL_API_KEY .env | cut -d= -f2)" http://localhost:8787/api/widget/summary`

> First start can take ~10–15 seconds while Wrangler boots `workerd`. The first `npm run setup` generates a random 64-hex dev key and prints a masked version of it.

The local database is seeded in this workspace with the three PRD example expenses for today (Asia/Kuala_Lumpur):
`Nasi lemak + teh ais` RM 12.50, `Grab to campus` RM 11.00, `Iced latte` RM 5.00 → **RM 28.50** today, 57% of the RM 50 daily budget.

### Resetting local data

```bash
# stop `npm run dev` first (Ctrl+C)
rm -rf worker/.wrangler/state worker/.test-state
cd worker && CI=1 npx wrangler d1 migrations apply daily-spend-db --local
```

The database files live under `worker/.wrangler/state/` (gitignored). You can also delete individual expenses from the PWA.

---

## 2. Repository layout

```
.
├── README.md                  # Product requirements (untouched)
├── SETUP.md                   # This file
├── .env.example               # Template for root config (real .env is gitignored)
├── package.json               # npm workspaces + top-level scripts
├── scripts/
│   ├── setup.mjs              # Creates/syncs env files, runs local migrations
│   └── dev.mjs                # Runs wrangler dev + vite dev together
├── worker/                    # Cloudflare Worker API
│   ├── wrangler.example.jsonc # Committed template (copied to gitignored wrangler.jsonc by setup)
│   ├── migrations/
│   │   ├── 0001_init.sql
│   │   ├── 0002_savings_and_presets.sql
│   │   └── 0003_multicurrency_expenses.sql
│   ├── src/
│   │   ├── index.ts           # Router, CORS, auth gate
│   │   ├── handlers.ts        # Expense & savings CRUD, live FX, settings/presets/renames, widget summary, CSV
│   │   ├── fx.ts              # Live FX rate lookup + D1 cache (SAR, MYR, 150+ currencies)
│   │   ├── db.ts              # D1 helpers + default settings/categories/presets
│   │   ├── time.ts            # IANA timezone day/month bounds, ISO parsing
│   │   ├── validate.ts        # Amount/cents/rate/description/category/pot validation
│   │   └── auth.ts            # Constant-time bearer-token check
│   └── test/api.test.mjs      # 20 integration tests against a real `wrangler dev`
├── pwa/                       # React/Vite/Tailwind PWA
│   ├── public/                # manifest.webmanifest, sw.js, icons/, brand/
│   └── src/
│       ├── App.tsx            # Auth boot, 4 tabs, brand header, toasts, data refresh
│       ├── components/        # TodayTab, HistoryTab, SavingsTab, SummaryTab, ExpenseSheet, SavingsDepositSheet, PotEditorSheet, Login, ui, icons
│       └── lib/               # api.ts, format.ts, types.ts
└── iphone/
    ├── ExpTrackWidget.js      # Scriptable widget (Small & Medium)
    ├── ExpTrackLog.js         # Scriptable log + offline queue helper
    ├── SHORTCUT_SETUP.md      # Step-by-step iPhone / Shortcuts / Scriptable guide
    └── test/mock-scriptable.mjs  # Node harness that runs both scripts against stubbed iOS APIs
```

---

## 3. Configuration & secrets

`npm run setup` creates these **gitignored** files and keeps them in sync from root `.env`:

| File | Contents | Used by |
| --- | --- | --- |
| `.env` | `PERSONAL_API_KEY`, `API_PORT`, `PWA_PORT`, `VITE_API_BASE_URL` | `scripts/*`, source of truth |
| `worker/wrangler.jsonc` | D1 `database_id` (copied from `wrangler.example.jsonc`) | `wrangler dev` / `wrangler deploy` |
| `worker/.dev.vars` | `PERSONAL_API_KEY` | `wrangler dev` |
| `pwa/.env` | `VITE_API_BASE_URL` | `vite build` / `vite dev` |
| `pwa/.env.development` | `VITE_DEV_API_KEY` | `vite dev` only — **never** in production builds |

Committed templates: `.env.example`, `worker/wrangler.example.jsonc`, `worker/.dev.vars.example`, `pwa/.env.example`, `pwa/.env.development.example`. They contain placeholders only.

`.gitignore` excludes `.env`, `.env.*` (except `*.example`), `.dev.vars`, `.dev.vars.*` (except `*.example`), `worker/wrangler.jsonc`, Wrangler state, build output, logs and OS cruft. Verify anytime with:

```bash
git check-ignore -v .env worker/wrangler.jsonc worker/.dev.vars pwa/.env pwa/.env.development
```

**Never commit real keys.** The PWA auto-login convenience only works in dev (`import.meta.env.DEV`), the dev key lives only in `.env.development`, and production builds show the login screen where the personal key is stored in the browser's `localStorage`.

To rotate the local dev key: delete `PERSONAL_API_KEY` from root `.env` (or replace it) and run `npm run setup` again; restart `npm run dev`.

---

## 4. npm scripts (run from the repo root)

| Script | What it does |
| --- | --- |
| `npm run setup` | Creates/syncs env files, generates a random dev key if missing, applies local D1 migrations. |
| `npm run dev` | Starts `wrangler dev` (:8787) and `vite dev` (:5173) in one terminal. |
| `npm run dev:api` / `npm run dev:pwa` | Start just one of the two. |
| `npm run db:migrate` / `db:migrate:remote` | Apply D1 migrations locally / to the remote database. |
| `npm test` | Runs the Worker integration tests, then the iPhone script mock tests. |
| `npm run test:worker` / `npm run test:iphone` | Run either suite alone. |
| `npm run typecheck` | TypeScript checks for `worker` and `pwa`. |
| `npm run build` | Production build of the PWA + `wrangler deploy --dry-run` for the Worker. |
| `npm run deploy` | `wrangler deploy` (after you have provisioned D1 and the secret). |

---

## 5. Verification status

All of the following were run in this workspace and pass:

| Check | Result |
| --- | --- |
| `npm run typecheck` | worker + pwa clean (strict TS) |
| `npm run test:worker` | 20/20 integration tests pass against real `wrangler dev` + local D1 (expense & savings pot/deposit CRUD, multi-currency SAR→MYR conversion & FX validation, typed pot auto-create, validation, auth, settings/presets/atomic category renames, timezone boundaries incl. 00:30 MYT vs previous UTC day, widget summary payload < 1 KB with savings & emoji, expense & savings CSV export + formula-injection guard) |
| `npm run test:iphone` | 156/156 checks pass in the mock-Scriptable harness (widget data/state/colors/savings/API emoji/legacy cache fallback/layout/auth/refresh/tap, log helper online/offline/queue/sync/foreign-currency/error paths) |
| `npm run build` | PWA production build + Worker dry-run bundle succeed |
| Live local API smoke | `/api/health`, `/api/fx`, auth, settings, create/list/patch/delete, widget summary (< 1 KB) |
| Live Cloudflare deploy + Playwright E2E (390×844, production build) | Verified Worker + D1 migrations (`0001`–`0003`) + Cloudflare Pages PWA: brand logo login/header, 4 tabs incl. Savings, typed pot auto-create, pot & deposit edits, savings CSV export, live `SAR → MYR` FX conversion & saved-rate editing, editable quick presets & category rename propagation, zero key leaks in production bundle, service worker + manifest OK, zero console/page errors |

**Not yet verified (needs you / real hardware):**

- Physical iPhone: Shortcuts actions, Scriptable on-device rendering/fonts, WidgetKit refresh timing, iCloud Drive queue persistence, LAN HTTP access. The scripts are logic-tested via mocks only; the committed scripts point at the live HTTPS URLs but still need your `apiKey` pasted on the phone.

---

## 6. API summary

All endpoints except `/api/health` require `Authorization: Bearer <PERSONAL_API_KEY>`. JSON in/out; errors are `{ "error": "…" }` with proper status codes. CORS is open (`*`) because auth is a bearer token, not a cookie.

| Method & path | Purpose |
| --- | --- |
| `GET /api/health` | Public liveness check. |
| `GET /api/fx` | Live exchange rate lookup (`?from=SAR&to=MYR`, `to` defaults to `settings.currency`, optional `&refresh=1`). Cached in D1 for 60 minutes with stale-cache fallback offline. |
| `POST /api/expenses` | Create. Body: `amount` / `amount_cents` (in base currency, or foreign `currency` to auto-convert via live FX), or `original_amount` + `original_currency` + optional `exchange_rate`; `category`; `description`; optional `spent_at`, `payment_method`. Stores converted `amount_cents` in `settings.currency` while preserving `original_amount_cents`, `original_currency`, and `exchange_rate`. Returns `201` with the expense plus `today_total_cents` / `today_count`. |
| `GET /api/expenses` | List, newest first. Query: `month=YYYY-MM`, `date=YYYY-MM-DD`, `from`, `to`, `category`, `q` (description search), `limit` (default 100, max 1000), `offset`. Returns `{ expenses, total, limit, offset, timezone }`. |
| `GET /api/expenses/:id` | Fetch one. |
| `PATCH /api/expenses/:id` | Update any of `amount` / `amount_cents`, `category`, `description`, `currency`, `payment_method`, `spent_at`. |
| `DELETE /api/expenses/:id` | Delete and return updated today totals. |
| `GET /api/savings/pots` | List savings pots with `saved_cents`, `deposit_count`, overall `total_saved_cents`, and `month_saved_cents`. |
| `POST /api/savings/pots` | Create a savings pot (`name`, optional `emoji`, `color`, `target_cents`). Unique case-insensitive name. |
| `GET /api/savings/pots/:id` | Fetch one savings pot with totals. |
| `PATCH /api/savings/pots/:id` | Update a savings pot (`name`, `emoji`, `color`, `target_cents` or `null` to clear target). |
| `DELETE /api/savings/pots/:id` | Delete a savings pot and cascade-delete its deposits; returns `deposits_deleted`, `amount_deleted_cents`, and updated totals. |
| `GET /api/savings/deposits` | List savings deposits, newest first. Query: `month=YYYY-MM`, `date=YYYY-MM-DD`, `from`, `to`, `pot_id`, `q`, `limit`, `offset`. |
| `POST /api/savings/deposits` | Create a savings deposit (`amount` or `amount_cents`, plus `pot_id` or typed `pot` name — missing pot names are auto-created — optional `note`, `deposited_at`, `currency`). |
| `GET /api/savings/deposits/:id` | Fetch one savings deposit. |
| `PATCH /api/savings/deposits/:id` | Update deposit `amount`/`amount_cents`, `pot_id`/`pot`, `note`, `deposited_at`, `currency`. |
| `DELETE /api/savings/deposits/:id` | Delete a savings deposit and return updated totals. |
| `GET /api/savings/deposits/export.csv` (alias `/api/savings/export.csv`) | CSV export of savings deposits with local date/time and pot name; accepts the same filters. Formula-injection guarded. |
| `GET /api/settings` | Currency, daily/monthly budgets (cents), timezone, categories, quick presets. |
| `PATCH /api/settings` | Update any of `currency`, `daily_budget_cents`, `monthly_budget_cents`, `timezone`, `categories` (`{ name, emoji, color }[]`), `presets` (0–20 `{ label, emoji, amount_cents, category }` entries), and optional `category_renames` (`{ from, to }[]` applied atomically to historical expenses). |
| `GET /api/export.csv` (alias `/api/expenses/export.csv`) | CSV export of expenses with local date/time columns; accepts the same filters (`month`, `date`, `from`, `to`, `category`, `q`). Formula-injection guarded. |
| `GET /api/widget/summary` | Compact data for the Scriptable widget (< 1 KB even in worst case). Fields: `date`, `currency` (symbol), `currency_code`, `today_total_cents`, `daily_budget_cents`, `month_total_cents`, `month_budget_cents`, `savings_total_cents`, `savings_month_cents`, `today_count`, `recent` (latest 3 overall with description/category/emoji/amount/time/date/is_today), `generated_at`. |

Example:

```bash
KEY=$(grep ^PERSONAL_API_KEY .env | cut -d= -f2)
curl -s -X POST http://localhost:8787/api/expenses \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"amount":12.50,"category":"Food & Drink","description":"Nasi lemak + teh ais"}'
```

**Design notes**

- Money is stored as integer `amount_cents`; `amount` decimals are converted with rounding at the API boundary.
- Timestamps are stored as ISO-8601 UTC strings. "Today" and "this month" boundaries are computed for `settings.timezone` (default `Asia/Kuala_Lumpur`, UTC+8) before querying D1 — an expense at 00:30 local time counts on the local day, not the previous UTC day.
- Validation: positive amounts ≥ RM 0.01 and ≤ 999,999,999.99; descriptions trimmed and capped at 140 characters (blank falls back to the category); categories capped at 60 characters (blank → `Other`); negative/zero/NaN rejected; settings budgets must be non-negative integer cents.
- Budget semantic colors (used in PWA and widget): green `#22C55E` below 80% of daily budget, amber `#F59E0B` from 80% through 100%, red `#EF4444` above 100%.
- The PWA service worker (`pwa/public/sw.js`) caches the app shell for installability/offline shell loading; API data itself needs network (use the Shortcut helper's queue for offline expense capture).

---

## 7. Going live on Cloudflare (self-hosting)

Deploy your own private instance on a free Cloudflare account (Workers + D1 + Pages). Run from `worker/`:

```bash
cd worker
npx wrangler login

# Create the remote D1 database; copy the returned database_id into
# worker/wrangler.jsonc → d1_databases[0].database_id (gitignored)
npx wrangler d1 create daily-spend-db

# Generate a production 32-byte key and store it as a Worker secret
openssl rand -hex 32
npx wrangler secret put PERSONAL_API_KEY        # paste the key when prompted

# Create the tables remotely and deploy
npx wrangler d1 migrations apply daily-spend-db --remote
npx wrangler deploy
# → https://exptrack-api.<your-subdomain>.workers.dev
```

Put the production key in root `.env` as `PERSONAL_API_KEY` when you want the PWA and local tools to use it, and set the API base URL:

```bash
# root .env (gitignored)
PERSONAL_API_KEY=<production key>
API_PORT=8787
PWA_PORT=5173
VITE_API_BASE_URL=https://exptrack-api.<your-subdomain>.workers.dev
```

Then `npm run setup` syncs `worker/.dev.vars`, `pwa/.env` and `pwa/.env.development` from root `.env`. **Careful:** after this, local `npm run dev` uses the production key and URL too, so `vite dev` would talk to the live API. To return to local development, set `VITE_API_BASE_URL=http://localhost:8787` and a throwaway `PERSONAL_API_KEY` in root `.env`, run `npm run setup`, and restart `npm run dev`; the deployed Worker keeps its own secret.

### Deploy the PWA

```bash
# 1. Build with the production API URL and production key NOT embedded.
#    (Only VITE_DEV_API_KEY from .env.development is dev-only; production
#    builds omit it because the code gates it behind import.meta.env.DEV.)
npm run build

# 2. Deploy the dist folder with Wrangler Pages (same login as the Worker)
npx wrangler pages deploy pwa/dist --project-name exptrack --branch main
```

- First-time Pages setup: `npx wrangler pages project create exptrack --production-branch main`.
- Live URL: `https://<your-pages-project>.pages.dev`.
- Set `apiBaseUrl`, `apiKey`, and `pwaUrl` in `iphone/ExpTrackWidget.js` (and `apiBaseUrl` + `apiKey` in `iphone/ExpTrackLog.js`) on your iPhone.
- Open your live PWA on your phone → login screen → the API URL is pre-filled from the build (`https://exptrack-api.<your-subdomain>.workers.dev`) → paste your production API key from root `.env` → stored in `localStorage`. On iOS Safari: Share → **Add to Home Screen** to install the PWA (manifest, icons, standalone display and service worker are included).
- After changing `.env`, rebuild and redeploy. Confirm no key is embedded in the production bundle:

  ```bash
  # prints 0 when the production key is not embedded
  grep -rlF "$(grep ^PERSONAL_API_KEY .env | cut -d= -f2)" pwa/dist | wc -l
  ```

### Verify live

```bash
curl https://exptrack-api.<your-subdomain>.workers.dev/api/health
curl -H "Authorization: Bearer $(grep ^PERSONAL_API_KEY .env | cut -d= -f2)" \
  https://exptrack-api.<your-subdomain>.workers.dev/api/widget/summary
```

Optionally seed the same three demo expenses against the live API with `POST /api/expenses` (see section 6). The live DB is currently left clean.

---

## 8. iPhone handoff

Follow [`iphone/SHORTCUT_SETUP.md`](./iphone/SHORTCUT_SETUP.md). In short:

1. Paste `iphone/ExpTrackWidget.js` into a Scriptable script named `ExpTrackWidget`, replace `apiBaseUrl`, `apiKey`, and `pwaUrl` with your deployed Worker URL, production key from root `.env`, and Pages PWA URL, then add a Small and/or Medium Scriptable widget. Widget parameter: `log` to launch the shortcut on tap, empty to open the PWA.
2. Paste `iphone/ExpTrackLog.js` into a Scriptable script named `ExpTrackLog` and set the same `apiKey`.
3. Build the **Log Expense** shortcut: Ask for Input (amount) → Ask for Input (what for) → Choose from List (category) → Dictionary (`amount`, `category`, `description`) → Run Script (Scriptable, `ExpTrackLog`, Run In-App ON, parameter = the Dictionary). Add it to the Home Screen / Action Button / Back Tap / Lock Screen.
4. Build **Sync Expenses** the same way (Run Script `ExpTrackLog`, empty parameter or `sync`).
5. Add the 21:00 reminder automation, test in Airplane Mode, then confirm the widget/PWA update.

The scripts contain only placeholder config in Git. Real keys stay in the gitignored env files and on the device.

---

## 9. Known limitations & notes

- **Self-hosted config:** all committed files contain placeholders only (`worker/wrangler.jsonc`, `.env`, `worker/.dev.vars`, and `pwa/.env*` are gitignored). Paste your own URLs and `apiKey` into Scriptable on your phone.
- **iPhone UI not tested on hardware:** mock tests cover the logic; Scriptable's actual font/layout rendering and WidgetKit refresh cadence must be checked once on the phone. iOS decides the final widget refresh timing, so "immediate" reload is best-effort via `Widget.reloadAll()`.
- **PWA offline data:** the app shell is cached; viewing/adding expenses in the PWA requires network. Offline capture is handled by the iPhone helper queue.
- **Single-user app:** one `settings` row and one personal API key (per PRD). The API is not multi-tenant.
- **CORS:** the API allows any origin because authentication is a bearer token. Anyone without the key gets `401`.
- **CSV export:** exported from the Summary tab for the selected month (plus any server-side filters used by the API). Columns include both UTC and local (`Asia/Kuala_Lumpur`) date/time.
