import { isAuthorized } from "./auth";
import {
  apiError,
  createExpense,
  createSavingsDeposit,
  createSavingsPot,
  deleteExpense,
  deleteSavingsDeposit,
  deleteSavingsPot,
  exportCsv,
  exportSavingsCsv,
  getExpense,
  getFxRateHandler,
  getSavingsDeposit,
  getSavingsPot,
  getSettingsHandler,
  json,
  listExpenses,
  listSavingsDeposits,
  listSavingsPots,
  patchExpense,
  patchSavingsDeposit,
  patchSavingsPot,
  patchSettings,
  widgetSummary,
  type Env,
} from "./handlers";

export type { Env };

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Expose-Headers": "Content-Disposition",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function decodeRouteId(rawId: string, label: string): { ok: true; id: string } | { ok: false; response: Response } {
  if (!rawId || rawId.includes("/")) return { ok: false, response: apiError(404, "Not found") };
  try {
    return { ok: true, id: decodeURIComponent(rawId) };
  } catch {
    return { ok: false, response: apiError(400, `Invalid ${label} id encoding`) };
  }
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();

  if (path === "/api/health") {
    if (method !== "GET") return apiError(405, "Method not allowed");
    return json({ ok: true, service: "exptrack-api", time: new Date().toISOString() });
  }

  // --- Auth for every other API route ---
  if (!env.PERSONAL_API_KEY) {
    return apiError(500, "Server is not configured: PERSONAL_API_KEY secret is missing");
  }
  if (!isAuthorized(request, env.PERSONAL_API_KEY)) {
    return apiError(401, "Unauthorized: missing or invalid bearer token");
  }

  if (path === "/api/widget/summary") {
    if (method !== "GET") return apiError(405, "Method not allowed");
    return widgetSummary(request, env);
  }

  if (path === "/api/fx") {
    if (method !== "GET") return apiError(405, "Method not allowed");
    return getFxRateHandler(request, env);
  }

  if (path === "/api/expenses") {
    if (method === "GET") return listExpenses(request, env);
    if (method === "POST") return createExpense(request, env);
    return apiError(405, "Method not allowed");
  }

  if (path === "/api/expenses/export.csv" || path === "/api/export.csv") {
    if (method !== "GET") return apiError(405, "Method not allowed");
    return exportCsv(request, env);
  }

  if (path.startsWith("/api/expenses/")) {
    const decoded = decodeRouteId(path.slice("/api/expenses/".length), "expense");
    if (!decoded.ok) return decoded.response;
    const id = decoded.id;
    if (method === "GET") return getExpense(request, env, id);
    if (method === "PATCH") return patchExpense(request, env, id);
    if (method === "DELETE") return deleteExpense(request, env, id);
    return apiError(405, "Method not allowed");
  }

  // --- Savings pots ---
  if (path === "/api/savings/pots") {
    if (method === "GET") return listSavingsPots(request, env);
    if (method === "POST") return createSavingsPot(request, env);
    return apiError(405, "Method not allowed");
  }

  if (path.startsWith("/api/savings/pots/")) {
    const decoded = decodeRouteId(path.slice("/api/savings/pots/".length), "savings pot");
    if (!decoded.ok) return decoded.response;
    const id = decoded.id;
    if (method === "GET") return getSavingsPot(request, env, id);
    if (method === "PATCH") return patchSavingsPot(request, env, id);
    if (method === "DELETE") return deleteSavingsPot(request, env, id);
    return apiError(405, "Method not allowed");
  }

  // --- Savings deposits ---
  if (path === "/api/savings/deposits") {
    if (method === "GET") return listSavingsDeposits(request, env);
    if (method === "POST") return createSavingsDeposit(request, env);
    return apiError(405, "Method not allowed");
  }

  if (path === "/api/savings/deposits/export.csv" || path === "/api/savings/export.csv") {
    if (method !== "GET") return apiError(405, "Method not allowed");
    return exportSavingsCsv(request, env);
  }

  if (path.startsWith("/api/savings/deposits/")) {
    const decoded = decodeRouteId(path.slice("/api/savings/deposits/".length), "savings deposit");
    if (!decoded.ok) return decoded.response;
    const id = decoded.id;
    if (method === "GET") return getSavingsDeposit(request, env, id);
    if (method === "PATCH") return patchSavingsDeposit(request, env, id);
    if (method === "DELETE") return deleteSavingsDeposit(request, env, id);
    return apiError(405, "Method not allowed");
  }

  if (path === "/api/settings") {
    if (method === "GET") return getSettingsHandler(request, env);
    if (method === "PATCH") return patchSettings(request, env);
    return apiError(405, "Method not allowed");
  }

  return apiError(404, `No route for ${method} ${path}`);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      if (request.method.toUpperCase() === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      const response = await route(request, env);
      return withCors(response);
    } catch (error) {
      console.error("Unhandled error:", error);
      return withCors(apiError(500, "Internal server error"));
    }
  },
} satisfies ExportedHandler<Env>;
