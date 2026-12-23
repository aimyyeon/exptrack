// ExpTrack — Scriptable Home Screen widget (Small & Medium, dark mode)
// -----------------------------------------------------------------------------
// SETUP (see iphone/SHORTCUT_SETUP.md for the full walkthrough):
//   1. Install the free "Scriptable" app from the App Store.
//   2. Create a new script named exactly "ExpTrackWidget" and paste this file in.
//   3. Fill in CONFIG below (never commit the real key to Git).
//   4. Add a Scriptable widget to the Home Screen and pick "ExpTrackWidget".
//   5. Optional: set the widget parameter to "log" so tapping the widget runs
//      the "Log Expense" shortcut instead of opening the PWA.
//
// Force an immediate refresh (used by the Log Expense shortcut):
//   scriptable:///run/ExpTrackWidget?refresh=1
// -----------------------------------------------------------------------------

const CONFIG = {
  // Deployed Worker origin, no trailing slash (e.g. "https://exptrack-api.<your-subdomain>.workers.dev").
  // For LAN testing against `wrangler dev --ip 0.0.0.0`: "http://192.168.1.20:8787"
  apiBaseUrl: "https://YOUR-WORKER.workers.dev",
  // Your PERSONAL_API_KEY (the same 64-char hex key stored as the Worker secret and in root .env).
  // Copy it from the gitignored root `.env` on your computer — never commit or share it.
  apiKey: "PASTE_YOUR_PERSONAL_API_KEY_HERE",
  // Where a tap opens the full app (your deployed Cloudflare Pages PWA). Leave as-is to disable the tap.
  pwaUrl: "https://YOUR-PWA-DOMAIN",
  // Name of the Apple Shortcut used when the widget parameter is "log".
  shortcutName: "Log Expense",
};

// --- Design tokens -----------------------------------------------------------
const COLORS = {
  bg: "#0A0A0A",
  panel: "#141414",
  track: "#1F1F1F",
  text: "#FFFFFF",
  muted: "#9CA3AF",
  faint: "#6B7280",
  green: "#22C55E",
  amber: "#F59E0B",
  red: "#EF4444",
  gray: "#6B7280",
};
const CACHE_FILE = "exptrack-widget-cache.json";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CATEGORY_EMOJI = {
  "Food & Drink": "🍜",
  Transport: "🚗",
  Groceries: "🛒",
  Shopping: "🛍️",
  "Bills & Subscriptions": "🧾",
  "Health & Personal Care": "💊",
  "Entertainment & Social": "🎮",
  "Education & Work": "📚",
  Other: "📦",
};
const MAX_DESC_CHARS = 18;

// --- Small helpers -----------------------------------------------------------
function color(hex, alpha) {
  return alpha === undefined ? new Color(hex) : new Color(hex, alpha);
}

/** Prefer proportionally spaced fonts with tabular digits; fall back to monospaced. */
function tabularFont(size, weight) {
  const w = weight || "regular";
  const cap = w.charAt(0).toUpperCase() + w.slice(1);
  const candidates = [
    w + "MonospacedDigitSystemFont",
    cap + "MonospacedDigitSystemFont",
    w + "MonospacedSystemFont",
    cap + "MonospacedSystemFont",
    w + "SystemFont",
    cap + "SystemFont",
  ];
  for (const name of candidates) {
    try {
      if (typeof Font[name] === "function") return Font[name](size);
    } catch (e) {
      // try the next candidate
    }
  }
  return Font.systemFont(size);
}

function systemFont(size, weight) {
  const w = weight || "regular";
  const cap = w.charAt(0).toUpperCase() + w.slice(1);
  const name = w + "SystemFont";
  try {
    if (typeof Font[w + "SystemFont"] === "function") return Font[w + "SystemFont"](size);
    if (typeof Font[cap + "SystemFont"] === "function") return Font[cap + "SystemFont"](size);
  } catch (e) {
    // fall through
  }
  return Font.systemFont(size);
}

function groupThousands(intString) {
  return intString.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** 2850 -> "28.50" (no currency symbol). */
function amountNumber(cents) {
  const value = Math.abs(Math.round(Number(cents) || 0));
  const whole = Math.floor(value / 100);
  const frac = String(value % 100).padStart(2, "0");
  return groupThousands(String(whole)) + "." + frac;
}

/** 2850, "RM" -> "RM 28.50". */
function money(cents, symbol) {
  const negative = Number(cents) < 0;
  return (negative ? "-" : "") + (symbol || "RM") + " " + amountNumber(cents);
}

/** "2026-12-23" -> "23 Dec". */
function shortDate(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || ""));
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  return month ? Number(m[3]) + " " + month : "";
}

/** ISO timestamp -> local 24h "HH:mm". */
function shortClock(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

/** Truncate by code points so emoji in descriptions never get split. */
function truncate(text, max) {
  const chars = Array.from(String(text || ""));
  if (chars.length <= max) return chars.join("");
  // trim trailing whitespace so the ellipsis hugs the last word (e.g. "Nasi lemak + teh…")
  return chars.slice(0, max - 1).join("").replace(/\s+$/, "") + "…";
}

function categoryEmoji(item) {
  const fromApi = item && typeof item.emoji === "string" ? item.emoji.trim() : "";
  if (fromApi) return fromApi;
  const name = item && item.category;
  return CATEGORY_EMOJI[name] || "🏷️";
}

/** Older cached summaries may predate savings fields; hide the savings lines then. */
function hasSavings(summary) {
  return (
    typeof summary.savings_total_cents === "number" ||
    typeof summary.savings_month_cents === "number"
  );
}

function pluralize(count) {
  const n = Number(count) || 0;
  return n + (n === 1 ? " expense" : " expenses");
}

/**
 * Budget semantics from the PRD:
 *   green  < 80% of daily budget
 *   amber  80%–100% (inclusive)
 *   red    > 100%
 */
function budgetStatus(totalCents, budgetCents) {
  const total = Number(totalCents) || 0;
  const budget = Number(budgetCents) || 0;
  if (budget <= 0) {
    return { ratio: 0, color: COLORS.gray, label: "No daily budget set" };
  }
  const ratio = total / budget;
  const colorHex = ratio > 1 ? COLORS.red : ratio >= 0.8 ? COLORS.amber : COLORS.green;
  return {
    ratio: ratio,
    color: colorHex,
    label: Math.round(ratio * 100) + "% of " + money(budget),
  };
}

// --- Config / network / cache -------------------------------------------------
function configProblem() {
  if (!CONFIG.apiBaseUrl || CONFIG.apiBaseUrl.indexOf("YOUR-") !== -1) {
    return "Set apiBaseUrl in the ExpTrackWidget script.";
  }
  if (!CONFIG.apiKey || CONFIG.apiKey.indexOf("PASTE_") === 0) {
    return "Set apiKey in the ExpTrackWidget script.";
  }
  return null;
}

function queryParams() {
  try {
    return (args && args.queryParameters) || {};
  } catch (e) {
    return {};
  }
}

function cacheFilePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CACHE_FILE);
}

function saveCache(summary) {
  try {
    const fm = FileManager.local();
    fm.writeString(cacheFilePath(), JSON.stringify({ fetched_at: new Date().toISOString(), summary: summary }));
  } catch (e) {
    // Caching is best-effort; a read-only container should not break the widget.
  }
}

function loadCache() {
  try {
    const fm = FileManager.local();
    const path = cacheFilePath();
    if (!fm.fileExists(path)) return null;
    const parsed = JSON.parse(fm.readString(path));
    return parsed && parsed.summary ? parsed : null;
  } catch (e) {
    return null;
  }
}

async function fetchSummary() {
  const base = String(CONFIG.apiBaseUrl).replace(/\/+$/, "");
  const req = new Request(base + "/api/widget/summary?_t=" + Date.now());
  req.method = "GET";
  req.headers = {
    Authorization: "Bearer " + CONFIG.apiKey,
    Accept: "application/json",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  };
  req.timeoutInterval = 8;

  let text;
  try {
    text = await req.loadString();
  } catch (e) {
    const err = new Error("Network request failed");
    err.code = "NETWORK";
    throw err;
  }

  const status = req.response ? req.response.statusCode : 0;
  if (status === 401 || status === 403) {
    const err = new Error("Invalid API key");
    err.code = "AUTH";
    throw err;
  }
  if (status < 200 || status >= 300) {
    const err = new Error("API returned HTTP " + status);
    err.code = "HTTP";
    throw err;
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const err = new Error("Unexpected API response");
    err.code = "PARSE";
    throw err;
  }
  if (!data || typeof data.today_total_cents !== "number") {
    const err = new Error("Unexpected API response");
    err.code = "PARSE";
    throw err;
  }
  return data;
}

// --- Drawing helpers ----------------------------------------------------------
/** Draw a rounded progress bar as an image so it renders crisply in any widget family. */
function progressBarImage(width, height, ratio, fillHex) {
  const dc = new DrawContext();
  dc.size = new Size(width, height);
  dc.opaque = false;
  dc.respectScreenScale = true;

  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const radius = height / 2;

  dc.setFillColor(color(COLORS.track));
  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, height), radius, radius);
  dc.addPath(track);
  dc.fillPath();

  if (clamped > 0) {
    dc.setFillColor(color(fillHex));
    const fillWidth = Math.max(height, width * clamped);
    const fill = new Path();
    fill.addRoundedRect(new Rect(0, 0, Math.min(width, fillWidth), height), radius, radius);
    dc.addPath(fill);
    dc.fillPath();
  }
  return dc.getImage();
}

function addLabel(stack, text, opts) {
  const o = opts || {};
  const t = stack.addText(String(text));
  t.font = o.font || systemFont(10, "regular");
  t.textColor = color(o.color || COLORS.muted);
  t.lineLimit = o.lineLimit === undefined ? 1 : o.lineLimit;
  if (o.minScale) t.minimumScaleFactor = o.minScale;
  return t;
}

function styleWidget(widget) {
  widget.backgroundColor = color(COLORS.bg);
}

function applyTapAction(widget) {
  let param = "";
  try {
    param = String(config.widgetParameter || "").trim().toLowerCase();
  } catch (e) {
    param = "";
  }
  if (param.indexOf("log") !== -1) {
    widget.url = "shortcuts://run-shortcut?name=" + encodeURIComponent(CONFIG.shortcutName || "Log Expense");
    return;
  }
  if (CONFIG.pwaUrl && CONFIG.pwaUrl.indexOf("YOUR-") === -1) {
    widget.url = CONFIG.pwaUrl;
  }
}

function updatedLabel(cacheMeta) {
  return "Updated " + shortClock(cacheMeta && cacheMeta.fetchedAt ? cacheMeta.fetchedAt : new Date().toISOString());
}

// --- Widget builders ----------------------------------------------------------
function buildMessageWidget(emoji, title, message) {
  const w = new ListWidget();
  styleWidget(w);
  w.setPadding(14, 14, 14, 14);
  w.addSpacer();

  const icon = w.addText(emoji);
  icon.font = systemFont(22, "regular");
  icon.textColor = color(COLORS.text);
  w.addSpacer(6);

  const heading = w.addText(title);
  heading.font = systemFont(14, "bold");
  heading.textColor = color(COLORS.text);
  heading.lineLimit = 1;
  heading.minimumScaleFactor = 0.8;
  w.addSpacer(3);

  const body = w.addText(message);
  body.font = systemFont(11, "regular");
  body.textColor = color(COLORS.muted);
  body.lineLimit = 3;
  body.minimumScaleFactor = 0.8;

  w.addSpacer();
  return w;
}

function addBudgetBar(stack, ratio, fillHex, width) {
  const img = stack.addImage(progressBarImage(width, 6, ratio, fillHex));
  img.imageSize = new Size(width, 6);
  img.leftAlignImage();
  return img;
}

/** Choose safe left/right column widths for the Medium widget based on iPhone screen width. */
function mediumColumnWidths() {
  let screenW = 390;
  try {
    if (typeof Device !== "undefined" && typeof Device.screenSize === "function") {
      const s = Device.screenSize();
      if (s && typeof s.width === "number" && s.width > 0) screenW = s.width;
    }
  } catch (e) {
    // default to 390pt standard iPhone width
  }
  if (screenW < 380) return { left: 112, right: 146, bar: 102 };
  if (screenW >= 420) return { left: 132, right: 190, bar: 120 };
  return { left: 122, right: 168, bar: 112 };
}

function buildSmall(summary, cacheMeta) {
  const w = new ListWidget();
  styleWidget(w);
  w.setPadding(11, 12, 10, 12);
  w.spacing = 0;

  const symbol = summary.currency || "RM";
  const status = budgetStatus(summary.today_total_cents, summary.daily_budget_cents);
  const cached = cacheMeta.stale;

  // Header: TODAY + short date
  const header = w.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();
  addLabel(header, "TODAY", { font: systemFont(10, "bold"), color: COLORS.muted });
  header.addSpacer();
  addLabel(header, shortDate(summary.date), { font: systemFont(10, "medium"), color: COLORS.faint });

  w.addSpacer(2);

  // Primary metric
  const total = addLabel(w, money(summary.today_total_cents, symbol), {
    font: tabularFont(24, "bold"),
    color: COLORS.text,
    minScale: 0.5,
  });
  total.lineLimit = 1;

  w.addSpacer(5);

  // Progress bar + status line
  addBudgetBar(w, status.ratio, status.color, 126);
  w.addSpacer(3);
  addLabel(w, status.label, { font: systemFont(10, "semibold"), color: status.color, minScale: 0.75 });

  if (hasSavings(summary)) {
    const totalSaved = Number(summary.savings_total_cents) || 0;
    const monthSaved = Number(summary.savings_month_cents) || 0;
    w.addSpacer(4);
    const savingsRow = w.addStack();
    savingsRow.layoutHorizontally();
    savingsRow.centerAlignContent();
    addLabel(savingsRow, "Savings", { font: systemFont(9, "bold"), color: COLORS.muted });
    savingsRow.addSpacer();
    addLabel(savingsRow, money(totalSaved, symbol), {
      font: tabularFont(10, "semibold"),
      color: COLORS.text,
      minScale: 0.7,
    });
    w.addSpacer(1);
    addLabel(w, "+" + money(monthSaved, symbol) + " this month", {
      font: systemFont(9, "medium"),
      color: monthSaved > 0 ? COLORS.green : COLORS.faint,
      minScale: 0.7,
    });
  }

  w.addSpacer();

  // Footer: item count + updated timestamp
  const footer = w.addStack();
  footer.layoutHorizontally();
  footer.centerAlignContent();
  addLabel(footer, pluralize(summary.today_count), { font: systemFont(10, "medium"), color: COLORS.muted });
  footer.addSpacer();
  addLabel(footer, cached ? "Offline · " + shortClock(cacheMeta.fetchedAt) : updatedLabel(cacheMeta), {
    font: systemFont(9, "regular"),
    color: cached ? COLORS.amber : COLORS.faint,
    minScale: 0.8,
  });

  return w;
}

function recentRow(parent, item) {
  const row = parent.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  row.spacing = 4;

  const emoji = row.addText(categoryEmoji(item));
  emoji.font = systemFont(11, "regular");
  emoji.lineLimit = 1;

  const desc = row.addText(truncate(item.description || item.category || "", MAX_DESC_CHARS));
  desc.font = systemFont(11, "medium");
  desc.textColor = color(COLORS.text);
  desc.lineLimit = 1;
  desc.minimumScaleFactor = 0.7;

  row.addSpacer();

  const amount = row.addText(amountNumber(item.amount_cents));
  amount.font = tabularFont(11, "semibold");
  amount.textColor = color(COLORS.text);
  amount.lineLimit = 1;
  amount.minimumScaleFactor = 0.8;
  return row;
}

function buildMedium(summary, cacheMeta) {
  const w = new ListWidget();
  styleWidget(w);
  w.setPadding(12, 13, 12, 13);

  const symbol = summary.currency || "RM";
  const status = budgetStatus(summary.today_total_cents, summary.daily_budget_cents);
  const cached = cacheMeta.stale;
  const cols = mediumColumnWidths();

  const root = w.addStack();
  root.layoutHorizontally();
  root.topAlignContent();
  root.spacing = 10;

  // ---- Left column: today, budget, month, savings ----
  const left = root.addStack();
  left.layoutVertically();
  left.size = new Size(cols.left, 0);

  const header = left.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();
  addLabel(header, "TODAY", { font: systemFont(10, "bold"), color: COLORS.muted });
  header.addSpacer();
  addLabel(header, shortDate(summary.date), { font: systemFont(10, "medium"), color: COLORS.faint });

  left.addSpacer(2);

  const total = addLabel(left, money(summary.today_total_cents, symbol), {
    font: tabularFont(22, "bold"),
    color: COLORS.text,
    minScale: 0.5,
  });
  total.lineLimit = 1;

  left.addSpacer(5);
  addBudgetBar(left, status.ratio, status.color, cols.bar);
  left.addSpacer(3);
  addLabel(left, status.label, { font: systemFont(10, "semibold"), color: status.color, minScale: 0.7 });
  left.addSpacer(6);
  addLabel(left, "Month: " + money(summary.month_total_cents, symbol), {
    font: systemFont(10, "medium"),
    color: COLORS.muted,
    minScale: 0.7,
  });
  if (hasSavings(summary)) {
    const totalSaved = Number(summary.savings_total_cents) || 0;
    const monthSaved = Number(summary.savings_month_cents) || 0;
    left.addSpacer(2);
    addLabel(left, "Savings: " + money(totalSaved, symbol), {
      font: systemFont(10, "semibold"),
      color: COLORS.text,
      minScale: 0.65,
    });
    addLabel(left, "+" + money(monthSaved, symbol) + " this month", {
      font: systemFont(9, "medium"),
      color: monthSaved > 0 ? COLORS.green : COLORS.faint,
      minScale: 0.65,
    });
  }
  left.addSpacer(2);
  addLabel(left, cached ? "Offline · " + shortClock(cacheMeta.fetchedAt) : updatedLabel(cacheMeta), {
    font: systemFont(9, "regular"),
    color: cached ? COLORS.amber : COLORS.faint,
    minScale: 0.8,
  });

  // ---- Right column: recent expenses ----
  // Avoid an opaque backgroundColor on nested stacks (iOS 18+/Tinted widgets can
  // render solid nested fills as a blank white box). Use a subtle border instead.
  const right = root.addStack();
  right.layoutVertically();
  right.size = new Size(cols.right, 0);
  right.borderColor = color(COLORS.text, 0.14);
  right.borderWidth = 1;
  right.cornerRadius = 12;
  right.setPadding(8, 9, 8, 9);

  const recentHeader = right.addStack();
  recentHeader.layoutHorizontally();
  recentHeader.centerAlignContent();
  addLabel(recentHeader, "RECENT", { font: systemFont(9, "bold"), color: COLORS.muted });
  recentHeader.addSpacer();
  addLabel(recentHeader, pluralize(summary.today_count), { font: systemFont(9, "medium"), color: COLORS.faint });
  right.addSpacer(6);

  const items = Array.isArray(summary.recent) ? summary.recent.slice(0, 3) : [];
  if (items.length === 0) {
    right.addSpacer(18);
    const empty = addLabel(right, "No spend today yet", {
      font: systemFont(11, "medium"),
      color: COLORS.muted,
      minScale: 0.85,
    });
    empty.lineLimit = 1;
    right.addSpacer(18);
  } else {
    for (let i = 0; i < items.length; i++) {
      recentRow(right, items[i]);
      if (i < items.length - 1) right.addSpacer(6);
    }
  }

  return w;
}

// --- Entry point --------------------------------------------------------------
(async function main() {
  const params = queryParams();

  // Invoked by the "Log Expense" shortcut (or manually in-app) to force fresh data
  // and reload the Home Screen widget. No preview is presented in this mode.
  if (String(params.refresh || "") === "1" && !config.runsInWidget) {
    try {
      const fresh = await fetchSummary();
      saveCache(fresh);
      if (typeof Widget !== "undefined" && typeof Widget.reloadAll === "function") {
        Widget.reloadAll();
      }
    } catch (e) {
      // The shortcut still reports success for the expense itself; the next
      // timeline refresh will fetch the latest numbers.
    }
    Script.complete();
    return;
  }

  let widget = null;
  const problem = configProblem();

  if (problem) {
    widget = buildMessageWidget("⚙️", "ExpTrack needs setup", problem);
    applyTapAction(widget);
  } else {
    let summary = null;
    let cacheMeta = { stale: false, fetchedAt: null };

    try {
      summary = await fetchSummary();
      saveCache(summary);
      cacheMeta = { stale: false, fetchedAt: summary.generated_at || new Date().toISOString() };
    } catch (err) {
      const cached = loadCache();
      if (cached && cached.summary) {
        summary = cached.summary;
        cacheMeta = { stale: true, fetchedAt: cached.fetched_at };
      } else if (err && err.code === "AUTH") {
        widget = buildMessageWidget("🔑", "API key rejected", "Update apiKey in the ExpTrackWidget script.");
      } else {
        widget = buildMessageWidget("📡", "Can't reach ExpTrack", "Check your connection. The widget will update on the next refresh.");
      }
    }

    if (summary) {
      const family = config.widgetFamily || "medium";
      widget = family === "small" ? buildSmall(summary, cacheMeta) : buildMedium(summary, cacheMeta);
      // Ask iOS to allow refreshing again after 5 minutes (iOS still schedules exact timing).
      widget.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000);
    }

    if (widget) applyTapAction(widget);
  }

  if (config.runsInWidget) {
    Script.setWidget(widget);
    Script.complete();
    return;
  }

  // Manual run from the Scriptable app: show a preview.
  try {
    if (config.widgetFamily === "small") {
      await widget.presentSmall();
    } else {
      await widget.presentMedium();
    }
  } catch (e) {
    // Preview is a convenience only.
  }
  Script.complete();
})();
