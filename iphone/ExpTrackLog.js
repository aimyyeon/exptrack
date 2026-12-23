// ExpTrack — Scriptable helper for logging expenses + offline queue
// -----------------------------------------------------------------------------
// OPTIONAL companion to the "Log Expense" Apple Shortcut. It does the same POST
// as the plain Shortcut but adds a durable offline queue in iCloud Drive
// (Scriptable/pending_expenses.json) and a "sync" mode to flush it later.
//
// SETUP (see iphone/SHORTCUT_SETUP.md for the full walkthrough):
//   1. In Scriptable, create a script named exactly "ExpTrackLog" and paste this.
//   2. Fill in CONFIG below (never commit the real key to Git).
//   3. From your Shortcut, use "Run Script" (Scriptable) with "Run In-App" ON:
//        - Log:  pass a JSON text parameter, e.g.
//                {"amount":12.50,"category":"Food & Drink","description":"Nasi lemak + teh ais"}
//          or the shorthand text:  12.50|Food & Drink|Nasi lemak + teh ais
//        - Sync: pass no parameter, or {"mode":"sync"}
//      You can also run it from a URL: scriptable:///run/ExpTrackLog?mode=sync
// -----------------------------------------------------------------------------

const CONFIG = {
  // Deployed Worker origin, no trailing slash (e.g. "https://exptrack-api.<your-subdomain>.workers.dev").
  // For LAN testing against `wrangler dev --ip 0.0.0.0`: "http://192.168.1.20:8787"
  apiBaseUrl: "https://YOUR-WORKER.workers.dev",
  // Your PERSONAL_API_KEY (the same 64-char hex key stored as the Worker secret and in root .env).
  // Copy it from the gitignored root `.env` on your computer — never commit or share it.
  apiKey: "PASTE_YOUR_PERSONAL_API_KEY_HERE",
};

const QUEUE_FILE = "pending_expenses.json";
const REQUEST_TIMEOUT_SECONDS = 10;

const CURRENCY_SYMBOLS = {
  MYR: "RM",
  SAR: "SAR",
  USD: "$",
  SGD: "S$",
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

// --- Small helpers -----------------------------------------------------------
function configProblem() {
  if (!CONFIG.apiBaseUrl || CONFIG.apiBaseUrl.indexOf("YOUR-") !== -1) {
    return "Set apiBaseUrl in the ExpTrackLog script.";
  }
  if (!CONFIG.apiKey || CONFIG.apiKey.indexOf("PASTE_") === 0) {
    return "Set apiKey in the ExpTrackLog script.";
  }
  return null;
}

function getShortcutParameter() {
  try {
    return args ? args.shortcutParameter : undefined;
  } catch (e) {
    return undefined;
  }
}

function getQueryParams() {
  try {
    return (args && args.queryParameters) || {};
  } catch (e) {
    return {};
  }
}

function makeId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function formatMoney(cents, currencyCode) {
  const code = String(currencyCode || "MYR").toUpperCase();
  const symbol = CURRENCY_SYMBOLS[code] || code + " ";
  const value = Math.abs(Math.round(Number(cents) || 0)) / 100;
  const text = value.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const needsSpace = /[A-Za-z]$/.test(symbol);
  return symbol + (needsSpace ? " " : "") + text;
}

function notify(title, body) {
  try {
    const n = new Notification();
    n.title = title;
    n.body = body;
    n.sound = "default";
    try {
      n.schedule();
    } catch (e) {
      n.schedule(new Date(Date.now() + 500));
    }
  } catch (e) {
    // Notifications are best-effort (permission may not be granted yet).
  }
}

function reloadWidgets() {
  try {
    if (typeof Widget !== "undefined" && typeof Widget.reloadAll === "function") {
      Widget.reloadAll();
    }
  } catch (e) {
    // The widget will still refresh on its own timeline.
  }
}

function setOutput(value) {
  try {
    if (typeof Script.setShortcutOutput === "function") Script.setShortcutOutput(value);
  } catch (e) {
    // Only available when invoked from Shortcuts.
  }
}

// --- Input parsing -----------------------------------------------------------
/**
 * Accepts:
 *   - a JSON string:  {"amount":12.5,"category":"Food & Drink","description":"..."}
 *   - a JS object (when Shortcuts passes a Dictionary straight through)
 *   - shorthand text: 12.50|Food & Drink|Nasi lemak + teh ais
 *   - nothing / {mode:"sync"} for queue flushing
 */
function parseInput(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw === "object") {
    // Some Shortcuts bridge values as NSDictionary-like objects; read keys defensively.
    const out = {};
    const keys = [
      "mode",
      "amount",
      "category",
      "description",
      "note",
      "payment_method",
      "spent_at",
      "currency",
      "original_currency",
      "exchange_rate",
    ];
    for (const key of keys) {
      try {
        if (raw[key] !== undefined) out[key] = raw[key];
      } catch (e) {
        // ignore unreadable key
      }
    }
    return out;
  }

  const text = String(raw).trim();
  if (!text) return {};
  if (text.toLowerCase() === "sync") return { mode: "sync" };

  if (text.charAt(0) === "{") {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (e) {
      throw new Error("Parameter looks like JSON but could not be parsed.");
    }
  }

  if (text.indexOf("|") !== -1) {
    const parts = text.split("|").map((part) => part.trim());
    // Optional 4th field when it looks like a 3-letter currency code:
    // e.g. 50|Food & Drink|AlBaik|SAR
    let currency;
    let descParts = parts.slice(2);
    if (parts.length >= 4 && /^[A-Za-z]{3}$/.test(parts[parts.length - 1])) {
      currency = parts[parts.length - 1].toUpperCase();
      descParts = parts.slice(2, -1);
    }
    return {
      amount: parts[0],
      category: parts[1] || "Other",
      description: descParts.join(" | "),
      ...(currency ? { currency: currency } : {}),
    };
  }

  // A bare number is treated as an amount in the "Other" category.
  if (/^\d+(?:[.,]\d+)?$/.test(text)) {
    return { amount: text, category: "Other", description: "Expense" };
  }

  throw new Error("Unrecognised parameter. Pass JSON, e.g. {\"amount\":12.50,\"category\":\"Food & Drink\",\"description\":\"Nasi lemak\"}.");
}

function detectMode(input, queryParams) {
  const explicit = String(input.mode || queryParams.mode || "").trim().toLowerCase();
  if (explicit === "sync" || explicit === "log") return explicit;
  if (input.amount !== undefined && input.amount !== null && input.amount !== "") return "log";
  if (input.description !== undefined || input.category !== undefined) return "log";
  return "sync";
}

/** Validate + normalise a log request into the API payload. */
function buildPayload(input) {
  const rawAmount = String(input.amount === undefined || input.amount === null ? "" : input.amount).trim();
  const amountNumber = Number(rawAmount.replace(",", "."));
  if (!rawAmount || !isFinite(amountNumber) || amountNumber <= 0) {
    throw new Error("Amount must be a number greater than 0.");
  }
  const amount = Math.round(amountNumber * 100) / 100;
  if (amount <= 0) throw new Error("Amount must be greater than 0.");
  if (amount > 99999999) throw new Error("Amount is too large.");

  const category = String(input.category === undefined ? "" : input.category).trim() || "Other";
  const description = String(input.description !== undefined ? input.description : input.note || "").trim() || category;

  const payload = {
    amount: amount,
    category: category,
    description: description,
    // Capture the time at logging time, not sync time, so offline entries land
    // on the correct day once they reach the API.
    spent_at: input.spent_at ? String(input.spent_at) : new Date().toISOString(),
  };
  if (input.payment_method) payload.payment_method = String(input.payment_method).trim();
  const rawCurrency = input.original_currency || input.currency;
  if (rawCurrency && /^[A-Za-z]{3}$/.test(String(rawCurrency).trim())) {
    payload.currency = String(rawCurrency).trim().toUpperCase();
  }
  if (input.exchange_rate !== undefined && input.exchange_rate !== null && String(input.exchange_rate).trim() !== "") {
    const rateNum = Number(String(input.exchange_rate).trim().replace(",", "."));
    if (!isFinite(rateNum) || rateNum <= 0) {
      throw new Error("exchange_rate must be a number greater than 0.");
    }
    payload.exchange_rate = rateNum;
  }
  return payload;
}

// --- Network -----------------------------------------------------------------
async function postExpense(payload) {
  const base = String(CONFIG.apiBaseUrl).replace(/\/+$/, "");
  const req = new Request(base + "/api/expenses");
  req.method = "POST";
  req.headers = {
    Authorization: "Bearer " + CONFIG.apiKey,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  req.body = JSON.stringify(payload);
  req.timeoutInterval = REQUEST_TIMEOUT_SECONDS;

  let text = "";
  let status = 0;
  try {
    text = await req.loadString();
    status = req.response ? req.response.statusCode : 0;
  } catch (e) {
    return { ok: false, networkError: true, status: 0, error: "No connection" };
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = null;
  }

  if (status >= 200 && status < 300) return { ok: true, status: status, data: data };
  const message = (data && (data.error || data.message)) || "HTTP " + status;
  return { ok: false, networkError: false, status: status, error: String(message) };
}

/** Errors worth retrying later (offline, server-side hiccup) vs. permanent rejections. */
function isRetryable(result) {
  return (
    result.networkError ||
    result.status === 0 ||
    result.status === 401 ||
    result.status === 403 ||
    result.status === 408 ||
    result.status === 429 ||
    result.status >= 500
  );
}

// --- Offline queue (iCloud Drive/Scriptable/pending_expenses.json) -----------
function openStore() {
  try {
    const fm = FileManager.iCloud();
    const dir = fm.documentsDirectory();
    if (dir) {
      return { fm: fm, path: fm.joinPath(dir, QUEUE_FILE), location: "iCloud Drive/Scriptable" };
    }
  } catch (e) {
    // iCloud not available — fall back to local storage below.
  }
  const fm = FileManager.local();
  const dir = fm.documentsDirectory();
  return { fm: fm, path: fm.joinPath(dir, QUEUE_FILE), location: "On My iPhone/Scriptable" };
}

async function readQueue(store) {
  const fm = store.fm;
  const path = store.path;
  if (!fm.fileExists(path)) return [];

  // Make sure a not-yet-downloaded iCloud file is available before reading it.
  try {
    if (typeof fm.isFileStoredIniCloud === "function" && fm.isFileStoredIniCloud(path)) {
      if (typeof fm.isFileDownloaded === "function" && !fm.isFileDownloaded(path)) {
        await fm.downloadFileFromiCloud(path);
      }
    }
  } catch (e) {
    // If download fails, try reading whatever is local.
  }

  const text = fm.readString(path);
  if (!text || !text.trim()) return [];

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    // Do not throw away an unreadable queue silently: move it aside for inspection.
    try {
      fm.rename(path, path.replace(/\.json$/, "") + ".corrupt-" + Date.now() + ".json");
    } catch (renameError) {
      // best-effort
    }
    return [];
  }

  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item) => item && item.payload && typeof item.payload === "object");
}

function writeQueue(store, items) {
  store.fm.writeString(store.path, JSON.stringify(items, null, 2));
}

async function enqueue(payload) {
  const store = openStore();
  const queue = await readQueue(store);
  queue.push({ id: makeId(), queued_at: new Date().toISOString(), payload: payload });
  writeQueue(store, queue);
  return { count: queue.length, location: store.location };
}

/**
 * Try to POST every queued expense in order.
 * Stops at the first retryable failure (offline / 5xx / auth / rate limit) and
 * keeps the rest queued. Permanently invalid items (other 4xx) are dropped.
 */
async function flushQueue() {
  const store = openStore();
  let queue;
  try {
    queue = await readQueue(store);
  } catch (e) {
    return { empty: false, synced: 0, dropped: 0, remaining: -1, error: "Could not read the offline queue: " + e.message, location: store.location };
  }

  if (queue.length === 0) {
    return { empty: true, synced: 0, dropped: 0, remaining: 0, error: "", location: store.location };
  }

  let synced = 0;
  let dropped = 0;
  let stopped = false;
  let lastError = "";
  const remaining = [];

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (stopped) {
      remaining.push(item);
      continue;
    }
    const result = await postExpense(item.payload);
    if (result.ok) {
      synced++;
      continue;
    }
    if (isRetryable(result)) {
      stopped = true;
      lastError = result.status === 401 || result.status === 403 ? "API key rejected" : result.error || "Request failed";
      remaining.push(item);
      continue;
    }
    // 400/404/422 etc. — this item will never succeed; drop it so it does not block the queue.
    dropped++;
    lastError = result.error || "Invalid expense";
  }

  try {
    writeQueue(store, remaining);
  } catch (e) {
    // If we cannot persist the updated queue, report it rather than pretending.
    return { empty: false, synced: synced, dropped: dropped, remaining: queue.length - synced, error: "Sync results could not be saved: " + e.message, location: store.location };
  }

  return { empty: false, synced: synced, dropped: dropped, remaining: remaining.length, error: lastError, stopped: stopped, location: store.location };
}

// --- Modes -------------------------------------------------------------------
async function runLog(input) {
  const payload = buildPayload(input);
  const result = await postExpense(payload);

  if (result.ok) {
    // Network is back — also flush anything that was queued earlier.
    const flush = await flushQueue();
    reloadWidgets();

    const currencyCode = (result.data && result.data.currency) || "MYR";
    const loggedCents =
      result.data && typeof result.data.amount_cents === "number"
        ? result.data.amount_cents
        : Math.round(payload.amount * 100);
    const origSuffix =
      result.data && result.data.original_currency && typeof result.data.original_amount_cents === "number"
        ? " (" + formatMoney(result.data.original_amount_cents, result.data.original_currency) + ")"
        : "";
    const todayTotal = result.data && typeof result.data.today_total_cents === "number" ? result.data.today_total_cents : null;
    let message = "Logged " + formatMoney(loggedCents, currencyCode) + origSuffix + " · " + payload.description;
    if (todayTotal !== null) message += " — Today " + formatMoney(todayTotal, currencyCode);
    if (flush.synced > 0) message += " (+" + flush.synced + " synced)";
    notify("Expense logged", message);

    return {
      ok: true,
      queued: false,
      message: message,
      expense: result.data,
      flushed: flush.synced,
      pending: flush.remaining,
    };
  }

  if (isRetryable(result)) {
    // Auth failures are retryable in principle but should not pile up silently; surface them.
    if (result.status === 401 || result.status === 403) {
      const authMessage = "Not logged: API key was rejected. Update apiKey in ExpTrackLog.";
      notify("Expense not logged", authMessage);
      return { ok: false, queued: false, message: authMessage, error: result.error };
    }
    try {
      const queued = await enqueue(payload);
      const offlineMessage = "Saved offline (" + queued.count + " pending) — run Sync when back online.";
      notify("Saved offline", offlineMessage);
      return { ok: false, queued: true, pending: queued.count, queue_location: queued.location, message: offlineMessage };
    } catch (e) {
      const queueMessage = "Could not log or save offline: " + e.message;
      notify("Expense not logged", queueMessage);
      return { ok: false, queued: false, message: queueMessage, error: e.message };
    }
  }

  const rejectedMessage = "Not logged: " + (result.error || "Request was rejected");
  notify("Expense not logged", rejectedMessage);
  return { ok: false, queued: false, message: rejectedMessage, error: result.error || "Rejected" };
}

async function runSync() {
  const result = await flushQueue();

  if (result.empty) {
    const message = "Nothing to sync — no pending expenses.";
    return { ok: true, synced: 0, dropped: 0, pending: 0, message: message, queue_location: result.location };
  }

  if (result.remaining > 0) {
    const partial = (result.synced > 0 ? "Synced " + result.synced + ". " : "") +
      result.remaining + " still pending" + (result.error ? " (" + result.error + ")" : "") +
      ". Run Sync again when back online.";
    notify("Sync incomplete", partial);
    return { ok: false, synced: result.synced, dropped: result.dropped, pending: result.remaining, error: result.error, message: partial, queue_location: result.location };
  }

  if (result.synced > 0) reloadWidgets();

  const message = "Synced " + result.synced + " pending expense" + (result.synced === 1 ? "" : "s") +
    (result.dropped > 0 ? " · dropped " + result.dropped + " invalid" : "") + ".";
  notify("Expenses synced", message);
  return { ok: true, synced: result.synced, dropped: result.dropped, pending: 0, message: message, queue_location: result.location };
}

// --- Entry point -------------------------------------------------------------
(async function main() {
  let output = { ok: false, message: "ExpTrack did not run." };
  try {
    const problem = configProblem();
    if (problem) {
      notify("ExpTrack needs setup", problem);
      output = { ok: false, message: problem };
    } else {
      const query = getQueryParams();
      const input = parseInput(getShortcutParameter());
      const mode = detectMode(input, query);
      output = mode === "sync" ? await runSync() : await runLog(input);
    }
  } catch (e) {
    const message = "ExpTrack error: " + (e && e.message ? e.message : String(e));
    notify("ExpTrack error", message);
    output = { ok: false, message: message, error: e && e.message ? e.message : String(e) };
  }
  setOutput(output);
  Script.complete();
})();
