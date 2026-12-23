import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  SavingsDeposit,
  SavingsDepositsResponse,
  SavingsPot,
  SavingsPotsResponse,
  Settings,
} from "../lib/types";
import { ApiError, apiDownload, apiFetch } from "../lib/api";
import {
  dayHeading,
  formatLocalTime,
  formatMoney,
  localDateInTz,
  localDateOfIso,
  localMonthInTz,
  monthLabel,
} from "../lib/format";
import { PotEditorSheet } from "./PotEditorSheet";
import { SavingsDepositSheet } from "./SavingsDepositSheet";
import { EmptyState, ErrorCard, ListSkeleton, MonthPicker, ProgressBar, SectionLabel, Spinner } from "./ui";
import { DownloadIcon, PencilIcon, PlusIcon } from "./icons";

interface Props {
  settings: Settings;
  version: number;
  onChanged: () => void;
  onUnauthorized: () => void;
  notify: (message: string, kind?: "ok" | "error") => void;
}

function PotCard({
  pot,
  currency,
  onClick,
}: {
  pot: SavingsPot;
  currency: string;
  onClick: () => void;
}) {
  const hasTarget = pot.target_cents !== null && pot.target_cents > 0;
  const pct = hasTarget && pot.target_cents ? (pot.saved_cents / pot.target_cents) * 100 : 0;
  const reached = hasTarget && pot.saved_cents >= (pot.target_cents ?? 0);

  return (
    <button
      type="button"
      onClick={onClick}
      className="block w-full rounded-2xl border border-line bg-card p-4 text-left transition active:scale-[0.99] active:bg-card2"
    >
      <div className="flex items-center gap-3">
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-xl"
          style={{ backgroundColor: `${pot.color}22`, border: `1px solid ${pot.color}44` }}
          aria-hidden="true"
        >
          {pot.emoji}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-semibold text-white">{pot.name}</span>
            <PencilIcon className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
          </div>
          <div className="mt-0.5 text-xs text-zinc-500">
            {pot.deposit_count} {pot.deposit_count === 1 ? "deposit" : "deposits"}
          </div>
        </div>
        <div className="tnum shrink-0 text-right text-[15px] font-semibold text-white">
          {formatMoney(pot.saved_cents, currency)}
        </div>
      </div>

      {hasTarget && pot.target_cents ? (
        <div className="mt-3">
          <ProgressBar percent={pct} color={pot.color} />
          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span className="tnum truncate">of {formatMoney(pot.target_cents, currency)}</span>
            <span className={`tnum shrink-0 font-semibold ${reached ? "text-emerald-300" : ""}`}>
              {reached ? "Goal reached 🎉" : `${Math.round(pct)}%`}
            </span>
          </div>
        </div>
      ) : (
        <div className="mt-3 text-xs text-zinc-500">No target set — tap to edit pot &amp; add a goal</div>
      )}
    </button>
  );
}

function SavingsDepositRow({
  deposit,
  settings,
  onClick,
}: {
  deposit: SavingsDeposit;
  settings: Settings;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-2xl border border-transparent bg-card px-3.5 py-3 text-left transition active:scale-[0.99] active:bg-card2"
    >
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg"
        style={{ backgroundColor: `${deposit.pot_color}22`, border: `1px solid ${deposit.pot_color}33` }}
        aria-hidden="true"
      >
        {deposit.pot_emoji}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-white">
          {deposit.note || deposit.pot_name}
        </span>
        <span className="mt-0.5 block truncate text-xs text-zinc-500">
          {deposit.note ? `${deposit.pot_name} · ` : ""}
          {formatLocalTime(deposit.deposited_at, settings.timezone)}
        </span>
      </span>
      <span className="tnum shrink-0 text-[15px] font-semibold text-emerald-300">
        +{formatMoney(deposit.amount_cents, deposit.currency || settings.currency)}
      </span>
    </button>
  );
}

export function SavingsTab({ settings, version, onChanged, onUnauthorized, notify }: Props) {
  const tz = settings.timezone;
  const todayStr = useMemo(() => localDateInTz(new Date(), tz), [tz, version]);
  const [month, setMonth] = useState(() => localMonthInTz(new Date(), tz));

  const [pots, setPots] = useState<SavingsPot[]>([]);
  const [totalSaved, setTotalSaved] = useState(0);
  const [monthSaved, setMonthSaved] = useState(0);
  const [potsLoading, setPotsLoading] = useState(true);
  const [potsError, setPotsError] = useState<string | null>(null);
  const [potsRetry, setPotsRetry] = useState(0);

  const [deposits, setDeposits] = useState<SavingsDeposit[]>([]);
  const [depositsTotalCents, setDepositsTotalCents] = useState(0);
  const [depositsTotalCount, setDepositsTotalCount] = useState(0);
  const [depositsLoading, setDepositsLoading] = useState(true);
  const [depositsError, setDepositsError] = useState<string | null>(null);
  const [depositsRetry, setDepositsRetry] = useState(0);

  const [depositSheetOpen, setDepositSheetOpen] = useState(false);
  const [editingDeposit, setEditingDeposit] = useState<SavingsDeposit | null>(null);
  const [potSheetOpen, setPotSheetOpen] = useState(false);
  const [editingPot, setEditingPot] = useState<SavingsPot | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    setPotsLoading(true);
    setPotsError(null);
    apiFetch<SavingsPotsResponse>("/api/savings/pots", { signal: ctrl.signal })
      .then((res) => {
        if (!alive) return;
        setPots(res.pots);
        setTotalSaved(res.total_saved_cents);
        setMonthSaved(res.month_saved_cents);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setPotsError(err instanceof Error ? err.message : "Could not load your savings pots.");
      })
      .finally(() => {
        if (alive) setPotsLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [version, potsRetry, onUnauthorized]);

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    setDepositsLoading(true);
    setDepositsError(null);
    apiFetch<SavingsDepositsResponse>(
      `/api/savings/deposits?month=${encodeURIComponent(month)}&limit=1000`,
      { signal: ctrl.signal },
    )
      .then((res) => {
        if (!alive) return;
        setDeposits(res.deposits);
        setDepositsTotalCents(res.total_cents);
        setDepositsTotalCount(res.total);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        setDepositsError(err instanceof Error ? err.message : "Could not load savings deposits.");
      })
      .finally(() => {
        if (alive) setDepositsLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [month, version, depositsRetry, onUnauthorized]);

  const depositGroups = useMemo(() => {
    const map = new Map<string, SavingsDeposit[]>();
    for (const deposit of deposits) {
      const date = localDateOfIso(deposit.deposited_at, tz);
      const bucket = map.get(date);
      if (bucket) bucket.push(deposit);
      else map.set(date, [deposit]);
    }
    return Array.from(map.entries());
  }, [deposits, tz]);

  const totalDepositCount = useMemo(
    () => pots.reduce((sum, pot) => sum + pot.deposit_count, 0),
    [pots],
  );

  const openAddDeposit = useCallback(() => {
    setEditingDeposit(null);
    setDepositSheetOpen(true);
  }, []);
  const openEditDeposit = useCallback((deposit: SavingsDeposit) => {
    setEditingDeposit(deposit);
    setDepositSheetOpen(true);
  }, []);
  const closeDepositSheet = useCallback(() => {
    setDepositSheetOpen(false);
    setEditingDeposit(null);
  }, []);

  const handleDepositSaved = useCallback(
    (deposit: SavingsDeposit, mode: "created" | "updated") => {
      setDepositSheetOpen(false);
      setEditingDeposit(null);
      notify(
        mode === "created"
          ? `Added ${formatMoney(deposit.amount_cents, settings.currency)} to ${deposit.pot_name}`
          : "Savings deposit updated",
      );
      onChanged();
    },
    [notify, onChanged, settings.currency],
  );

  const handleDepositDeleted = useCallback(() => {
    setDepositSheetOpen(false);
    setEditingDeposit(null);
    notify("Savings deposit deleted");
    onChanged();
  }, [notify, onChanged]);

  const openNewPot = useCallback(() => {
    setEditingPot(null);
    setPotSheetOpen(true);
  }, []);
  const openEditPot = useCallback((pot: SavingsPot) => {
    setEditingPot(pot);
    setPotSheetOpen(true);
  }, []);
  const closePotSheet = useCallback(() => {
    setPotSheetOpen(false);
    setEditingPot(null);
  }, []);

  const handlePotSaved = useCallback(
    (pot: SavingsPot, mode: "created" | "updated") => {
      setPotSheetOpen(false);
      setEditingPot(null);
      notify(mode === "created" ? `Savings pot “${pot.name}” created` : "Savings pot updated");
      onChanged();
    },
    [notify, onChanged],
  );

  const handlePotDeleted = useCallback(
    (_id: string, depositsDeleted: number) => {
      setPotSheetOpen(false);
      setEditingPot(null);
      notify(
        depositsDeleted > 0
          ? `Savings pot deleted (${depositsDeleted} ${depositsDeleted === 1 ? "deposit" : "deposits"} removed)`
          : "Savings pot deleted",
      );
      onChanged();
    },
    [notify, onChanged],
  );

  const handleExport = async () => {
    if (exporting || deposits.length === 0) return;
    setExporting(true);
    try {
      const { blob, filename } = await apiDownload(
        `/api/savings/deposits/export.csv?month=${encodeURIComponent(month)}`,
        `exptrack-savings-${month}.csv`,
      );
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

  const pageHeader = (
    <div className="flex items-end justify-between px-1">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">Savings</div>
        <h1 className="mt-0.5 text-xl font-bold tracking-tight">Pots &amp; goals</h1>
      </div>
      <button
        type="button"
        onClick={() => void handleExport()}
        disabled={exporting || deposits.length === 0}
        className="flex items-center gap-1.5 rounded-xl border border-line bg-card px-3 py-2 text-xs font-semibold text-zinc-200 transition active:scale-95 disabled:opacity-40"
      >
        {exporting ? <Spinner className="h-3.5 w-3.5" /> : <DownloadIcon className="h-4 w-4" />}
        CSV
      </button>
    </div>
  );

  if (potsLoading && pots.length === 0 && !potsError) {
    return (
      <div className="space-y-4">
        {pageHeader}
        <div className="h-[214px] animate-pulse-soft rounded-3xl border border-line bg-card" />
        <ListSkeleton rows={3} />
      </div>
    );
  }

  if (potsError && pots.length === 0) {
    return (
      <div className="space-y-4">
        {pageHeader}
        <ErrorCard
          message={potsError}
          onRetry={() => {
            setPotsRetry((n) => n + 1);
            setDepositsRetry((n) => n + 1);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {pageHeader}

      {/* Savings hero */}
      <section className="relative overflow-hidden rounded-3xl border border-line bg-gradient-to-b from-[#181818] to-[#101010] p-5">
        <div className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-emerald-500 opacity-20 blur-3xl" />
        <div className="relative flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-zinc-500">
            Total saved
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
            {pots.length} {pots.length === 1 ? "pot" : "pots"}
          </span>
        </div>
        <div className="tnum relative mt-2 text-[40px] font-bold leading-none tracking-tight">
          {formatMoney(totalSaved, settings.currency)}
        </div>

        <div className="relative mt-4 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl bg-white/[0.04] px-3.5 py-3">
            <div className="text-[11px] text-zinc-500">Saved this month</div>
            <div
              className={`tnum mt-0.5 text-base font-semibold ${
                monthSaved > 0 ? "text-emerald-300" : "text-zinc-200"
              }`}
            >
              {monthSaved > 0 ? "+" : ""}
              {formatMoney(monthSaved, settings.currency)}
            </div>
          </div>
          <div className="rounded-2xl bg-white/[0.04] px-3.5 py-3">
            <div className="text-[11px] text-zinc-500">Deposits logged</div>
            <div className="tnum mt-0.5 text-base font-semibold">{totalDepositCount}</div>
          </div>
        </div>
      </section>

      <button
        type="button"
        onClick={openAddDeposit}
        className="flex w-full items-center justify-center gap-2 rounded-2xl bg-white py-3.5 text-[15px] font-semibold text-black transition active:scale-[0.99]"
      >
        <PlusIcon className="h-5 w-5" strokeWidth={2.2} />
        Add to savings
      </button>

      {/* Pots */}
      <section>
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
            Savings pots
          </span>
          <button
            type="button"
            onClick={openNewPot}
            className="flex items-center gap-1 rounded-full border border-line bg-card px-3 py-1.5 text-[11px] font-semibold text-zinc-200 transition active:scale-95"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            New pot
          </button>
        </div>
        {potsError ? (
          <div className="mb-2">
            <ErrorCard message={potsError} onRetry={() => setPotsRetry((n) => n + 1)} />
          </div>
        ) : null}
        {pots.length === 0 ? (
          <EmptyState
            emoji="🐷"
            title="No savings pots yet"
            subtitle="Create a pot for each goal — Emergency Fund, Travel, ASB, anything."
          />
        ) : (
          <div className={`space-y-2.5 transition-opacity ${potsLoading ? "opacity-60" : "opacity-100"}`}>
            {pots.map((pot) => (
              <PotCard
                key={pot.id}
                pot={pot}
                currency={settings.currency}
                onClick={() => openEditPot(pot)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Deposits for the selected month */}
      <section>
        <SectionLabel
          right={
            deposits.length > 0
              ? `${deposits.length}${depositsTotalCount > deposits.length ? ` of ${depositsTotalCount}` : ""} · ${formatMoney(depositsTotalCents, settings.currency)}`
              : undefined
          }
        >
          Deposits
        </SectionLabel>
        <MonthPicker month={month} onChange={setMonth} />
        <div className="mt-3">
          {depositsError && deposits.length === 0 ? (
            <ErrorCard message={depositsError} onRetry={() => setDepositsRetry((n) => n + 1)} />
          ) : depositsLoading && deposits.length === 0 ? (
            <ListSkeleton rows={3} />
          ) : deposits.length === 0 ? (
            <EmptyState
              emoji="🪙"
              title={`No deposits in ${monthLabel(month)}`}
              subtitle="Tap Add to savings above to log money you set aside."
            />
          ) : (
            <div className={`space-y-4 transition-opacity ${depositsLoading ? "opacity-60" : "opacity-100"}`}>
              {depositsError ? (
                <ErrorCard message={depositsError} onRetry={() => setDepositsRetry((n) => n + 1)} />
              ) : null}
              {depositGroups.map(([date, items]) => {
                const dayTotal = items.reduce((sum, d) => sum + d.amount_cents, 0);
                return (
                  <div key={date}>
                    <div className="mb-2 flex items-center justify-between px-1">
                      <span className="text-xs font-semibold text-zinc-300">{dayHeading(date, todayStr)}</span>
                      <span className="tnum text-xs font-medium text-emerald-400/80">
                        +{formatMoney(dayTotal, settings.currency)}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {items.map((deposit) => (
                        <SavingsDepositRow
                          key={deposit.id}
                          deposit={deposit}
                          settings={settings}
                          onClick={() => openEditDeposit(deposit)}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <SavingsDepositSheet
        open={depositSheetOpen}
        deposit={editingDeposit}
        pots={pots}
        settings={settings}
        onClose={closeDepositSheet}
        onSaved={handleDepositSaved}
        onDeleted={handleDepositDeleted}
        onUnauthorized={onUnauthorized}
      />
      <PotEditorSheet
        open={potSheetOpen}
        pot={editingPot}
        settings={settings}
        onClose={closePotSheet}
        onSaved={handlePotSaved}
        onDeleted={handlePotDeleted}
        onUnauthorized={onUnauthorized}
      />
    </div>
  );
}
