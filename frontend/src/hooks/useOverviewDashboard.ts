import { useQuery } from "@tanstack/react-query";
import { ApiRequestError } from "@/lib/api-client";
import { tradingApi } from "@/services/trading-api";
import { useMarketContext } from "@/hooks/useMarketContext";

const INDICATOR_CANDLE_LIMIT = 200;

export function useOverviewDashboard() {
  const { provider, providerLoading, providerError, symbol, timeframe, maxCandleLimit } = useMarketContext();
  const canLoadIndicators = maxCandleLimit >= 50;
  const marketQueryEnabled = Boolean(provider && symbol);

  const tickerQuery = useQuery({
    queryKey: ["overview", "ticker", symbol],
    queryFn: () => tradingApi.getTicker(symbol),
    enabled: marketQueryEnabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });

  const indicatorsQuery = useQuery({
    queryKey: ["overview", "indicators", symbol, timeframe],
    queryFn: () =>
      tradingApi.getIndicators({
        symbol,
        timeframe,
        limit: Math.min(INDICATOR_CANDLE_LIMIT, maxCandleLimit),
      }),
    enabled: marketQueryEnabled && canLoadIndicators,
    staleTime: 60_000,
    retry: 1,
  });

  const accountQuery = useQuery({
    queryKey: ["overview", "paper-account"],
    queryFn: tradingApi.getPaperAccount,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: (failureCount, error) =>
      !(error instanceof ApiRequestError && error.status === 404) && failureCount < 1,
  });

  const activityQuery = useQuery({
    queryKey: ["overview", "paper-history"],
    queryFn: tradingApi.getPaperHistory,
    enabled: Boolean(accountQuery.data),
    staleTime: 30_000,
    retry: 1,
  });

  return {
    provider,
    providerLoading,
    providerError,
    symbol,
    timeframe,
    canLoadIndicators,
    tickerQuery,
    indicatorsQuery,
    accountQuery,
    activityQuery,
  };
}
