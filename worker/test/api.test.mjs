/**
 * ExpTrack API integration tests — run against a REAL local Cloudflare Worker
 * with a REAL local D1 database (Wrangler simulator, isolated state in worker/.test-state).
 *
 * Usage: npm test  (from repo root or worker/)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const STATE_DIR = join(WORKER_DIR, ".test-state");
const PORT = 8790;
const BASE = `http://127.0.0.1:${PORT}`;
const IS_WIN = process.platform === "win32";

function readDevKey() {
  if (process.env.TEST_API_KEY) return process.env.TEST_API_KEY;
  const devVars = join(WORKER_DIR, ".dev.vars");
  if (!existsSync(devVars)) {
    throw new Error("worker/.dev.vars not found — run `npm run setup` from the repo root first.");
  }
  const m = /^PERSONAL_API_KEY=(.+)$/m.exec(readFileSync(devVars, "utf8"));
  if (!m) throw new Error("PERSONAL_API_KEY missing from worker/.dev.vars — run `npm run setup`.");
  return m[1].trim();
}

const KEY = readDevKey();
let server = null;
let serverLog = "";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(path, { method = "GET", body, token = KEY, headers = {} } = {}) {
  const h = { ...headers };
  if (token !== null) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }
  const started = performance.now();
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload });
  const ms = performance.now() - started;
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json, ms };
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
}

before(async () => {
  rmSync(STATE_DIR, { recursive: true, force: true });
  mkdirSync(STATE_DIR, { recursive: true });

  const env = { ...process.env, CI: "1", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" };
  const npx = IS_WIN ? "npx.cmd" : "npx";

  // Fresh isolated local D1 + migrations.
  const migrate = spawnSync(
    npx,
    ["wrangler", "d1", "migrations", "apply", "daily-spend-db", "--local", "--persist-to", STATE_DIR],
    { cwd: WORKER_DIR, env, encoding: "utf8", shell: IS_WIN },
  );
  if (migrate.status !== 0) {
    throw new Error(`Migration failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const logFile = join(STATE_DIR, "wrangler-dev.log");
  writeFileSync(logFile, "");
  server = spawn(
    npx,
    ["wrangler", "dev", "--ip", "127.0.0.1", "--port", String(PORT), "--persist-to", STATE_DIR, "--log-level", "info"],
    { cwd: WORKER_DIR, env, detached: !IS_WIN, stdio: ["ignore", "pipe", "pipe"], shell: IS_WIN },
  );
  const collect = (chunk) => {
    serverLog += chunk.toString();
    if (serverLog.length > 20000) serverLog = serverLog.slice(-20000);
  };
  server.stdout.on("data", collect);
  server.stderr.on("data", collect);

  const deadline = Date.now() + 90_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`wrangler dev exited early:\n${serverLog}`);
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // not ready yet
    }
    await sleep(300);
  }
  if (!ready) {
    killTree(server);
    throw new Error(`wrangler dev did not become ready in time:\n${serverLog}`);
  }
});

after(async () => {
  killTree(server);
  await sleep(200);
});

// ---------------------------------------------------------------------------

test("health check is public, other routes require the bearer token", async () => {
  const health = await api("/api/health", { token: null });
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);

  for (const [method, path] of [
    ["GET", "/api/settings"],
    ["GET", "/api/expenses"],
    ["POST", "/api/expenses"],
    ["GET", "/api/widget/summary"],
    ["GET", "/api/export.csv"],
    ["GET", "/api/savings/pots"],
    ["POST", "/api/savings/pots"],
    ["GET", "/api/savings/deposits"],
    ["POST", "/api/savings/deposits"],
    ["GET", "/api/savings/deposits/export.csv"],
  ]) {
    const noToken = await api(path, { method, token: null, body: method === "POST" ? { amount: 1 } : undefined });
    assert.equal(noToken.status, 401, `${method} ${path} without token should be 401`);
    const badToken = await api(path, { method, token: "wrong-key", body: method === "POST" ? { amount: 1 } : undefined });
    assert.equal(badToken.status, 401, `${method} ${path} with wrong token should be 401`);
  }

  const garbageHeader = await api("/api/settings", { token: null, headers: { Authorization: "Basic abc" } });
  assert.equal(garbageHeader.status, 401);
});

test("CORS preflight responds 204 with allowed headers/methods", async () => {
  const res = await fetch(`${BASE}/api/expenses`, { method: "OPTIONS" });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-headers") ?? "", /Authorization/i);
  assert.match(res.headers.get("access-control-allow-methods") ?? "", /PATCH/);
});

test("default settings match the PRD (MYR, RM 50/day, RM 1500/month, KL timezone, default categories)", async () => {
  const res = await api("/api/settings");
  assert.equal(res.status, 200);
  const s = res.json;
  assert.equal(s.id, 1);
  assert.equal(s.currency, "MYR");
  assert.equal(s.daily_budget_cents, 5000);
  assert.equal(s.monthly_budget_cents, 150000);
  assert.equal(s.timezone, "Asia/Kuala_Lumpur");
  assert.equal(s.categories.length, 9);
  const names = s.categories.map((c) => c.name);
  for (const expected of [
    "Food & Drink",
    "Transport",
    "Groceries",
    "Shopping",
    "Bills & Subscriptions",
    "Health & Personal Care",
    "Entertainment & Social",
    "Education & Work",
    "Other",
  ]) {
    assert.ok(names.includes(expected), `missing default category ${expected}`);
  }
  for (const c of s.categories) {
    assert.match(c.emoji, /\p{Extended_Pictographic}/u);
    assert.match(c.color, /^#[0-9A-Fa-f]{6}$/);
  }

  // Editable quick presets have sensible defaults.
  assert.equal(Array.isArray(s.presets), true);
  assert.equal(s.presets.length, 2);
  assert.equal(s.presets[0].label, "Coffee");
  assert.equal(s.presets[0].amount_cents, 800);
  assert.equal(s.presets[0].category, "Food & Drink");
  assert.equal(s.presets[1].label, "Parking");
});

test("starter savings pots exist, with zero balances on a fresh database", async () => {
  const res = await api("/api/savings/pots");
  assert.equal(res.status, 200);
  assert.equal(res.json.currency, "MYR");
  assert.equal(res.json.currency_symbol, "RM");
  assert.equal(res.json.total_saved_cents, 0);
  assert.equal(res.json.month_saved_cents, 0);
  const names = res.json.pots.map((p) => p.name);
  assert.deepEqual(names, ["Emergency Fund", "General Savings"]);
  for (const pot of res.json.pots) {
    assert.equal(pot.saved_cents, 0);
    assert.equal(pot.deposit_count, 0);
    assert.equal(pot.target_cents, null);
    assert.match(pot.color, /^#[0-9A-Fa-f]{6}$/);
  }
});

test("widget summary on a fresh database returns zeros and an empty recent list", async () => {
  const res = await api("/api/widget/summary");
  assert.equal(res.status, 200);
  const s = res.json;
  assert.equal(s.currency, "RM");
  assert.equal(s.today_total_cents, 0);
  assert.equal(s.month_total_cents, 0);
  assert.equal(s.today_count, 0);
  assert.equal(s.daily_budget_cents, 5000);
  assert.equal(s.savings_total_cents, 0);
  assert.equal(s.savings_month_cents, 0);
  assert.deepEqual(s.recent, []);
  const todayKL = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date());
  assert.equal(s.date, todayKL);
});

test("POST /api/expenses validates input strictly", async () => {
  const cases = [
    [{}, /amount/i],
    [{ amount: 0 }, /greater than 0/i],
    [{ amount: -5 }, /positive|greater/i],
    [{ amount: "abc" }, /positive number/i],
    [{ amount: "12,50" }, /positive number/i],
    [{ amount: null }, /amount/i],
    [{ amount: true }, /positive number/i],
    [{ amount: 0.001 }, /too small/i],
    [{ amount: 12.5, category: 42 }, /category/i],
    [{ amount: 12.5, description: { text: "x" } }, /description/i],
    [{ amount: 12.5, currency: "RINGGIT" }, /currency/i],
    [{ amount: 12.5, spent_at: "not-a-date" }, /spent_at/i],
    [{ amount: 12.5, spent_at: "2026-02-31T10:00:00Z" }, /valid date/i],
    [{ amount: 12.5, spent_at: "2026-12-23T25:00:00+08:00" }, /valid date/i],
    [{ amount: 12.5, payment_method: 123 }, /payment_method/i],
  ];
  for (const [body, pattern] of cases) {
    const res = await api("/api/expenses", { method: "POST", body });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(res.json.error, pattern);
  }

  const malformed = await api("/api/expenses", { method: "POST", body: "{not json" });
  assert.equal(malformed.status, 400);
  const arrayBody = await api("/api/expenses", { method: "POST", body: "[]" });
  assert.equal(arrayBody.status, 400);

  // None of the invalid requests should have created rows.
  const list = await api("/api/expenses");
  assert.equal(list.json.total, 0);
});

test("POST /api/expenses creates an expense, normalizes amount to integer cents, and returns today's total", async () => {
  const before = await api("/api/widget/summary");

  const res = await api("/api/expenses", {
    method: "POST",
    body: {
      amount: 12.5,
      category: "Food & Drink",
      description: "  Nasi lemak + teh ais  ",
      spent_at: "2026-12-23T08:30:00+08:00",
    },
  });
  assert.equal(res.status, 201);
  const e = res.json;
  assert.match(e.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(e.amount_cents, 1250);
  assert.equal(e.currency, "MYR");
  assert.equal(e.description, "Nasi lemak + teh ais");
  assert.equal(e.category, "Food & Drink");
  assert.equal(e.payment_method, null);
  // +08:00 local time converted to UTC
  assert.equal(e.spent_at, "2026-12-23T00:30:00.000Z");
  assert.equal(e.created_at, e.updated_at);
  // spent_at is in the past relative to "today" (Dec 23, 2026 local), so only totals reflect current day
  assert.equal(e.today_count, before.json.today_count + 1);
  assert.equal(e.today_total_cents, before.json.today_total_cents + 1250);
  assert.equal(typeof e.today_total_cents, "number");

  // Decimal precision: classic float traps become exact integer cents.
  const decimalCases = [
    ["19.99", 1999],
    ["0.1", 10],
    ["0.01", 1],
    ["1234.56", 123456],
    ["12.50", 1250],
    [0.07, 7],
  ];
  for (const [amount, cents] of decimalCases) {
    const r = await api("/api/expenses", { method: "POST", body: { amount, description: "decimal test" } });
    assert.equal(r.status, 201, `amount ${amount} should be accepted`);
    assert.equal(r.json.amount_cents, cents, `amount ${amount} -> ${cents} cents`);
  }

  // Blank description defaults to category; blank category defaults to "Other"; description capped at 140 chars.
  const defaults = await api("/api/expenses", {
    method: "POST",
    body: { amount: 3, category: "Transport", description: "   " },
  });
  assert.equal(defaults.status, 201);
  assert.equal(defaults.json.description, "Transport");

  const other = await api("/api/expenses", { method: "POST", body: { amount: 4, description: "" } });
  assert.equal(other.json.category, "Other");
  assert.equal(other.json.description, "Other");

  const long = "x".repeat(200);
  const capped = await api("/api/expenses", {
    method: "POST",
    body: { amount: 5, category: "Shopping", description: long, payment_method: "  DuitNow QR  ", currency: "myr" },
  });
  assert.equal(capped.status, 201);
  assert.equal(capped.json.description.length, 140);
  assert.equal(capped.json.payment_method, "DuitNow QR");
  assert.equal(capped.json.currency, "MYR");

  // amount_cents is also accepted directly.
  const centsOnly = await api("/api/expenses", {
    method: "POST",
    body: { amount_cents: 777, category: "Other", description: "cents direct" },
  });
  assert.equal(centsOnly.status, 201);
  assert.equal(centsOnly.json.amount_cents, 777);
});

test("GET /api/expenses/:id, PATCH edits, and DELETE removes", async () => {
  const create = await api("/api/expenses", {
    method: "POST",
    body: { amount: 9.9, category: "Transport", description: "Grab to campus", spent_at: "2026-12-23T09:00:00+08:00" },
  });
  const id = create.json.id;

  const got = await api(`/api/expenses/${id}`);
  assert.equal(got.status, 200);
  assert.equal(got.json.id, id);

  const patched = await api(`/api/expenses/${id}`, {
    method: "PATCH",
    body: { amount: 11.0, description: "Grab to campus (surge)", category: "Transport", spent_at: "2026-12-23T09:15:00+08:00" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount_cents, 1100);
  assert.equal(patched.json.description, "Grab to campus (surge)");
  assert.equal(patched.json.spent_at, "2026-12-23T01:15:00.000Z");
  assert.ok(patched.json.updated_at >= create.json.updated_at);

  // Partial update: only payment_method
  const pm = await api(`/api/expenses/${id}`, { method: "PATCH", body: { payment_method: "Cash" } });
  assert.equal(pm.status, 200);
  assert.equal(pm.json.payment_method, "Cash");
  assert.equal(pm.json.description, "Grab to campus (surge)");
  assert.equal(pm.json.amount_cents, 1100);

  // Clearing optional payment_method
  const cleared = await api(`/api/expenses/${id}`, { method: "PATCH", body: { payment_method: null } });
  assert.equal(cleared.json.payment_method, null);

  // Invalid patches
  assert.equal((await api(`/api/expenses/${id}`, { method: "PATCH", body: {} })).status, 400);
  assert.equal((await api(`/api/expenses/${id}`, { method: "PATCH", body: { amount: -1 } })).status, 400);
  assert.equal((await api(`/api/expenses/${id}`, { method: "PATCH", body: { spent_at: "nope" } })).status, 400);
  assert.equal((await api("/api/expenses/does-not-exist", { method: "PATCH", body: { amount: 1 } })).status, 404);
  assert.equal((await api("/api/expenses/does-not-exist")).status, 404);

  const beforeDelete = await api("/api/widget/summary");
  const del = await api(`/api/expenses/${id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
  assert.equal(del.json.id, id);
  assert.equal(del.json.today_total_cents, beforeDelete.json.today_total_cents - 1100);

  assert.equal((await api(`/api/expenses/${id}`)).status, 404);
  assert.equal((await api(`/api/expenses/${id}`, { method: "DELETE" })).status, 404);
});

test("widget summary reflects today's total, count, month total, recent items and stays small + fast", async () => {
  const before = (await api("/api/widget/summary")).json;

  const create = await api("/api/expenses", {
    method: "POST",
    body: { amount: 12.5, category: "Food & Drink", description: "Nasi lemak + teh ais" },
  });
  assert.equal(create.status, 201);

  const res = await api("/api/widget/summary");
  assert.equal(res.status, 200);
  const s = res.json;

  assert.equal(s.today_total_cents, before.today_total_cents + 1250);
  assert.equal(s.today_count, before.today_count + 1);
  assert.equal(s.month_total_cents, before.month_total_cents + 1250);
  assert.equal(s.daily_budget_cents, 5000);
  assert.equal(s.currency, "RM");
  assert.equal(s.date, before.date);

  assert.ok(Array.isArray(s.recent));
  assert.ok(s.recent.length >= 1 && s.recent.length <= 3);
  const top = s.recent[0];
  assert.equal(top.description, "Nasi lemak + teh ais");
  assert.equal(top.category, "Food & Drink");
  assert.equal(top.amount_cents, 1250);
  assert.match(top.time, /^([01]\d|2[0-3]):[0-5]\d$/);
  assert.equal(top.is_today, true);

  // Payload target < 1 KB and latency < 300 ms.
  assert.ok(res.text.length < 1024, `widget payload too big: ${res.text.length} bytes`);
  assert.ok(res.ms < 300, `widget summary too slow: ${res.ms.toFixed(1)} ms`);

  // Recent is newest-first and capped at 3.
  for (let i = 0; i < 4; i += 1) {
    await api("/api/expenses", { method: "POST", body: { amount: 1 + i, category: "Other", description: `recent test ${i}` } });
  }
  const afterMany = (await api("/api/widget/summary")).json;
  assert.equal(afterMany.recent.length, 3);
  assert.deepEqual(afterMany.recent.map((r) => r.description), ["recent test 3", "recent test 2", "recent test 1"]);

  // Long descriptions are truncated in the widget payload, and even a worst-case
  // payload (3 long descriptions + long custom category names + large totals) stays < 1 KB.
  await api("/api/expenses", { method: "POST", body: { amount: 2, description: "L".repeat(140), category: "Other" } });
  const truncated = (await api("/api/widget/summary")).json;
  assert.ok(truncated.recent[0].description.length <= 48);
  const longCategory = "Custom Savings Category Name That Is Very Long";
  for (let i = 0; i < 3; i += 1) {
    await api("/api/expenses", {
      method: "POST",
      body: { amount: 999999999.99, description: "W".repeat(140), category: longCategory },
    });
  }
  const worst = await api("/api/widget/summary");
  assert.ok(worst.json.recent[0].category.length <= 24);
  assert.ok(worst.text.length < 1024, `worst-case widget payload too big: ${worst.text.length} bytes`);
  // Clean up the oversized test expenses so later widget checks stay tidy.
  const cleanup = await api("/api/expenses?limit=1000");
  for (const e of cleanup.json.expenses) {
    if (e.description.startsWith("W".repeat(20)) || e.description.startsWith("L".repeat(20))) {
      await api(`/api/expenses/${e.id}`, { method: "DELETE" });
    }
  }
  // Clean up the "recent test" rows too.
  const more = await api("/api/expenses?limit=1000");
  for (const e of more.json.expenses) {
    if (e.description.startsWith("recent test")) await api(`/api/expenses/${e.id}`, { method: "DELETE" });
  }
});

test("UTC+8 midnight boundaries: 00:30 KL Dec 1 is NOT counted on Nov 30; 23:59:59 KL Nov 30 is", async () => {
  // Isolated future month (2031-12) so other tests never interfere.
  const decFirstEarly = await api("/api/expenses", {
    method: "POST",
    body: {
      amount: 10,
      category: "Food & Drink",
      description: "midnight nasi lemak",
      // 2031-11-30T16:30:00Z == 2031-12-01 00:30 KL
      spent_at: "2031-11-30T16:30:00.000Z",
    },
  });
  assert.equal(decFirstEarly.status, 201);
  assert.equal(decFirstEarly.json.spent_at, "2031-11-30T16:30:00.000Z");

  const novLastLate = await api("/api/expenses", {
    method: "POST",
    body: {
      amount: 20,
      category: "Transport",
      description: "nov midnight grab",
      // 2031-11-30T15:59:59Z == 2031-11-30 23:59:59 KL
      spent_at: "2031-11-30T15:59:59.000Z",
    },
  });
  assert.equal(novLastLate.status, 201);

  // Naive local datetime (datetime-local input style) is interpreted in the configured timezone.
  const naive = await api("/api/expenses", {
    method: "POST",
    body: { amount: 5, category: "Food & Drink", description: "naive local", spent_at: "2031-12-01T00:15" },
  });
  assert.equal(naive.status, 201);
  assert.equal(naive.json.spent_at, "2031-11-30T16:15:00.000Z");

  const decBucket = await api("/api/expenses?date=2031-12-01");
  assert.equal(decBucket.status, 200);
  const decIds = decBucket.json.expenses.map((e) => e.id);
  assert.ok(decIds.includes(decFirstEarly.json.id));
  assert.ok(decIds.includes(naive.json.id));
  assert.ok(!decIds.includes(novLastLate.json.id));
  assert.equal(decBucket.json.expenses.reduce((sum, e) => sum + e.amount_cents, 0), 1500);

  const novBucket = await api("/api/expenses?date=2031-11-30");
  const novIds = novBucket.json.expenses.map((e) => e.id);
  assert.ok(novIds.includes(novLastLate.json.id));
  assert.ok(!novIds.includes(decFirstEarly.json.id));
  assert.equal(novBucket.json.expenses.reduce((sum, e) => sum + e.amount_cents, 0), 2000);

  const novMonth = await api("/api/expenses?month=2031-11");
  assert.deepEqual(novMonth.json.expenses.map((e) => e.id), [novLastLate.json.id]);
  const decMonth = await api("/api/expenses?month=2031-12&limit=1000");
  assert.ok(decMonth.json.expenses.some((e) => e.id === decFirstEarly.json.id));
  assert.ok(!decMonth.json.expenses.some((e) => e.id === novLastLate.json.id));

  // Invalid filter values are rejected.
  assert.equal((await api("/api/expenses?date=2031-02-30")).status, 400);
  assert.equal((await api("/api/expenses?month=2031-13")).status, 400);
  assert.equal((await api("/api/expenses?month=2031-1")).status, 400);
  assert.equal((await api("/api/expenses?limit=0")).status, 400);
  assert.equal((await api("/api/expenses?limit=abc")).status, 400);
  assert.equal((await api("/api/expenses?offset=-1")).status, 400);
});

test("timezone setting is honored for naive timestamps and day filters (DST zone too)", async () => {
  const setTz = await api("/api/settings", { method: "PATCH", body: { timezone: "America/New_York" } });
  assert.equal(setTz.status, 200);
  assert.equal(setTz.json.timezone, "America/New_York");

  // 2031-07-04 23:30 in New York (EDT, UTC-4) == 2031-07-05T03:30:00Z
  const created = await api("/api/expenses", {
    method: "POST",
    body: { amount: 7.25, category: "Entertainment & Social", description: "July 4th fireworks", spent_at: "2031-07-04T23:30" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.spent_at, "2031-07-05T03:30:00.000Z");

  // Same instant queried by local date must stay on July 4 in New York...
  const nyDay = await api("/api/expenses?date=2031-07-04&limit=1000");
  assert.ok(nyDay.json.expenses.some((e) => e.id === created.json.id));
  // ...but the month filter for July in New York includes it, and UTC would not be used.
  const nyMonth = await api("/api/expenses?month=2031-07&limit=1000");
  assert.ok(nyMonth.json.expenses.some((e) => e.id === created.json.id));

  // Switch back to KL: the same record is now July 5 11:30 local and must drop out of July 4.
  const backToKL = await api("/api/settings", { method: "PATCH", body: { timezone: "Asia/Kuala_Lumpur" } });
  assert.equal(backToKL.status, 200);
  const klDay = await api("/api/expenses?date=2031-07-04&limit=1000");
  assert.ok(!klDay.json.expenses.some((e) => e.id === created.json.id));
  const klDay5 = await api("/api/expenses?date=2031-07-05&limit=1000");
  assert.ok(klDay5.json.expenses.some((e) => e.id === created.json.id));

  // Clean up this test's record to keep other buckets tidy.
  await api(`/api/expenses/${created.json.id}`, { method: "DELETE" });
});

test("list filters: category, description search with escaped wildcards, pagination", async () => {
  // Isolated far-future month 2032-05.
  const seed = [
    { amount: 1, category: "Food & Drink", description: "100% arabica coffee", spent_at: "2032-05-01T10:00:00+08:00" },
    { amount: 2, category: "Food & Drink", description: "kaya toast set", spent_at: "2032-05-02T10:00:00+08:00" },
    { amount: 3, category: "Transport", description: "LRT fare_week pass", spent_at: "2032-05-03T10:00:00+08:00" },
  ];
  const ids = [];
  for (const body of seed) {
    const r = await api("/api/expenses", { method: "POST", body });
    assert.equal(r.status, 201);
    ids.push(r.json.id);
  }

  const all = await api("/api/expenses?month=2032-05&limit=1000");
  assert.equal(all.json.total, 3);
  assert.equal(all.json.expenses.length, 3);
  // Newest spent_at first.
  assert.deepEqual(all.json.expenses.map((e) => e.id), [ids[2], ids[1], ids[0]]);

  const byCat = await api("/api/expenses?month=2032-05&category=Food%20%26%20Drink");
  assert.equal(byCat.json.total, 2);
  assert.ok(byCat.json.expenses.every((e) => e.category === "Food & Drink"));

  const search = await api("/api/expenses?month=2032-05&q=coffee");
  assert.equal(search.json.total, 1);
  assert.equal(search.json.expenses[0].id, ids[0]);
  // Search is case-insensitive for ASCII.
  assert.equal((await api("/api/expenses?month=2032-05&q=COFFEE")).json.total, 1);

  // LIKE wildcards in q are treated literally.
  const pct = await api("/api/expenses?month=2032-05&q=" + encodeURIComponent("%"));
  assert.equal(pct.json.total, 1);
  assert.equal(pct.json.expenses[0].id, ids[0]);
  const underscore = await api("/api/expenses?month=2032-05&q=" + encodeURIComponent("fare_week"));
  assert.equal(underscore.json.total, 1);
  assert.equal(underscore.json.expenses[0].id, ids[2]);
  const wildcardOnly = await api("/api/expenses?month=2032-05&q=" + encodeURIComponent("_"));
  assert.equal(wildcardOnly.json.total, 1);

  const page1 = await api("/api/expenses?month=2032-05&limit=2&offset=0");
  assert.equal(page1.json.total, 3);
  assert.equal(page1.json.expenses.length, 2);
  const page2 = await api("/api/expenses?month=2032-05&limit=2&offset=2");
  assert.equal(page2.json.expenses.length, 1);
  assert.equal(page2.json.expenses[0].id, ids[0]);

  const range = await api("/api/expenses?from=2032-05-02&to=2032-05-02");
  assert.equal(range.json.total, 1);
  assert.equal(range.json.expenses[0].id, ids[1]);
});

test("settings PATCH validates and persists budgets, currency, categories, timezone", async () => {
  const patched = await api("/api/settings", {
    method: "PATCH",
    body: {
      daily_budget_cents: 6000,
      monthly_budget_cents: 180000,
      currency: "SGD",
      categories: [
        { name: "Food & Drink", emoji: "🍜", color: "#F97316" },
        { name: "Transport", emoji: "🚌", color: "#3b82f6" },
      ],
    },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.daily_budget_cents, 6000);
  assert.equal(patched.json.monthly_budget_cents, 180000);
  assert.equal(patched.json.currency, "SGD");
  assert.equal(patched.json.categories.length, 2);

  const widget = await api("/api/widget/summary");
  assert.equal(widget.json.daily_budget_cents, 6000);
  assert.equal(widget.json.month_budget_cents, 180000);
  assert.equal(widget.json.currency, "S$");

  // Invalid settings payloads are rejected with 400 and leave settings unchanged.
  const badPayloads = [
    { daily_budget_cents: -1 },
    { daily_budget_cents: 12.5 },
    { daily_budget_cents: "5000" },
    { monthly_budget_cents: -100 },
    { currency: "RM" },
    { currency: 123 },
    { timezone: "+08:00" },
    { timezone: "Mars/Olympus_Mons" },
    { categories: [] },
    { categories: "Food" },
    { categories: [{ name: "" }] },
    { categories: [{ name: "A" }, { name: "a" }] },
    {},
  ];
  for (const body of badPayloads) {
    const r = await api("/api/settings", { method: "PATCH", body });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  const still = (await api("/api/settings")).json;
  assert.equal(still.daily_budget_cents, 6000);
  assert.equal(still.currency, "SGD");

  // Restore PRD defaults for remaining tests (categories omitted -> preserved, then re-sent explicitly).
  await api("/api/settings", {
    method: "PATCH",
    body: { daily_budget_cents: 5000, monthly_budget_cents: 150000, currency: "MYR", timezone: "Asia/Kuala_Lumpur" },
  });
  const defaults = [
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
  const final = await api("/api/settings", { method: "PATCH", body: { categories: defaults } });
  assert.equal(final.status, 200);
  assert.equal(final.json.categories.length, 9);
});

test("CSV export returns a clean downloadable file with timezone-local columns", async () => {
  const res = await api("/api/expenses/export.csv?month=2032-05");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/csv/);
  assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="exptrack-2032-05\.csv"/);

  // Header + 3 rows for 2032-05, CRLF line endings.
  const lines = res.text.trimEnd().split("\r\n");
  assert.equal(lines.length, 4);
  assert.equal(
    lines[0],
    "id,spent_at_utc,spent_at_local,date_local,time_local,amount,amount_cents,currency,category,description,payment_method,created_at,updated_at,original_amount,original_amount_cents,original_currency,exchange_rate",
  );
  assert.match(lines[1], /,2032-05-01T02:00:00\.000Z,2032-05-01 10:00:00,2032-05-01,10:00,1\.00,100,MYR,Food & Drink,100% arabica coffee,/);
  assert.match(lines[3], /LRT fare_week pass/);

  // Alias route, no-month export (all rows), and 401 without auth.
  const alias = await api("/api/export.csv?month=2032-05");
  assert.equal(alias.status, 200);
  assert.equal(alias.text, res.text);

  const all = await api("/api/export.csv");
  assert.equal(all.status, 200);
  assert.ok(all.text.split("\r\n").length > 4);
  assert.equal((await api("/api/export.csv", { token: null })).status, 401);
  assert.equal((await api("/api/export.csv?month=2032-13")).status, 400);
});

test("CSV export escapes commas, quotes and newlines safely", async () => {
  const cr = await api("/api/expenses", {
    method: "POST",
    body: {
      amount: 4.5,
      category: "Other",
      description: 'Mee goreng, "extra" telur\nwith sambal',
      spent_at: "2032-06-01T12:00:00+08:00",
    },
  });
  assert.equal(cr.status, 201);

  const res = await api("/api/expenses/export.csv?month=2032-06");
  assert.equal(res.status, 200);
  assert.ok(res.text.includes('"Mee goreng, ""extra"" telur\nwith sambal"'));
});

test("savings pots: CRUD, goals, duplicate/invalid handling, and rename-safe totals", async () => {
  // Create with target.
  const created = await api("/api/savings/pots", {
    method: "POST",
    body: { name: "  ASB   Fund ", emoji: "📈", color: "#0EA5E9", target_cents: 500000 },
  });
  assert.equal(created.status, 201);
  const pot = created.json;
  assert.match(pot.id, /^[0-9a-f-]{36}$/i);
  assert.equal(pot.name, "ASB Fund");
  assert.equal(pot.emoji, "📈");
  assert.equal(pot.color, "#0EA5E9");
  assert.equal(pot.target_cents, 500000);
  assert.equal(pot.saved_cents, 0);
  assert.equal(pot.deposit_count, 0);

  // Default emoji/color/target when omitted.
  const auto = await api("/api/savings/pots", { method: "POST", body: { name: "Travel Fund" } });
  assert.equal(auto.status, 201);
  assert.equal(auto.json.emoji, "🏦");
  assert.match(auto.json.color, /^#[0-9A-Fa-f]{6}$/);
  assert.equal(auto.json.target_cents, null);

  // Duplicate names are case-insensitive.
  assert.equal((await api("/api/savings/pots", { method: "POST", body: { name: "asb fund" } })).status, 409);

  // Invalid pot payloads.
  for (const [body, pattern] of [
    [{}, /name/i],
    [{ name: "   " }, /name/i],
    [{ name: 42 }, /name/i],
    [{ name: "Bad Color", color: "blue" }, /color/i],
    [{ name: "Bad Emoji", emoji: 123 }, /emoji/i],
    [{ name: "Bad Target 1", target_cents: 0 }, /target_cents/i],
    [{ name: "Bad Target 2", target_cents: -100 }, /target_cents/i],
    [{ name: "Bad Target 3", target_cents: 12.5 }, /target_cents/i],
  ]) {
    const r = await api("/api/savings/pots", { method: "POST", body });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(r.json.error, pattern);
  }

  // Patch emoji/color/name/target.
  const patched = await api(`/api/savings/pots/${pot.id}`, {
    method: "PATCH",
    body: { name: "ASB", emoji: "🏦", color: "#10b981", target_cents: 600000 },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.name, "ASB");
  assert.equal(patched.json.emoji, "🏦");
  assert.equal(patched.json.color, "#10b981");
  assert.equal(patched.json.target_cents, 600000);

  // Clearing the target with null.
  const cleared = await api(`/api/savings/pots/${pot.id}`, { method: "PATCH", body: { target_cents: null } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.target_cents, null);
  const setAgain = await api(`/api/savings/pots/${pot.id}`, { method: "PATCH", body: { target_cents: 500000 } });
  assert.equal(setAgain.status, 200);

  // Duplicate rename, invalid patch, missing pot.
  const dup = await api(`/api/savings/pots/${pot.id}`, { method: "PATCH", body: { name: "travel fund" } });
  assert.equal(dup.status, 409);
  assert.equal((await api(`/api/savings/pots/${pot.id}`, { method: "PATCH", body: {} })).status, 400);
  assert.equal((await api(`/api/savings/pots/${pot.id}`, { method: "PATCH", body: { color: "red" } })).status, 400);
  assert.equal((await api("/api/savings/pots/does-not-exist", { method: "PATCH", body: { name: "X" } })).status, 404);
  assert.equal((await api("/api/savings/pots/does-not-exist")).status, 404);

  // GET returns aggregates.
  const got = await api(`/api/savings/pots/${pot.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.json.name, "ASB");
  assert.equal(got.json.saved_cents, 0);

  // Deleting an empty pot works; missing pot returns 404.
  const del = await api(`/api/savings/pots/${auto.json.id}`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, true);
  assert.equal(del.json.deposits_deleted, 0);
  assert.equal((await api(`/api/savings/pots/${auto.json.id}`, { method: "DELETE" })).status, 404);
});

test("savings deposits: typed/new pots, validation, listing, editing, totals, and deletion", async () => {
  const potsBefore = (await api("/api/savings/pots")).json;
  const asb = potsBefore.pots.find((p) => p.name === "ASB");
  assert.ok(asb, "ASB pot should exist from the previous test");

  // Invalid deposit payloads.
  for (const [body, pattern] of [
    [{ pot_id: asb.id }, /amount/i],
    [{ amount: 10 }, /pot/i],
    [{ amount: 0, pot_id: asb.id }, /greater than 0/i],
    [{ amount: 10, pot: "   " }, /pot name/i],
    [{ amount: 10, pot: "X", note: 42 }, /note/i],
    [{ amount: 10, pot_id: asb.id, deposited_at: "not-a-date" }, /deposited_at/i],
    [{ amount: 10, pot_id: asb.id, deposited_at: "2032-02-31T10:00" }, /valid date/i],
  ]) {
    const r = await api("/api/savings/deposits", { method: "POST", body });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.match(r.json.error, pattern);
  }
  assert.equal((await api("/api/savings/deposits", { method: "POST", body: { amount: 10, pot_id: "nope" } })).status, 404);

  // Deposit into an existing pot by id (with note normalization + explicit +08:00 time).
  const first = await api("/api/savings/deposits", {
    method: "POST",
    body: {
      amount: 250.5,
      pot_id: asb.id,
      note: "  Monthly top-up  ",
      deposited_at: "2032-07-10T09:30:00+08:00",
    },
  });
  assert.equal(first.status, 201);
  const d1 = first.json;
  assert.match(d1.id, /^[0-9a-f-]{36}$/i);
  assert.equal(d1.pot_id, asb.id);
  assert.equal(d1.pot_name, "ASB");
  assert.equal(d1.pot_emoji, "🏦");
  assert.equal(d1.amount_cents, 25050);
  assert.equal(d1.currency, "MYR");
  assert.equal(d1.note, "Monthly top-up");
  assert.equal(d1.deposited_at, "2032-07-10T01:30:00.000Z");
  assert.equal(d1.pot_saved_cents, 25050);
  assert.equal(d1.total_saved_cents, 25050);

  // Deposit by typing a brand-new pot name — the pot is created automatically.
  const travel = await api("/api/savings/deposits", {
    method: "POST",
    body: { amount: "100", pot: "  Travel   Fund ", deposited_at: "2032-07-11T12:00" },
  });
  assert.equal(travel.status, 201);
  assert.equal(travel.json.pot_name, "Travel Fund");
  assert.equal(travel.json.pot_emoji, "🏦");
  assert.equal(travel.json.note, null);
  // Naive datetime interpreted in the configured timezone (Asia/Kuala_Lumpur, UTC+8).
  assert.equal(travel.json.deposited_at, "2032-07-11T04:00:00.000Z");
  assert.equal(travel.json.total_saved_cents, 35050);

  // Typing a name that matches an existing pot (case-insensitive) reuses it.
  const second = await api("/api/savings/deposits", {
    method: "POST",
    body: { amount_cents: 4950, pot: "asb", note: "Bonus", deposited_at: "2032-07-12T10:00:00+08:00" },
  });
  assert.equal(second.status, 201);
  assert.equal(second.json.pot_id, asb.id);
  assert.equal(second.json.pot_saved_cents, 30000);
  assert.equal(second.json.total_saved_cents, 40000);

  // No duplicate pot was created by the typed name.
  const pots = (await api("/api/savings/pots")).json;
  assert.equal(pots.pots.filter((p) => p.name.toLowerCase() === "asb").length, 1);
  const travelPot = pots.pots.find((p) => p.name === "Travel Fund");
  assert.ok(travelPot);
  assert.equal(travelPot.saved_cents, 10000);
  assert.equal(travelPot.deposit_count, 1);
  assert.equal(pots.total_saved_cents, 40000);
  const asbPot = pots.pots.find((p) => p.id === asb.id);
  assert.equal(asbPot.saved_cents, 30000);
  assert.equal(asbPot.deposit_count, 2);

  // Current-month deposit updates month_saved_cents (deposit without deposited_at = now).
  const current = await api("/api/savings/deposits", {
    method: "POST",
    body: { amount: 123.45, pot_id: travelPot.id, note: "This month" },
  });
  assert.equal(current.status, 201);
  assert.equal(current.json.total_saved_cents, 52345);
  const widget = (await api("/api/widget/summary")).json;
  assert.equal(widget.savings_total_cents, 52345);
  assert.equal(widget.savings_month_cents, 12345);

  // List July 2032: newest first, totals and filter support.
  const july = await api("/api/savings/deposits?month=2032-07&limit=100");
  assert.equal(july.status, 200);
  assert.equal(july.json.total, 3);
  assert.equal(july.json.total_cents, 40000);
  assert.deepEqual(
    july.json.deposits.map((d) => d.id),
    [second.json.id, travel.json.id, d1.id],
  );
  assert.equal(july.json.currency, "MYR");
  assert.equal(july.json.currency_symbol, "RM");

  const asbJuly = await api(`/api/savings/deposits?month=2032-07&pot_id=${encodeURIComponent(asb.id)}`);
  assert.equal(asbJuly.json.total, 2);
  assert.equal(asbJuly.json.total_cents, 30000);

  const page = await api("/api/savings/deposits?month=2032-07&limit=1&offset=1");
  assert.equal(page.json.deposits.length, 1);
  assert.equal(page.json.deposits[0].id, travel.json.id);
  assert.equal(page.json.total, 3);

  // Invalid list filters.
  assert.equal((await api("/api/savings/deposits?month=2032-13")).status, 400);
  assert.equal((await api("/api/savings/deposits?from=2032-02-31")).status, 400);
  assert.equal((await api("/api/savings/deposits?limit=0")).status, 400);
  assert.equal((await api("/api/savings/deposits?offset=-1")).status, 400);

  // CSV export for savings deposits.
  const csv = await api("/api/savings/deposits/export.csv?month=2032-07");
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
  assert.match(csv.headers.get("content-disposition") ?? "", /attachment; filename="exptrack-savings-2032-07\.csv"/);
  const csvLines = csv.text.trimEnd().split("\r\n");
  assert.equal(csvLines.length, 4);
  assert.equal(
    csvLines[0],
    "id,pot_id,pot_name,deposited_at_utc,deposited_at_local,date_local,time_local,amount,amount_cents,currency,note,created_at,updated_at",
  );
  assert.match(csvLines[1], /,ASB,2032-07-10T01:30:00\.000Z,2032-07-10 09:30:00,2032-07-10,09:30,250\.50,25050,MYR,Monthly top-up,/);
  assert.equal((await api("/api/savings/export.csv?month=2032-07")).text, csv.text);
  assert.match((await api("/api/savings/export.csv")).headers.get("content-disposition") ?? "", /exptrack-savings\.csv/);
  assert.equal((await api("/api/savings/deposits/export.csv?month=2032-13")).status, 400);

  // GET single deposit + 404.
  assert.equal((await api(`/api/savings/deposits/${d1.id}`)).json.note, "Monthly top-up");
  assert.equal((await api("/api/savings/deposits/does-not-exist")).status, 404);

  // PATCH: amount, note clear, pot change, deposited_at; totals follow.
  const patched = await api(`/api/savings/deposits/${travel.json.id}`, {
    method: "PATCH",
    body: { amount: 150, pot: "ASB", note: null, deposited_at: "2032-07-13T08:00" },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.amount_cents, 15000);
  assert.equal(patched.json.pot_id, asb.id);
  assert.equal(patched.json.pot_name, "ASB");
  assert.equal(patched.json.note, null);
  assert.equal(patched.json.deposited_at, "2032-07-13T00:00:00.000Z");
  assert.equal(patched.json.pot_saved_cents, 45000);
  assert.equal(patched.json.total_saved_cents, 57345);
  const travelAfter = (await api(`/api/savings/pots/${travelPot.id}`)).json;
  assert.equal(travelAfter.saved_cents, 12345);
  assert.equal(travelAfter.deposit_count, 1);

  // Invalid PATCH payloads.
  assert.equal((await api(`/api/savings/deposits/${d1.id}`, { method: "PATCH", body: {} })).status, 400);
  assert.equal((await api(`/api/savings/deposits/${d1.id}`, { method: "PATCH", body: { amount: -1 } })).status, 400);
  assert.equal((await api(`/api/savings/deposits/${d1.id}`, { method: "PATCH", body: { deposited_at: "nope" } })).status, 400);
  assert.equal((await api(`/api/savings/deposits/${d1.id}`, { method: "PATCH", body: { pot_id: "nope" } })).status, 404);
  assert.equal((await api("/api/savings/deposits/nope", { method: "PATCH", body: { amount: 1 } })).status, 404);

  // Renaming a pot is reflected on all joined deposits immediately.
  const renamed = await api(`/api/savings/pots/${asb.id}`, { method: "PATCH", body: { name: "ASB Savings" } });
  assert.equal(renamed.status, 200);
  const afterRename = await api(`/api/savings/deposits/${d1.id}`);
  assert.equal(afterRename.json.pot_name, "ASB Savings");

  // DELETE deposit updates pot + overall totals.
  const delDep = await api(`/api/savings/deposits/${d1.id}`, { method: "DELETE" });
  assert.equal(delDep.status, 200);
  assert.equal(delDep.json.deleted, true);
  assert.equal(delDep.json.pot_saved_cents, 19950);
  assert.equal(delDep.json.total_saved_cents, 32295);
  assert.equal((await api(`/api/savings/deposits/${d1.id}`, { method: "DELETE" })).status, 404);

  // DELETE pot cascades its deposits and reports what was removed.
  const delPot = await api(`/api/savings/pots/${asb.id}`, { method: "DELETE" });
  assert.equal(delPot.status, 200);
  assert.equal(delPot.json.deleted, true);
  assert.equal(delPot.json.deposits_deleted, 2);
  assert.equal(delPot.json.amount_deleted_cents, 19950);
  assert.equal(delPot.json.total_saved_cents, 12345);
  const afterCascade = await api("/api/savings/deposits?limit=1000");
  assert.equal(afterCascade.json.deposits.every((d) => d.pot_id !== asb.id), true);

  // Clean up remaining Travel Fund pot (and its current-month deposit).
  const delTravel = await api(`/api/savings/pots/${travelPot.id}`, { method: "DELETE" });
  assert.equal(delTravel.status, 200);
  assert.equal(delTravel.json.total_saved_cents, 0);
  const finalWidget = (await api("/api/widget/summary")).json;
  assert.equal(finalWidget.savings_total_cents, 0);
  assert.equal(finalWidget.savings_month_cents, 0);
});

test("settings: editable presets and category renames update historical expenses atomically", async () => {
  // Presets validation and round-trip.
  const patchedPresets = await api("/api/settings", {
    method: "PATCH",
    body: {
      presets: [
        { label: "  Kopi ", emoji: "☕", amount_cents: 450, category: "Food & Drink" },
        { label: "Toll", amount_cents: 250, category: "Transport" },
      ],
    },
  });
  assert.equal(patchedPresets.status, 200);
  assert.equal(patchedPresets.json.presets.length, 2);
  assert.equal(patchedPresets.json.presets[0].label, "Kopi");
  assert.equal(patchedPresets.json.presets[0].amount_cents, 450);
  assert.equal(patchedPresets.json.presets[1].emoji, "⚡");
  assert.equal((await api("/api/settings")).json.presets[0].label, "Kopi");

  for (const body of [
    { presets: "Coffee" },
    { presets: [{}] },
    { presets: [{ label: "", amount_cents: 100 }] },
    { presets: [{ label: "X", amount_cents: 0 }] },
    { presets: [{ label: "X", amount_cents: 1.5 }] },
    { presets: [{ label: "X", amount_cents: "100" }] },
    { presets: [{ label: "X", amount_cents: 100, category: 5 }] },
    { presets: Array.from({ length: 21 }, (_, i) => ({ label: `P${i}`, amount_cents: 100 })) },
  ]) {
    const r = await api("/api/settings", { method: "PATCH", body });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  // An empty preset list is valid (user removed all quick presets).
  const none = await api("/api/settings", { method: "PATCH", body: { presets: [] } });
  assert.equal(none.status, 200);
  assert.deepEqual(none.json.presets, []);

  // Category rename moves historical expense rows too.
  const spentAt = "2032-08-01T10:00:00+08:00";
  const food = await api("/api/expenses", {
    method: "POST",
    body: { amount: 12.5, category: "Food & Drink", description: "rename me", spent_at: spentAt },
  });
  const transport = await api("/api/expenses", {
    method: "POST",
    body: { amount: 5, category: "Transport", description: "move me", spent_at: spentAt },
  });
  assert.equal(food.status, 201);
  assert.equal(transport.status, 201);

  const renamed = await api("/api/settings", {
    method: "PATCH",
    body: {
      categories: [
        { name: "Food", emoji: "🍜", color: "#F97316" },
        { name: "Travel", emoji: "🚌", color: "#3B82F6" },
        { name: "Other", emoji: "📦", color: "#9CA3AF" },
      ],
      category_renames: [
        { from: "Food & Drink", to: "Food" },
        { from: "Transport", to: "Travel" },
      ],
    },
  });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.json.categories.map((c) => c.name), ["Food", "Travel", "Other"]);
  assert.equal((await api(`/api/expenses/${food.json.id}`)).json.category, "Food");
  assert.equal((await api(`/api/expenses/${transport.json.id}`)).json.category, "Travel");
  // Updated_at changed on renamed rows.
  assert.ok((await api(`/api/expenses/${food.json.id}`)).json.updated_at >= food.json.updated_at);

  // Swapping two category names must not merge rows into one bucket.
  await api("/api/settings", {
    method: "PATCH",
    body: {
      categories: [
        { name: "Food", emoji: "🍜", color: "#F97316" },
        { name: "Travel", emoji: "🚌", color: "#3B82F6" },
      ],
    },
  });
  const a = await api("/api/expenses", {
    method: "POST",
    body: { amount: 1, category: "Food", description: "A", spent_at: "2032-08-02T10:00:00+08:00" },
  });
  const b = await api("/api/expenses", {
    method: "POST",
    body: { amount: 2, category: "Travel", description: "B", spent_at: "2032-08-02T10:00:00+08:00" },
  });
  const swapped = await api("/api/settings", {
    method: "PATCH",
    body: {
      categories: [
        { name: "Travel", emoji: "🚌", color: "#3B82F6" },
        { name: "Food", emoji: "🍜", color: "#F97316" },
      ],
      category_renames: [
        { from: "Food", to: "Travel" },
        { from: "Travel", to: "Food" },
      ],
    },
  });
  assert.equal(swapped.status, 200);
  assert.equal((await api(`/api/expenses/${food.json.id}`)).json.category, "Travel"); // Food -> Travel
  assert.equal((await api(`/api/expenses/${transport.json.id}`)).json.category, "Food"); // Travel -> Food
  assert.equal((await api(`/api/expenses/${a.json.id}`)).json.category, "Travel");
  assert.equal((await api(`/api/expenses/${b.json.id}`)).json.category, "Food");

  // Invalid rename payloads.
  for (const body of [
    { category_renames: "Food" },
    { category_renames: [{}] },
    { category_renames: [{ from: "Food", to: "" }] },
    { category_renames: [{ from: "Food", to: "Food" }] }, // no-op only -> nothing to update
    { category_renames: [42] },
  ]) {
    const r = await api("/api/settings", { method: "PATCH", body });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  // Clean up this test's expenses and restore PRD defaults.
  for (const id of [food.json.id, transport.json.id, a.json.id, b.json.id]) {
    await api(`/api/expenses/${id}`, { method: "DELETE" });
  }
  const defaults = [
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
  const restored = await api("/api/settings", {
    method: "PATCH",
    body: {
      categories: defaults,
      presets: [
        { label: "Coffee", emoji: "☕", amount_cents: 800, category: "Food & Drink" },
        { label: "Parking", emoji: "🅿️", amount_cents: 300, category: "Transport" },
      ],
    },
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.categories.length, 9);
  assert.equal(restored.json.presets.length, 2);
});

test("multi-currency expenses: FX endpoint validation, SAR conversion, editing, and CSV export", async () => {
  // FX auth & validation
  assert.equal((await api("/api/fx?from=SAR", { token: null })).status, 401);
  assert.equal((await api("/api/fx")).status, 400);
  assert.equal((await api("/api/fx?from=RIYAL")).status, 400);
  assert.equal((await api("/api/fx?from=SAR&to=RM")).status, 400);

  // Identity conversion needs no external network
  const identity = await api("/api/fx?from=myr&to=MYR");
  assert.equal(identity.status, 200);
  assert.equal(identity.json.from, "MYR");
  assert.equal(identity.json.to, "MYR");
  assert.equal(identity.json.rate, 1);
  assert.equal(identity.json.source, "identity");

  // Validation errors for bad exchange_rate or original_currency
  for (const badBody of [
    { original_amount: 50, original_currency: "RIYAL", exchange_rate: 1.12 },
    { original_amount: 50, original_currency: "SAR", exchange_rate: 0 },
    { original_amount: 50, original_currency: "SAR", exchange_rate: -1.1 },
    { original_amount: 50, original_currency: "SAR", exchange_rate: "abc" },
  ]) {
    const r = await api("/api/expenses", { method: "POST", body: badBody });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(badBody)}`);
  }

  // Create SAR expense via PWA shape (original_amount + original_currency + exchange_rate)
  const sar1 = await api("/api/expenses", {
    method: "POST",
    body: {
      original_amount: 50,
      original_currency: "sar",
      exchange_rate: 1.12,
      category: "Food & Drink",
      description: "AlBaik meal",
      spent_at: "2032-08-01T12:00:00+08:00",
    },
  });
  assert.equal(sar1.status, 201, sar1.text);
  assert.equal(sar1.json.currency, "MYR");
  assert.equal(sar1.json.amount_cents, 5600);
  assert.equal(sar1.json.original_currency, "SAR");
  assert.equal(sar1.json.original_amount_cents, 5000);
  assert.equal(sar1.json.exchange_rate, 1.12);

  // Create SAR expense via Shortcut shape (amount + currency + exchange_rate)
  const sar2 = await api("/api/expenses", {
    method: "POST",
    body: {
      amount: 25,
      currency: "SAR",
      exchange_rate: 1.12,
      category: "Transport",
      description: "Haram taxi",
      spent_at: "2032-08-01T14:00:00+08:00",
    },
  });
  assert.equal(sar2.status, 201, sar2.text);
  assert.equal(sar2.json.currency, "MYR");
  assert.equal(sar2.json.amount_cents, 2800);
  assert.equal(sar2.json.original_currency, "SAR");
  assert.equal(sar2.json.original_amount_cents, 2500);

  // CSV includes original currency columns
  const csv = await api("/api/export.csv?month=2032-08");
  assert.equal(csv.status, 200);
  const csvLines = csv.text.trimEnd().split("\r\n");
  assert.equal(csvLines.length, 3);
  assert.match(csvLines[1], /,56\.00,5600,MYR,Food & Drink,AlBaik meal,.*,50\.00,5000,SAR,1\.12$/);

  // PATCH original_amount recalculates base MYR using existing rate
  const patched1 = await api(`/api/expenses/${sar1.json.id}`, {
    method: "PATCH",
    body: { original_amount: 60 },
  });
  assert.equal(patched1.status, 200, patched1.text);
  assert.equal(patched1.json.original_amount_cents, 6000);
  assert.equal(patched1.json.original_currency, "SAR");
  assert.equal(patched1.json.amount_cents, 6720);

  // PATCH back to base MYR clears original_* metadata
  const patched2 = await api(`/api/expenses/${sar1.json.id}`, {
    method: "PATCH",
    body: { amount: 15, original_currency: null },
  });
  assert.equal(patched2.status, 200, patched2.text);
  assert.equal(patched2.json.currency, "MYR");
  assert.equal(patched2.json.amount_cents, 1500);
  assert.equal(patched2.json.original_currency, null);
  assert.equal(patched2.json.original_amount_cents, null);
  assert.equal(patched2.json.exchange_rate, null);

  // Clean up test expenses
  await api(`/api/expenses/${sar1.json.id}`, { method: "DELETE" });
  await api(`/api/expenses/${sar2.json.id}`, { method: "DELETE" });
});

test("unknown routes return 404 JSON and wrong methods return 405", async () => {
  const notFound = await api("/api/does-not-exist");
  assert.equal(notFound.status, 404);
  assert.match(notFound.json.error, /No route/);

  const wrongMethod = await api("/api/settings", { method: "DELETE" });
  assert.equal(wrongMethod.status, 405);
  assert.match(wrongMethod.json.error, /Method not allowed/);

  const wrongMethod2 = await api("/api/expenses", { method: "PUT", body: {} });
  assert.equal(wrongMethod2.status, 405);
});
