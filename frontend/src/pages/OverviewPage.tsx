import { Activity, ArrowDownRight, ArrowUpRight, Clock3, Wallet } from "lucide-react";
import { Link } from "react-router-dom";
import { ErrorState, EmptyState, MetricBlock, SectionHeader, SkeletonBlock, StatusBadge, Surface } from "@/components/ui/Primitives";
import { ApiRequestError } from "@/lib/api-client";
import type { PaperPosition } from "@/types/api";
import { useOverviewDashboard } from "@/hooks/useOverviewDashboard";

const numberFormatters = new Map<number, Intl.NumberFormat>();

function formatNumber(value: number | string | null | undefined, maximumFractionDigits = 2): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return "—";

  let formatter = numberFormatters.get(maximumFractionDigits);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, {
      maximumFractionDigits,
      minimumFractionDigits: maximumFractionDigits === 8 ? 2 : 2,
    });
    numberFormatters.set(maximumFractionDigits, formatter);
  }
  return formatter.format(numeric);
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

function quoteCurrency(symbol: string): string {
  return symbol.split("/")[1] ?? "";
}

function DashboardPanel({
  title,
  eyebrow,
  action,
  className = "",
  children,
}: {
  title: string;
  eyebrow: string;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Surface className={`p-5 sm:p-6 ${className}`}>
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-medium tracking-[0.16em] text-[#8B9BB0] uppercase">{eyebrow}</p>
          <h2 className="mt-1 font-display text-lg font-semibold text-[#F1F3F5]">{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </Surface>
  );
}

function IndicatorValue({ value }: { value: number | null | undefined }) {
  return (
    <span className="font-mono-num text-sm font-medium text-[#F1F3F5]">
      {value === null || value === undefined ? "Not available" : formatNumber(value, 6)}
    </span>
  );
}

function ActivityEntry({ position, currency }: { position: PaperPosition; currency: string }) {
  const isClosed = position.status === "CLOSED";
  const pnl = position.realised_pnl;

  return (
    <div className="flex flex-col gap-2 border-b border-white/[0.06] py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${isClosed ? "bg-[#8B7CFF]/10 text-[#8B7CFF]" : "bg-[#52D6A0]/10 text-[#52D6A0]"}`}>
          {isClosed ? <Clock3 className="h-4 w-4" /> : <Activity className="h-4 w-4" />}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-[#F1F3F5]">{position.symbol}</p>
          <p className="mt-0.5 text-xs text-[#8B9BB0]">
            {isClosed ? "Completed paper trade" : "Open paper position"} · {formatDate(position.opened_at)}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-3 pl-12 sm:pl-0">
        <StatusBadge tone={isClosed ? "violet" : "mint"}>{position.status}</StatusBadge>
        {isClosed && pnl !== null && (
          <span className={`font-mono-num text-sm font-medium ${Number(pnl) > 0 ? "text-[#52D6A0]" : Number(pnl) < 0 ? "text-[#F06470]" : "text-[#8B9BB0]"}`}>
            {formatNumber(pnl)} {currency}
          </span>
        )}
      </div>
    </div>
  );
}

export function OverviewPage() {
  const {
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
  } = useOverviewDashboard();
  const currency = quoteCurrency(symbol);
  const ticker = tickerQuery.data;
  const indicatorRows = indicatorsQuery.data
    ? [
        { label: "SMA · 20", value: indicatorsQuery.data.latest.sma_20 },
        { label: "SMA · 50", value: indicatorsQuery.data.latest.sma_50 },
        { label: "EMA · 20", value: indicatorsQuery.data.latest.ema_20 },
        { label: "EMA · 50", value: indicatorsQuery.data.latest.ema_50 },
        { label: "RSI · 14", value: indicatorsQuery.data.latest.rsi_14 },
        { label: "ATR · 14", value: indicatorsQuery.data.latest.atr_14 },
        { label: "MACD · line", value: indicatorsQuery.data.latest.macd.line },
        { label: "MACD · signal", value: indicatorsQuery.data.latest.macd.signal },
        { label: "MACD · histogram", value: indicatorsQuery.data.latest.macd.histogram },
        { label: "Bollinger · upper", value: indicatorsQuery.data.latest.bollinger_bands.upper },
        { label: "Bollinger · middle", value: indicatorsQuery.data.latest.bollinger_bands.middle },
        { label: "Bollinger · lower", value: indicatorsQuery.data.latest.bollinger_bands.lower },
      ]
    : [];
  const hasIndicatorValues = indicatorRows.some((row) => row.value !== null && row.value !== undefined);
  const account = accountQuery.data;
  const recentPositions = account && activityQuery.data
    ? [...account.open_positions, ...activityQuery.data]
        .sort((left, right) => Date.parse(right.opened_at) - Date.parse(left.opened_at))
        .slice(0, 5)
    : [];

  const providerTone = providerError
    ? "bearish"
    : providerLoading
    ? "neutral"
    : tickerQuery.isError
    ? "bearish"
    : tickerQuery.isSuccess
    ? "mint"
    : "neutral";
  const providerStatus = providerError
    ? "Unavailable"
    : providerLoading
    ? "Connecting"
    : tickerQuery.isError
    ? "Feed offline"
    : tickerQuery.isSuccess
    ? "Live feed"
    : provider?.status ?? "Checking";

  return (
    <div className="space-y-6">
      <SectionHeader
        index="01"
        eyebrow="Market intelligence"
        title="Overview"
        subtitle="A live snapshot of market conditions and your paper-trading account."
        action={
          <StatusBadge tone={providerTone}>
            <span className={`h-1.5 w-1.5 rounded-full ${providerTone === "mint" ? "bg-[#52D6A0]" : providerTone === "bearish" ? "bg-[#F06470]" : "bg-[#8B9BB0]"}`} />
            {provider?.exchange ?? "Market provider"} · {providerStatus}
          </StatusBadge>
        }
      />

      {providerError && (
        <ErrorState
          title="Market provider unavailable"
          message={providerError.message}
        />
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <DashboardPanel title="Market Overview" eyebrow="Selected market" className="xl:col-span-7">
          {providerError ? (
            <ErrorState title="Market provider unavailable" message={providerError.message} />
          ) : tickerQuery.isPending ? (
            <SkeletonBlock className="h-40" />
          ) : tickerQuery.isError ? (
            <ErrorState
              title="Market data unavailable"
              message={tickerQuery.error.message}
              onRetry={() => void tickerQuery.refetch()}
            />
          ) : ticker ? (
            <>
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="font-mono-num text-xs text-[#8B9BB0]">{ticker.symbol}</p>
                  <p className="mt-1 font-mono-num text-3xl font-semibold tracking-tight text-[#F1F3F5] sm:text-4xl">
                    {ticker.last_price === null ? "Price unavailable" : `${formatNumber(ticker.last_price, 8)} ${currency}`}
                  </p>
                  <p className="mt-2 text-xs text-[#8B9BB0]">
                    {ticker.exchange} · {ticker.timestamp ? `Updated ${formatDate(ticker.timestamp)}` : "Timestamp not provided"}
                  </p>
                </div>
                {ticker.price_change_percentage !== null && ticker.price_change_percentage !== undefined && (
                  <span className={`inline-flex items-center gap-1 rounded-lg px-3 py-2 font-mono-num text-sm font-semibold ${ticker.price_change_percentage >= 0 ? "bg-[#52D6A0]/10 text-[#52D6A0]" : "bg-[#F06470]/10 text-[#F06470]"}`}>
                    {ticker.price_change_percentage >= 0 ? <ArrowUpRight className="h-4 w-4" /> : <ArrowDownRight className="h-4 w-4" />}
                    {formatNumber(ticker.price_change_percentage)}%
                    <span className="text-[10px] font-medium uppercase">24h</span>
                  </span>
                )}
              </div>
              <div className="mt-6 grid grid-cols-2 gap-4 border-t border-white/[0.08] pt-5 sm:grid-cols-3">
                <MetricBlock
                  label="24h high"
                  value={ticker.high_24h === null ? "Not provided" : `${formatNumber(ticker.high_24h, 8)} ${currency}`}
                />
                <MetricBlock
                  label="24h low"
                  value={ticker.low_24h === null ? "Not provided" : `${formatNumber(ticker.low_24h, 8)} ${currency}`}
                />
                <MetricBlock
                  label="Provider"
                  value={ticker.exchange}
                  subvalue={provider?.status ?? "Status unavailable"}
                  tone="violet"
                  className="col-span-2 sm:col-span-1"
                />
              </div>
            </>
          ) : (
            <EmptyState title="Waiting for market data" description="Market data will appear when the configured provider responds." />
          )}
        </DashboardPanel>

        <DashboardPanel title="Market Watchlist" eyebrow="Available market data" className="xl:col-span-5">
          {providerError ? (
            <EmptyState
              title="Market data provider unavailable"
              description="No provider pair can be displayed until the configured market provider is available."
            />
          ) : tickerQuery.isPending ? (
            <SkeletonBlock className="h-28" />
          ) : ticker ? (
            <div className="rounded-lg border border-white/[0.07] bg-[#090D13]/50 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono-num text-sm font-semibold text-[#F1F3F5]">{ticker.symbol}</p>
                  <p className="mt-1 text-xs text-[#8B9BB0]">Configured provider pair</p>
                </div>
                <div className="text-right">
                  <p className="font-mono-num text-sm font-semibold text-[#F1F3F5]">
                    {ticker.last_price === null ? "—" : `${formatNumber(ticker.last_price, 8)} ${currency}`}
                  </p>
                  {ticker.price_change_percentage !== null && ticker.price_change_percentage !== undefined && (
                    <p className={`mt-1 font-mono-num text-xs ${ticker.price_change_percentage >= 0 ? "text-[#52D6A0]" : "text-[#F06470]"}`}>
                      {ticker.price_change_percentage >= 0 ? "+" : ""}{formatNumber(ticker.price_change_percentage)}%
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : tickerQuery.isError ? (
            <EmptyState
              title="Pair data unavailable"
              description="The configured pair could not be loaded. Check the provider connection before adding markets."
            />
          ) : (
            <EmptyState
              title="No additional pairs listed"
              description="The provider metadata API exposes its default pair but does not provide a supported-symbol list."
            />
          )}
          {ticker && (
            <p className="mt-4 text-xs leading-relaxed text-[#8B9BB0]">
              Additional supported pairs are not exposed by the current provider API.
            </p>
          )}
        </DashboardPanel>

        <DashboardPanel
          title="Technical Snapshot"
          eyebrow={`Backend indicators · ${symbol} · ${timeframe}`}
          action={<Activity className="h-4 w-4 text-[#8B7CFF]" />}
          className="xl:col-span-5"
        >
          {!canLoadIndicators ? (
            <EmptyState
              title="Indicator history unavailable"
              description="The configured provider limit is below the minimum history required by the analysis endpoint."
            />
          ) : providerError ? (
            <ErrorState title="Technical data unavailable" message={providerError.message} />
          ) : indicatorsQuery.isPending ? (
            <SkeletonBlock className="h-52" />
          ) : indicatorsQuery.isError ? (
            <ErrorState
              title="Technical data unavailable"
              message={indicatorsQuery.error.message}
              onRetry={() => void indicatorsQuery.refetch()}
            />
          ) : hasIndicatorValues ? (
            <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              {indicatorRows.map((row) => (
                <div key={row.label} className="flex items-center justify-between gap-2 border-b border-white/[0.06] py-3">
                  <span className="text-xs text-[#8B9BB0]">{row.label}</span>
                  <IndicatorValue value={row.value} />
                </div>
              ))}
              <div className="col-span-full mt-3 text-[11px] text-[#8B9BB0]">
                Calculated by the backend from {indicatorsQuery.data?.candle_count ?? 0} candles.
              </div>
            </div>
          ) : (
            <EmptyState
              title="No indicator values"
              description="The analysis endpoint did not return usable indicator values for this market and timeframe."
            />
          )}
        </DashboardPanel>

        <DashboardPanel
          title="Trading Account Summary"
          eyebrow="Paper trading"
          action={<Wallet className="h-4 w-4 text-[#52D6A0]" />}
          className="xl:col-span-7"
        >
          {accountQuery.isPending ? (
            <SkeletonBlock className="h-52" />
          ) : accountQuery.isError && accountQuery.error instanceof ApiRequestError && accountQuery.error.status === 404 ? (
            <EmptyState
              title="No paper account yet"
              description="Create a paper account in the Paper Trading section to see balances and positions here."
              action={
                <Link to="/paper-trading" className="rounded-lg border border-white/15 px-3 py-2 text-xs font-medium text-[#F1F3F5] hover:bg-white/[0.05]">
                  Go to Paper Trading
                </Link>
              }
            />
          ) : accountQuery.isError ? (
            <ErrorState
              title="Account summary unavailable"
              message={accountQuery.error.message}
              onRetry={() => void accountQuery.refetch()}
            />
          ) : account ? (
            <>
              <div className="grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-4">
                <MetricBlock label="Equity" value={`${formatNumber(account.equity)} ${account.quote_currency}`} />
                <MetricBlock label="Available" value={`${formatNumber(account.available_cash)} ${account.quote_currency}`} />
                <MetricBlock
                  label="Realised P&L"
                  value={`${formatNumber(account.realised_pnl)} ${account.quote_currency}`}
                  tone={Number(account.realised_pnl) > 0 ? "mint" : Number(account.realised_pnl) < 0 ? "bearish" : "neutral"}
                />
                <MetricBlock
                  label="Unrealised P&L"
                  value={`${formatNumber(account.unrealised_pnl)} ${account.quote_currency}`}
                  tone={Number(account.unrealised_pnl) > 0 ? "mint" : Number(account.unrealised_pnl) < 0 ? "bearish" : "neutral"}
                />
              </div>
              <div className="mt-6 flex items-center justify-between border-t border-white/[0.08] pt-4">
                <span className="text-xs font-medium text-[#8B9BB0]">Open positions</span>
                <StatusBadge tone={account.open_position_count > 0 ? "mint" : "neutral"}>
                  {account.open_position_count}
                </StatusBadge>
              </div>
            </>
          ) : (
            <EmptyState title="Account summary unavailable" description="No account summary was returned." />
          )}
        </DashboardPanel>

        <DashboardPanel title="Recent Activity" eyebrow="Paper positions and completed trades" className="xl:col-span-12">
          {accountQuery.isPending || (account && activityQuery.isPending) ? (
            <SkeletonBlock className="h-36" />
          ) : accountQuery.isError && accountQuery.error instanceof ApiRequestError && accountQuery.error.status === 404 ? (
            <EmptyState
              title="No paper-trading activity"
              description="Create a paper account and record positions to see activity here."
            />
          ) : accountQuery.isError ? (
            <ErrorState title="Activity unavailable" message={accountQuery.error.message} />
          ) : activityQuery.isError ? (
            <ErrorState
              title="Recent activity unavailable"
              message={activityQuery.error.message}
              onRetry={() => void activityQuery.refetch()}
            />
          ) : recentPositions.length > 0 && account ? (
            <div>
              {recentPositions.map((position) => (
                <ActivityEntry key={position.id} position={position} currency={account.quote_currency} />
              ))}
            </div>
          ) : (
            <EmptyState
              title="No recent paper trades"
              description="Completed trades and open positions will appear here when available."
            />
          )}
        </DashboardPanel>
      </div>
    </div>
  );
}
