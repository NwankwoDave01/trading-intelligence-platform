import type {
  HistogramData,
  LineData,
  SeriesMarker,
  UTCTimestamp,
  WhitespaceData,
} from "lightweight-charts";
import type {
  Candle,
  CandleIndicatorRow,
  MarketStructureResponse,
} from "../types/api";

export interface ChartCandle extends Candle {
  time: UTCTimestamp;
}

export type IndicatorLine = LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;

export type OverlayKey =
  | "sma_20"
  | "sma_50"
  | "ema_20"
  | "ema_50"
  | "bollinger_upper"
  | "bollinger_middle"
  | "bollinger_lower";

export interface IndicatorChartData {
  overlays: Record<OverlayKey, IndicatorLine[]>;
  rsi: IndicatorLine[];
  macd: IndicatorLine[];
  macdSignal: IndicatorLine[];
  macdHistogram: HistogramData<UTCTimestamp>[];
}

export interface StructureAnnotations {
  confirmed: StructureMarker[];
  potential: StructureMarker[];
  zones: MarketStructureResponse["zones"];
}

export interface StructureMarker {
  marker: SeriesMarker<UTCTimestamp>;
  detail: string;
}

function toChartTime(timestamp: number): UTCTimestamp {
  return Math.floor(timestamp / 1000) as UTCTimestamp;
}

function isValidCandle(candle: Candle): boolean {
  return (
    Number.isSafeInteger(candle.timestamp) &&
    candle.timestamp > 0 &&
    [candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) &&
    candle.open > 0 &&
    candle.high > 0 &&
    candle.low > 0 &&
    candle.close > 0 &&
    candle.volume >= 0 &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high)
  );
}

export function mapMarketCandles(candles: readonly Candle[]): {
  candles: ChartCandle[];
  volume: HistogramData<UTCTimestamp>[];
} {
  const unique = new Map<number, Candle>();
  for (const candle of candles) {
    if (isValidCandle(candle)) unique.set(candle.timestamp, candle);
  }

  const orderedCandles = [...unique.values()].sort((left, right) => left.timestamp - right.timestamp);
  const chartCandles = orderedCandles.map((candle) => ({
    ...candle,
    time: toChartTime(candle.timestamp),
  }));

  return {
    candles: chartCandles,
    volume: chartCandles.map((candle) => ({
      time: candle.time,
      value: candle.volume,
      color: candle.close >= candle.open ? "rgba(82, 214, 160, 0.42)" : "rgba(240, 100, 112, 0.42)",
    })),
  };
}

function linePoint(time: UTCTimestamp, value: number | null | undefined): IndicatorLine {
  return value !== null && value !== undefined && Number.isFinite(value)
    ? { time, value }
    : { time };
}

export function mapIndicatorSeries(
  candles: readonly ChartCandle[],
  rows: readonly CandleIndicatorRow[]
): IndicatorChartData {
  const rowsByTimestamp = new Map<number, CandleIndicatorRow>();
  for (const row of rows) {
    if (Number.isSafeInteger(row.timestamp) && row.timestamp > 0) {
      rowsByTimestamp.set(row.timestamp, row);
    }
  }

  const overlays: IndicatorChartData["overlays"] = {
    sma_20: [],
    sma_50: [],
    ema_20: [],
    ema_50: [],
    bollinger_upper: [],
    bollinger_middle: [],
    bollinger_lower: [],
  };
  const rsi: IndicatorLine[] = [];
  const macd: IndicatorLine[] = [];
  const macdSignal: IndicatorLine[] = [];
  const macdHistogram: HistogramData<UTCTimestamp>[] = [];

  for (const candle of candles) {
    const row = rowsByTimestamp.get(candle.timestamp);
    overlays.sma_20.push(linePoint(candle.time, row?.sma_20));
    overlays.sma_50.push(linePoint(candle.time, row?.sma_50));
    overlays.ema_20.push(linePoint(candle.time, row?.ema_20));
    overlays.ema_50.push(linePoint(candle.time, row?.ema_50));
    overlays.bollinger_upper.push(linePoint(candle.time, row?.bollinger_bands.upper));
    overlays.bollinger_middle.push(linePoint(candle.time, row?.bollinger_bands.middle));
    overlays.bollinger_lower.push(linePoint(candle.time, row?.bollinger_bands.lower));
    rsi.push(linePoint(candle.time, row?.rsi_14));
    macd.push(linePoint(candle.time, row?.macd.line));
    macdSignal.push(linePoint(candle.time, row?.macd.signal));
    if (row?.macd.histogram !== null && row?.macd.histogram !== undefined && Number.isFinite(row.macd.histogram)) {
      macdHistogram.push({
        time: candle.time,
        value: row.macd.histogram,
        color: row.macd.histogram >= 0 ? "rgba(82, 214, 160, 0.62)" : "rgba(240, 100, 112, 0.62)",
      });
    }
  }

  return { overlays, rsi, macd, macdSignal, macdHistogram };
}

function formatAvailability(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

export function mapStructureAnnotations(
  structure: MarketStructureResponse,
  candles: readonly ChartCandle[]
): StructureAnnotations {
  const timestamps = candles.map((candle) => candle.timestamp);
  const availableTimestamp = (availableAt: number) => timestamps.find((timestamp) => timestamp >= availableAt);
  const confirmed: StructureMarker[] = [];
  const potential: StructureMarker[] = [];

  for (const swing of structure.confirmed_swings) {
    const markerTimestamp = availableTimestamp(swing.available_at);
    if (swing.available_at > structure.as_of || markerTimestamp === undefined) continue;
    const isHigh = swing.swing_type === "high";
    const label = swing.classification ?? (isHigh ? "H" : "L");
    confirmed.push({
      marker: {
        time: toChartTime(markerTimestamp),
        position: isHigh ? "aboveBar" : "belowBar",
        color: isHigh ? "#F5B74F" : "#52D6A0",
        shape: isHigh ? "arrowDown" : "arrowUp",
        text: label,
      },
      detail: `Confirmed swing ${label}; pivot ${formatAvailability(swing.timestamp)}; confirmation candle ${formatAvailability(swing.confirmation_candle_timestamp)}; available ${formatAvailability(swing.available_at)}`,
    });
  }

  for (const event of structure.break_events) {
    const markerTimestamp = availableTimestamp(event.available_at);
    if (event.available_at > structure.as_of || markerTimestamp === undefined) continue;
    const bullish = event.direction === "bullish";
    confirmed.push({
      marker: {
        time: toChartTime(markerTimestamp),
        position: bullish ? "aboveBar" : "belowBar",
        color: event.event_type === "BOS" ? (bullish ? "#52D6A0" : "#F06470") : "#8B7CFF",
        shape: bullish ? "arrowUp" : "arrowDown",
        text: event.event_type,
      },
      detail: `Confirmed ${event.event_type} (${event.direction}); confirmation candle ${formatAvailability(event.confirmation_candle_timestamp)}; available ${formatAvailability(event.available_at)}`,
    });
  }

  for (const event of structure.potential_breaks) {
    const markerTimestamp = availableTimestamp(event.available_at);
    if (event.available_at > structure.as_of || markerTimestamp === undefined) continue;
    potential.push({
      marker: {
        time: toChartTime(markerTimestamp),
        position: event.direction === "bullish" ? "aboveBar" : "belowBar",
        color: "#F5B74F",
        shape: "circle",
        text: `?${event.event_type}`,
      },
      detail: `Potential ${event.event_type} (${event.direction}); observation ${formatAvailability(event.observation_candle_timestamp)}; available ${formatAvailability(event.available_at)}; unconfirmed wick observation`,
    });
  }

  return {
    confirmed,
    potential,
    zones: structure.zones.filter((zone) => zone.last_available_at <= structure.as_of),
  };
}