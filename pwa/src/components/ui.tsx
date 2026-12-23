import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";

export function ProgressBar({ percent, color }: { percent: number; color: string }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)}>
      <div
        className="h-full rounded-full transition-[width,background-color] duration-500 ease-out"
        style={{ width: `${clamped}%`, backgroundColor: color }}
      />
    </div>
  );
}

export function MonthPicker({ month, onChange }: { month: string; onChange: (next: string) => void }) {
  const shift = (delta: number) => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + delta, 1));
    onChange(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  };
  return (
    <div className="flex items-center justify-between gap-2">
      <button
        type="button"
        aria-label="Previous month"
        onClick={() => shift(-1)}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-card text-zinc-300 transition active:scale-95 active:bg-card2"
      >
        <ChevronLeftIcon className="h-5 w-5" />
      </button>
      <input
        type="month"
        aria-label="Month"
        value={month}
        onChange={(e) => {
          if (/^\d{4}-\d{2}$/.test(e.target.value)) onChange(e.target.value);
        }}
        className="tnum h-10 min-w-0 flex-1 rounded-xl border border-line bg-card px-3 text-center text-sm font-semibold text-white outline-none focus:border-white/25"
      />
      <button
        type="button"
        aria-label="Next month"
        onClick={() => shift(1)}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-card text-zinc-300 transition active:scale-95 active:bg-card2"
      >
        <ChevronRightIcon className="h-5 w-5" />
      </button>
    </div>
  );
}

export function Spinner({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse-soft rounded-xl bg-white/[0.06] ${className}`} />;
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
          <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
          <Skeleton className="h-3.5 w-14" />
        </div>
      ))}
    </div>
  );
}

export function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-2xl border border-red-500/25 bg-red-500/10 p-4 text-sm text-red-200">
      <div className="font-medium text-red-100">Couldn't load data</div>
      <div className="mt-1 text-red-200/80">{message}</div>
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 rounded-xl bg-red-500/20 px-3.5 py-2 text-xs font-semibold text-red-100 transition active:scale-95"
      >
        Try again
      </button>
    </div>
  );
}

export function EmptyState({ emoji, title, subtitle }: { emoji: string; title: string; subtitle?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/10 bg-card/60 px-6 py-10 text-center">
      <div className="text-4xl">{emoji}</div>
      <div className="mt-3 text-[15px] font-semibold text-white">{title}</div>
      {subtitle ? <div className="mt-1 max-w-[16rem] text-xs leading-relaxed text-zinc-500">{subtitle}</div> : null}
    </div>
  );
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between px-1">
      <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-zinc-500">{children}</span>
      {right ? <span className="tnum text-xs text-zinc-500">{right}</span> : null}
    </div>
  );
}
