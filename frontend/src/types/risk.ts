export interface MonthOutcome { risk_percent: number; typical: number; bad_month: number; good_month: number; losing_chance: number; bad_dip: number }
export interface RiskPlanResponse {
  symbol: string; balance: number; stop_pips: number; trades: number; reward: number; cost_r: number; contract_note: string | null;
  size: { budget: number; lots: number; money_at_risk: number; fits: boolean; minimum_lot: number; minimum_lot_risk_percent: number } | null;
  contract: { pip_value: number; currency: string; balance: number | null; source: "mt5" | "standard" } | null;
  expected_r: number; break_even_win_rate: number; source: "journal" | "assumed"; journal_count: number; journal_needed: number;
  chosen: MonthOutcome; ladder: MonthOutcome[]; streak_typical: number; streak_bad: number; max_month_loss: number; largest_risk: number | null;
}
