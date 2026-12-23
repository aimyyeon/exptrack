// Mock-Scriptable harness for the iPhone scripts.
//
// Runs the real iphone/ExpTrackWidget.js and iphone/ExpTrackLog.js against a
// small stub of Scriptable's iOS APIs (ListWidget, Request, FileManager,
// Notification, DrawContext, …). It catches logic and runtime errors in CI or
// on any OS without needing a Mac or an iPhone. Layout/font rendering and the
// actual Shortcuts app still have to be verified on a physical device.
//
// Run: npm run test:iphone  (from the repo root)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TMP = path.join(os.tmpdir(), "exptrack-mock-scriptable");
const WIDGET_SRC = fs.readFileSync(path.join(ROOT, "iphone/ExpTrackWidget.js"), "utf8");
const LOG_SRC = fs.readFileSync(path.join(ROOT, "iphone/ExpTrackLog.js"), "utf8");

const DEFAULT_SUMMARY = {
  date: "2026-12-23",
  currency: "RM",
  currency_code: "MYR",
  today_total_cents: 2850,
  daily_budget_cents: 5000,
  month_total_cents: 64200,
  month_budget_cents: 150000,
  savings_total_cents: 125000,
  savings_month_cents: 25000,
  today_count: 3,
  recent: [
    { description: "Iced latte", category: "Food & Drink", amount_cents: 500, time: "14:30", date: "2026-12-23", is_today: true },
    { description: "Grab to campus", category: "Transport", amount_cents: 1100, time: "12:15", date: "2026-12-23", is_today: true },
    { description: "Nasi lemak + teh ais", category: "Food & Drink", amount_cents: 1250, time: "08:30", date: "2026-12-23", is_today: true },
  ],
  generated_at: "2026-12-23T06:51:19.765Z",
};

function makeWidgetMocks() {
  class Stack {
    constructor(kind = "stack") { this.kind = kind; this.children = []; }
    addStack() { const s = new Stack(); this.children.push(s); return s; }
    addText(t) { const n = { kind: "text", text: String(t) }; this.children.push(n); return n; }
    addImage(img) {
      const n = { kind: "image", img, imageSize: null, leftAlignImage() {}, centerAlignImage() {}, rightAlignImage() {} };
      this.children.push(n);
      return n;
    }
    addSpacer(n) { const s = { kind: "spacer", n }; this.children.push(s); return s; }
    layoutHorizontally() { this.layout = "h"; }
    layoutVertically() { this.layout = "v"; }
    centerAlignContent() {}
    topAlignContent() {}
    setPadding(...a) { this.padding = a; }
    async presentSmall() { this.presented = "small"; }
    async presentMedium() { this.presented = "medium"; }
  }
  class ListWidget extends Stack {
    constructor() { super("widget"); }
  }
  class Color { constructor(hex, alpha) { this.hex = hex; this.alpha = alpha; } }
  class Size { constructor(w, h) { this.width = w; this.height = h; } }
  class Rect { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  class Path { addRoundedRect(rect, cw) { this.rect = rect; this.radius = cw; } }
  class DrawContext {
    constructor() { this.size = null; this.paths = []; this.fills = []; }
    setFillColor(c) { this.current = c; }
    addPath(p) { this.paths.push(p); }
    fillPath() { this.fills.push({ color: this.current, path: this.paths[this.paths.length - 1] }); }
    getImage() { return { drawing: this }; }
  }
  const fonts = {
    systemFont: (s) => ({ name: "systemFont", size: s }),
    regularSystemFont: (s) => ({ name: "regularSystemFont", size: s }),
    boldSystemFont: (s) => ({ name: "boldSystemFont", size: s }),
    semiboldSystemFont: (s) => ({ name: "semiboldSystemFont", size: s }),
    mediumSystemFont: (s) => ({ name: "mediumSystemFont", size: s }),
    regularMonospacedSystemFont: (s) => ({ name: "regularMonospacedSystemFont", size: s }),
    boldMonospacedSystemFont: (s) => ({ name: "boldMonospacedSystemFont", size: s }),
  };
  return { ListWidget, Color, Size, Rect, Path, DrawContext, Font: fonts };
}

function texts(node, out = []) {
  if (!node) return out;
  if (node.kind === "text") out.push(node.text);
  if (node.children) for (const c of node.children) texts(c, out);
  return out;
}
function imageNodes(node, out = []) {
  if (!node) return out;
  if (node.kind === "image") out.push(node);
  if (node.children) for (const c of node.children) imageNodes(c, out);
  return out;
}
function progressBar(widget) {
  const node = imageNodes(widget)[0];
  return node ? node.img.drawing : null;
}

function runScript(source, opts = {}) {
  if (!opts.keepState) fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(TMP, "local"), { recursive: true });
  fs.mkdirSync(path.join(TMP, "icloud"), { recursive: true });

  let src = source;
  if (opts.configure !== false) {
    src = src
      .replaceAll("https://YOUR-WORKER.workers.dev", "https://api.exptrack.test")
      .replaceAll("PASTE_YOUR_PERSONAL_API_KEY_HERE", "test_api_key_123")
      .replaceAll("https://YOUR-PWA-DOMAIN", "https://pwa.exptrack.test");
  }

  const mocks = makeWidgetMocks();
  for (const method of ["presentSmall", "presentMedium"]) {
    const original = mocks.ListWidget.prototype[method];
    mocks.ListWidget.prototype[method] = async function () {
      await original.call(this);
      state.presented = method === "presentSmall" ? "small" : "medium";
    };
  }
  var state = {
    offline: false,
    posts: [],
    getCount: 0,
    reloadAllCount: 0,
    notifications: [],
    summary: DEFAULT_SUMMARY,
    widgetStatus: 0,
    postStatus: 0,
    postError: "",
    postHandler: null,
    output: undefined,
    widget: undefined,
  };
  if (opts.state) opts.state(state);

  for (const [dir, files] of Object.entries(opts.preFiles || {})) {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(TMP, dir, name), content);
    }
  }

  class Request {
    constructor(url) { this.url = url; this.method = "GET"; this.headers = {}; this.body = null; this.timeoutInterval = 60; }
    async loadString() {
      if (state.offline) throw new Error("Simulated offline");
      if (this.method === "GET" && this.url.includes("/api/widget/summary")) {
        state.getCount++;
        if (state.widgetStatus) {
          this.response = { statusCode: state.widgetStatus };
          return JSON.stringify({ error: "Simulated status " + state.widgetStatus });
        }
        this.response = { statusCode: 200 };
        return JSON.stringify(state.summary);
      }
      if (this.method === "POST" && this.url.endsWith("/api/expenses")) {
        const payload = JSON.parse(this.body);
        state.posts.push({ url: this.url, headers: this.headers, body: this.body, payload });
        let status = 0;
        let body = "";
        if (state.postHandler) {
          const res = state.postHandler(payload, state.posts.length - 1);
          status = res.status;
          body = JSON.stringify(res.body || {});
        } else if (state.postStatus) {
          status = state.postStatus;
          body = JSON.stringify({ error: state.postError || "Error " + state.postStatus });
        } else {
          status = 201;
          body = JSON.stringify({
            id: "exp-" + state.posts.length,
            amount_cents: Math.round(payload.amount * 100),
            currency: "MYR",
            ...payload,
            today_total_cents: 2850,
            today_count: 3,
          });
        }
        this.response = { statusCode: status };
        return body;
      }
      this.response = { statusCode: 404 };
      return JSON.stringify({ error: "Not found" });
    }
  }

  class Notification {
    constructor() { this.title = ""; this.body = ""; }
    schedule() { state.notifications.push({ title: this.title, body: this.body }); }
  }

  const fmBase = (baseDir) => ({
    documentsDirectory: () => baseDir,
    joinPath: (...parts) => path.join(...parts),
    fileExists: (p) => fs.existsSync(p),
    readString: (p) => fs.readFileSync(p, "utf8"),
    writeString: (p, s) => fs.writeFileSync(p, s),
    rename: (a, b) => fs.renameSync(a, b),
    isFileStoredIniCloud: () => false,
    isFileDownloaded: () => true,
    downloadFileFromiCloud: async () => {},
  });
  const FileManager = {
    local: () => fmBase(path.join(TMP, "local")),
    iCloud: () => {
      if (opts.noICloud) throw new Error("iCloud unavailable");
      return fmBase(path.join(TMP, "icloud"));
    },
  };

  let resolveComplete;
  const completed = new Promise((res) => { resolveComplete = res; });
  const Script = {
    setWidget: (w) => { state.widget = w; },
    complete: () => resolveComplete(),
    setShortcutOutput: (o) => { state.output = o; },
  };
  const Widget = { reloadAll: () => { state.reloadAllCount++; } };
  const config = {
    runsInWidget: opts.runsInWidget !== false,
    widgetFamily: opts.widgetFamily || "medium",
    widgetParameter: opts.widgetParameter || null,
  };
  const args = {
    queryParameters: opts.queryParameters || {},
    shortcutParameter: opts.shortcutParameter,
  };

  const sandbox = { ...mocks, Request, Notification, FileManager, Script, Widget, config, args, console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: opts.filename || "script.js" });

  return {
    state,
    completed,
    text: () => texts(state.widget),
    get bar() { return progressBar(state.widget); },
    queuePath: path.join(TMP, "icloud", "pending_expenses.json"),
    localQueuePath: path.join(TMP, "local", "pending_expenses.json"),
    cachePath: path.join(TMP, "local", "exptrack-widget-cache.json"),
  };
}

let passed = 0;
let failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log("  ✓ " + name); }
  else { failed++; console.log("  ✗ " + name + (extra !== "" ? " — " + extra : "")); }
}
async function run(name, fn) {
  console.log("\n" + name);
  try { await fn(); } catch (e) { failed++; console.log("  ✗ THREW: " + (e && e.stack ? e.stack : e)); }
}

const clockOf = (iso) => {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
};

async function main() {
  // ============================ WIDGET ============================
  await run("Widget: medium online (PRD data)", async () => {
    const r = runScript(WIDGET_SRC, { widgetFamily: "medium" });
    await r.completed;
    const t = r.text();
    check("fetched once", r.state.getCount === 1);
    check("TODAY header", t.includes("TODAY"));
    check("date '23 Dec'", t.includes("23 Dec"));
    check("total RM 28.50", t.includes("RM 28.50"));
    check("'57% of RM 50.00'", t.includes("57% of RM 50.00"));
    check("'Month: RM 642.00'", t.includes("Month: RM 642.00"));
    check("total savings line", t.includes("Savings: RM 1,250.00"), t.join(" | "));
    check("month savings line", t.includes("+RM 250.00 this month"), t.join(" | "));
    check("'RECENT' header", t.includes("RECENT"));
    check("'3 expenses'", t.includes("3 expenses"));
    check("description truncated to 18 chars", t.includes("Nasi lemak + teh…"), t.join(" | "));
    check("amounts 12.50/11.00/5.00", t.includes("12.50") && t.includes("11.00") && t.includes("5.00"));
    check("category emojis", t.includes("🚗") && t.includes("🍜"));
    check("updated label present", t.some((x) => x.startsWith("Updated ")));
    check("tap opens PWA", r.state.widget.url === "https://pwa.exptrack.test", String(r.state.widget.url));
    check("refreshAfterDate set (~5 min)", Object.prototype.toString.call(r.state.widget.refreshAfterDate) === "[object Date]" && r.state.widget.refreshAfterDate.getTime() > Date.now() + 4 * 60 * 1000);
    const bar = r.bar;
    check("progress bar drawn", !!bar && bar.fills.length === 2);
    check("bar fill green for 57%", bar && bar.fills[1].color.hex === "#22C55E", bar && bar.fills[1] && bar.fills[1].color.hex);
    check("bar fill width ~57%", bar && Math.abs(bar.fills[1].path.rect.width - 112 * 0.57) < 0.01);
    check("cache file written", fs.existsSync(r.cachePath) && JSON.parse(fs.readFileSync(r.cachePath, "utf8")).summary.today_total_cents === 2850);
    const rootStack = r.state.widget.children[0];
    const leftCol = rootStack && rootStack.children[0];
    const rightCol = rootStack && rootStack.children[1];
    check("explicit column widths (no layoutWeight)", leftCol && leftCol.size && leftCol.size.width > 100 && rightCol && rightCol.size && rightCol.size.width > 140 && leftCol.layoutWeight === undefined && rightCol.layoutWeight === undefined);
    check("right panel avoids opaque backgroundColor", rightCol && rightCol.backgroundColor === undefined && rightCol.borderWidth === 1);
    check("no notifications from widget", r.state.notifications.length === 0);
  });

  await run("Widget: budget semantic colors at boundaries (green <80 ≤ amber ≤100 < red)", async () => {
    for (const [total, expected] of [[3999, "#22C55E"], [4000, "#F59E0B"], [5000, "#F59E0B"], [5001, "#EF4444"]]) {
      const r = runScript(WIDGET_SRC, { widgetFamily: "small", state: (s) => { s.summary = { ...DEFAULT_SUMMARY, today_total_cents: total }; } });
      await r.completed;
      check(`total ${total} → fill ${expected}`, r.bar && r.bar.fills[1].color.hex === expected, r.bar && r.bar.fills[1] && r.bar.fills[1].color.hex);
      const t = r.text();
      check(`total ${total} label ${Math.round((total / 5000) * 100)}%`, t.includes(Math.round((total / 5000) * 100) + "% of RM 50.00"), t.join(" | "));
    }
  });

  await run("Widget: over budget bar clamps at 100%", async () => {
    const r = runScript(WIDGET_SRC, { widgetFamily: "small", state: (s) => { s.summary = { ...DEFAULT_SUMMARY, today_total_cents: 10000 }; } });
    await r.completed;
    check("red fill width clamped to 126", r.bar && Math.abs(r.bar.fills[1].path.rect.width - 126) < 0.01, r.bar && r.bar.fills[1].path.rect.width);
    check("label 200%", r.text().includes("200% of RM 50.00"));
  });

  await run("Widget: zero daily budget is handled", async () => {
    const r = runScript(WIDGET_SRC, { widgetFamily: "small", state: (s) => { s.summary = { ...DEFAULT_SUMMARY, daily_budget_cents: 0 }; } });
    await r.completed;
    const t = r.text();
    check("'No daily budget set'", t.includes("No daily budget set"), t.join(" | "));
    check("no fill segment drawn", r.bar && r.bar.fills.length === 1);
  });

  await run("Widget: small online layout", async () => {
    const r = runScript(WIDGET_SRC, { widgetFamily: "small" });
    await r.completed;
    const t = r.text();
    check("TODAY + date", t.includes("TODAY") && t.includes("23 Dec"));
    check("total", t.includes("RM 28.50"));
    check("status line", t.includes("57% of RM 50.00"));
    check("savings total shown", t.includes("Savings") && t.includes("RM 1,250.00"), t.join(" | "));
    check("savings month shown", t.includes("+RM 250.00 this month"), t.join(" | "));
    check("footer count", t.includes("3 expenses"));
    check("footer updated", t.some((x) => x.startsWith("Updated ")));
    check("no RECENT column in small", !t.includes("RECENT"));
    check("bar width 126", r.bar && Math.abs(r.bar.fills[1].path.rect.width - 126 * 0.57) < 0.01);
    check("bar imageSize set", imageNodes(r.state.widget)[0].imageSize.width === 126 && imageNodes(r.state.widget)[0].imageSize.height === 6);
  });

  await run("Widget: legacy cached summary without savings fields still renders", async () => {
    const legacy = { ...DEFAULT_SUMMARY };
    delete legacy.savings_total_cents;
    delete legacy.savings_month_cents;
    for (const family of ["small", "medium"]) {
      const r = runScript(WIDGET_SRC, {
        widgetFamily: family,
        state: (s) => { s.summary = legacy; },
      });
      await r.completed;
      const t = r.text();
      check(`${family}: no savings lines`, !t.some((x) => x.includes("Savings")), t.join(" | "));
      check(`${family}: still shows spend total`, t.includes("RM 28.50"));
    }
  });

  await run("Widget: API emoji preferred for custom categories", async () => {
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "medium",
      state: (s) => {
        s.summary = {
          ...DEFAULT_SUMMARY,
          today_count: 1,
          recent: [{ description: "Vet visit", category: "Pets", emoji: "🐶", amount_cents: 800 }],
        };
      },
    });
    await r.completed;
    const t = r.text();
    check("custom category emoji from summary", t.includes("🐶"), t.join(" | "));
    check("falls back to category name, not old tag", !t.includes("Pets") || t.includes("Vet visit"));
  });

  await run("Widget: 'log' parameter taps Log Expense shortcut", async () => {
    const r = runScript(WIDGET_SRC, { widgetParameter: "log" });
    await r.completed;
    check("shortcut url", r.state.widget.url === "shortcuts://run-shortcut?name=Log%20Expense", String(r.state.widget.url));
  });

  await run("Widget: placeholder config shows setup message", async () => {
    const r = runScript(WIDGET_SRC, { configure: false });
    await r.completed;
    check("needs setup", r.text().includes("ExpTrack needs setup"), r.text().join(" | "));
    check("no network call", r.state.getCount === 0);
    check("placeholder pwaUrl leaves widget non-tappable", !r.state.widget.url, String(r.state.widget.url));
  });

  await run("Widget: offline shows cached summary with Offline badge", async () => {
    const fetchedAt = "2026-12-23T06:51:19.765Z";
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "small",
      state: (s) => { s.offline = true; },
      preFiles: { local: { "exptrack-widget-cache.json": JSON.stringify({ fetched_at: fetchedAt, summary: DEFAULT_SUMMARY }) } },
    });
    await r.completed;
    const t = r.text();
    check("shows cached total", t.includes("RM 28.50"));
    check("offline badge", t.includes("Offline · " + clockOf(fetchedAt)), t.join(" | "));
    check("no 'Updated' label while offline", !t.some((x) => x.startsWith("Updated ")));
  });

  await run("Widget: offline with no cache shows error state", async () => {
    const r = runScript(WIDGET_SRC, { widgetFamily: "medium", state: (s) => { s.offline = true; } });
    await r.completed;
    const t = r.text();
    check("can't reach message", t.includes("Can't reach ExpTrack"), t.join(" | "));
    check("still tappable to PWA", r.state.widget.url === "https://pwa.exptrack.test");
  });

  await run("Widget: 401 shows API key rejected", async () => {
    const r = runScript(WIDGET_SRC, { state: (s) => { s.widgetStatus = 401; } });
    await r.completed;
    check("auth error widget", r.text().includes("API key rejected"), r.text().join(" | "));
  });

  await run("Widget: 500 with no cache shows generic error", async () => {
    const r = runScript(WIDGET_SRC, { state: (s) => { s.widgetStatus = 500; } });
    await r.completed;
    check("generic error", r.text().includes("Can't reach ExpTrack"), r.text().join(" | "));
  });

  await run("Widget: ?refresh=1 updates cache + reloads widgets without preview", async () => {
    const r = runScript(WIDGET_SRC, { runsInWidget: false, queryParameters: { refresh: "1" }, widgetFamily: "small" });
    await r.completed;
    check("fetched once", r.state.getCount === 1);
    check("reloadAll called", r.state.reloadAllCount === 1);
    check("no preview presented", !r.state.widget);
    check("cache updated", fs.existsSync(r.cachePath) && JSON.parse(fs.readFileSync(r.cachePath, "utf8")).summary.today_total_cents === 2850);
  });

  await run("Widget: ?refresh=1 while offline completes quietly", async () => {
    const r = runScript(WIDGET_SRC, { runsInWidget: false, queryParameters: { refresh: "1" }, state: (s) => { s.offline = true; } });
    await r.completed;
    check("did not reload widgets", r.state.reloadAllCount === 0);
    check("no preview presented", !r.state.widget);
  });

  await run("Widget: manual run in app presents preview", async () => {
    const r = runScript(WIDGET_SRC, { runsInWidget: false, widgetFamily: "small" });
    await r.completed;
    check("presented small preview", r.state.presented === "small", String(r.state.presented));
    const r2 = runScript(WIDGET_SRC, { runsInWidget: false });
    await r2.completed;
    check("presented medium preview by default", r2.state.presented === "medium", String(r2.state.presented));
  });

  await run("Widget: empty recent → 'No spend today yet'", async () => {
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "medium",
      state: (s) => { s.summary = { ...DEFAULT_SUMMARY, today_total_cents: 0, today_count: 0, recent: [] }; },
    });
    await r.completed;
    const t = r.text();
    check("empty state text", t.includes("No spend today yet"), t.join(" | "));
    check("0 expenses", t.includes("0 expenses"));
    check("0% of budget label present", t.includes("0% of RM 50.00"), t.join(" | "));
    check("0% draws track only (no fill)", r.bar && r.bar.fills.length === 1 && r.bar.fills[0].color.hex === "#1F1F1F");
  });

  await run("Widget: long descriptions truncated, max 3 recent rows", async () => {
    const long = "A very long description that should be truncated at eighteen chars";
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "medium",
      state: (s) => {
        s.summary = {
          ...DEFAULT_SUMMARY,
          recent: [
            { description: long, category: "Shopping", amount_cents: 1234 },
            { description: "Food", category: "Food & Drink", amount_cents: 100 },
            { description: "Bus", category: "Transport", amount_cents: 200 },
            { description: "Fourth item", category: "Other", amount_cents: 9999 },
            { description: "Fifth item", category: "Other", amount_cents: 8888 },
          ],
        };
      },
    });
    await r.completed;
    const t = r.text();
    check("truncated to 18 code points incl. ellipsis", t.includes("A very long descr…"), t.join(" | "));
    check("first 3 amounts present", t.includes("12.34") && t.includes("1.00") && t.includes("2.00"));
    check("4th item excluded", !t.includes("99.99"));
    check("5th item excluded", !t.includes("88.88"));
    check("shopping emoji", t.includes("🛍️"));
  });

  await run("Widget: unknown category falls back to 🏷️", async () => {
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "medium",
      state: (s) => { s.summary = { ...DEFAULT_SUMMARY, today_count: 1, recent: [{ description: "Custom thing", category: "Pets", amount_cents: 800 }] }; },
    });
    await r.completed;
    check("fallback emoji", r.text().includes("🏷️"), r.text().join(" | "));
  });

  await run("Widget: 1 expense singular, comma grouping & big-number scaling", async () => {
    const r = runScript(WIDGET_SRC, {
      widgetFamily: "small",
      state: (s) => { s.summary = { ...DEFAULT_SUMMARY, today_total_cents: 123456, today_count: 1, currency: "RM" }; },
    });
    await r.completed;
    const t = r.text();
    check("singular '1 expense'", t.includes("1 expense") && !t.includes("1 expenses"));
    check("large total 'RM 1,234.56'", t.includes("RM 1,234.56"), t.join(" | "));
    const totalNode = (function find(n) { if (n.kind === "text" && n.text === "RM 1,234.56") return n; for (const c of n.children || []) { const f = find(c); if (f) return f; } })(r.state.widget);
    check("total uses minimumScaleFactor", totalNode && totalNode.minimumScaleFactor === 0.5);
    check("large total label 2469%", t.includes("2469% of RM 50.00"), t.join(" | "));
  });

  // ============================ LOG HELPER ============================
  await run("Log: online JSON log", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 12.5, category: "Food & Drink", description: "Nasi lemak + teh ais", payment_method: "DuitNow QR" }),
    });
    await r.completed;
    const o = r.state.output;
    check("ok true, not queued", o && o.ok === true && o.queued === false, JSON.stringify(o));
    check("one POST to /api/expenses", r.state.posts.length === 1 && r.state.posts[0].url === "https://api.exptrack.test/api/expenses");
    const p = r.state.posts[0].payload;
    check("payload amount/category/description/payment", p.amount === 12.5 && p.category === "Food & Drink" && p.description === "Nasi lemak + teh ais" && p.payment_method === "DuitNow QR", JSON.stringify(p));
    check("spent_at captured as ISO", typeof p.spent_at === "string" && !isNaN(Date.parse(p.spent_at)));
    check("auth header", r.state.posts[0].headers.Authorization === "Bearer test_api_key_123");
    check("notification 'Expense logged' with today total", r.state.notifications.some((n) => n.title === "Expense logged" && n.body.includes("RM 12.50") && n.body.includes("Today RM 28.50")), JSON.stringify(r.state.notifications));
    check("widget reload requested", r.state.reloadAllCount === 1);
    check("output message", o.message.includes("Logged RM 12.50") && o.message.includes("Today RM 28.50"), o.message);
    check("no queue file created", !fs.existsSync(r.queuePath));
  });

  await run("Log: plain text 'sync' parameter triggers sync mode", async () => {
    const r = runScript(LOG_SRC, { runsInWidget: false, shortcutParameter: "sync" });
    await r.completed;
    check("sync mode ran (empty queue message)", r.state.output.ok === true && r.state.output.message.includes("Nothing to sync"), JSON.stringify(r.state.output));
  });

  await run("Log: shorthand pipe format + string amount", async () => {
    const r = runScript(LOG_SRC, { runsInWidget: false, shortcutParameter: "12.50|Food & Drink|Nasi lemak + teh ais" });
    await r.completed;
    const p = r.state.posts[0].payload;
    check("parsed shorthand", p.amount === 12.5 && p.category === "Food & Drink" && p.description === "Nasi lemak + teh ais", JSON.stringify(p));
    check("ok", r.state.output.ok === true);
  });

  await run("Log: zero amount rejected client-side", async () => {
    // "0.00" is not > 0 so it must be rejected before any request is made.
    const r = runScript(LOG_SRC, { runsInWidget: false, shortcutParameter: JSON.stringify({ amount: "0.00", category: "Other", description: "Zero" }) });
    await r.completed;
    check("rejected client-side", r.state.output.ok === false && r.state.posts.length === 0, JSON.stringify(r.state.output));
    check("error mentions amount", /Amount must be a number greater than 0/.test(r.state.output.message), r.state.output.message);
    check("error notification", r.state.notifications.some((n) => n.title === "ExpTrack error"));
  });

  await run("Log: invalid amount / malformed JSON handled gracefully", async () => {
    let r = runScript(LOG_SRC, { runsInWidget: false, shortcutParameter: JSON.stringify({ amount: "abc", description: "x" }) });
    await r.completed;
    check("non-numeric amount rejected", r.state.output.ok === false && /Amount/.test(r.state.output.message));
    r = runScript(LOG_SRC, { runsInWidget: false, shortcutParameter: "{not json" });
    await r.completed;
    check("malformed JSON reported", r.state.output.ok === false && /could not be parsed/.test(r.state.output.message), JSON.stringify(r.state.output));
    check("no network call on bad input", r.state.posts.length === 0);
  });

  await run("Log: offline → queued in iCloud, sync later flushes in order", async () => {
    // 1) offline log #1
    let r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 12.5, category: "Food & Drink", description: "Nasi lemak + teh ais" }),
      state: (s) => { s.offline = true; },
    });
    await r.completed;
    let o = r.state.output;
    check("offline: queued true, ok false", o && o.ok === false && o.queued === true, JSON.stringify(o));
    check("offline message", o.message.includes("Saved offline (1 pending)"), o.message);
    check("queue location iCloud", o.queue_location === "iCloud Drive/Scriptable");
    check("notification 'Saved offline'", r.state.notifications.some((n) => n.title === "Saved offline"));
    let q = JSON.parse(fs.readFileSync(r.queuePath, "utf8"));
    check("queue has 1 item with payload", q.length === 1 && q[0].payload.amount === 12.5 && q[0].payload.description === "Nasi lemak + teh ais");
    const firstSpentAt = q[0].payload.spent_at;
    check("queued item captured spent_at", typeof firstSpentAt === "string" && !isNaN(Date.parse(firstSpentAt)));

    // 2) offline log #2
    r = runScript(LOG_SRC, {
      keepState: true,
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 5, category: "Food & Drink", description: "Iced latte" }),
      state: (s) => { s.offline = true; },
    });
    await r.completed;
    check("second offline: pending 2", r.state.output.queued === true && r.state.output.pending === 2, JSON.stringify(r.state.output));
    q = JSON.parse(fs.readFileSync(r.queuePath, "utf8"));
    check("queue has 2 items", q.length === 2 && q[1].payload.amount === 5);

    // 3) sync while still offline
    r = runScript(LOG_SRC, { keepState: true, runsInWidget: false, state: (s) => { s.offline = true; } });
    await r.completed;
    o = r.state.output;
    check("offline sync: ok false, pending 2", o.ok === false && o.pending === 2 && o.synced === 0, JSON.stringify(o));
    check("offline sync message", o.message.includes("2 still pending") && o.message.includes("No connection"), o.message);
    check("'Sync incomplete' notification", r.state.notifications.some((n) => n.title === "Sync incomplete"));
    check("queue preserved", JSON.parse(fs.readFileSync(r.queuePath, "utf8")).length === 2);

    // 4) online sync (no parameter → sync mode)
    r = runScript(LOG_SRC, { keepState: true, runsInWidget: false });
    await r.completed;
    o = r.state.output;
    check("online sync: ok true, synced 2, pending 0", o.ok === true && o.synced === 2 && o.pending === 0, JSON.stringify(o));
    check("posted 2 in FIFO order", r.state.posts.length === 2 && r.state.posts[0].payload.amount === 12.5 && r.state.posts[1].payload.amount === 5, JSON.stringify(r.state.posts.map((p) => p.payload)));
    check("original spent_at preserved", r.state.posts[0].payload.spent_at === firstSpentAt);
    check("queue emptied to []", fs.readFileSync(r.queuePath, "utf8").trim() === "[]");
    check("widget reloaded after sync", r.state.reloadAllCount === 1);
    check("sync notification", r.state.notifications.some((n) => n.title === "Expenses synced" && n.body === "Synced 2 pending expenses."), JSON.stringify(r.state.notifications));

    // 5) sync with nothing pending
    r = runScript(LOG_SRC, { keepState: true, runsInWidget: false, queryParameters: { mode: "sync" } });
    await r.completed;
    check("empty sync ok", r.state.output.ok === true && r.state.output.synced === 0 && r.state.output.message.includes("Nothing to sync"), JSON.stringify(r.state.output));
    check("no posts on empty sync", r.state.posts.length === 0);
  });

  await run("Log: auth failure during sync keeps queue intact", async () => {
    let r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 3, category: "Transport", description: "Parking" }),
      state: (s) => { s.offline = true; },
    });
    await r.completed;
    check("queued offline", r.state.output.queued === true);
    r = runScript(LOG_SRC, {
      keepState: true,
      runsInWidget: false,
      state: (s) => { s.postStatus = 401; s.postError = "Unauthorized"; },
    });
    await r.completed;
    const o = r.state.output;
    check("sync 401: ok false, pending 1", o.ok === false && o.pending === 1 && o.synced === 0, JSON.stringify(o));
    check("sync 401 message says API key rejected", o.message.includes("API key rejected"), o.message);
    check("queue is NOT dropped on 401", JSON.parse(fs.readFileSync(r.queuePath, "utf8")).length === 1);
  });

  await run("Log: online log also flushes older queue", async () => {
    let r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 3, category: "Transport", description: "Parking" }),
      state: (s) => { s.offline = true; },
    });
    await r.completed;
    check("queued first", r.state.output.queued === true);
    r = runScript(LOG_SRC, {
      keepState: true,
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 8, category: "Food & Drink", description: "Coffee" }),
    });
    await r.completed;
    const o = r.state.output;
    check("new expense logged ok", o.ok === true && o.queued === false);
    check("older item flushed too", o.flushed === 1 && r.state.posts.length === 2, JSON.stringify(o));
    check("flush happens before new expense? (order: new then queue)", r.state.posts[0].payload.description === "Coffee" && r.state.posts[1].payload.description === "Parking", JSON.stringify(r.state.posts.map((p) => p.payload.description)));
    check("queue empty", fs.readFileSync(r.queuePath, "utf8").trim() === "[]");
    check("message mentions +1 synced", o.message.includes("(+1 synced)"), o.message);
  });

  await run("Log: partial sync stops at 503 and keeps remainder", async () => {
    for (const [amount, desc] of [[1, "One"], [2, "Two"], [3, "Three"]]) {
      const r = runScript(LOG_SRC, {
        keepState: true,
        runsInWidget: false,
        shortcutParameter: JSON.stringify({ amount, category: "Other", description: desc }),
        state: (s) => { s.offline = true; },
      });
      await r.completed;
    }
    let r = runScript(LOG_SRC, {
      keepState: true,
      runsInWidget: false,
      state: (s) => {
        s.postHandler = (payload, idx) => (idx === 1 ? { status: 503, body: { error: "Service unavailable" } } : { status: 201, body: { id: "ok-" + idx, currency: "MYR", today_total_cents: 100 } });
      },
    });
    await r.completed;
    let o = r.state.output;
    check("partial: ok false, synced 1, pending 2", o.ok === false && o.synced === 1 && o.pending === 2, JSON.stringify(o));
    check("partial message", o.message.includes("Synced 1.") && o.message.includes("2 still pending") && o.message.includes("Service unavailable"), o.message);
    check("posted only 2 requests (stops at failure)", r.state.posts.length === 2);
    let q = JSON.parse(fs.readFileSync(r.queuePath, "utf8"));
    check("remaining queue = Two, Three", q.length === 2 && q[0].payload.description === "Two" && q[1].payload.description === "Three");

    // next sync: first queued item rejected 400 → dropped, second succeeds
    r = runScript(LOG_SRC, {
      keepState: true,
      runsInWidget: false,
      state: (s) => {
        s.postHandler = (payload) =>
          payload.description === "Two"
            ? { status: 400, body: { error: "amount is invalid" } }
            : { status: 201, body: { id: "ok", currency: "MYR", today_total_cents: 100 } };
      },
    });
    await r.completed;
    o = r.state.output;
    check("drops invalid 4xx and continues", o.ok === true && o.synced === 1 && o.dropped === 1 && o.pending === 0, JSON.stringify(o));
    check("dropped message", o.message.includes("Synced 1 pending expense") && o.message.includes("dropped 1 invalid"), o.message);
    check("queue empty", fs.readFileSync(r.queuePath, "utf8").trim() === "[]");
    check("posted Two then Three", r.state.posts.length === 2 && r.state.posts[0].payload.description === "Two" && r.state.posts[1].payload.description === "Three");
  });

  await run("Log: 401 is surfaced, never queued", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 5, category: "Other", description: "Test" }),
      state: (s) => { s.postStatus = 401; s.postError = "Unauthorized: missing or invalid bearer token"; },
    });
    await r.completed;
    const o = r.state.output;
    check("queued false, ok false", o.ok === false && o.queued === false, JSON.stringify(o));
    check("auth message", o.message.includes("API key was rejected"), o.message);
    check("not queued in queue file", !fs.existsSync(r.queuePath));
    check("not logged notification", r.state.notifications.some((n) => n.title === "Expense not logged"));
  });

  await run("Log: 400 from server is surfaced, never queued", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 5, category: "Other", description: "Test" }),
      state: (s) => { s.postStatus = 400; s.postError = "spent_at is invalid"; },
    });
    await r.completed;
    const o = r.state.output;
    check("not queued, error text", o.ok === false && o.queued === false && o.message.includes("spent_at is invalid"), JSON.stringify(o));
    check("no queue file", !fs.existsSync(r.queuePath));
  });

  await run("Log: iCloud unavailable falls back to local queue", async () => {
    const r = runScript(LOG_SRC, {
      noICloud: true,
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: 5, category: "Other", description: "Local only" }),
      state: (s) => { s.offline = true; },
    });
    await r.completed;
    check("queued locally", r.state.output.queued === true && r.state.output.queue_location === "On My iPhone/Scriptable", JSON.stringify(r.state.output));
    check("local queue file exists", fs.existsSync(r.localQueuePath) && JSON.parse(fs.readFileSync(r.localQueuePath, "utf8")).length === 1);
  });

  await run("Log: corrupt queue file is moved aside, script keeps working", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      queryParameters: { mode: "sync" },
      preFiles: { icloud: { "pending_expenses.json": "{ this is not json" } },
    });

    await r.completed;
    const files = fs.readdirSync(path.join(TMP, "icloud"));
    check("sync treated as empty", r.state.output.ok === true && r.state.output.synced === 0, JSON.stringify(r.state.output));
    check("corrupt file renamed", files.some((f) => f.startsWith("pending_expenses.corrupt-")), files.join(", "));
  });

  await run("Log: placeholder config refuses to run", async () => {
    const r = runScript(LOG_SRC, { configure: false, runsInWidget: false, shortcutParameter: JSON.stringify({ amount: 5 }) });
    await r.completed;
    check("setup problem reported", r.state.output.ok === false && r.state.output.message.includes("Set apiBaseUrl"), JSON.stringify(r.state.output));
    check("no network call", r.state.posts.length === 0);
  });

  await run("Log: spent_at + amount string with comma accepted", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: JSON.stringify({ amount: "12,50", category: "Food & Drink", description: "Kopi", spent_at: "2026-12-23T01:30:00.000Z" }),
    });
    await r.completed;
    const p = r.state.posts[0].payload;
    check("comma decimal parsed to 12.5", p.amount === 12.5, JSON.stringify(p));
    check("explicit spent_at preserved", p.spent_at === "2026-12-23T01:30:00.000Z");
  });

  await run("Log: foreign currency (SAR) via shorthand and JSON forwards currency + shows converted amount", async () => {
    const r = runScript(LOG_SRC, {
      runsInWidget: false,
      shortcutParameter: "50|Food & Drink|AlBaik|sar",
      state: (s) => {
        s.postHandler = () => ({
          status: 201,
          body: {
            id: "sar-1",
            amount_cents: 5600,
            currency: "MYR",
            original_amount_cents: 5000,
            original_currency: "SAR",
            exchange_rate: 1.12,
            today_total_cents: 5600,
          },
        });
      },
    });
    await r.completed;
    const p = r.state.posts[0].payload;
    check("shorthand parsed SAR currency", p.currency === "SAR" && p.amount === 50 && p.description === "AlBaik", JSON.stringify(p));
    check("message shows converted + SAR original", r.state.output.message.includes("RM 56.00") && r.state.output.message.includes("SAR 50.00"), r.state.output.message);
  });

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* best-effort cleanup */ }
  console.log(`\n================ ${passed} passed, ${failed} failed ================`);
  process.exitCode = failed ? 1 : 0;
}

main();
