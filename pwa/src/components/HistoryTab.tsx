import { useCallback, useEffect, useMemo, useState } from "react";
import type { Expense, ExpenseListResponse, Settings } from "../lib/types";
import { ApiError, apiDownload, apiFetch } from "../lib/api";
import {
  dayHeading,
  formatMoney,
  localDateInTz,
  localDateOfIso,
  localMonthInTz,
} from "../lib/format";
import { ExpenseRow } from "./ExpenseRow";
import { ExpenseSheet } from "./ExpenseSheet";
import { EmptyState, ErrorCard, ListSkeleton, MonthPicker, SectionLabel, Spinner } from "./ui";
import { DownloadIcon, SearchIcon, XIcon } from "./icons";

interface Props {
  settings: Settings;
  version: number;
  onChanged: () => void;
  onUnauthorized: () => void;
  notify: (message: string, kind?: "ok" | "error") => void;
}

export function HistoryTab({ settings, version, onChanged, onUnauthorized, notify }: Props) {
  const tz = settings.timezone;
  const [month, setMonth] = useState(() => localMonthInTz(new Date(), tz));
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState("");
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);

  const todayStr = useMemo(() => localDateInTz(new Date(), tz), [tz, version]);

  // Debounce free-text search so we don't hammer the API on every keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    const params = new URLSearchParams({ month, limit: "1000" });
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (category) params.set("category", category);
    setLoading(true);
    apiFetch<ExpenseListResponse>(`/api/expenses?${params.toString()}`, { signal: ctrl.signal })
      .then((res) => {
        if (!alive) return;
        setExpenses(res.expenses);
        setTotal(res.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : "Could not load history.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [month, debouncedQuery, category, version, retry, onUnauthorized]);

  const groups = useMemo(() => {
    const map = new Map<string, Expense[]>();
    for (const expense of expenses) {
      const date = localDateOfIso(expense.spent_at, tz);
      const bucket = map.get(date);
      if (bucket) bucket.push(expense);
      else map.set(date, [expense]);
    }
    return Array.from(map.entries());
  }, [expenses, tz]);

  const filteredTotalCents = useMemo(() => expenses.reduce((sum, e) => sum + e.amount_cents, 0), [expenses]);

  const openEdit = useCallback((expense: Expense) => {
    setEditing(expense);
    setSheetOpen(true);
  }, []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const handleSaved = useCallback(
    (_expense: Expense, mode: "created" | "updated") => {
      setSheetOpen(false);
      notify(mode === "created" ? "Expense added" : "Expense updated");
      onChanged();
    },
    [notify, onChanged],
  );
  const handleDeleted = useCallback(() => {
    setSheetOpen(false);
    notify("Expense deleted");
    onChanged();
  }, [notify, onChanged]);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const params = new URLSearchParams({ month });
      if (category) params.set("category", category);
      if (debouncedQuery) params.set("q", debouncedQuery);
      const { blob, filename } = await apiDownload(`/api/expenses/export.csv?${params.toString()}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      notify(`Exported ${filename}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      notify(err instanceof Error ? err.message : "Export failed.", "error");
    } finally {
      setExporting(false);
    }
  };

  const hasFilters = Boolean(debouncedQuery || category);

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between px-1">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">History</div>
          <h1 className="mt-0.5 text-xl font-bold tracking-tight">All expenses</h1>
        </div>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={exporting || expenses.length === 0}
          className="flex items-center gap-1.5 rounded-xl border border-line bg-card px-3 py-2 text-xs font-semibold text-zinc-200 transition active:scale-95 disabled:opacity-40"
        >
          {exporting ? <Spinner className="h-3.5 w-3.5" /> : <DownloadIcon className="h-4 w-4" />}
          CSV
        </button>
      </div>

      <MonthPicker month={month} onChange={setMonth} />

      {/* Search */}
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-zinc-500" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search what for…"
          aria-label="Search descriptions"
          className="w-full rounded-2xl border border-line bg-card py-3 pl-10 pr-10 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setQuery("")}
            className="absolute right-3 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/[0.06] text-zinc-400"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {/* Category filter pills */}
      <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5">
        <button
          type="button"
          onClick={() => setCategory("")}
          className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition active:scale-95 ${
            category === ""
              ? "bg-white text-black"
              : "border border-line bg-card text-zinc-300"
          }`}
        >
          All
        </button>
        {settings.categories.map((c) => {
          const selected = category === c.name;
          return (
            <button
              key={c.name}
              type="button"
              onClick={() => setCategory(selected ? "" : c.name)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition active:scale-95 ${
                selected ? "bg-white text-black" : "border border-line bg-card text-zinc-300"
              }`}
            >
              <span className="mr-1" aria-hidden="true">
                {c.emoji}
              </span>
              {c.name}
            </button>
          );
        })}
      </div>

      {/* Result summary */}
      <SectionLabel
        right={
          !loading || expenses.length > 0
            ? `${expenses.length}${total > expenses.length ? ` of ${total}` : ""} · ${formatMoney(filteredTotalCents, settings.currency)}`
            : undefined
        }
      >
        {hasFilters ? "Filtered" : "This month"}
      </SectionLabel>

      {error && expenses.length === 0 ? (
        <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} />
      ) : loading && expenses.length === 0 ? (
        <ListSkeleton rows={5} />
      ) : expenses.length === 0 ? (
        <EmptyState
          emoji={hasFilters ? "🔍" : "🗒️"}
          title={hasFilters ? "No matching expenses" : "Nothing recorded this month"}
          subtitle={
            hasFilters
              ? "Try a different keyword or clear the category filter."
              : "Expenses you log will show up here, grouped by day."
          }
        />
      ) : (
        <div className={`space-y-5 transition-opacity ${loading ? "opacity-60" : "opacity-100"}`}>
          {error ? <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} /> : null}
          {groups.map(([date, items]) => {
            const dayTotal = items.reduce((sum, e) => sum + e.amount_cents, 0);
            return (
              <div key={date}>
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold text-zinc-300">{dayHeading(date, todayStr)}</span>
                  <span className="tnum text-xs font-medium text-zinc-500">
                    {formatMoney(dayTotal, settings.currency)}
                  </span>
                </div>
                <div className="space-y-2">
                  {items.map((expense) => (
                    <ExpenseRow
                      key={expense.id}
                      expense={expense}
                      settings={settings}
                      onClick={() => openEdit(expense)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ExpenseSheet
        open={sheetOpen}
        expense={editing}
        settings={settings}
        onClose={closeSheet}
        onSaved={handleSaved}
        onDeleted={handleDeleted}
        onUnauthorized={onUnauthorized}
      />
    </div>
  );
}
