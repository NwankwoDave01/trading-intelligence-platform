export type Verdict = "buy" | "sell" | "mixed" | "stand_aside";
export interface NewsEvent { time: number; currency: string; title: string; impact: string; forecast: string; previous: string }
export interface BiasFactor { key: string; title: string; group: "today" | "background"; vote: -1 | 0 | 1; detail: string; dropped: boolean }
export interface PairBias {
  symbol: string; price: number; pip: number; spread_pips: number | null; range_used: number | null; verdict: Verdict; side: -1 | 0 | 1;
  conviction: "strong" | "moderate" | "weak" | null; score: number; factors: BiasFactor[]; blocks: string[]; suggested: boolean;
  news: { blocking: NewsEvent | null; events: NewsEvent[]; holidays: NewsEvent[] };
}
export interface BiasResponse {
  time: number; session: string | null; calendar_ok: boolean; pairs: PairBias[]; missing: string[];
  sources: Record<"calendar" | "us2y" | "eu2y" | "cot", { age_hours: number | null; error: string | null; available: boolean }>;
}
export interface PastRecord { days: number; hit_rate: number | null; low: number | null; high: number | null; verdict: "helped" | "hurt" | "not proven" | "too few days" }
export interface RecordResponse { symbol: string; days: number; from: number | null; records: Record<string, PastRecord> }
export interface VolumeCandle { timestamp: number; open: number; close: number; high: number; low: number; total: number; poc: number; untested: boolean; rows: { price: number; volume: number }[] }
export interface VolumeMapResponse { symbol: string; timeframe: string; pip: number; step: number; price: number; candles: VolumeCandle[] }
