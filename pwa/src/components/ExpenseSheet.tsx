import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Category, Expense, FxRateResponse, Settings } from "../lib/types";
import { ApiError, apiFetch } from "../lib/api";
import {
  CURRENCY_LABELS,
  CURRENCY_OPTIONS,
  PAYMENT_METHODS,
  centsToAmountString,
  currencySymbol,
  formatMoney,
  nowDatetimeLocalValue,
  parseAmountInput,
  toDatetimeLocalValue,
} from "../lib/format";
import { Spinner } from "./ui";
import { TrashIcon, XIcon } from "./icons";

interface Props {
  open: boolean;
  expense: Expense | null;
  settings: Settings;
  onClose: () => void;
  onSaved: (expense: Expense, mode: "created" | "updated") => void;
  onDeleted: (id: string) => void;
  onUnauthorized: () => void;
}

function parseRateInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return null;
  return Math.round(n * 1_000_000) / 1_000_000;
}

function formatRate(rate: number): string {
  if (rate >= 100) return rate.toFixed(2);
  if (rate >= 1) return rate.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return rate.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

export function ExpenseSheet({ open, expense, settings, onClose, onSaved, onDeleted, onUnauthorized }: Props) {
  const baseCurrency = settings.currency.toUpperCase();
  const [amount, setAmount] = useState("");
  const [inputCurrency, setInputCurrency] = useState(baseCurrency);
  const [fxRate, setFxRate] = useState("");
  const [fxMeta, setFxMeta] = useState<{ source: string; fetchedAt: string; stale: boolean; custom: boolean } | null>(
    null,
  );
  const [fxLoading, setFxLoading] = useState(false);
  const [fxError, setFxError] = useState<string | null>(null);
  const [editingRate, setEditingRate] = useState(false);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [spentAt, setSpentAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const fxAbortRef = useRef<AbortController | null>(null);
  const busy = submitting || deleting;

  const isForeign = inputCurrency !== baseCurrency;

  const fetchLiveRate = useCallback(
    async (fromCode: string, forceRefresh = false) => {
      if (fromCode === baseCurrency) {
        setFxRate("");
        setFxMeta(null);
        setFxError(null);
        setFxLoading(false);
        return;
      }
      fxAbortRef.current?.abort();
      const ctrl = new AbortController();
      fxAbortRef.current = ctrl;
      setFxLoading(true);
      setFxError(null);
      try {
        const qs = new URLSearchParams({ from: fromCode, to: baseCurrency });
        if (forceRefresh) qs.set("refresh", "1");
        const res = await apiFetch<FxRateResponse>(`/api/fx?${qs.toString()}`, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setFxRate(String(res.rate));
        setFxMeta({
          source: res.source,
          fetchedAt: res.fetched_at,
          stale: res.stale,
          custom: false,
        });
        setEditingRate(false);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setFxError(err instanceof Error ? err.message : "Could not fetch live rate. Enter a custom rate below.");
        setEditingRate(true);
      } finally {
        if (!ctrl.signal.aborted) setFxLoading(false);
      }
    },
    [baseCurrency, onUnauthorized],
  );

  // Reset the form whenever the sheet opens for a new (or edited) expense.
  useEffect(() => {
    if (!open) {
      fxAbortRef.current?.abort();
      return;
    }
    setError(null);
    setConfirmDelete(false);
    setSubmitting(false);
    setDeleting(false);
    setFxError(null);
    setFxLoading(false);
    setEditingRate(false);

    if (expense) {
      const hasOrig = Boolean(
        expense.original_currency &&
          expense.original_amount_cents &&
          expense.original_currency.toUpperCase() !== baseCurrency,
      );
      if (hasOrig && expense.original_currency && expense.original_amount_cents) {
        setInputCurrency(expense.original_currency.toUpperCase());
        setAmount(centsToAmountString(expense.original_amount_cents));
        if (expense.exchange_rate) {
          setFxRate(String(expense.exchange_rate));
          setFxMeta({ source: "saved", fetchedAt: expense.updated_at, stale: false, custom: false });
        } else {
          setFxRate("");
          setFxMeta(null);
        }
      } else {
        setInputCurrency(baseCurrency);
        setAmount(centsToAmountString(expense.amount_cents));
        setFxRate("");
        setFxMeta(null);
      }
      setDescription(expense.description);
      setCategory(expense.category);
      setPaymentMethod(expense.payment_method ?? "");
      setSpentAt(toDatetimeLocalValue(expense.spent_at, settings.timezone));
    } else {
      setInputCurrency(baseCurrency);
      setAmount("");
      setFxRate("");
      setFxMeta(null);
      setDescription("");
      setCategory(settings.categories[0]?.name ?? "Other");
      setPaymentMethod("");
      setSpentAt(nowDatetimeLocalValue(settings.timezone));
    }
    if (!expense) {
      const t = window.setTimeout(() => amountRef.current?.focus(), 180);
      return () => window.clearTimeout(t);
    }
  }, [open, expense, settings, baseCurrency]);

  // Lock background scroll while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Close on Escape (desktop).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  // Quick currency pills: base currency first, then SAR, SGD, USD (deduped).
  const quickCurrencies = useMemo(() => {
    const preferred = [baseCurrency, "SAR", "SGD", "USD"];
    const unique: string[] = [];
    for (const code of preferred) {
      if (!unique.includes(code)) unique.push(code);
    }
    return unique;
  }, [baseCurrency]);

  const allCurrencyOptions = useMemo(() => {
    const list = [baseCurrency, ...CURRENCY_OPTIONS.filter((c) => c !== baseCurrency)];
    if (inputCurrency && !list.includes(inputCurrency)) list.push(inputCurrency);
    return list;
  }, [baseCurrency, inputCurrency]);

  if (!open) return null;

  const categories: Category[] = [...settings.categories];
  if (category && !categories.some((c) => c.name === category)) {
    categories.push({ name: category, emoji: "📦", color: "#9CA3AF" });
  }
  const isEdit = expense !== null;
  const activeSymbol = currencySymbol(inputCurrency).trim();
  const parsedAmountCents = parseAmountInput(amount);
  const parsedRate = parseRateInput(fxRate);
  const convertedPreviewCents =
    isForeign && parsedAmountCents !== null && parsedRate !== null
      ? Math.max(1, Math.round(parsedAmountCents * parsedRate))
      : null;

  const selectCurrency = (nextCodeRaw: string) => {
    const nextCode = nextCodeRaw.trim().toUpperCase();
    if (!nextCode || nextCode === inputCurrency) return;
    setInputCurrency(nextCode);
    setError(null);
    setFxError(null);
    if (nextCode === baseCurrency) {
      fxAbortRef.current?.abort();
      setFxRate("");
      setFxMeta(null);
      setFxLoading(false);
      setEditingRate(false);
    } else {
      setFxRate("");
      setFxMeta(null);
      void fetchLiveRate(nextCode, false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cents = parseAmountInput(amount);
    if (cents === null) {
      setError("Enter a valid amount greater than 0 (e.g. 12.50).");
      return;
    }
    if (!spentAt) {
      setError("Pick the date and time of this expense.");
      return;
    }

    let body: Record<string, unknown>;
    if (isForeign) {
      const rate = parseRateInput(fxRate);
      if (rate === null) {
        if (fxLoading) {
          setError("Still fetching the live exchange rate — wait a second or tap Edit rate.");
        } else {
          setError(`Enter a valid exchange rate for 1 ${inputCurrency} → ${baseCurrency}.`);
          setEditingRate(true);
        }
        return;
      }
      body = {
        original_amount: Number((cents / 100).toFixed(2)),
        original_currency: inputCurrency,
        exchange_rate: rate,
        category,
        description: description.trim(),
        payment_method: paymentMethod || null,
        spent_at: spentAt,
      };
    } else {
      body = {
        amount: Number((cents / 100).toFixed(2)),
        ...(isEdit ? { original_currency: null } : {}),
        category,
        description: description.trim(),
        payment_method: paymentMethod || null,
        spent_at: spentAt,
      };
    }

    setSubmitting(true);
    setError(null);
    try {
      if (isEdit && expense) {
        const updated = await apiFetch<Expense>(`/api/expenses/${encodeURIComponent(expense.id)}`, {
          method: "PATCH",
          body,
        });
        onSaved(updated, "updated");
      } else {
        const created = await apiFetch<Expense>("/api/expenses", { method: "POST", body });
        onSaved(created, "created");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not save the expense.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!expense || busy) return;
    setDeleting(true);
    setError(null);
    try {
      await apiFetch(`/api/expenses/${encodeURIComponent(expense.id)}`, { method: "DELETE" });
      onDeleted(expense.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not delete the expense.");
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? "Edit expense" : "Add expense"}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up relative max-h-[93dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] border-t border-white/10 bg-card px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15" />

        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">{isEdit ? "Edit expense" : "Add expense"}</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.06] text-zinc-400 transition active:scale-95"
          >
            <XIcon className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Amount + Currency selector */}
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Amount</span>
            <div className="flex items-center gap-1.5">
              {quickCurrencies.map((code) => {
                const active = inputCurrency === code;
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => selectCurrency(code)}
                    disabled={busy}
                    className={`rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition active:scale-95 ${
                      active
                        ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200"
                        : "border-white/10 bg-card2 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {code}
                  </button>
                );
              })}
              <select
                value={inputCurrency}
                onChange={(e) => selectCurrency(e.target.value)}
                disabled={busy}
                aria-label="Currency"
                className="rounded-lg border border-white/10 bg-card2 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-300 outline-none focus:border-emerald-400/50"
              >
                {allCurrencyOptions.map((code) => (
                  <option key={code} value={code}>
                    {code}
                    {CURRENCY_LABELS[code] ? ` · ${CURRENCY_LABELS[code]}` : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-1 flex items-center gap-2 border-b border-white/10 pb-2 focus-within:border-emerald-400/60">
            <span className="text-2xl font-bold text-zinc-500">{activeSymbol}</span>
            <input
              ref={amountRef}
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                if (error) setError(null);
              }}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              aria-label="Amount"
              className="tnum min-w-0 flex-1 bg-transparent text-[38px] font-bold leading-none tracking-tight text-white outline-none placeholder:text-zinc-700"
            />
          </div>

          {/* Live FX conversion strip when entering a foreign currency */}
          {isForeign ? (
            <div className="mt-2.5 rounded-xl border border-white/10 bg-card2 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  {convertedPreviewCents !== null ? (
                    <div className="tnum text-sm font-semibold text-emerald-300">
                      ≈ {formatMoney(convertedPreviewCents, baseCurrency)}
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-400">
                      {fxLoading
                        ? `Fetching live ${inputCurrency} → ${baseCurrency} rate…`
                        : `Converts to ${baseCurrency} automatically`}
                    </div>
                  )}
                  <div className="tnum mt-0.5 text-[11px] text-zinc-500">
                    {parsedRate !== null ? (
                      <>
                        1 {inputCurrency} = {formatRate(parsedRate)} {baseCurrency}
                        {fxMeta?.custom
                          ? " · custom"
                          : fxMeta?.source === "saved"
                            ? " · saved rate"
                            : fxMeta?.stale
                              ? " · cached"
                              : " · live"}
                      </>
                    ) : fxLoading ? (
                      "Connecting to live FX…"
                    ) : (
                      "No rate loaded yet"
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void fetchLiveRate(inputCurrency, true)}
                    disabled={busy || fxLoading}
                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-semibold text-zinc-300 transition active:scale-95 disabled:opacity-50"
                  >
                    {fxLoading ? "…" : "Live"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingRate((v) => !v)}
                    disabled={busy}
                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] font-semibold text-zinc-300 transition active:scale-95"
                  >
                    {editingRate ? "Done" : "Edit rate"}
                  </button>
                </div>
              </div>

              {editingRate ? (
                <label className="mt-2 flex items-center gap-2 border-t border-white/10 pt-2">
                  <span className="shrink-0 text-xs text-zinc-400">1 {inputCurrency} =</span>
                  <input
                    value={fxRate}
                    onChange={(e) => {
                      setFxRate(e.target.value);
                      setFxMeta({ source: "custom", fetchedAt: new Date().toISOString(), stale: false, custom: true });
                      if (error) setError(null);
                    }}
                    inputMode="decimal"
                    placeholder="1.12"
                    aria-label="Exchange rate"
                    className="tnum min-w-0 flex-1 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-sm text-white outline-none focus:border-emerald-400/60"
                  />
                  <span className="shrink-0 text-xs font-semibold text-zinc-400">{baseCurrency}</span>
                </label>
              ) : null}

              {fxError ? <div className="mt-1.5 text-xs text-amber-300">{fxError}</div> : null}
            </div>
          ) : null}
        </div>

        {/* What for */}
        <label className="mt-4 block">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">What for?</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={140}
            placeholder={isForeign && inputCurrency === "SAR" ? "e.g. AlBaik meal, Zamzam, taxi" : "e.g. Nasi lemak + teh ais"}
            aria-label="What for?"
            className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3.5 py-3 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
          />
        </label>

        {/* Category */}
        <div className="mt-4">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Category</span>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {categories.map((c) => {
              const selected = c.name === category;
              return (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => setCategory(c.name)}
                  className="flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-center transition active:scale-[0.97]"
                  style={{
                    borderColor: selected ? c.color : "rgba(255,255,255,0.08)",
                    backgroundColor: selected ? `${c.color}26` : "#1c1c1e",
                  }}
                >
                  <span className="text-xl leading-none" aria-hidden="true">
                    {c.emoji}
                  </span>
                  <span
                    className={`text-[11px] font-medium leading-tight ${selected ? "text-white" : "text-zinc-400"}`}
                  >
                    {c.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Time + payment method */}
        <div className="mt-4 grid grid-cols-1 gap-2.5">
          <label className="block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">When</span>
            <input
              type="datetime-local"
              value={spentAt}
              onChange={(e) => setSpentAt(e.target.value)}
              aria-label="When"
              className="tnum mt-1.5 w-full min-w-0 rounded-xl border border-line bg-card2 px-3 py-2.5 text-sm text-white outline-none focus:border-white/25"
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Paid with</span>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              aria-label="Paid with"
              className="mt-1.5 w-full min-w-0 rounded-xl border border-line bg-card2 px-3 py-2.5 text-sm text-white outline-none focus:border-white/25"
            >
              <option value="">Not set</option>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              {paymentMethod && !PAYMENT_METHODS.includes(paymentMethod) ? (
                <option value={paymentMethod}>{paymentMethod}</option>
              ) : null}
            </select>
          </label>
        </div>

        {error ? (
          <div className="mt-4 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        <button
          type="submit"
          disabled={busy}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-2xl bg-white py-3.5 text-[15px] font-semibold text-black transition active:scale-[0.99] disabled:opacity-60"
        >
          {submitting ? <Spinner className="h-4 w-4" /> : null}
          {submitting ? "Saving…" : isEdit ? "Save changes" : "Add expense"}
        </button>

        {isEdit ? (
          <div className="mt-3">
            {confirmDelete ? (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5">
                <span className="text-sm text-red-100">Delete this expense?</span>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    disabled={busy}
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={busy}
                    className="flex items-center gap-1 rounded-lg bg-red-500 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                  >
                    {deleting ? <Spinner className="h-3 w-3" /> : null}
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={busy}
                className="flex w-full items-center justify-center gap-1.5 rounded-2xl py-2.5 text-sm font-medium text-red-400 transition active:scale-[0.99]"
              >
                <TrashIcon className="h-4 w-4" />
                Delete expense
              </button>
            )}
          </div>
        ) : null}
      </form>
    </div>
  );
}
