import { useQuery } from "@tanstack/react-query";
import { tradingApi } from "@/services/trading-api";
import { useMarketContext } from "@/hooks/useMarketContext";

const ANALYSIS_CANDLE_LIMIT = 200;

export function useMarketAnalysis() {
  const {
    provider,
    providerLoading,
    providerError,
    retryProvider,
    symbol,
    timeframe,
    maxCandleLimit,
  } = useMarketContext();
  const limit = Math.min(ANALYSIS_CANDLE_LIMIT, maxCandleLimit);
  const marketEnabled = Boolean(provider && symbol && limit > 0);
  const analysisEnabled = marketEnabled && limit >= 50;

  const tickerQuery = useQuery({
    queryKey: ["overview", "ticker", symbol],
    queryFn: () => tradingApi.getTicker(symbol),
    enabled: marketEnabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const candlesQuery = useQuery({
    queryKey: ["market-analysis", "candles", symbol, timeframe, limit],
    queryFn: () => tradingApi.getCandles({ symbol, timeframe, limit }),
    enabled: marketEnabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const indicatorsQuery = useQuery({
    queryKey: ["overview", "indicators", symbol, timeframe],
    queryFn: () => tradingApi.getIndicators({ symbol, timeframe, limit }),
    enabled: analysisEnabled,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const structureQuery = useQuery({
    queryKey: ["market-analysis", "structure", symbol, timeframe, limit],
    queryFn: () => tradingApi.getMarketStructure({ symbol, timeframe, limit }),
    enabled: analysisEnabled,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  return {
    provider,
    providerLoading,
    providerError,
    retryProvider,
    symbol,
    timeframe,
    limit,
    analysisEnabled,
    tickerQuery,
    candlesQuery,
    indicatorsQuery,
    structureQuery,
  };
}