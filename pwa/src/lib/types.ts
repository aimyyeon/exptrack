export interface Category {
  name: string;
  emoji: string;
  color: string;
}

export interface Preset {
  label: string;
  emoji: string;
  amount_cents: number;
  category: string;
}

export interface Settings {
  id: number;
  currency: string;
  daily_budget_cents: number;
  monthly_budget_cents: number;
  timezone: string;
  categories: Category[];
  presets?: Preset[];
}

export interface Expense {
  id: string;
  amount_cents: number;
  currency: string;
  original_amount_cents?: number | null;
  original_currency?: string | null;
  exchange_rate?: number | null;
  description: string;
  category: string;
  payment_method: string | null;
  spent_at: string;
  created_at: string;
  updated_at: string;
}

export interface FxRateResponse {
  from: string;
  to: string;
  rate: number;
  source: string;
  fetched_at: string;
  cached: boolean;
  stale: boolean;
}

export interface ExpenseListResponse {
  expenses: Expense[];
  total: number;
  limit: number;
  offset: number;
  timezone: string;
}

export interface SavingsPot {
  id: string;
  name: string;
  emoji: string;
  color: string;
  target_cents: number | null;
  saved_cents: number;
  deposit_count: number;
  created_at: string;
  updated_at: string;
}

export interface SavingsPotsResponse {
  currency: string;
  currency_code: string;
  currency_symbol: string;
  timezone: string;
  total_saved_cents: number;
  month_saved_cents: number;
  pots: SavingsPot[];
  generated_at: string;
}

export interface SavingsDeposit {
  id: string;
  pot_id: string;
  amount_cents: number;
  currency: string;
  note: string | null;
  deposited_at: string;
  created_at: string;
  updated_at: string;
  pot_name: string;
  pot_emoji: string;
  pot_color: string;
  pot_saved_cents?: number;
  total_saved_cents?: number;
  month_saved_cents?: number;
}

export interface SavingsDepositsResponse {
  deposits: SavingsDeposit[];
  total: number;
  total_cents: number;
  limit: number;
  offset: number;
  timezone: string;
  currency: string;
  currency_code: string;
  currency_symbol: string;
  generated_at: string;
}

export interface WidgetRecent {
  description: string;
  category: string;
  emoji?: string;
  amount_cents: number;
  time: string;
  date: string;
  is_today: boolean;
}

export interface WidgetSummary {
  date: string;
  currency: string;
  currency_code: string;
  today_total_cents: number;
  daily_budget_cents: number;
  month_total_cents: number;
  month_budget_cents: number;
  savings_total_cents?: number;
  savings_month_cents?: number;
  today_count: number;
  recent: WidgetRecent[];
  generated_at: string;
}

export type TabId = "today" | "history" | "savings" | "summary";
