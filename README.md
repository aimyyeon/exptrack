# **Product Requirements Document (PRD): EXPTRACK \= Daily Money Expense Tracker (iPhone Widget)**

# **1\. Document Overview**

* **Product Name:** EXPTRACK  
* **Version:** 1.0 (MVP)  
* **Date:** December 23, 2026  
* **Target User:** Single-user personal finance tracking (iPhone primary, web secondary)  
* **Default Currency & Timezone:** MYR (RM), Asia/Kuala\_Lumpur (UTC+8) — configurable in settings  
* **Core Objective:** Enable logging a daily expense (amount \+ category \+ exact description of what it was for) in under 5 seconds from the iPhone Home Screen, paired with a glanceable Home Screen widget showing today's spend and recent items.

# **2\. Problem Statement & Core Goals**

Most expense tracking apps fail in daily use because they introduce too much friction: unlocking the phone, finding the app, waiting for it to load, navigating to an add screen, and filling out 6+ fields. When logging takes 20–30 seconds, users stop doing it after a week.

## **Core Product Goals**

* **Sub-5-Second Logging:** Record amount, what the expense was for, and category in 3–4 taps directly from the Home Screen or Lock Screen.  
* **Always-Visible Daily Awareness:** Display today's total spend, daily budget progress, and the latest 3 expense descriptions right on the iPhone Home Screen.  
* **Zero-Friction Review & Correction:** Provide a clean mobile web app (PWA) to fix typos, delete mistakes, inspect monthly breakdowns, and export records.  
* **Reliable Data Ownership:** Store all records in a personal cloud database with full export capability.

# **3\. iOS Platform Constraints & Architecture Decision**

Before building, the product design must account for strict Apple iOS widget rules:

* **No Text Input Inside Widgets:** iOS WidgetKit does not allow text fields or keyboards inside Home Screen widgets. Tapping a widget can only open an app or run an interactive shortcut/intent.  
* **No Native Widgets from PWAs:** A standalone web app (PWA) saved to the iPhone Home Screen cannot render a real iOS widget.  
* **Native Swift/WidgetKit Overhead:** Building a native SwiftUI app requires macOS \+ Xcode. Without a paid Apple Developer account (\$99/year), self-installed apps expire every 7 days and must be re-signed.

## **Architecture Comparison**

| Evaluation Metric | Option A: Cloud Backend \+ PWA \+ Scriptable \+ Shortcuts (Recommended) | Option B: Native iOS App (SwiftUI \+ WidgetKit \+ App Intents) | Option C: Apple Shortcuts \+ Google Sheets (No-Code) |
| :---- | :---- | :---- | :---- |
| **Build Environment** | Any OS (Windows / WSL / Linux / macOS) | macOS \+ Xcode required | iPhone only |
| **Cost** | \$0/month (standard free tiers) | \$99/year (Apple Developer Program) | \$0 |
| **iPhone Widget** | Real native Small/Medium Home Screen widget via Scriptable (JS) | Native WidgetKit | Weak / limited (no custom native-looking summary) |
| **Daily Input Speed** | 4–6 seconds via native pop-up prompt (no app launch required) | 5–8 seconds via App Intent or deep-link sheet | 6–10 seconds |
| **Maintenance** | Zero 7-day expiry; instant updates via web deploy | High; requires Xcode builds, re-signing, or TestFlight | Fragile sheet formulas and poor mobile editing UX |

## **Selected Architecture (Option A)**

* **Backend & Database:** Cloudflare Workers (TypeScript) \+ Cloudflare D1 (SQLite) using Wrangler (`wrangler.jsonc`). Exposes a lightweight authenticated REST API.  
* **Input Layer (Daily Logging):** Apple Shortcut ("Log Expense") placed as a Home Screen icon, Lock Screen widget, or Back Tap / Action Button trigger. Prompts for Amount, Category, and What For, then sends a POST request to the API.  
* **Display Layer (iPhone Widget):** Scriptable (free iOS app) running a lightweight JavaScript widget script that calls `GET /api/widget/summary` and renders a native Small or Medium Home Screen widget.  
* **Management Layer (Full App):** Mobile-first React \+ Vite \+ Tailwind PWA hosted on Vercel/Cloudflare Pages for viewing full history, editing/deleting entries, monthly analytics, settings, and CSV export.

## **Agent-First Development & Human Handoff Protocol**

* **Build Locally First (Real D1 Binding, No Throwaway Mocks):** The agent must scaffold the Cloudflare Worker project, D1 SQL migrations (`migrations/0001_init.sql`), API routes, Scriptable widget script, and PWA locally first using Wrangler's local D1 simulator (`wrangler d1 migrations apply ... --local` and `wrangler dev`). Do NOT replace D1 with an in-memory array or local JSON file mock that requires a rewrite later.  
* **No Cloud Account Pre-Provisioned:** Assume the user has NOT created a Cloudflare account, D1 database, or production API key yet. Use placeholder values in `wrangler.jsonc` (`database_id: "<TO_BE_PROVISIONED>"`) and a `.dev.vars.example` template (with `.dev.vars` gitignored) so local testing works immediately with a dummy local dev key.  
* **Explicit User Provisioning Checkpoint:** Only after all API endpoints, UTC+8 timezone aggregation tests, and frontend/widget code pass locally, the agent must pause and ask the user to provision the live backend, providing the exact commands to run:  
  * 1\. Create a free Cloudflare account and initialize a `*.workers.dev` subdomain.  
  * 2\. Run `npx wrangler login`.  
  * 3\. Run `npx wrangler d1 create daily-spend-db` and paste the returned `database_id` into `wrangler.jsonc`.  
  * 4\. Generate a 32-byte key (`openssl rand -hex 32`) and save it with `npx wrangler secret put PERSONAL_API_KEY`.  
  * 5\. Run `npx wrangler d1 migrations apply daily-spend-db --remote` and `npx wrangler deploy`.  
* **Live Wiring Step:** Once the user provides the live `*.workers.dev` URL, the agent updates the PWA API base URL, finalizes the Scriptable widget script, and gives exact copy-paste values for the Apple Shortcut (never hardcoding or committing the real `PERSONAL_API_KEY` into Git).

# **4\. Core User Flows**

## **Flow 1: Quick Log Expense (Target: Under 5 Seconds)**

* User taps "Log Expense" button on Home Screen (or Lock Screen / Action Button).  
* Native iOS number pad pops up: "Amount (RM)?" \-\> User enters `12.50` \-\> Tap Done.  
* Native iOS quick list pops up: "Category?" \-\> User taps `Food & Drink` (1 tap).  
* Native iOS text prompt pops up: "What for?" \-\> User types `Nasi lemak + teh ais` (or leaves blank to default to category name) \-\> Tap Done.  
* Shortcut sends `POST /api/expenses` with bearer token.  
* Notification banner confirms: "Logged RM 12.50 \- Nasi lemak \+ teh ais (Today: RM 28.50)".  
* Shortcut triggers Scriptable widget refresh in the background.

## **Flow 2: Glanceable Daily Check (0 Taps)**

* User unlocks iPhone and glances at the Medium Home Screen widget.  
* Sees today's total spend (`RM 28.50`), daily budget bar (`RM 28.50 / RM 50.00`), and the latest 3 items with their exact descriptions (`Nasi lemak + teh ais - RM 12.50`, `Grab to campus - RM 11.00`, `Iced latte - RM 5.00`).  
* Tapping the widget opens the PWA dashboard for full details or editing.

## **Flow 3: Edit, Delete & Review History (PWA)**

* User opens PWA (from widget tap or Home Screen icon).  
* Sees Today's summary card, quick-add button, and chronological list grouped by date.  
* Taps any expense row to edit amount, description, category, or date, or swipe/tap to delete with confirmation.  
* Switches to Monthly tab to see total monthly spend, daily average, and spending breakdown by category.

## **Flow 4: Offline / Network Failure Handling**

* If the Apple Shortcut fails to reach the API (no internet), it saves the entry as a JSON line to a local iCloud Drive / On My iPhone file (`pending_expenses.json`) and notifies the user: "Saved offline — run Sync when back online."  
* A companion "Sync Offline Expenses" shortcut (or automatic check on next log) flushes queued entries to the API.

# **5\. Functional Requirements**

## **P0 — Must-Have (MVP)**

* **FR-01 Quick Expense Creation:** Capture `amount`, `description` ("what it's for"), `category`, and `spent_at` (defaults to current local timestamp).  
* **FR-02 iPhone Widget (Small & Medium):** Render today's total spend, daily budget progress, item count, and (on Medium) the 3 most recent expenses with descriptions and amounts.  
* **FR-03 Daily & Monthly Totals:** Accurately compute totals strictly aligned to the user's configured local timezone (`Asia/Kuala_Lumpur`, UTC+8) so midnight rollovers are exact.  
* **FR-04 Full CRUD in PWA:** View all expenses grouped by day, edit any field, and delete entries.  
* **FR-05 Budget Thresholds:** Configure a daily target budget and monthly target budget; display visual status (Green under 80%, Amber 80%–100%, Red over 100%).  
* **FR-06 Personal API Security:** Protect all endpoints with a static personal Bearer token (stored in Shortcut, Scriptable, and PWA local storage on login).

## **P1 — Fast Follow (v1.1)**

* **FR-07 One-Tap Presets:** Quick-add buttons in PWA or Shortcut for frequent purchases (e.g., "Coffee \- RM 8", "Parking \- RM 3").  
* **FR-08 Search & Filter:** Filter history by keyword in description ("what it's for"), category, or date range.  
* **FR-09 Category Breakdown:** Monthly bar/donut summary showing total RM and percentage per category.  
* **FR-10 CSV Export:** Download any month's expenses as a clean `.csv` file.  
* **FR-11 Daily Evening Reminder:** iOS Automation or notification at 9:00 PM if 0 expenses have been logged that day ("Forgot to log today's spending?").

## **P2 — Future / Nice-to-Have (v2.0)**

* **FR-12 Recurring Expenses:** Auto-log monthly subscriptions (Spotify, telco, rent) on a set day of the month.  
* **FR-13 Payment Method Tagging:** Optional tag (Cash, QR/DuitNow, Debit/Credit, E-Wallet).  
* **FR-14 Multi-Currency Support:** Log foreign currency expenses during travel with automatic MYR conversion.

# **6\. iPhone Widget Design Specifications**

## **Small Widget (2x2)**

* **Header:** "TODAY" \+ current short date (e.g., `23 Dec`)  
* **Primary Metric:** Large bold total (e.g., `RM 28.50`) using tabular numerals  
* **Progress Bar:** Visual bar against daily budget (e.g., `57% of RM 50`)  
* **Footer:** Item count (`3 expenses`) \+ subtle last-updated timestamp  
* **Tap Action:** Opens PWA or triggers Log Expense shortcut (configurable via widget parameter)

## **Medium Widget (4x2) — Primary Recommended Layout**

* **Left Column (\~42% width):**  
  * "TODAY" label \+ date  
  * Large bold Today's Total (`RM 28.50`)  
  * Compact daily budget progress bar \+ status color  
  * Secondary label: `Month: RM 642.00`  
* **Right Column (\~58% width):**  
  * "RECENT" label  
  * Up to 3 rows of today's (or most recent) expenses: Category emoji/dot \+ truncated description (max \~18 chars) \+ right-aligned amount (e.g., `🍜 Nasi lemak + teh... 12.50`)  
  * If 0 expenses today: clean empty state ("No spend today yet")

## **Refresh Behavior**

* iOS refreshes Scriptable widgets automatically on its own timeline (\~15–60 minutes).  
* Every time the user logs an expense via the Apple Shortcut, the shortcut calls Scriptable's refresh URL/action so the widget updates immediately.

# **7\. Data Model & Database Schema**

All monetary amounts MUST be stored as integers in minor units (`amount_cents` / sen) to eliminate floating-point rounding errors (e.g., RM 12.50 \= 1250).

## **Table: `expenses`**

| Field | Type | Constraints | Description |
| :---- | :---- | :---- | :---- |
| `id` | TEXT | PRIMARY KEY | UUID v4 generated by Worker via crypto.randomUUID() |
| `amount_cents` | INTEGER | NOT NULL, CHECK (amount\_cents \> 0\) | Amount in sen/cents (e.g., 1250 \= RM 12.50) |
| `currency` | TEXT | NOT NULL, DEFAULT 'MYR' | ISO 4217 currency code |
| `description` | TEXT | NOT NULL | Exact details of what the expense is for |
| `category` | TEXT | NOT NULL | Category name (e.g., "Food & Drink") |
| `payment_method` | TEXT | NULLABLE | Optional (DuitNow QR, Cash, Card, E-Wallet) |
| `spent_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp string (e.g. 2026-12-23T00:30:00.000Z), converted cleanly to/from Asia/Kuala\_Lumpur (UTC+8) in Worker queries/logic |
| `created_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |
| `updated_at` | TEXT | NOT NULL | ISO-8601 UTC timestamp |

*Index: `CREATE INDEX idx_expenses_spent_at ON expenses(spent_at DESC);` for fast daily and monthly summary queries.*

## **Table: `settings`**

| Field | Type | Constraints | Description |
| :---- | :---- | :---- | :---- |
| `id` | INTEGER | PRIMARY KEY CHECK (id \= 1\) | Single-user configuration singleton |
| `currency` | TEXT | NOT NULL, DEFAULT 'MYR' | Display currency code |
| `daily_budget_cents` | INTEGER | NOT NULL, DEFAULT 5000 | Daily target (e.g., RM 50.00 \= 5000\) |
| `monthly_budget_cents` | INTEGER | NOT NULL, DEFAULT 150000 | Monthly target (e.g., RM 1,500.00 \= 150000\) |
| `timezone` | TEXT | NOT NULL, DEFAULT 'Asia/Kuala\_Lumpur' | Local timezone for day/month boundaries |
| `categories` | TEXT | NOT NULL | JSON-serialized array of category objects with name, emoji, and color |

## **Default Categories**

* Food & Drink  
* Transport  
* Groceries  
* Shopping  
* Bills & Subscriptions  
* Health & Personal Care  
* Entertainment & Social  
* Education & Work  
* Other

# **8\. API Specification**

All endpoints require header `Authorization: Bearer <PERSONAL_API_KEY>` and return JSON payloads.

## **POST /api/expenses**

* **Purpose:** Create a new expense (called by Apple Shortcut and PWA).  
* **Request Body:**

```
{
  "amount": 12.50,
  "category": "Food & Drink",
  "description": "Nasi lemak + teh ais",
  "spent_at": "2026-12-23T08:30:00+08:00"
}
```

*Note: `spent_at` is optional; backend normalizes decimal `amount` to integer `amount_cents`.*

* **Response (201 Created):** Created expense object \+ updated `today_total_cents` for instant shortcut notification updates.

## **GET /api/widget/summary**

* **Purpose:** Ultra-lightweight endpoint optimized for the Scriptable iPhone widget (target payload \< 1 KB, latency \< 300ms).  
* **Response (200 OK):**

```
{
  "date": "2026-12-23",
  "currency": "RM",
  "today_total_cents": 2850,
  "daily_budget_cents": 5000,
  "month_total_cents": 64200,
  "today_count": 3,
  "recent": [
    {
      "description": "Nasi lemak + teh ais",
      "category": "Food & Drink",
      "amount_cents": 1250,
      "time": "08:30"
    }
  ]
}
```

## **GET /api/expenses**

* **Purpose:** Fetch expenses for PWA history and analytics.  
* **Query Parameters:** `month=YYYY-MM`, `category` (optional), `q` (search description, optional), `limit`, `offset`.

## **PATCH /api/expenses/:id**

* **Purpose:** Edit amount, description, category, or timestamp of an existing expense.

## **DELETE /api/expenses/:id**

* **Purpose:** Permanently remove an expense record.

## **GET /api/settings and PATCH /api/settings**

* **Purpose:** Read and update daily/monthly budgets, timezone, and custom category lists.

# **9\. UX / UI Design Guidelines**

* **OLED Dark-Mode First:** Deep charcoal/black background (`#0A0A0A` / `#141414`) with crisp white primary text and muted gray secondary labels so the widget blends seamlessly into iOS Dark Mode.  
* **Tabular Numerals:** Enforce monospaced/tabular numbers (`tabular-nums`) for all RM amounts so numeric values align uniformly across tables and widgets.  
* **Semantic Budget Colors:**  
  * Under 80% of daily budget: Emerald Green (`#22C55E`)  
  * 80% to 100% of daily budget: Amber (`#F59E0B`)  
  * Over 100% of daily budget: Coral Red (`#EF4444`)  
* **Zero Clutter:** No ads, no onboarding carousels, no multi-level menus. Bottom navigation in PWA contains strictly 3 tabs: **Today**, **History**, and **Summary/Settings**.

# **10\. Security, Privacy & Reliability**

* **Authentication:** Personal 32-byte random API key stored as an environment variable on the backend. Never commit the key to Git repositories.  
* **Transport:** Strict HTTPS/TLS for all external API requests.  
* **Data Validation:** Backend rejects negative or zero amounts, trims leading/trailing whitespace on descriptions, and caps description length at 140 characters.  
* **Timezone Safety:** All timestamps are stored in ISO-8601 UTC string format and the Cloudflare Worker computes exact start/end UTC boundaries for "today" and "this month" in `settings.timezone` (`Asia/Kuala_Lumpur`, UTC+8) before querying D1, ensuring an expense recorded at 1:00 AM local time is never miscounted on the previous day.

# **11\. Implementation Roadmap & Acceptance Criteria**

## **Phase 1A: Backend & Database — Local Build & Verification (Days 1–2)**

* Scaffold Cloudflare Worker \+ Wrangler D1 config (`wrangler.jsonc`) with placeholder database ID and create `migrations/0001_init.sql` for SQLite/D1 tables (`expenses` and `settings`).  
* Implement all REST endpoints with Bearer token authentication and UTC+8 date-boundary logic; execute local migrations via `wrangler d1 migrations apply ... --local`.  
* **Acceptance Criteria (Local):** Full CRUD operations and `/api/widget/summary` pass tests against local Wrangler D1 simulator (`wrangler dev`) returning accurate UTC+8 aggregates in under 300ms.

## **Phase 1B: Human Checkpoint — Cloud Provisioning & Deploy (Day 2\)**

* Agent pauses and prompts user with exact Wrangler CLI commands to authenticate (`npx wrangler login`), create the remote D1 database (`npx wrangler d1 create daily-spend-db`), set `PERSONAL_API_KEY` via Wrangler secret, run remote migrations, and deploy the Worker.  
* **Acceptance Criteria (Live):** Worker is deployed to a live `*.workers.dev` domain with remote D1 migrations applied, ready for physical iPhone shortcut and widget testing in Phase 2\.

## **Phase 2: iPhone Shortcut & Scriptable Widget (Day 3 — Begins after Phase 1B is live)**

* Build the "Log Expense" Apple Shortcut featuring offline JSON caching fallback.  
* Write and install the Scriptable JavaScript widget supporting Small and Medium layouts.  
* **Acceptance Criteria:** Logging an expense from the iPhone Home Screen completes in under 5 seconds and triggers an immediate widget reload displaying the updated sum and description.

## **Phase 3: Mobile PWA Dashboard (Days 4–5)**

* Build mobile-first React/Vite/Tailwind web app with Today view, History list, Edit/Delete modals, and Settings page.  
* Configure PWA web manifest and iOS Home Screen icons.  
* **Acceptance Criteria:** User can edit or delete any logged expense from their mobile browser with instant UI and database synchronization.

## **Phase 4: Polish & Analytics (Days 6–7)**

* Add description search, monthly category breakdown visualizer, CSV download stream, and 9:00 PM automated logging reminder.  
* **Acceptance Criteria:** CSV export generates a valid file containing correct timezone timestamps that opens cleanly in spreadsheet tools.

# **12\. Out of Scope (v1.0)**

To keep v1.0 focused, responsive, and shippable within a single week, the following items are explicitly excluded:

* Automated bank account or credit card scraping/syncing  
* Multi-user authentication, shared wallets, or bill splitting  
* Investment portfolio, net worth, or debt amortization tracking  
* Receipt OCR scanning or cloud image attachment storage  
* Native SwiftUI App Store build and submission pipelines

