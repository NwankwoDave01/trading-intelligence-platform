import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketProvider } from "@/hooks/useMarketContext";
import { MarketAnalysisPage } from "@/pages/MarketAnalysisPage";

const apiMocks = vi.hoisted(() => ({
  getProvider: vi.fn(),
  getTicker: vi.fn(),
  getCandles: vi.fn(),
  getIndicators: vi.fn(),
  getMarketStructure: vi.fn(),
}));

vi.mock("@/services/trading-api", () => ({ tradingApi: apiMocks }));
vi.mock("@/components/market-analysis/MarketAnalysisCharts", () => ({
  MarketAnalysisCharts: ({
    candles,
    overlays,
    showStructure,
  }: {
    candles: Array<{ timestamp: number }>;
    overlays: Record<string, boolean>;
    showStructure: boolean;
  }) => (
    <div
      data-testid="chart-surface"
      data-candle-count={candles.length}
      data-sma20-visible={String(overlays.sma_20)}
      data-structure-visible={String(showStructure)}
    />
  ),
}));

const provider = {
  exchange: "Test Exchange",
  status: "ready",
  default_symbol: "BTC/USD",
  supported_timeframes: ["1m", "1h"],
  max_candle_limit: 200,
  rate_limit_enabled: true,
};

const candleResponse = {
  exchange: "Test Exchange",
  symbol: "BTC/USD",
  timeframe: "1h",
  count: 2,
  candles: [
    { timestamp: 1_700_000_000_000, open: 100, high: 110, low: 90, close: 105, volume: 12 },
    { timestamp: 1_700_003_600_000, open: 105, high: 115, low: 100, close: 110, volume: 15 },
  ],
};

const tickerResponse = {
  exchange: "Test Exchange",
  symbol: "BTC/USD",
  timestamp: "2026-12-02T00:00:00.000Z",
  last_price: 110,
  bid: 109,
  ask: 111,
  high_24h: 115,
  low_24h: 90,
  volume_24h: 1000,
  price_change_percentage: 2.5,
};

const indicatorResponse = {
  exchange: "Test Exchange",
  symbol: "BTC/USD",
  timeframe: "1h",
  candle_count: 2,
  latest: {
    sma_20: null,
    sma_50: null,
    ema_20: null,
    ema_50: null,
    rsi_14: null,
    macd: { line: null, signal: null, histogram: null },
    bollinger_bands: { upper: null, middle: null, lower: null },
    atr_14: null,
  },
  series: [],
};

const structureResponse = {
  exchange: "Test Exchange",
  symbol: "BTC/USD",
  timeframe: "1h",
  candle_count: 2,
  as_of: 1_700_007_200_000,
  trend: { classification: "undetermined", as_of: 1_700_007_200_000 },
  confirmed_swings: [],
  break_events: [],
  potential_breaks: [],
  zones: [],
  configuration: {
    left_bars: 3,
    right_bars: 3,
    break_buffer: 0,
    level_tolerance: 0,
    break_confirmation: "candle_close",
    tie_handling: "equal neighbors disqualify a pivot",
  },
};

afterEach(cleanup);

function renderWorkspace() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0, gcTime: 0 },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MarketProvider>
        <MarketAnalysisPage />
      </MarketProvider>
    </QueryClientProvider>
  );
}

describe("MarketAnalysisPage", () => {
  beforeEach(() => {
    apiMocks.getProvider.mockReset().mockResolvedValue(provider);
    apiMocks.getTicker.mockReset().mockResolvedValue(tickerResponse);
    apiMocks.getCandles.mockReset().mockResolvedValue(candleResponse);
    apiMocks.getIndicators.mockReset().mockResolvedValue(indicatorResponse);
    apiMocks.getMarketStructure.mockReset().mockResolvedValue(structureResponse);
  });

  it("renders a loading skeleton while provider metadata is pending", () => {
    apiMocks.getProvider.mockImplementation(() => new Promise(() => {}));
    renderWorkspace();

    expect(screen.getByRole("heading", { name: "Market Analysis" })).toBeTruthy();
    expect(screen.getByLabelText("Loading market charts")).toBeTruthy();
    expect(apiMocks.getCandles).not.toHaveBeenCalled();
  });

  it("recovers from candle API errors and sends selected market controls to the API", async () => {
    apiMocks.getCandles
      .mockRejectedValueOnce(new Error("temporary feed error"))
      .mockRejectedValueOnce(new Error("temporary feed error"))
      .mockResolvedValue(candleResponse);

    renderWorkspace();

    expect(await screen.findByText("Candles unavailable")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("chart-surface")).toBeTruthy();

    await waitFor(() => {
      expect(apiMocks.getCandles).toHaveBeenCalledWith({
        symbol: "BTC/USD",
        timeframe: "1h",
        limit: 200,
      });
      expect(apiMocks.getIndicators).toHaveBeenCalledWith({
        symbol: "BTC/USD",
        timeframe: "1h",
        limit: 200,
      });
      expect(apiMocks.getMarketStructure).toHaveBeenCalledWith({
        symbol: "BTC/USD",
        timeframe: "1h",
        limit: 200,
      });
    });

    const chart = screen.getByTestId("chart-surface");
    expect(chart.getAttribute("data-sma20-visible")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: /SMA 20/ }));
    await waitFor(() => expect(chart.getAttribute("data-sma20-visible")).toBe("false"));
    expect(chart.getAttribute("data-structure-visible")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: "Structure" }));
    await waitFor(() => expect(chart.getAttribute("data-structure-visible")).toBe("false"));

    fireEvent.change(screen.getByLabelText("Trading pair"), { target: { value: "ETH/USD" } });
    await waitFor(() => expect(apiMocks.getCandles).toHaveBeenLastCalledWith({
      symbol: "ETH/USD",
      timeframe: "1h",
      limit: 200,
    }));

    fireEvent.change(screen.getByLabelText("Chart timeframe"), { target: { value: "1m" } });
    await waitFor(() => expect(apiMocks.getCandles).toHaveBeenLastCalledWith({
      symbol: "ETH/USD",
      timeframe: "1m",
      limit: 200,
    }));
    expect(apiMocks.getTicker).toHaveBeenLastCalledWith("ETH/USD");
  });
});