import { useEffect, useMemo, useState } from "react";
import type { Category, Expense, ExpenseListResponse, Preset, Settings } from "../lib/types";
import { ApiError, apiDownload, apiFetch, getStoredBase } from "../lib/api";
import {
  COLOR_PALETTE,
  CURRENCY_OPTIONS,
  TIMEZONE_OPTIONS,
  budgetPercent,
  categoryMeta,
  centsToAmountString,
  currencySymbol,
  daysInMonth,
  formatMoney,
  localMonthInTz,
  localPartsInTz,
  monthLabel,
  parseAmountInput,
  statusColor,
  statusLabel,
} from "../lib/format";
import { ErrorCard, ListSkeleton, MonthPicker, ProgressBar, SectionLabel, Spinner } from "./ui";
import { CheckIcon, DownloadIcon, LockIcon, PlusIcon, XIcon } from "./icons";

interface PresetDraft {
  label: string;
  emoji: string;
  amount: string;
  category: string;
}

function toPresetDrafts(presets: Preset[]): PresetDraft[] {
  return presets.map((p) => ({
    label: p.label,
    emoji: p.emoji,
    amount: centsToAmountString(p.amount_cents),
    category: p.category,
  }));
}

function parseBudgetInput(input: string): number | null {
  const t = input.trim();
  if (!/^\d+(?:\.\d{0,2})?$/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

interface Props {
  settings: Settings;
  version: number;
  onSettingsUpdated: (settings: Settings) => void;
  onUnauthorized: () => void;
  onSignOut: () => void;
  notify: (message: string, kind?: "ok" | "error") => void;
}

export function SummaryTab({ settings, version, onSettingsUpdated, onUnauthorized, onSignOut, notify }: Props) {
  const tz = settings.timezone;
  const [month, setMonth] = useState(() => localMonthInTz(new Date(), tz));
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [exporting, setExporting] = useState(false);

  // Settings form drafts
  const [dailyBudgetInput, setDailyBudgetInput] = useState(() => centsToAmountString(settings.daily_budget_cents));
  const [monthlyBudgetInput, setMonthlyBudgetInput] = useState(() => centsToAmountString(settings.monthly_budget_cents));
  const [currency, setCurrency] = useState(settings.currency);
  const [timezone, setTimezone] = useState(settings.timezone);
  const [categories, setCategories] = useState<Category[]>(settings.categories);
  const [categoryOrigins, setCategoryOrigins] = useState<(string | null)[]>(() =>
    settings.categories.map((c) => c.name),
  );
  const [presetDrafts, setPresetDrafts] = useState<PresetDraft[]>(() => toPresetDrafts(settings.presets ?? []));
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  useEffect(() => {
    setDailyBudgetInput(centsToAmountString(settings.daily_budget_cents));
    setMonthlyBudgetInput(centsToAmountString(settings.monthly_budget_cents));
    setCurrency(settings.currency);
    setTimezone(settings.timezone);
    setCategories(settings.categories);
    setCategoryOrigins(settings.categories.map((c) => c.name));
    setPresetDrafts(toPresetDrafts(settings.presets ?? []));
    setSettingsError(null);
  }, [settings]);

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    setLoading(true);
    apiFetch<ExpenseListResponse>(`/api/expenses?month=${encodeURIComponent(month)}&limit=1000`, {
      signal: ctrl.signal,
    })
      .then((res) => {
        if (!alive) return;
        setExpenses(res.expenses);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setError(err instanceof Error ? err.message : "Could not load this month's expenses.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [month, version, retry, onUnauthorized]);

  const totalCents = useMemo(() => expenses.reduce((sum, e) => sum + e.amount_cents, 0), [expenses]);
  const count = expenses.length;

  const daysElapsed = useMemo(() => {
    const now = new Date();
    const currentMonth = localMonthInTz(now, tz);
    if (month < currentMonth) return daysInMonth(month);
    if (month === currentMonth) return localPartsInTz(now, tz).day;
    return 0;
  }, [month, tz, version]);

  const dailyAverage = daysElapsed > 0 ? Math.round(totalCents / daysElapsed) : 0;

  const byCategory = useMemo(() => {
    const map = new Map<string, { cents: number; count: number }>();
    for (const expense of expenses) {
      const existing = map.get(expense.category);
      if (existing) {
        existing.cents += expense.amount_cents;
        existing.count += 1;
      } else {
        map.set(expense.category, { cents: expense.amount_cents, count: 1 });
      }
    }
    return Array.from(map.entries())
      .map(([name, value]) => ({ name, ...value, meta: categoryMeta(settings.categories, name) }))
      .sort((a, b) => b.cents - a.cents);
  }, [expenses, settings.categories]);

  const monthlyBudget = settings.monthly_budget_cents;
  const hasBudget = monthlyBudget > 0;
  const pct = budgetPercent(totalCents, monthlyBudget);
  const color = hasBudget ? statusColor(pct) : "#A1A1AA";
  const remaining = monthlyBudget - totalCents;

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename } = await apiDownload(`/api/expenses/export.csv?month=${encodeURIComponent(month)}`);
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

  const updateCategory = (index: number, patch: Partial<Category>) => {
    const oldName = categories[index]?.name;
    setCategories((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    if (patch.name !== undefined && oldName !== undefined && patch.name !== oldName) {
      const nextName = patch.name;
      setPresetDrafts((prev) =>
        prev.map((p) => (p.category === oldName ? { ...p, category: nextName } : p)),
      );
    }
    if (settingsError) setSettingsError(null);
  };

  const addCategory = () => {
    setCategories((prev) => [
      ...prev,
      { name: "", emoji: "📦", color: COLOR_PALETTE[prev.length % COLOR_PALETTE.length] ?? "#9CA3AF" },
    ]);
    setCategoryOrigins((prev) => [...prev, null]);
    if (settingsError) setSettingsError(null);
  };

  const removeCategory = (index: number) => {
    if (categories.length <= 1) return;
    setCategories((prev) => prev.filter((_, i) => i !== index));
    setCategoryOrigins((prev) => prev.filter((_, i) => i !== index));
    if (settingsError) setSettingsError(null);
  };

  const addPresetDraft = () => {
    if (presetDrafts.length >= 20) return;
    setPresetDrafts((prev) => [
      ...prev,
      {
        label: "",
        emoji: "⚡",
        amount: "",
        category: categories.find((c) => c.name.trim())?.name.trim() ?? "Other",
      },
    ]);
    if (settingsError) setSettingsError(null);
  };

  const updatePresetDraft = (index: number, patch: Partial<PresetDraft>) => {
    setPresetDrafts((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
    if (settingsError) setSettingsError(null);
  };

  const removePresetDraft = (index: number) => {
    setPresetDrafts((prev) => prev.filter((_, i) => i !== index));
    if (settingsError) setSettingsError(null);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSettings) return;
    const dailyCents = parseBudgetInput(dailyBudgetInput);
    const monthlyCents = parseBudgetInput(monthlyBudgetInput);
    if (dailyCents === null || monthlyCents === null) {
      setSettingsError("Enter budgets as numbers of 0 or more (e.g. 50 or 50.00).");
      return;
    }
    const tzValue = timezone.trim();
    if (!tzValue) {
      setSettingsError("Timezone is required (IANA name, e.g. Asia/Kuala_Lumpur).");
      return;
    }
    if (categories.length === 0 || categories.some((c) => !c.name.trim())) {
      setSettingsError("Every category needs a name.");
      return;
    }
    const cleanedCategories = categories.map((c) => ({
      name: c.name.trim(),
      emoji: c.emoji.trim() || "📦",
      color: /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : "#9CA3AF",
    }));
    const seenNames = new Set<string>();
    for (const c of cleanedCategories) {
      const key = c.name.toLowerCase();
      if (seenNames.has(key)) {
        setSettingsError(`Category names must be unique (duplicate: “${c.name}”).`);
        return;
      }
      seenNames.add(key);
    }

    // Track renames relative to the category names that were loaded from the API.
    const renames: { from: string; to: string }[] = [];
    const renameMap = new Map<string, string>();
    categories.forEach((_, index) => {
      const from = categoryOrigins[index];
      const to = cleanedCategories[index]?.name;
      if (from && to && from !== to) {
        renames.push({ from, to });
        renameMap.set(from, to);
      }
    });

    const cleanedPresets: Preset[] = [];
    for (let i = 0; i < presetDrafts.length; i += 1) {
      const draft = presetDrafts[i];
      if (!draft) continue;
      const label = draft.label.trim();
      if (!label) {
        setSettingsError(`Preset ${i + 1} needs a label.`);
        return;
      }
      const cents = parseAmountInput(draft.amount);
      if (cents === null) {
        setSettingsError(`Preset “${label}” needs an amount greater than 0.`);
        return;
      }
      const draftCategory = draft.category.trim();
      const mappedCategory = renameMap.get(draftCategory) ?? draftCategory;
      cleanedPresets.push({
        label: label.slice(0, 40),
        emoji: Array.from(draft.emoji.trim()).slice(0, 4).join("") || "⚡",
        amount_cents: cents,
        category: mappedCategory || "Other",
      });
    }

    setSavingSettings(true);
    setSettingsError(null);
    try {
      const updated = await apiFetch<Settings>("/api/settings", {
        method: "PATCH",
        body: {
          daily_budget_cents: dailyCents,
          monthly_budget_cents: monthlyCents,
          currency,
          timezone: tzValue,
          categories: cleanedCategories,
          presets: cleanedPresets,
          category_renames: renames,
        },
      });
      onSettingsUpdated(updated);
      notify("Settings saved");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setSettingsError(err instanceof Error ? err.message : "Could not save settings.");
    } finally {
      setSavingSettings(false);
    }
  };

  const symbol = currencySymbol(settings.currency);
  const currencyChoices = CURRENCY_OPTIONS.includes(settings.currency)
    ? CURRENCY_OPTIONS
    : [settings.currency, ...CURRENCY_OPTIONS];
  const presetCategoryOptions = useMemo(() => {
    const names: string[] = [];
    for (const c of categories) {
      const name = c.name.trim();
      if (name && !names.includes(name)) names.push(name);
    }
    for (const p of presetDrafts) {
      const name = p.category.trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names.length > 0 ? names : ["Other"];
  }, [categories, presetDrafts]);

  return (
    <div className="space-y-5">
      <div className="px-1">
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">Summary</div>
        <h1 className="mt-0.5 text-xl font-bold tracking-tight">Monthly breakdown</h1>
      </div>

      <MonthPicker month={month} onChange={setMonth} />

      {/* Monthly card */}
      <section className="relative overflow-hidden rounded-3xl border border-line bg-gradient-to-b from-[#181818] to-[#101010] p-5">
        <div
          className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full opacity-20 blur-3xl"
          style={{ backgroundColor: color }}
        />
        <div className="relative flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
            Total spent
          </span>
          <span
            className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold"
            style={{ backgroundColor: `${color}1f`, color }}
          >
            {hasBudget ? statusLabel(pct) : "No monthly budget"}
          </span>
        </div>
        <div className="tnum relative mt-2 text-[38px] font-bold leading-none tracking-tight">
          {formatMoney(totalCents, settings.currency)}
        </div>

        <div className="relative mt-4 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl bg-white/[0.04] px-3.5 py-3">
            <div className="text-[11px] text-zinc-500">Daily average</div>
            <div className="tnum mt-0.5 text-base font-semibold">
              {daysElapsed > 0 ? formatMoney(dailyAverage, settings.currency) : "—"}
            </div>
          </div>
          <div className="rounded-2xl bg-white/[0.04] px-3.5 py-3">
            <div className="text-[11px] text-zinc-500">Expenses</div>
            <div className="tnum mt-0.5 text-base font-semibold">{count}</div>
          </div>
        </div>

        <div className="relative mt-4">
          <ProgressBar percent={hasBudget ? pct : 0} color={color} />
          <div className="mt-2 flex items-center justify-between gap-3 text-xs text-zinc-400">
            <span className="tnum">
              {hasBudget
                ? `${Math.round(pct)}% of ${formatMoney(monthlyBudget, settings.currency)}`
                : "Set a monthly budget below"}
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
      </section>

      {/* Category breakdown */}
      <section className="rounded-3xl border border-line bg-card p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">By category</h2>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting || count === 0}
            className="flex items-center gap-1.5 rounded-xl border border-line bg-card2 px-3 py-1.5 text-xs font-semibold text-zinc-200 transition active:scale-95 disabled:opacity-40"
          >
            {exporting ? <Spinner className="h-3.5 w-3.5" /> : <DownloadIcon className="h-4 w-4" />}
            Export CSV
          </button>
        </div>

        {error && count === 0 ? (
          <div className="mt-4">
            <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} />
          </div>
        ) : loading && count === 0 ? (
          <div className="mt-4">
            <ListSkeleton rows={3} />
          </div>
        ) : byCategory.length === 0 ? (
          <p className="mt-4 text-sm text-zinc-500">No expenses in {monthLabel(month)} yet.</p>
        ) : (
          <div className={`mt-4 space-y-4 transition-opacity ${loading ? "opacity-60" : "opacity-100"}`}>
            {error ? <ErrorCard message={error} onRetry={() => setRetry((n) => n + 1)} /> : null}
            {byCategory.map((c) => {
              const share = totalCents > 0 ? (c.cents / totalCents) * 100 : 0;
              return (
                <div key={c.name}>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm"
                        style={{ backgroundColor: `${c.meta.color}22`, border: `1px solid ${c.meta.color}33` }}
                        aria-hidden="true"
                      >
                        {c.meta.emoji}
                      </span>
                      <span className="truncate text-zinc-200">{c.name}</span>
                      <span className="tnum shrink-0 text-xs text-zinc-500">{c.count}×</span>
                    </span>
                    <span className="tnum shrink-0 font-semibold">
                      {formatMoney(c.cents, settings.currency)}
                      <span className="ml-1.5 text-xs font-normal text-zinc-500">{Math.round(share)}%</span>
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className="h-full rounded-full transition-[width] duration-500"
                      style={{ width: `${Math.max(2, share)}%`, backgroundColor: c.meta.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Settings */}
      <section>
        <SectionLabel>Settings</SectionLabel>
        <form onSubmit={handleSaveSettings} className="space-y-4 rounded-3xl border border-line bg-card p-5">
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Daily budget
              </span>
              <div className="mt-1.5 flex items-center gap-1.5 rounded-xl border border-line bg-card2 px-3 py-2.5 focus-within:border-white/25">
                <span className="text-sm text-zinc-500">{symbol.trim()}</span>
                <input
                  value={dailyBudgetInput}
                  onChange={(e) => {
                    setDailyBudgetInput(e.target.value);
                    if (settingsError) setSettingsError(null);
                  }}
                  inputMode="decimal"
                  aria-label="Daily budget"
                  className="tnum min-w-0 flex-1 bg-transparent text-sm text-white outline-none"
                />
              </div>
            </label>
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Monthly budget
              </span>
              <div className="mt-1.5 flex items-center gap-1.5 rounded-xl border border-line bg-card2 px-3 py-2.5 focus-within:border-white/25">
                <span className="text-sm text-zinc-500">{symbol.trim()}</span>
                <input
                  value={monthlyBudgetInput}
                  onChange={(e) => {
                    setMonthlyBudgetInput(e.target.value);
                    if (settingsError) setSettingsError(null);
                  }}
                  inputMode="decimal"
                  aria-label="Monthly budget"
                  className="tnum min-w-0 flex-1 bg-transparent text-sm text-white outline-none"
                />
              </div>
            </label>
          </div>

          <div className="flex items-start gap-2.5">
            <label className="block w-[7.25rem] shrink-0">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Currency</span>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                aria-label="Currency"
                className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3 py-2.5 text-sm text-white outline-none focus:border-white/25"
              >
                {currencyChoices.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="block min-w-0 flex-1">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Timezone</span>
              <input
                value={timezone}
                onChange={(e) => {
                  setTimezone(e.target.value);
                  if (settingsError) setSettingsError(null);
                }}
                list="exptrack-timezones"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-label="Timezone"
                className="mt-1.5 w-full min-w-0 rounded-xl border border-line bg-card2 px-3 py-2.5 text-sm text-white outline-none focus:border-white/25"
              />
              <datalist id="exptrack-timezones">
                {TIMEZONE_OPTIONS.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
          </div>

          {/* Categories */}
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Categories
              </span>
              <span className="text-[11px] text-zinc-600">emoji · name · color</span>
            </div>
            <div className="mt-2 space-y-2">
              {categories.map((c, index) => (
                <div key={index} className="flex items-center gap-1.5">
                  <input
                    value={c.emoji}
                    onChange={(e) => updateCategory(index, { emoji: e.target.value.slice(0, 8) })}
                    aria-label={`Category ${index + 1} emoji`}
                    className="h-10 w-10 shrink-0 rounded-xl border border-line bg-card2 text-center text-lg outline-none focus:border-white/25"
                  />
                  <input
                    value={c.name}
                    onChange={(e) => updateCategory(index, { name: e.target.value.slice(0, 40) })}
                    placeholder="Category name"
                    aria-label={`Category ${index + 1} name`}
                    className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-card2 px-3 text-sm text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
                  />
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : "#9CA3AF"}
                    onChange={(e) => updateCategory(index, { color: e.target.value })}
                    aria-label={`Category ${index + 1} color`}
                    className="h-10 w-8 shrink-0 cursor-pointer rounded-xl border border-line bg-card2 p-1"
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${c.name || "category"}`}
                    onClick={() => removeCategory(index)}
                    disabled={categories.length <= 1}
                    className="flex h-10 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-card2 text-zinc-400 transition active:scale-95 disabled:opacity-30"
                  >
                    <XIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={addCategory}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/15 py-2.5 text-xs font-semibold text-zinc-300 transition active:scale-[0.99] active:bg-white/[0.03]"
            >
              <PlusIcon className="h-4 w-4" />
              Add category
            </button>
            <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
              Renaming a category updates past expenses too. Removing a category hides it from pickers; old
              expenses keep their label.
            </p>
          </div>

          {/* Quick presets */}
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Quick presets
              </span>
              <span className="text-[11px] text-zinc-600">{presetDrafts.length}/20 · one-tap buttons</span>
            </div>
            {presetDrafts.length > 0 ? (
              <div className="mt-2 space-y-2">
                {presetDrafts.map((p, index) => (
                  <div key={index} className="space-y-2 rounded-xl border border-line bg-card2 p-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        value={p.emoji}
                        onChange={(e) => updatePresetDraft(index, { emoji: e.target.value.slice(0, 8) })}
                        aria-label={`Preset ${index + 1} emoji`}
                        className="h-10 w-10 shrink-0 rounded-xl border border-line bg-card text-center text-lg outline-none focus:border-white/25"
                      />
                      <input
                        value={p.label}
                        onChange={(e) => updatePresetDraft(index, { label: e.target.value.slice(0, 40) })}
                        placeholder="Label (e.g. Coffee)"
                        aria-label={`Preset ${index + 1} label`}
                        className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-card px-3 text-sm text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
                      />
                      <button
                        type="button"
                        aria-label={`Remove preset ${p.label || index + 1}`}
                        onClick={() => removePresetDraft(index)}
                        className="flex h-10 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-card text-zinc-400 transition active:scale-95"
                      >
                        <XIcon className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="flex h-10 min-w-0 flex-1 items-center gap-1 rounded-xl border border-line bg-card px-2.5 focus-within:border-white/25">
                        <span className="text-xs text-zinc-500">{symbol.trim()}</span>
                        <input
                          value={p.amount}
                          onChange={(e) => updatePresetDraft(index, { amount: e.target.value })}
                          inputMode="decimal"
                          placeholder="0.00"
                          aria-label={`Preset ${index + 1} amount`}
                          className="tnum min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-zinc-600"
                        />
                      </div>
                      <select
                        value={p.category}
                        onChange={(e) => updatePresetDraft(index, { category: e.target.value })}
                        aria-label={`Preset ${index + 1} category`}
                        className="h-10 min-w-0 flex-[1.4] rounded-xl border border-line bg-card px-2.5 text-xs text-zinc-200 outline-none focus:border-white/25"
                      >
                        {p.category && !presetCategoryOptions.includes(p.category) ? (
                          <option value={p.category}>{p.category}</option>
                        ) : null}
                        {presetCategoryOptions.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs text-zinc-500">
                No quick presets. Add one-tap buttons for things you log often.
              </p>
            )}
            <button
              type="button"
              onClick={addPresetDraft}
              disabled={presetDrafts.length >= 20}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/15 py-2.5 text-xs font-semibold text-zinc-300 transition active:scale-[0.99] active:bg-white/[0.03] disabled:opacity-40"
            >
              <PlusIcon className="h-4 w-4" />
              Add preset
            </button>
            <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
              Presets log instantly from Today with the current time. They use the same categories as expenses.
            </p>
          </div>

          {settingsError ? (
            <div className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
              {settingsError}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={savingSettings}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white py-3.5 text-[15px] font-semibold text-black transition active:scale-[0.99] disabled:opacity-60"
          >
            {savingSettings ? <Spinner className="h-4 w-4" /> : <CheckIcon className="h-4.5 w-4.5" strokeWidth={2.2} />}
            {savingSettings ? "Saving…" : "Save settings"}
          </button>
        </form>
      </section>

      {/* Account */}
      <section className="pb-1">
        <SectionLabel>Account</SectionLabel>
        <div className="rounded-3xl border border-line bg-card p-5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">API endpoint</div>
          <div className="mt-1 break-all font-mono text-xs text-zinc-300">{getStoredBase()}</div>
          <button
            type="button"
            onClick={onSignOut}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl border border-line bg-card2 py-3 text-sm font-semibold text-zinc-200 transition active:scale-[0.99]"
          >
            <LockIcon className="h-4 w-4" />
            Lock &amp; sign out
          </button>
          <p className="mt-2 text-center text-[11px] text-zinc-600">
            Your API key is stored only in this browser.
          </p>
        </div>
      </section>
    </div>
  );
}
