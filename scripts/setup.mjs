#!/usr/bin/env node
/**
 * ExpTrack setup: creates missing env files and keeps local dev secrets in sync.
 * - root .env                (gitignored)  -> PERSONAL_API_KEY, ports, VITE_API_BASE_URL
 * - worker/.dev.vars         (gitignored)  -> PERSONAL_API_KEY for `wrangler dev`
 * - pwa/.env                 (gitignored)  -> VITE_API_BASE_URL
 * - pwa/.env.development     (gitignored)  -> VITE_DEV_API_KEY (dev server only!)
 *
 * On a fresh checkout (no worker/.wrangler/state yet) it also applies the local
 * D1 migrations so `npm run dev` works immediately. Pass `--migrate` to force a
 * migration check, or `--no-migrate` to skip it. Safe to re-run: existing files
 * are preserved, only missing/stale values are filled in.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLACEHOLDER = /replace_with|^<|^$/;

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

function ensureFile(relPath, build) {
  const full = join(root, relPath);
  const existed = existsSync(full);
  const current = existed ? parseEnv(readFileSync(full, "utf8")) : {};
  const { env, changed } = build({ ...current });
  if (!existed || changed) {
    const body = Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n");
    writeFileSync(full, `${body}\n`, { mode: 0o600 });
  }
  return { full, env, created: !existed, changed: existed && changed };
}

const rootEnv = ensureFile(".env", (env) => {
  let changed = false;
  if (!env.PERSONAL_API_KEY || PLACEHOLDER.test(env.PERSONAL_API_KEY)) {
    env.PERSONAL_API_KEY = randomBytes(32).toString("hex");
    changed = true;
  }
  env.API_PORT ||= "8787";
  env.PWA_PORT ||= "5173";
  env.VITE_API_BASE_URL ||= `http://localhost:${env.API_PORT}`;
  const exampleKeys = ["PERSONAL_API_KEY", "API_PORT", "PWA_PORT", "VITE_API_BASE_URL"];
  for (const k of exampleKeys) if (!(k in env)) changed = true;
  return { env: pick(env, exampleKeys), changed };
});

function pick(obj, keys) {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

const apiKey = rootEnv.env.PERSONAL_API_KEY;
const apiBase = rootEnv.env.VITE_API_BASE_URL;

const devVars = ensureFile("worker/.dev.vars", (env) => {
  const changed = env.PERSONAL_API_KEY !== apiKey;
  return { env: { PERSONAL_API_KEY: apiKey }, changed };
});

const pwaEnv = ensureFile("pwa/.env", (env) => {
  const changed = env.VITE_API_BASE_URL !== apiBase;
  return { env: { VITE_API_BASE_URL: apiBase }, changed };
});

const pwaDevEnv = ensureFile("pwa/.env.development", (env) => {
  const changed = env.VITE_DEV_API_KEY !== apiKey;
  return { env: { VITE_DEV_API_KEY: apiKey }, changed };
});

// Ensure local worker/wrangler.jsonc exists from the committed template.
const wranglerConfigPath = join(root, "worker", "wrangler.jsonc");
const wranglerExamplePath = join(root, "worker", "wrangler.example.jsonc");
let wranglerCreated = false;
if (!existsSync(wranglerConfigPath) && existsSync(wranglerExamplePath)) {
  copyFileSync(wranglerExamplePath, wranglerConfigPath);
  wranglerCreated = true;
}

for (const f of [rootEnv, devVars, pwaEnv, pwaDevEnv]) {
  const status = f.created ? "created" : f.changed ? "updated" : "ok";
  console.log(`${status.padEnd(8)} ${f.full.replace(root + "/", "")}`);
}
if (existsSync(wranglerConfigPath)) {
  console.log(`${(wranglerCreated ? "created" : "ok").padEnd(8)} worker/wrangler.jsonc`);
}

const masked = apiKey.length > 10 ? `${apiKey.slice(0, 6)}…${apiKey.slice(-4)}` : "****";
console.log(`\nPersonal API key (local dev): ${masked}  (stored in .env, gitignored)`);
console.log("Never commit .env / .dev.vars / pwa/.env*. Use `openssl rand -hex 32` for production.");

// Fresh checkout (or explicit --migrate): create the local D1 tables once.
const args = process.argv.slice(2);
const localStateExists = existsSync(join(root, "worker", ".wrangler", "state"));
const shouldMigrate = args.includes("--migrate") || (!localStateExists && !args.includes("--no-migrate"));
if (shouldMigrate) {
  console.log("\nApplying local D1 migrations (first-time setup)…");
  const result = spawnSync(
    "npx",
    ["wrangler", "d1", "migrations", "apply", "daily-spend-db", "--local"],
    {
      cwd: join(root, "worker"),
      stdio: "inherit",
      env: { ...process.env, CI: "1" },
      shell: process.platform === "win32",
    },
  );
  if (result.status !== 0) {
    console.error("\nCould not apply local D1 migrations. Run `npm install` first, then `npm run setup` again.");
    process.exit(result.status ?? 1);
  }
}
