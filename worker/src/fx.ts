/**
 * Live FX rate lookup with D1 caching and dual no-key public providers.
 * Primary:  open.er-api.com (160+ currencies incl. SAR, MYR)
 * Fallback: @fawazahmed0/currency-api via jsDelivr CDN (200+ currencies incl. SAR, MYR)
 *
 * Rates are cached per pair (e.g. "SAR:MYR") in D1 for 60 minutes. If both
 * upstream providers fail, any previously cached rate is returned with
 * `stale: true` so the user can still convert offline or override manually.
 */

const CACHE_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

export interface FxRateInfo {
  from: string;
  to: string;
  rate: number;
  source: string;
  fetched_at: string;
  cached: boolean;
  stale: boolean;
}

export type FxResult = { ok: true; data: FxRateInfo } | { ok: false; error: string };

interface FxCacheRow {
  pair: string;
  rate: number;
  source: string;
  fetched_at: string;
}

async function fetchJsonWithTimeout(url: string): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromErApi(from: string, to: string): Promise<{ rate: number; source: string } | null> {
  try {
    const raw = (await fetchJsonWithTimeout(
      `https://open.er-api.com/v6/latest/${encodeURIComponent(from)}`,
    )) as { result?: string; rates?: Record<string, unknown> };
    if (raw?.result !== "success" || !raw.rates) return null;
    const rate = raw.rates[to];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
    return { rate, source: "open.er-api.com" };
  } catch {
    return null;
  }
}

async function fetchFromFawaz(from: string, to: string): Promise<{ rate: number; source: string } | null> {
  try {
    const lowerFrom = from.toLowerCase();
    const lowerTo = to.toLowerCase();
    const raw = (await fetchJsonWithTimeout(
      `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${encodeURIComponent(lowerFrom)}.json`,
    )) as Record<string, Record<string, unknown> | undefined>;
    const bucket = raw?.[lowerFrom];
    const rate = bucket?.[lowerTo];
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) return null;
    return { rate, source: "fawazahmed0/currency-api" };
  } catch {
    return null;
  }
}

export async function getExchangeRate(
  db: D1Database,
  fromRaw: string,
  toRaw: string,
  options: { forceRefresh?: boolean } = {},
): Promise<FxResult> {
  const from = fromRaw.trim().toUpperCase();
  const to = toRaw.trim().toUpperCase();
  const now = new Date();
  const nowIso = now.toISOString();

  if (from === to) {
    return {
      ok: true,
      data: {
        from,
        to,
        rate: 1,
        source: "identity",
        fetched_at: nowIso,
        cached: false,
        stale: false,
      },
    };
  }

  const pair = `${from}:${to}`;
  let cachedRow: FxCacheRow | null = null;
  try {
    cachedRow = await db
      .prepare("SELECT pair, rate, source, fetched_at FROM fx_rate_cache WHERE pair = ?")
      .bind(pair)
      .first<FxCacheRow>();
  } catch {
    // Ignore cache read failures so live lookup still works.
  }

  if (cachedRow && !options.forceRefresh) {
    const fetchedMs = Date.parse(cachedRow.fetched_at);
    if (Number.isFinite(fetchedMs) && now.getTime() - fetchedMs < CACHE_TTL_MS) {
      return {
        ok: true,
        data: {
          from,
          to,
          rate: cachedRow.rate,
          source: cachedRow.source,
          fetched_at: cachedRow.fetched_at,
          cached: true,
          stale: false,
        },
      };
    }
  }

  const live = (await fetchFromErApi(from, to)) ?? (await fetchFromFawaz(from, to));
  if (live) {
    try {
      await db
        .prepare(
          `INSERT INTO fx_rate_cache (pair, rate, source, fetched_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(pair) DO UPDATE SET rate = excluded.rate, source = excluded.source, fetched_at = excluded.fetched_at`,
        )
        .bind(pair, live.rate, live.source, nowIso)
        .run();
    } catch {
      // Cache write failure is non-fatal.
    }
    return {
      ok: true,
      data: {
        from,
        to,
        rate: live.rate,
        source: live.source,
        fetched_at: nowIso,
        cached: false,
        stale: false,
      },
    };
  }

  if (cachedRow) {
    return {
      ok: true,
      data: {
        from,
        to,
        rate: cachedRow.rate,
        source: cachedRow.source,
        fetched_at: cachedRow.fetched_at,
        cached: true,
        stale: true,
      },
    };
  }

  return {
    ok: false,
    error: `Could not fetch live exchange rate for ${from} → ${to}. Enter a custom exchange rate or try again.`,
  };
}

/** Round an exchange rate cleanly for storage (up to 6 significant decimal digits). */
export function normalizeRate(rate: number): number {
  return Math.round(rate * 1_000_000) / 1_000_000;
}
