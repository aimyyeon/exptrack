#!/usr/bin/env node
/**
 * Starts the local API (wrangler dev + local D1) and the PWA dev server together.
 * Reads ports from root .env (via `npm run setup`).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const apiPort = process.env.API_PORT || "8787";
const pwaPort = process.env.PWA_PORT || "5173";
const isWin = process.platform === "win32";

const children = [];

function start(label, color, cmd, args, cwd) {
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, FORCE_COLOR: "1" },
    shell: isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = `\x1b[${color}m[${label}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) out.write(prefix + line + "\n");
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code) => {
    console.log(`${prefix}exited with code ${code}`);
  });
  children.push(child);
  return child;
}

function shutdown() {
  for (const c of children) {
    if (!c.killed) {
      try {
        c.kill("SIGTERM");
      } catch {}
    }
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const npmCmd = isWin ? "npm.cmd" : "npm";

start("api", "36", npmCmd, ["exec", "--", "wrangler", "dev", "--ip", "127.0.0.1", "--port", apiPort], join(root, "worker"));
start("pwa", "35", npmCmd, ["exec", "--", "vite", "--host", "0.0.0.0", "--port", pwaPort], join(root, "pwa"));

console.log(`\nExpTrack dev starting…`);
console.log(`  API  http://localhost:${apiPort}/api/health`);
console.log(`  PWA  http://localhost:${pwaPort}\n`);
