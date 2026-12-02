import assert from "node:assert/strict";
import test from "node:test";
import {
  mapIndicatorSeries,
  mapMarketCandles,
  mapStructureAnnotations,
} from "../src/lib/market-analysis-mapping.ts";

const firstTimestamp = 1_700_000_000_000;

function candle(timestamp, values = {}) {
  return {
    timestamp,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    volume: 12,
    ...values,
  };
}

test("maps candles to sorted second-based chart time and volume", () => {
  const mapped = mapMarketCandles([
    candle(firstTimestamp + 60_000, { open: 105, close: 102 }),
    candle(firstTimestamp),
  ]);

  assert.deepEqual(mapped.candles.map((item) => item.time), [1_700_000_000, 1_700_000_060]);
  assert.deepEqual(mapped.volume.map((item) => item.value), [12, 12]);
  assert.equal(mapped.volume[0].color, "rgba(82, 214, 160, 0.42)");
  assert.equal(mapped.volume[1].color, "rgba(240, 100, 112, 0.42)");
});

test("drops invalid candles and keeps one valid row per timestamp", () => {
  const mapped = mapMarketCandles([
    candle(firstTimestamp),
    candle(firstTimestamp, { close: 108 }),
    candle(firstTimestamp + 60_000, { high: 80 }),
    candle(firstTimestamp + 120_000, { volume: -1 }),
    candle(Number.NaN),
  ]);

  assert.equal(mapped.candles.length, 1);
  assert.equal(mapped.candles[0].close, 108);
});

test("returns an empty chart dataset when all candles are invalid", () => {
  assert.deepEqual(mapMarketCandles([candle(firstTimestamp, { low: 120 })]), {
    candles: [],
    volume: [],
  });
});

test("aligns indicators by exact candle timestamp and preserves unavailable values", () => {
  const candles = mapMarketCandles([candle(firstTimestamp), candle(firstTimestamp + 60_000)]).candles;
  const mapped = mapIndicatorSeries(candles, [
    {
      timestamp: firstTimestamp,
      close: 105,
      sma_20: 101,
      sma_50: null,
      ema_20: 102,
      ema_50: null,
      rsi_14: null,
      macd: { line: 1, signal: null, histogram: null },
      bollinger_bands: { upper: 120, middle: 101, lower: 80 },
      atr_14: null,
    },
  ]);

  assert.deepEqual(mapped.overlays.sma_20, [
    { time: candles[0].time, value: 101 },
    { time: candles[1].time },
  ]);
  assert.deepEqual(mapped.rsi, [{ time: candles[0].time }, { time: candles[1].time }]);
  assert.deepEqual(mapped.macd, [{ time: candles[0].time, value: 1 }, { time: candles[1].time }]);
  assert.equal(mapped.macdHistogram.length, 0);
});

test("separates confirmed structure from potential breaks and honors availability", () => {
  const candles = mapMarketCandles([
    candle(firstTimestamp),
    candle(firstTimestamp + 60_000),
    candle(firstTimestamp + 120_000),
    candle(firstTimestamp + 180_000),
  ]).candles;
  const asOf = firstTimestamp + 180_000;
  const annotations = mapStructureAnnotations({
    exchange: "Example",
    symbol: "BTC/USD",
    timeframe: "1m",
    candle_count: 3,
    as_of: asOf,
    trend: { classification: "bullish", as_of: asOf },
    confirmed_swings: [{
      id: "high:1",
      swing_type: "high",
      timestamp: firstTimestamp,
      price: 110,
      confirmation_candle_timestamp: firstTimestamp + 60_000,
      available_at: firstTimestamp + 120_000,
      confirmation_delay_bars: 1,
      classification: "HH",
      reference_swing_id: null,
    }],
    break_events: [{
      id: "bos:1",
      event_type: "BOS",
      direction: "bullish",
      broken_level: 110,
      source_swing_id: "high:1",
      source_swing_timestamp: firstTimestamp,
      confirmation_candle_timestamp: firstTimestamp + 120_000,
      confirmation_close: 111,
      available_at: firstTimestamp + 180_000,
    }],
    potential_breaks: [{
      id: "potential:1",
      event_type: "CHoCH",
      direction: "bearish",
      broken_level: 90,
      source_swing_id: "low:1",
      source_swing_timestamp: firstTimestamp,
      observation_candle_timestamp: firstTimestamp + 120_000,
      observation_close: 95,
      wick_extreme: 89,
      available_at: firstTimestamp + 180_000,
      status: "unconfirmed",
    }],
    zones: [],
    configuration: {
      left_bars: 3,
      right_bars: 3,
      break_buffer: 0,
      level_tolerance: 0,
      break_confirmation: "candle_close",
      tie_handling: "equal neighbors disqualify a pivot",
    },
  }, candles);

  assert.equal(annotations.confirmed.length, 2);
  assert.equal(annotations.confirmed[0].marker.text, "HH");
  assert.equal(annotations.confirmed[0].marker.time, candles[2].time);
  assert.match(annotations.confirmed[0].detail, /pivot .*confirmation candle .*available/);
  assert.equal(annotations.confirmed[1].marker.text, "BOS");
  assert.equal(annotations.confirmed[1].marker.time, candles[3].time);
  assert.equal(annotations.potential.length, 1);
  assert.equal(annotations.potential[0].marker.text, "?CHoCH");
  assert.equal(annotations.potential[0].marker.time, candles[3].time);
  assert.match(annotations.potential[0].detail, /unconfirmed/);
});