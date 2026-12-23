import { useEffect, useRef, useState } from "react";
import type { SavingsDeposit, SavingsPot, Settings } from "../lib/types";
import { ApiError, apiFetch } from "../lib/api";
import {
  centsToAmountString,
  currencySymbol,
  nowDatetimeLocalValue,
  parseAmountInput,
  toDatetimeLocalValue,
} from "../lib/format";
import { Spinner } from "./ui";
import { TrashIcon, XIcon } from "./icons";

interface Props {
  open: boolean;
  deposit: SavingsDeposit | null;
  pots: SavingsPot[];
  settings: Settings;
  onClose: () => void;
  onSaved: (deposit: SavingsDeposit, mode: "created" | "updated") => void;
  onDeleted: (id: string) => void;
  onUnauthorized: () => void;
}

export function SavingsDepositSheet({
  open,
  deposit,
  pots,
  settings,
  onClose,
  onSaved,
  onDeleted,
  onUnauthorized,
}: Props) {
  const [amount, setAmount] = useState("");
  const [selectedPotId, setSelectedPotId] = useState("");
  const [newPotName, setNewPotName] = useState("");
  const [note, setNote] = useState("");
  const [depositedAt, setDepositedAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const busy = submitting || deleting;

  // Reset the form whenever the sheet opens for a new (or edited) deposit.
  // `pots` is intentionally read only at open time so late-loading pots never wipe typed input.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmDelete(false);
    setSubmitting(false);
    setDeleting(false);
    if (deposit) {
      setAmount(centsToAmountString(deposit.amount_cents));
      setSelectedPotId(deposit.pot_id);
      setNewPotName("");
      setNote(deposit.note ?? "");
      setDepositedAt(toDatetimeLocalValue(deposit.deposited_at, settings.timezone));
    } else {
      setAmount("");
      setSelectedPotId(pots[0]?.id ?? "");
      setNewPotName("");
      setNote("");
      setDepositedAt(nowDatetimeLocalValue(settings.timezone));
    }
    if (!deposit) {
      const t = window.setTimeout(() => amountRef.current?.focus(), 180);
      return () => window.clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, deposit, settings.timezone]);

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

  if (!open) return null;

  const isEdit = deposit !== null;
  const symbol = currencySymbol(settings.currency);
  const typedPot = newPotName.trim();
  const matchedExisting = typedPot
    ? pots.find((p) => p.name.toLowerCase() === typedPot.toLowerCase())
    : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cents = parseAmountInput(amount);
    if (cents === null) {
      setError("Enter a valid amount greater than 0 (e.g. 50 or 50.00).");
      return;
    }
    if (!typedPot && !selectedPotId) {
      setError("Pick a savings pot or type a new one.");
      return;
    }
    if (!depositedAt) {
      setError("Pick the date and time of this deposit.");
      return;
    }
    setSubmitting(true);
    setError(null);
    const body = {
      amount: Number((cents / 100).toFixed(2)),
      note: note.trim() || null,
      deposited_at: depositedAt,
      ...(typedPot ? { pot: typedPot } : { pot_id: selectedPotId }),
    };
    try {
      if (isEdit && deposit) {
        const updated = await apiFetch<SavingsDeposit>(
          `/api/savings/deposits/${encodeURIComponent(deposit.id)}`,
          { method: "PATCH", body },
        );
        onSaved(updated, "updated");
      } else {
        const created = await apiFetch<SavingsDeposit>("/api/savings/deposits", { method: "POST", body });
        onSaved(created, "created");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not save the savings deposit.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deposit || busy) return;
    setDeleting(true);
    setError(null);
    try {
      await apiFetch(`/api/savings/deposits/${encodeURIComponent(deposit.id)}`, { method: "DELETE" });
      onDeleted(deposit.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not delete the savings deposit.");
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
      aria-label={isEdit ? "Edit savings deposit" : "Add to savings"}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up relative max-h-[93dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] border-t border-white/10 bg-card px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15" />

        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">{isEdit ? "Edit deposit" : "Add to savings"}</h2>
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

        {/* Amount */}
        <label className="block">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Amount</span>
          <div className="mt-1 flex items-center gap-2 border-b border-white/10 pb-2 focus-within:border-emerald-400/60">
            <span className="text-2xl font-bold text-zinc-500">{symbol.trim()}</span>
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
        </label>

        {/* Which pot */}
        <div className="mt-4">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
            Which savings pot?
          </span>
          {pots.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-2">
              {pots.map((pot) => {
                const selected = !typedPot && selectedPotId === pot.id;
                return (
                  <button
                    key={pot.id}
                    type="button"
                    onClick={() => {
                      setSelectedPotId(pot.id);
                      setNewPotName("");
                      if (error) setError(null);
                    }}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-semibold transition active:scale-95 ${
                      selected ? "text-white" : "border-line bg-card2 text-zinc-300"
                    }`}
                    style={
                      selected
                        ? { borderColor: pot.color, backgroundColor: `${pot.color}26` }
                        : undefined
                    }
                  >
                    <span aria-hidden="true">{pot.emoji}</span>
                    <span>{pot.name}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-xs text-zinc-500">
              No pots yet — type a name below to create your first one.
            </p>
          )}

          <label className="mt-3 block">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
              Or type a new pot
            </span>
            <input
              value={newPotName}
              onChange={(e) => {
                setNewPotName(e.target.value.slice(0, 40));
                if (error) setError(null);
              }}
              maxLength={40}
              placeholder="e.g. ASB, Tabung Haji, Travel"
              aria-label="New savings pot name"
              className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3.5 py-3 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
            />
          </label>
          {typedPot ? (
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
              {matchedExisting
                ? `Will be added to your existing “${matchedExisting.name}” pot.`
                : "A new pot will be created automatically as 🏦 — tap the pot afterward to change its emoji, color and target."}
            </p>
          ) : null}
        </div>

        {/* Note */}
        <label className="mt-4 block">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
            Note <span className="normal-case tracking-normal text-zinc-600">(optional)</span>
          </span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={140}
            placeholder="e.g. Monthly top-up, bonus"
            aria-label="Note"
            className="mt-1.5 w-full rounded-xl border border-line bg-card2 px-3.5 py-3 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
          />
        </label>

        {/* When */}
        <label className="mt-4 block">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">When</span>
          <input
            type="datetime-local"
            value={depositedAt}
            onChange={(e) => setDepositedAt(e.target.value)}
            aria-label="When"
            className="tnum mt-1.5 w-full min-w-0 rounded-xl border border-line bg-card2 px-3 py-2.5 text-sm text-white outline-none focus:border-white/25"
          />
        </label>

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
          {submitting ? "Saving…" : isEdit ? "Save changes" : "Add to savings"}
        </button>

        {isEdit ? (
          <div className="mt-3">
            {confirmDelete ? (
              <div className="flex items-center justify-between gap-2 rounded-2xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5">
                <span className="text-sm text-red-100">Delete this deposit?</span>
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
                Delete deposit
              </button>
            )}
          </div>
        ) : null}
      </form>
    </div>
  );
}
