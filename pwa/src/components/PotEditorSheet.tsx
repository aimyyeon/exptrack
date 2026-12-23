import { useEffect, useRef, useState } from "react";
import type { SavingsPot, Settings } from "../lib/types";
import { ApiError, apiFetch } from "../lib/api";
import {
  COLOR_PALETTE,
  centsToAmountString,
  currencySymbol,
  formatMoney,
  parseAmountInput,
} from "../lib/format";
import { Spinner } from "./ui";
import { TrashIcon, XIcon } from "./icons";

interface Props {
  open: boolean;
  pot: SavingsPot | null;
  settings: Settings;
  onClose: () => void;
  onSaved: (pot: SavingsPot, mode: "created" | "updated") => void;
  onDeleted: (id: string, depositsDeleted: number) => void;
  onUnauthorized: () => void;
}

export function PotEditorSheet({ open, pot, settings, onClose, onSaved, onDeleted, onUnauthorized }: Props) {
  const [emoji, setEmoji] = useState("🏦");
  const [name, setName] = useState("");
  const [color, setColor] = useState("#22C55E");
  const [targetInput, setTargetInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const busy = submitting || deleting;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmDelete(false);
    setSubmitting(false);
    setDeleting(false);
    if (pot) {
      setEmoji(pot.emoji);
      setName(pot.name);
      setColor(/^#[0-9a-fA-F]{6}$/.test(pot.color) ? pot.color : "#22C55E");
      setTargetInput(pot.target_cents ? centsToAmountString(pot.target_cents) : "");
    } else {
      setEmoji("🏦");
      setName("");
      setColor("#22C55E");
      setTargetInput("");
    }
    if (!pot) {
      const t = window.setTimeout(() => nameRef.current?.focus(), 180);
      return () => window.clearTimeout(t);
    }
  }, [open, pot]);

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

  const isEdit = pot !== null;
  const symbol = currencySymbol(settings.currency);
  const previewColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#22C55E";
  const previewEmoji = emoji.trim() || "🏦";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setError("Give this savings pot a name.");
      return;
    }
    const rawTarget = targetInput.trim();
    let targetCents: number | null = null;
    if (rawTarget !== "") {
      targetCents = parseAmountInput(rawTarget);
      if (targetCents === null) {
        setError("Enter a target greater than 0, or leave it blank for no target.");
        return;
      }
    }
    setSubmitting(true);
    setError(null);
    const body = {
      name: cleanName,
      emoji: emoji.trim() || "🏦",
      color: previewColor,
      target_cents: targetCents,
    };
    try {
      if (isEdit && pot) {
        const updated = await apiFetch<SavingsPot>(`/api/savings/pots/${encodeURIComponent(pot.id)}`, {
          method: "PATCH",
          body,
        });
        onSaved(updated, "updated");
      } else {
        const created = await apiFetch<SavingsPot>("/api/savings/pots", { method: "POST", body });
        onSaved(created, "created");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not save the savings pot.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!pot || busy) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await apiFetch<{ deleted: boolean; deposits_deleted?: number }>(
        `/api/savings/pots/${encodeURIComponent(pot.id)}`,
        { method: "DELETE" },
      );
      onDeleted(pot.id, res.deposits_deleted ?? 0);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not delete the savings pot.");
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
      aria-label={isEdit ? "Edit savings pot" : "New savings pot"}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up relative max-h-[93dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] border-t border-white/10 bg-card px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-3"
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15" />

        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">{isEdit ? "Edit savings pot" : "New savings pot"}</h2>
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

        {/* Live preview */}
        <div className="mb-4 flex items-center gap-3 rounded-2xl border border-line bg-card2/60 p-3">
          <span
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-2xl"
            style={{ backgroundColor: `${previewColor}22`, border: `1px solid ${previewColor}44` }}
            aria-hidden="true"
          >
            {previewEmoji}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold text-white">{name.trim() || "New pot"}</div>
            <div className="mt-0.5 text-xs text-zinc-500">
              {pot
                ? `${pot.deposit_count} ${pot.deposit_count === 1 ? "deposit" : "deposits"} · ${formatMoney(pot.saved_cents, settings.currency)} saved`
                : "No deposits yet"}
            </div>
          </div>
        </div>

        {/* Emoji + name */}
        <div className="flex items-center gap-2">
          <label className="block w-16 shrink-0">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Emoji</span>
            <input
              value={emoji}
              onChange={(e) => setEmoji(e.target.value.slice(0, 8))}
              aria-label="Pot emoji"
              className="mt-1.5 h-11 w-full rounded-xl border border-line bg-card2 text-center text-xl outline-none focus:border-white/25"
            />
          </label>
          <label className="block min-w-0 flex-1">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Name</span>
            <input
              ref={nameRef}
              value={name}
              onChange={(e) => {
                setName(e.target.value.slice(0, 40));
                if (error) setError(null);
              }}
              maxLength={40}
              placeholder="e.g. Emergency Fund"
              aria-label="Pot name"
              className="mt-1.5 h-11 w-full rounded-xl border border-line bg-card2 px-3.5 text-[15px] text-white outline-none placeholder:text-zinc-600 focus:border-white/25"
            />
          </label>
        </div>

        {/* Color */}
        <div className="mt-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Color</span>
            <input
              type="color"
              value={previewColor}
              onChange={(e) => setColor(e.target.value)}
              aria-label="Pot color picker"
              className="h-7 w-10 cursor-pointer rounded-lg border border-line bg-card2 p-0.5"
            />
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {COLOR_PALETTE.map((swatch) => {
              const active = previewColor.toLowerCase() === swatch.toLowerCase();
              return (
                <button
                  key={swatch}
                  type="button"
                  aria-label={`Use color ${swatch}`}
                  aria-pressed={active}
                  onClick={() => setColor(swatch)}
                  className={`h-7 w-7 rounded-full transition active:scale-90 ${
                    active ? "ring-2 ring-white ring-offset-2 ring-offset-card" : ""
                  }`}
                  style={{ backgroundColor: swatch }}
                />
              );
            })}
          </div>
        </div>

        {/* Target */}
        <label className="mt-4 block">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
            Target amount <span className="normal-case tracking-normal text-zinc-600">(optional)</span>
          </span>
          <div className="mt-1.5 flex items-center gap-1.5 rounded-xl border border-line bg-card2 px-3.5 py-3 focus-within:border-white/25">
            <span className="text-sm text-zinc-500">{symbol.trim()}</span>
            <input
              value={targetInput}
              onChange={(e) => {
                setTargetInput(e.target.value);
                if (error) setError(null);
              }}
              inputMode="decimal"
              autoComplete="off"
              placeholder="No target"
              aria-label="Target amount"
              className="tnum min-w-0 flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-zinc-600"
            />
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-600">
            Set a savings goal to see a progress bar on this pot. Leave blank to track it without a target.
          </p>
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
          {submitting ? "Saving…" : isEdit ? "Save changes" : "Create pot"}
        </button>

        {isEdit && pot ? (
          <div className="mt-3">
            {confirmDelete ? (
              <div className="rounded-2xl border border-red-500/25 bg-red-500/10 px-3.5 py-3">
                <div className="text-sm font-semibold text-red-100">Delete “{pot.name}”?</div>
                <p className="mt-1 text-xs leading-relaxed text-red-200/80">
                  {pot.deposit_count > 0
                    ? `This also permanently deletes ${pot.deposit_count} ${
                        pot.deposit_count === 1 ? "deposit" : "deposits"
                      } totalling ${formatMoney(pot.saved_cents, settings.currency)}.`
                    : "This pot has no deposits."}
                </p>
                <div className="mt-3 flex items-center justify-end gap-2">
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
                    Delete pot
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
                Delete pot
              </button>
            )}
          </div>
        ) : null}
      </form>
    </div>
  );
}
