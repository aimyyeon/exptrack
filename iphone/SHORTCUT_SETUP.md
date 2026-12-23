# iPhone Setup — Scriptable Widget + Apple Shortcut

Everything in this folder is designed for the architecture in the PRD:

| Piece | File | What it does |
| --- | --- | --- |
| Home Screen widget | `iphone/ExpTrackWidget.js` | Scriptable widget (Small & Medium, OLED dark) that reads `GET /api/widget/summary`. Tap opens the PWA or runs the Log Expense shortcut. |
| Log helper + offline queue | `iphone/ExpTrackLog.js` | Scriptable helper called by the Shortcut. Sends `POST /api/expenses`; when offline it queues to `pending_expenses.json` in iCloud Drive and flushes later. |
| Apple Shortcut | built in the Shortcuts app | "Log Expense" (amount → what for → category) and "Sync Expenses" (flush queue). |

> **Note:** Both Scriptable scripts ship with placeholder URLs and `apiKey` in Git. Replace them with your own deployed Worker URL, Pages PWA URL, and `PERSONAL_API_KEY` (from the gitignored root `.env`) directly inside Scriptable on your iPhone — never commit real keys.

---

## 0. Prerequisites

- iPhone on iOS 16 or newer (iOS 17/18 recommended).
- Free **Scriptable** app from the App Store.
- The **Apple Shortcuts** app (built in).
- Your deployed Worker URL: `https://exptrack-api.<your-subdomain>.workers.dev`.
- Your `PERSONAL_API_KEY` (the 32-byte hex key set with `wrangler secret put`, stored in the gitignored root `.env` on your computer). **Never commit this key.** You will paste it directly into Scriptable on the phone.
- Your deployed PWA URL: `https://<your-pages-project>.pages.dev`, used when you tap the widget.

### Cloudflare deploy (first-time setup)

If you haven't deployed the Worker and D1 database yet:

```bash
# 1. Create a free Cloudflare account at https://dash.cloudflare.com and
#    enable Workers & Pages → your *.workers.dev subdomain.
cd worker

# 2. Log in (opens a browser window)
npx wrangler login

# 3. Create the remote D1 database and copy the returned database_id
npx wrangler d1 create daily-spend-db
#    → paste the id into worker/wrangler.jsonc, replacing "<TO_BE_PROVISIONED>"

# 4. Generate a 32-byte personal API key and store it as a Worker secret
openssl rand -hex 32
npx wrangler secret put PERSONAL_API_KEY   # paste the generated key when prompted

# 5. Apply the schema to the remote database and deploy
npx wrangler d1 migrations apply daily-spend-db --remote
npx wrangler deploy
#    → prints https://exptrack-api.<your-subdomain>.workers.dev
curl https://exptrack-api.<your-subdomain>.workers.dev/api/health
```

Put the generated key into the root `.env` as `PERSONAL_API_KEY` if you want the PWA connected to the live Worker (see `SETUP.md` → "Going live"). Keep that `.env` file out of Git.

---

## 1. Install the Scriptable widget

1. Install **Scriptable** from the App Store and open it once.
2. Tap **+** (top right) → **New Script**.
3. Name it **`ExpTrackWidget`** (exact name matters for the `scriptable:///run/ExpTrackWidget?refresh=1` URL).
4. Paste the entire contents of `iphone/ExpTrackWidget.js`.
5. Edit `CONFIG` at the top of the script:

   ```js
   const CONFIG = {
     apiBaseUrl: "https://exptrack-api.<your-subdomain>.workers.dev",
     apiKey: "<your PERSONAL_API_KEY>",
     pwaUrl: "https://<your-pages-project>.pages.dev",   // where a tap opens
     shortcutName: "Log Expense",
   };
   ```

   - Replace `apiBaseUrl`, `apiKey`, and `pwaUrl` with your deployed Worker URL, production key from root `.env`, and Pages PWA URL.
   - No trailing slash on `apiBaseUrl`.
   - `apiKey` must be the same value as the Worker secret (no quotes/spaces pasted around it).
6. Tap **▶ Run** once. Scriptable should show a Medium preview with your real data. If it shows a setup/error message instead, see Troubleshooting below.
7. Go to the Home Screen → long-press an empty area → **Edit** → **Add Widget** → **Scriptable**.
8. Add a **Medium** (recommended, 4×2) and/or **Small** (2×2) widget.
9. Long-press the new widget → **Edit Widget**:
   - **Script:** `ExpTrackWidget`
   - **Parameter:** leave empty to open the PWA on tap, **or** type `log` so a tap launches the "Log Expense" shortcut.

### What the widget shows

- **Small (2×2):** `TODAY` + date (`23 Dec`), today's total (`RM 28.50`), color-coded budget progress bar + `57% of RM 50.00`, `Savings` total + `+RM … this month` (omitted only if reading an older pre-savings cache), item count and `Updated HH:mm`.
- **Medium (4×2):**
  - Left ~42%: `TODAY` + date, total, budget bar + status, `Month: RM …`, `Savings: RM …` + `+RM … this month`, updated time.
  - Right ~58%: `RECENT` panel with up to 3 expenses: category emoji (from the API so custom/edited categories show their chosen emoji, with fallback to the built-in map / `🏷️`), description truncated to 18 characters, right-aligned amount. Empty state: `No spend today yet`.
- **Budget colors (daily):** green `#22C55E` < 80%, amber `#F59E0B` 80%–100% inclusive, red `#EF4444` > 100%. Zero daily budget shows `No daily budget set`.
- **Offline:** the last good summary is cached on-device and shown with an amber `Offline · HH:mm` label. With no cache it shows `Can't reach ExpTrack`.
- **Auth error:** a rejected key shows `API key rejected`.
- **Tap action:** parameter `log` → `shortcuts://run-shortcut?name=Log%20Expense`; otherwise → `pwaUrl` (if still the placeholder, the widget is not tappable).
- **Auto refresh:** iOS refreshes Scriptable widgets on its own schedule; the script asks for a refresh after 5 minutes and disables HTTP caching (`Cache-Control: no-store` + cache-busting query param) so every reload gets fresh numbers. For **immediate** updates right after logging, add Scriptable's **Refresh All Widgets** action to your Shortcut (and optional App-Close automation for the PWA) below.

---

## 2. Build the "Log Expense" Shortcut

There are two ways to do this. **Option A is recommended** — it uses the bundled `ExpTrackLog.js` helper and therefore gives you the PRD's offline JSON-queue fallback, sync, and automatic widget reload with very few Shortcut actions.

Before you start: open iPhone **Settings → Apps → Shortcuts → Advanced** (iOS 18 path; on older iOS it is Settings → Shortcuts) and turn **Allow Running Scripts** ON. Also allow notifications for Scriptable (Settings → Apps → Scriptable → Notifications) so the helper's confirmation banners are visible.

### Option A — Shortcut + Scriptable helper (recommended, offline queue included)

#### A1. Install the helper script in Scriptable

1. Scriptable → **+** → New Script → name it **`ExpTrackLog`** (exact name).
2. Paste `iphone/ExpTrackLog.js`.
3. Fill in `CONFIG` at the top with the same `apiBaseUrl` and `apiKey` you used in the widget script.
4. Save and run it once from the Scriptable app **while online**; you should see "Nothing to sync — no pending expenses."

#### A2. Create the Shortcut

1. Open **Shortcuts** → tap **+** → name it **`Log Expense`** (exact name, because the widget's `log` parameter launches a shortcut by this name).
2. **Step 1 — Amount:** add the action **Ask for Input**.
   - Input Type: **Number**
   - Prompt: `Amount (RM)`
   - Turn **Allow Decimal Numbers** ON (leave Allow Negative Numbers OFF).
   - Rename the output variable to `Amount` if you like.
3. **Step 2 — Description:** add another **Ask for Input**.
   - Input Type: **Text**
   - Prompt: `What was it for?`
   - This output is the expense description. Add **If** → "Provided Input *has any value*" → otherwise **Stop This Shortcut** if you want to forbid empty descriptions (optional; otherwise a blank description falls back to the category name).
4. **Step 3 — Category:** add **Choose from List**.
   - List items (one per line):
     ```
     Food & Drink
     Transport
     Groceries
     Shopping
     Bills & Subscriptions
     Health & Personal Care
     Entertainment & Social
     Education & Work
     Other
     ```
   - Prompt: `Category`
   - The output is `Chosen Item`.
5. **Step 4 — Build the parameter:** add **Dictionary**.
   - Add items:
     | Key | Type | Value |
     | --- | --- | --- |
     | `amount` | Text | magic variable **Amount** (from Step 1) |
     | `category` | Text | magic variable **Chosen Item** (from Step 3) |
     | `description` | Text | magic variable **Provided Input** (from Step 2) |
   - Optional extra keys: `payment_method` (Text, e.g. `Cash` / `DuitNow QR` / `Card` / `E-Wallet`), `currency` (Text, e.g. `SAR` — the Worker automatically fetches the live exchange rate to convert into your base currency while keeping the original SAR amount!), and `exchange_rate` (Number, optional manual rate override). Shorthand also supports a 4th currency field: `50|Food & Drink|AlBaik|SAR`.
   - Do **not** add `spent_at` — the helper captures the current timestamp when you tap, which matters for offline entries. (You can add an ISO-8601 `spent_at` later if you ever backdate an expense.)
   - Passing a Dictionary (instead of hand-written JSON text) means quotes, `&` and emoji in the description are escaped correctly.
6. **Step 5 — Send it:** add the Scriptable action **Run Script**.
   - Script: **ExpTrackLog**
   - Parameter: tap the field and pick the **Dictionary** from Step 4.
   - Turn **Run In-App** ON (so the Shortcut runs without switching to the Scriptable app).
   - If you prefer, iOS 18's "Run Immediately" / "Show When Run" can be left on; the helper already sends its own local notification.
7. **Step 6 — Refresh the Home Screen widget immediately:** add the Scriptable action **Refresh All Widgets** right after **Run Script**.
   - *(Why this matters: Scriptable's JavaScript sandbox does not expose a native widget-reload API to scripts, so the Shortcuts **Refresh All Widgets** action is what actually tells iOS WidgetKit to redraw your Home Screen widget right away.)*
8. Done. Tap **Done** to save.

The helper (`ExpTrackLog.js`) will:
- `POST /api/expenses` with `{ amount, category, description, spent_at, payment_method? }`.
- On success: send a local notification like `Expense logged — Logged RM 12.50 · Nasi lemak + teh ais — Today RM 28.50`, reload the widget, and flush any earlier queued items.
- If the phone is offline / the API is unreachable (or returns 5xx/429/408): save the entry to **`iCloud Drive/Scriptable/pending_expenses.json`** and notify `Saved offline (N pending) — run Sync when back online.` The original `spent_at` is stored in the queue so the expense lands on the correct day when it syncs.
- If the key is rejected (401/403): show `Not logged: API key was rejected` and **not** queue it (so a misconfigured key cannot fill the queue).
- If the API rejects the data (400): show the server's error message and do not queue it.

#### A3. Create the "Sync Expenses" Shortcut

1. Shortcuts → **+** → name it **`Sync Expenses`**.
2. Add **Run Script** (Scriptable):
   - Script: **ExpTrackLog**
   - Parameter: leave empty, or pass the text `sync` (or JSON `{"mode":"sync"}`).
   - Turn **Run In-App** ON.
3. Add **Refresh All Widgets** (Scriptable) right after it.
4. Save. Run it when you are back online: it POSTs queued expenses oldest-first, removes successes, stops and keeps the rest on network/server/auth failures, drops permanently invalid items (reported as `dropped N invalid`), reloads the widget, and notifies with the result.
   - If you use the queue and forget to run Sync, the next successful **Log Expense** flushes the queue automatically.
   - Queue location fallback: if iCloud Drive is unavailable for Scriptable, the helper uses `On My iPhone/Scriptable/pending_expenses.json` and reports that in its output.

#### A4. Put "Log Expense" one tap away

Pick any of these:

- **Home Screen icon:** Shortcuts → open **Log Expense** → **ⓘ** (or Edit) → **Add to Home Screen**.
- **Action Button (iPhone 15 Pro and newer):** Settings → Action Button → choose **Shortcut** → **Log Expense**.
- **Back Tap:** Settings → Accessibility → Touch → Back Tap → Double Tap (or Triple Tap) → **Log Expense**.
- **Lock Screen:** long-press Lock Screen → Customize → Lock Screen → tap the widget slot under the clock → **Shortcuts** → **Log Expense**.
- **Control Center (iOS 18):** Control Center → **+** → **Controls** → **Shortcuts** → **Log Expense**.

Then test: run "Log Expense", enter e.g. `12.50`, `Nasi lemak + teh ais`, pick `Food & Drink`. You should get the notification within a couple of seconds, the Home Screen widget should update to the new total, and the PWA Today tab should show the entry.

### Option B — Pure Shortcuts (no helper script, no offline queue)

Use this only if you do not want to install `ExpTrackLog.js`. It sends the request directly from Shortcuts. It does **not** include the offline JSON queue (Shortcuts has no native try/catch around an HTTP action), so it is best treated as a debugging or minimal alternative.

1. Shortcuts → **+** → name it **`Log Expense`**.
2. **Ask for Input** (Number, prompt `Amount (RM)`, Allow Decimal Numbers ON) → `Amount`.
3. **Ask for Input** (Text, prompt `What was it for?`) → description.
4. **Choose from List** with the nine categories → `Chosen Item`.
5. **Get Contents of URL**:
   - URL: `https://exptrack-api.<your-subdomain>.workers.dev/api/expenses`
   - Method: **POST**
   - Headers: `Authorization` = `Bearer <PERSONAL_API_KEY>` (one header; the key is stored only inside this shortcut on your device)
   - Request Body: **JSON**, with fields:
     - `amount` → magic variable `Amount`
     - `category` → magic variable `Chosen Item`
     - `description` → magic variable `Provided Input`
   - Shortcuts handles JSON escaping for you. Do not put the key in tracked files or share the shortcut.
6. Add **Show Notification** with e.g. `Expense logged` (Option B does not parse the response or update the widget by itself).
7. Add **Open URLs** with `scriptable:///run/ExpTrackWidget?refresh=1` to refresh the widget. (Opening the URL briefly switches to Scriptable; Option A avoids that.)
8. Save and test. If the request fails while offline, Shortcuts shows an error and you need to run it again when back online.

---

## 3. Nice extras

### Instant widget refresh after using the PWA (recommended!)

Because iOS does not allow a web app (PWA/Safari) to wake WidgetKit directly, expenses added inside the PWA otherwise wait for iOS's next background refresh (~5–30 min). You can make it update **instantly** the moment you swipe home from the PWA:

1. Open **Shortcuts** → **Automation** tab → **+** → **App**.
2. Pick **Safari** (or your installed **ExpTrack** web app if shown), choose **Is Closed**, and select **Run Immediately**.
3. Create a **New Blank Automation** and add one action: **Scriptable → Refresh All Widgets**.
4. Tap **Done**. Now whenever you log an expense or savings deposit in the PWA and swipe home, your Home Screen widget redraws with the new numbers right away.

### 9:00 PM daily logging reminder + auto-sync

1. Shortcuts → **Automation** tab → **+** → **Time of Day**.
2. Time: **21:00**, Repeat: **Daily**, run **Immediately** (turn off "Ask Before Running" if shown).
3. Create a **New Blank Automation** and add:
   - **Run Script** (Scriptable): script `ExpTrackLog`, Parameter: text `sync`, Run In-App ON (flushes any offline entries).
   - **Show Notification**: title `ExpTrack`, body `Logged everything today? Run Log Expense or tap the widget.`
4. Save. Allow notifications for Shortcuts when prompted.

### Optional: quick-log presets

The PWA Today tab already has one-tap presets. On the iPhone you can add more Shortcuts (e.g. "Coffee RM 8") that skip the amount/description prompts and pass a fixed Text parameter to the same `ExpTrackLog` script:

```json
{"amount":8,"category":"Food & Drink","description":"Coffee"}
```

or shorthand: `8|Food & Drink|Coffee`

Place them on the Home Screen, in a Shortcuts widget, or behind Back Tap.

### Manual widget refresh URL

```
scriptable:///run/ExpTrackWidget?refresh=1
```

Running this URL (or the script from Shortcuts) fetches a fresh summary, updates the cache, and calls `Widget.reloadAll()` without showing a preview. That is exactly what the widget tap does after you log an expense. The helper already calls `Widget.reloadAll()` after a successful log or sync, which causes iOS to run the widget script again with fresh data — so you normally do not need to call this URL yourself.

---

## 4. Testing against your computer before Phase 1B (LAN mode)

The regular `npm run dev` binds the API to `127.0.0.1`, which the phone cannot reach. Stop it first, then start the API bound to all interfaces for a physical iPhone on the same Wi-Fi (leave the PWA dev server off, or start it separately with `npm run dev:pwa`):

```bash
cd worker
npx wrangler dev --ip 0.0.0.0 --port 8787
```

Then:

1. Find your computer's LAN IP (`ipconfig` on Windows, `ipconfig getifaddr en0` on macOS, `hostname -I` on Linux/WSL).
2. In both Scriptable scripts temporarily set `apiBaseUrl` to `http://<LAN-IP>:8787` (no trailing slash), keeping `apiKey` as the **local dev key** from `.env` (`PERSONAL_API_KEY`).
3. Allow Node/workerd through your computer's firewall on private networks, and make sure the iPhone and computer are on the same Wi-Fi.
4. Make sure the local database is running with the schema applied (`npm run db:migrate` once, then the API).
5. When done, switch both scripts back to `https://exptrack-api.<your-subdomain>.workers.dev` and the production key.
6. **Honest caveat:** plain `http://` LAN requests from iOS can be blocked by App Transport Security or Local Network permissions depending on iOS/Scriptable version. If the widget shows `Can't reach ExpTrack` even though `curl http://<LAN-IP>:8787/api/health` works from another device, don't fight it — deploy to Cloudflare (Phase 1B) and test against the HTTPS URL. Test the API with the LAN URL first:

   ```bash
   curl http://<LAN-IP>:8787/api/health
   curl -H "Authorization: Bearer <local dev key>" http://<LAN-IP>:8787/api/widget/summary
   ```

---

## 5. Security notes

- Real keys exist only in the gitignored `.env`, `worker/.dev.vars`, `pwa/.env*` on your computer and in the Shortcut/Scriptable script on your phone. `iphone/*.js` in Git contain only `YOUR-…` / `PASTE_…` placeholders.
- The key is sent as `Authorization: Bearer <key>` on every API call; the Worker also expects HTTPS in production.
- Treat exported `.shortcut` files or shared Scriptable scripts as secrets — they can contain the `Authorization` header / `apiKey`. Do not paste them into chats, screenshots or Git.
- **Rotate the key** if your phone or a backup leaks: `openssl rand -hex 32` → `cd worker && npx wrangler secret put PERSONAL_API_KEY` → update `.env`, the PWA login, and the `apiKey` in both Scriptable scripts.
- The offline queue contains real expense descriptions in `iCloud Drive/Scriptable/pending_expenses.json`. Delete that file in the Files app to clear pending items.

---

## 6. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Widget says `ExpTrack needs setup` | Fill `apiBaseUrl` / `apiKey` in `ExpTrackWidget.js` (both placeholders must be replaced) and rerun the script. |
| Widget says `API key rejected` | `apiKey` does not match the Worker secret. Copy it again (64 hex chars, no `Bearer` prefix, no trailing newline). |
| Widget says `Can't reach ExpTrack` | Check the URL (`https://…workers.dev`, no trailing slash), test it in Safari, check the phone's connection. With no cache the error stays until the next timeline refresh — rerun the script in Scriptable to refresh immediately. |
| Widget shows `Offline · HH:mm` | That is the cached last summary; it will refresh on the next successful timeline run or via the refresh URL. |
| Widget does not update right after logging | 1) Make sure you pasted the latest `ExpTrackWidget.js` (which cache-busts `/api/widget/summary`). 2) In your **Log Expense** shortcut, add Scriptable's **Refresh All Widgets** action as the final step — Scriptable JS itself cannot force iOS WidgetKit to redraw. 3) If you add expenses via the **PWA**, set up the 1-step **App Is Closed → Refresh All Widgets** automation above (otherwise iOS refreshes on its own ~5–30 min background schedule). |
| Shortcut error "Script not found" / "No script" | The script must be named exactly `ExpTrackWidget` / `ExpTrackLog` in Scriptable. |
| Shortcut opens Scriptable instead of running quietly | Turn **Run In-App** ON in the Scriptable action. Ensure Settings → Apps → Shortcuts → Advanced → **Allow Running Scripts** is ON. |
| Shortcut error/alert: "No parameter" or wrong data | In the `Dictionary` action make sure keys are exactly `amount`, `category`, `description` (lowercase). Optional: `mode`, `payment_method`, `spent_at`. |
| Log notification says `API key was rejected` | Update `apiKey` in `ExpTrackLog.js` (the widget script's key is separate). |
| Log notification says `Saved offline (1 pending)` while online | The API URL is wrong/unreachable from the phone or the Worker is down. Test the URL in Safari. The entry is safe in the queue; run Sync once fixed. |
| Sync says `N still pending (No connection)` | Still offline or wrong URL. Queued items are kept; run Sync again later. |
| Sync says `dropped N invalid` | A queued item was rejected with a 4xx (for example an amount that became invalid, or the category/description rules changed). Check the item in the queue file / re-log it. |
| Want to clear the offline queue | Files app → iCloud Drive → Scriptable → delete `pending_expenses.json` (or `On My iPhone/Scriptable` if iCloud was unavailable). |
| LAN test fails only on the phone | Try the HTTPS deployed Worker instead of `http://<LAN-IP>:8787`; check firewall and Wi-Fi client isolation. |
| Widget tap does nothing | Set `pwaUrl` to your deployed PWA, or set the widget parameter to `log` to launch the `Log Expense` shortcut. |

---

## 7. Acceptance checklist (on iPhone, after Phase 1B)

- [ ] Scriptable widget shows today's total, budget bar, and recent items.
- [ ] Small and Medium layouts both render without clipped text.
- [ ] Tapping the widget opens the PWA (parameter empty) or launches "Log Expense" (parameter `log`).
- [ ] Logging an expense from the Home Screen finishes in under 5 seconds.
- [ ] After logging, the widget shows the new total and description on its next reload.
- [ ] Airplane Mode + Log Expense → notification `Saved offline (1 pending)`; entry visible in `pending_expenses.json`; after disabling Airplane Mode, Sync Expenses logs it with the original timestamp.
- [ ] 9:00 PM reminder automation fires and runs sync.
- [ ] PWA History shows the iPhone-logged expense and edits/deletes it correctly.
