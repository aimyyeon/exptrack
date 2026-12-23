import { useCallback, useEffect, useMemo, useState } from "react";
import type { Expense, ExpenseListResponse, Preset, Settings, WidgetSummary } from "../lib/types";
import { ApiError, apiFetch } from "../lib/api";
import {
  budgetPercent,
  formatLongDate,
  formatMoney,
  localDateInTz,
  statusColor,
  statusLabel,
} from "../lib/format";
import { ExpenseSheet } from "./ExpenseSheet";
import { ExpenseRow } from "./ExpenseRow";
import { EmptyState, ErrorCard, ListSkeleton, ProgressBar, SectionLabel, Spinner } from "./ui";
import { BoltIcon, PlusIcon, SavingsIcon } from "./icons";

interface Props {
  settings: Settings;
  version: number;
  onChanged: () => void;
  onOpenSavings: () => void;
  onUnauthorized: () => void;
  notify: (message: string, kind?: "ok" | "error") => void;
}

export function TodayTab({ settings, version, onChanged, onOpenSavings, onUnauthorized, notify }: Props) {
  const tz = settings.timezone;
  const todayStr = useMemo(() => localDateInTz(new Date(), tz), [tz, version]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [summary, setSummary] = useState<WidgetSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [presetBusy, setPresetBusy] = useState<number | null>(null);
  const presets = settings.presets ?? [];

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    setLoading(true);
    Promise.all([
      apiFetch<ExpenseListResponse>(`/api/expenses?date=${encodeURIComponent(todayStr)}&limit=500`, {
        signal: ctrl.signal,
      }),
      apiFetch<WidgetSummary>("/api/widget/summary", { signal: ctrl.signal }),
    ])
      .then(([list, sum]) => {
        if (!alive) return;
        setExpenses(list.expenses);
        setSummary(sum);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : "Could not load today's expenses.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [todayStr, version, retry, onUnauthorized]);

  const openAdd = useCallback(() => {
    setEditing(null);
    setSheetOpen(true);
  }, []);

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

  const logPreset = async (preset: Preset, index: number) => {
    if (presetBusy !== null) return;
    setPresetBusy(index);
    try {
      const created = await apiFetch<Expense>("/api/expenses", {
        method: "POST",
        body: { amount_cents: preset.amount_cents, category: preset.category, description: preset.label },
      });
      notify(`Logged ${formatMoney(created.amount_cents, settings.currency)} · ${preset.label}`);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      notify(err instanceof Error ? err.message : "Could not log the expense.", "error");
    } finally {
      setPresetBusy(null);
    }
  };

  const tzAbbrev = useMemo(() => {
    try {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(
        new Date(),
      );
      return parts.find((p) => p.type === "timeZoneName")?.value ?? tz;
    } catch {
      return tz;
    }
  }, [tz]);

  if (loading && !summary) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">Today</div>
            <div className="mt-0.5 text-lg font-bold tracking-tight">{formatLongDate(todayStr)}</div>
          </div>
        </div>
        <div className="h-[196px] animate-pulse-soft rounded-3xl border border-line bg-card" />
        <ListSkeleton rows={3} />
      </div>
    );
  }

  if (error && !summary) {
    return <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} />;
  }

  const dailyBudget = settings.daily_budget_cents;
  const todayTotal = summary?.today_total_cents ?? 0;
  const todayCount = summary?.today_count ?? 0;
  const monthTotal = summary?.month_total_cents ?? 0;
  const savingsTotal = summary?.savings_total_cents ?? 0;
  const savingsMonth = summary?.savings_month_cents ?? 0;
  const pct = budgetPercent(todayTotal, dailyBudget);
  const hasBudget = dailyBudget > 0;
  const color = hasBudget ? statusColor(pct) : "#A1A1AA";
  const remaining = dailyBudget - todayTotal;

  return (
    <div className="space-y-5">
      {/* Date header */}
      <div className="flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">Today</div>
          <h1 className="mt-0.5 truncate text-[19px] font-bold tracking-tight">{formatLongDate(todayStr)}</h1>
        </div>
        <span
          className="tnum shrink-0 whitespace-nowrap rounded-full border border-line bg-card px-2.5 py-1 text-[11px] text-zinc-400"
          title={tz}
        >
          {tzAbbrev}
        </span>
      </div>

      {/* Today's summary card */}
      <section className="relative overflow-hidden rounded-3xl border border-line bg-gradient-to-b from-[#181818] to-[#101010] p-5">
        <div
          className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full opacity-20 blur-3xl"
          style={{ backgroundColor: color }}
        />
        <div className="relative flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
            Today's spend
          </span>
          <span
            className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold"
            style={{ backgroundColor: `${color}1f`, color }}
          >
            {hasBudget ? statusLabel(pct) : "No daily budget"}
          </span>
        </div>
        <div className="tnum relative mt-2 text-[42px] font-bold leading-none tracking-tight">
          {formatMoney(todayTotal, settings.currency)}
        </div>

        <div className="relative mt-5">
          <ProgressBar percent={hasBudget ? pct : 0} color={color} />
          <div className="mt-2 flex items-center justify-between gap-3 text-xs text-zinc-400">
            <span className="tnum">
              {hasBudget ? `${Math.round(pct)}% of ${formatMoney(dailyBudget, settings.currency)}` : "Set a daily budget in Summary"}
            </span>
            {hasBudget ? (
              <span className="tnum shrink-0" style={remaining < 0 ? { color } : undefined}>
                {remaining >= 0
                  ? `${formatMoney(remaining, settings.currency)} left`
                  : `${formatMoney(-remaining, settings.currency)} over`}
              </span>
            ) : null}
          </div>
        </div>

        <div className="relative mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-zinc-400">
          <span>
            {todayCount} {todayCount === 1 ? "expense" : "expenses"}
          </span>
          <span className="tnum">
            Month: <span className="font-semibold text-zinc-200">{formatMoney(monthTotal, settings.currency)}</span>
          </span>
        </div>
        <button
          type="button"
          onClick={onOpenSavings}
          className="relative mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2.5 text-left text-xs text-zinc-400 transition active:scale-[0.99] active:bg-white/[0.07]"
        >
          <span className="flex shrink-0 items-center gap-1.5 font-medium text-zinc-300">
            <SavingsIcon className="h-4 w-4 text-emerald-400" />
            Savings
          </span>
          <span className="tnum flex min-w-0 items-center justify-end gap-1.5">
            <span className="truncate font-semibold text-zinc-100">
              {formatMoney(savingsTotal, settings.currency)}
            </span>
            {savingsMonth > 0 ? (
              <span className="hidden shrink-0 text-emerald-400 min-[380px]:inline">
                +{formatMoney(savingsMonth, settings.currency)} this month
              </span>
            ) : null}
          </span>
        </button>
      </section>

      {/* Add + quick presets */}
      <div className="space-y-2.5">
        <button
          type="button"
          onClick={openAdd}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white py-3.5 text-[15px] font-semibold text-black transition active:scale-[0.99]"
        >
          <PlusIcon className="h-5 w-5" strokeWidth={2.2} />
          Add expense
        </button>
        {presets.length > 0 ? (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              {presets.map((p, index) => (
                <button
                  key={`${index}-${p.label}`}
                  type="button"
                  onClick={() => void logPreset(p, index)}
                  disabled={presetBusy !== null}
                  className={`flex items-center justify-between gap-2 rounded-2xl border border-line bg-card px-3.5 py-3 text-left transition active:scale-[0.98] active:bg-card2 disabled:opacity-60 ${
                    index === presets.length - 1 && presets.length % 2 === 1 ? "col-span-2" : ""
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-zinc-200">
                    <span aria-hidden="true">{p.emoji}</span>
                    {presetBusy === index ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : (
                      <span className="truncate">{p.label}</span>
                    )}
                  </span>
                  <span className="tnum shrink-0 text-xs font-semibold text-zinc-400">
                    {formatMoney(p.amount_cents, settings.currency)}
                  </span>
                </button>
              ))}
            </div>
            <div className="flex items-center justify-center gap-1.5 text-[11px] text-zinc-600">
              <BoltIcon className="h-3 w-3" />
              Quick presets log instantly · edit them in Summary → Settings
            </div>
          </>
        ) : (
          <div className="rounded-2xl border border-dashed border-white/10 px-4 py-3 text-center text-xs text-zinc-500">
            No quick presets yet — add some in <span className="font-semibold text-zinc-300">Summary → Settings</span>.
          </div>
        )}
      </div>

      {/* Today's list */}
      <section>
        <SectionLabel right={summary ? formatMoney(todayTotal, settings.currency) : undefined}>
          Today's expenses
        </SectionLabel>
        {error ? (
          <div className="mb-2">
            <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} />
          </div>
        ) : null}
        {loading && expenses.length === 0 && !error ? (
          <ListSkeleton rows={3} />
        ) : expenses.length === 0 ? (
          <EmptyState
            emoji="🍃"
            title="No spend today yet"
            subtitle="Tap Add expense or a quick preset to log your first one."
          />
        ) : (
          <div className={`space-y-2 transition-opacity ${loading ? "opacity-60" : "opacity-100"}`}>
            {expenses.map((expense) => (
              <ExpenseRow key={expense.id} expense={expense} settings={settings} onClick={() => openEdit(expense)} />
            ))}
          </div>
        )}
      </section>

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
