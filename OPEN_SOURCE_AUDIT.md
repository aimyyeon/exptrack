# Open-Source & Security Audit

**Status: Ready to be made Public / Open-Sourced.**

ExpTrack is designed as a **self-hosted, single-user** personal finance app. Having a personal API key (`PERSONAL_API_KEY`) does **not** prevent open-sourcing the codebase, because secrets and deployment-specific IDs stay completely out of Git.

---

## 1. Security & Privacy Checklist

| Item | Status | Notes |
| --- | --- | --- |
| `PERSONAL_API_KEY` | ✅ Safe | Never committed. Lives only in gitignored `.env`, `worker/.dev.vars`, `pwa/.env.development`, Cloudflare Worker secrets, and on your own device. Production PWA builds strip dev keys (`import.meta.env.DEV` gate). |
| Auth implementation (`worker/src/auth.ts`) | ✅ Safe | Constant-time bearer token check against a 256-bit random hex secret (`openssl rand -hex 32`). |
| Personal Cloudflare URLs | ✅ Scrubbed | All tracked scripts, tests, and docs use placeholders (`YOUR-WORKER.workers.dev`, `YOUR-PWA-DOMAIN`). |
| Cloudflare D1 `database_id` | ✅ Gitignored | Personal `worker/wrangler.jsonc` is gitignored; `worker/wrangler.example.jsonc` ships a safe zero-UUID placeholder and `npm run setup` copies it automatically on fresh checkouts. |
| Live FX rates (`/api/fx`) | ✅ No keys needed | Uses free public no-key endpoints (`open.er-api.com` + `@fawazahmed0/currency-api` fallback) cached in each user's own D1 database. |
| CORS (`*`) | ✅ Safe | Auth uses explicit `Authorization: Bearer` headers (not cookies), so cross-origin sites cannot send credentials implicitly. |
| Open-source license | ✅ Added | MIT License in [`LICENSE`](./LICENSE). |
| Git history | ✅ Clean | Squashed to a clean initial commit with a GitHub noreply author email and zero personal URLs, D1 IDs, or secrets in history. |

---

## 2. How Others Self-Host This Repo

1. Clone the repo and run `npm install && npm run setup` (creates `.env`, `worker/wrangler.jsonc`, and local D1 migrations automatically).
2. Provision their own Cloudflare D1 (`npx wrangler d1 create daily-spend-db`), paste their own `database_id` into their local `worker/wrangler.jsonc`, and set their own `PERSONAL_API_KEY` via `npx wrangler secret put PERSONAL_API_KEY`.
3. Run `npm run db:migrate:remote`, deploy the Worker (`npm run deploy`), build & deploy the Pages PWA, and paste their own URLs + key into Scriptable on their iPhone.

---

## 3. Optional Extra Hardening for Your Own Live Deployment

- **Rate limiting:** In Cloudflare Dashboard → **Security → WAF → Rate limiting rules**, you can add a free rate-limit rule on your Worker (e.g., > 60 req/min per IP) if you ever share your live Worker URL.
- **Key rotation:** Run `openssl rand -hex 32` → `cd worker && npx wrangler secret put PERSONAL_API_KEY` and update `.env`, PWA login, and Scriptable scripts anytime.
