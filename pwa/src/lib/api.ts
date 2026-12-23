const KEY_STORAGE = "exptrack.apiKey";
const BASE_STORAGE = "exptrack.apiBase";

const ENV_BASE = (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8787").trim().replace(/\/+$/, "");

export const DEFAULT_API_BASE = ENV_BASE || "http://localhost:8787";

/** Dev-only key from `.env.development`; Vite strips this from production builds. */
export function devKey(): string {
  return import.meta.env.DEV ? (import.meta.env.VITE_DEV_API_KEY ?? "") : "";
}

export function getStoredKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function getStoredBase(): string {
  try {
    const stored = localStorage.getItem(BASE_STORAGE);
    if (stored && stored.trim()) return stored.trim().replace(/\/+$/, "");
  } catch {
    // ignore storage errors (private mode etc.)
  }
  return DEFAULT_API_BASE;
}

export function setStoredBase(base: string): void {
  try {
    const cleaned = base.trim().replace(/\/+$/, "");
    if (!cleaned || cleaned === DEFAULT_API_BASE) localStorage.removeItem(BASE_STORAGE);
    else localStorage.setItem(BASE_STORAGE, cleaned);
  } catch {
    // ignore
  }
}

let sessionKey: string | null = null;

/** Called once at boot: stored key wins, otherwise local dev convenience key. */
export function initSession(): string {
  sessionKey = getStoredKey() || devKey() || null;
  return sessionKey ?? "";
}

export function getSessionKey(): string {
  return sessionKey ?? "";
}

export function setSessionKey(key: string | null): void {
  sessionKey = key && key.trim() ? key.trim() : null;
  try {
    if (sessionKey) localStorage.setItem(KEY_STORAGE, sessionKey);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // ignore
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

function authHeaders(): Record<string, string> {
  const key = getSessionKey();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function parseError(res: Response): Promise<ApiError> {
  let message = `Request failed (${res.status})`;
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === "string" && data.error) message = data.error;
  } catch {
    // non-JSON error body
  }
  return new ApiError(res.status, message);
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, signal } = options;
  const headers: Record<string, string> = { ...authHeaders() };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(`${getStoredBase()}${path}`, { method, headers, body: payload, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "Network error — check your connection and API URL.");
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function apiDownload(
  path: string,
  fallbackFilename = "exptrack-expenses.csv",
): Promise<{ blob: Blob; filename: string }> {
  let res: Response;
  try {
    res = await fetch(`${getStoredBase()}${path}`, { headers: authHeaders() });
  } catch {
    throw new ApiError(0, "Network error — check your connection and API URL.");
  }
  if (!res.ok) throw await parseError(res);
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: await res.blob(), filename: match?.[1] ?? fallbackFilename };
}
