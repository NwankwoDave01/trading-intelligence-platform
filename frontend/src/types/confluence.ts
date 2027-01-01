import type { Candle } from "@/types/api";

export type Side = "buy" | "sell";
export type ItemStatus = "supports" | "against" | "neutral";
export type Frame = "1h" | "15m" | "3m";

export interface ConfluenceItem { key: string; title: string; status: ItemStatus; detail: string }
export interface Checklist { side: Side; supports: number; against: number; total: number; items: ConfluenceItem[]; base_rate: number | null }
export interface Level { name: string; price: number; pips: number; near: boolean; chance: number | null }
export interface Scenario {
  side: Side; trigger: number; already_beyond: boolean; pullback_to: number; invalid: number;
  next_level: { name: string; price: number } | null; chance_of_trigger: number | null; with_bias: boolean | null;
}
export interface ConfluenceResponse {
  exchange: string; symbol: string; as_of: number; age_minutes: number; price: number; pip: number;
  spread_pips: number | null; session: string; atr_pips: number; stop_pips: number; reward: number;
  break_even_win_rate: number; cost_in_r: number | null; history_days: number; horizon_hours: number;
  trends: Record<Frame, string | null>; buy: Checklist; sell: Checklist; scenarios: Scenario[]; levels: Level[];
  candles: Record<Frame, Candle[]>;
}
export interface Setup {
  id: number; created_at: number; symbol: string; side: Side; price: number; stop_pips: number;
  items: Record<string, ItemStatus>; note: string; result_r: number | null;
}
export interface JournalResponse {
  setups: Setup[]; completed: number; average_r: number | null; win_rate: number | null;
  by_confluence: { key: string; with_count: number; with_r: number | null; without_count: number; without_r: number | null; enough: boolean }[];
}
