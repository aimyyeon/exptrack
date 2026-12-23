import type { Expense, Settings } from "../lib/types";
import { categoryMeta, formatLocalTime, formatMoney } from "../lib/format";

export function ExpenseRow({
  expense,
  settings,
  onClick,
}: {
  expense: Expense;
  settings: Settings;
  onClick: () => void;
}) {
  const meta = categoryMeta(settings.categories, expense.category);
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-2xl border border-transparent bg-card px-3.5 py-3 text-left transition active:scale-[0.99] active:bg-card2"
    >
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg"
        style={{ backgroundColor: `${meta.color}22`, border: `1px solid ${meta.color}33` }}
        aria-hidden="true"
      >
        {meta.emoji}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-white">{expense.description}</span>
        <span className="mt-0.5 block truncate text-xs text-zinc-500">
          {expense.category} · {formatLocalTime(expense.spent_at, settings.timezone)}
          {expense.payment_method ? ` · ${expense.payment_method}` : ""}
        </span>
      </span>
      <span className="tnum shrink-0 text-right">
        <span className="block text-[15px] font-semibold text-white">
          {formatMoney(expense.amount_cents, expense.currency || settings.currency)}
        </span>
        {expense.original_currency && expense.original_amount_cents ? (
          <span className="mt-0.5 block text-[11px] font-medium text-zinc-400">
            {formatMoney(expense.original_amount_cents, expense.original_currency)}
          </span>
        ) : null}
      </span>
    </button>
  );
}
