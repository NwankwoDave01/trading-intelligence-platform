import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Activity, ArrowDownRight, ArrowUpRight, CandlestickChart, Layers3, Radio, SlidersHorizontal } from "lucide-react";
import {
  EmptyState,
  ErrorState,
  SectionHeader,
  SkeletonBlock,
  StatusBadge,
  Surface,
} from "@/components/ui/Primitives";
import { useMarketAnalysis } from "@/hooks/useMarketAnalysis";
import { useMarketContext } from "@/hooks/useMarketContext";
import { mapMarketCandles, type OverlayKey } from "@/lib/market-analysis-mapping";

const MarketAnalysisCharts = lazy(() =>
  import("@/components/market-analysis/MarketAnalysisCharts").then((module) => ({
    default: module.MarketAnalysisCharts,
  }))
);

const OVERLAY_CONTROLS: Array<{ key: OverlayKey; label: string; color: string }> = [
  { key: "sma_20", label: "SMA 20", color: "#F5B74F" },
  { key: "sma_50", label: "SMA 50", color: "#F06470" },
  { key: "ema_20", label: "EMA 20", color: "#52D6A0" },
  { key: "ema_50", label: "EMA 50", color: "#8B7CFF" },
  { key: "bollinger_upper", label: "BB upper", color: "#AAB5C4" },
  { key: "bollinger_middle", label: "BB middle", color: "#7F8B9B" },
  { key: "bollinger_lower", label: "BB lower", color: "#AAB5C4" },
];

const INITIAL_OVERLAYS: Record<OverlayKey, boolean> = {
  sma_20: true,
  sma_50: false,
  ema_20: true,
  ema_50: false,
  bollinger_upper: false,
  bollinger_middle: false,
  bollinger_lower: false,
};

function formatNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(value);
}

function formatDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "Not provided";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

function quoteCurrency(symbol: string): string {
  return symbol.split("/")[1] ?? "";
}

function displayError(error: unknown): string {
  return error instanceof Error ? error.message : "The market service returned an unexpected error.";
}

function Panel({
  title,
  eyebrow,
  action,
  children,
  className = "",
}: {
  title: string;
  eyebrow: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Surface className={`p-4 sm:p-5 ${className}`}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-medium tracking-[0.16em] text-[#8B9BB0] uppercase">{eyebrow}</p>
          <h2 className="mt-1 font-display text-base font-semibold text-[#F1F3F5]">{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </Surface>
  );
}

function Reading({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 border-b border-white/[0.06] py-2.5 last:border-0">
      <span className="min-w-0 text-xs text-[#8B9BB0]">{label}</span>
      <span className="shrink-0 text-right">
        <span className="font-mono-num text-xs font-medium text-[#F1F3F5]">{value}</span>
        {detail && <span className="mt-0.5 block text-[10px] text-[#8B9BB0]">{detail}</span>}
      </span>
    </div>
  );
}

function LoadingChart() {
  return (
    <div className="space-y-3" aria-label="Loading market charts" role="status">
      <SkeletonBlock className="h-[390px] rounded-md" />
      <SkeletonBlock className="h-[132px] rounded-md" />
      <SkeletonBlock className="h-[156px] rounded-md" />
    </div>
  );
}

export function MarketAnalysisPage() {
  const market = useMarketAnalysis();
  const { setSymbol, setTimeframe, supportedTimeframes, watchlist } = useMarketContext();
  const [overlays, setOverlays] = useState(INITIAL_OVERLAYS);
  const [showStructure, setShowStructure] = useState(true);

  const rawCandles = market.candlesQuery.data?.candles ?? [];
  const mappedCandles = useMemo(() => mapMarketCandles(rawCandles), [rawCandles]);
  const ticker = market.tickerQuery.data;
  const indicators = market.indicatorsQuery.data;
  const structure = market.structureQuery.data;
  const currency = quoteCurrency(market.symbol);
  const latestSwing = structure?.confirmed_swings
    .filter((swing) => swing.available_at <= structure.as_of)
    .at(-1);
  const latestBreak = structure?.break_events
    .filter((event) => event.available_at <= structure.as_of)
    .at(-1);
  const latestPotential = structure?.potential_breaks
    .filter((event) => event.available_at <= structure.as_of)
    .at(-1);
  const availableZones = structure?.zones.filter((zone) => zone.last_available_at <= structure.as_of) ?? [];
  const supportZones = availableZones.filter((zone) => zone.zone_type === "support").slice(-3).reverse();
  const resistanceZones = availableZones.filter((zone) => zone.zone_type === "resistance").slice(-3).reverse();

  const providerTone = market.providerError
    ? "bearish"
    : market.providerLoading
      ? "neutral"
      : market.tickerQuery.isError
        ? "bearish"
        : market.tickerQuery.isSuccess
          ? "mint"
          : "neutral";
  const providerLabel = market.providerError
    ? "Provider unavailable"
    : market.providerLoading
      ? "Connecting"
      : market.tickerQuery.isError
        ? "Feed error"
        : market.tickerQuery.isSuccess
          ? "Public feed"
          : market.provider?.status ?? "Checking";

  function toggleOverlay(key: OverlayKey) {
    setOverlays((current) => ({ ...current, [key]: !current[key] }));
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        index="02"
        eyebrow="Technical workspace"
        title="Market Analysis"
        subtitle="Price action, backend-calculated indicators, and confirmed market structure in one view."
        action={
          <StatusBadge tone={providerTone}>
            <Radio className="h-3 w-3" />
            {market.provider?.exchange ?? "Market provider"} · {providerLabel}
          </StatusBadge>
        }
      />

      {market.providerError && (
        <ErrorState
          title="Market provider unavailable"
          message={market.providerError.message}
          onRetry={market.retryProvider}
        />
      )}

      <div className="grid grid-cols-1 items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          <Panel
            title="Price & indicators"
            eyebrow={`${market.symbol} · ${market.timeframe} · ${market.limit} candles`}
            action={
              <div className="flex items-center gap-2">
                <label className="sr-only" htmlFor="analysis-symbol">Trading pair</label>
                <select
                  id="analysis-symbol"
                  value={market.symbol}
                  onChange={(event) => setSymbol(event.target.value)}
                  title="Select trading pair"
                  className="font-mono-num min-h-9 rounded-md border border-white/[0.12] bg-[#090D13] px-2.5 text-xs text-[#F1F3F5] outline-none focus:border-[#52D6A0]"
                >
                  {watchlist.map((pair) => <option key={pair} value={pair}>{pair}</option>)}
                </select>
                <label className="sr-only" htmlFor="analysis-timeframe">Chart timeframe</label>
                <select
                  id="analysis-timeframe"
                  value={market.timeframe}
                  onChange={(event) => setTimeframe(event.target.value)}
                  title="Select chart timeframe"
                  className="font-mono-num min-h-9 rounded-md border border-white/[0.12] bg-[#090D13] px-2.5 text-xs text-[#F1F3F5] outline-none focus:border-[#52D6A0]"
                >
                  {supportedTimeframes.map((timeframe) => <option key={timeframe} value={timeframe}>{timeframe}</option>)}
                </select>
              </div>
            }
          >
            {(market.candlesQuery.isError || market.indicatorsQuery.isError || market.structureQuery.isError) && (
              <div className="mb-3 space-y-2">
                {market.candlesQuery.isError && (
                  <ErrorState title="Candles unavailable" message={displayError(market.candlesQuery.error)} onRetry={() => void market.candlesQuery.refetch()} />
                )}
                {market.indicatorsQuery.isError && (
                  <ErrorState title="Indicator data unavailable" message={displayError(market.indicatorsQuery.error)} onRetry={() => void market.indicatorsQuery.refetch()} />
                )}
                {market.structureQuery.isError && (
                  <ErrorState title="Market structure unavailable" message={displayError(market.structureQuery.error)} onRetry={() => void market.structureQuery.refetch()} />
                )}
              </div>
            )}

            {market.candlesQuery.isPending ? (
              <LoadingChart />
            ) : mappedCandles.candles.length === 0 ? (
              <EmptyState
                title="No valid candle data"
                description="The market endpoint returned no usable OHLCV rows for this pair and timeframe."
                icon={<CandlestickChart className="h-5 w-5" />}
                action={<button type="button" onClick={() => void market.candlesQuery.refetch()} className="text-xs font-medium text-[#52D6A0] hover:text-[#8AE4BE]">Retry market data</button>}
              />
            ) : (
              <>
                {mappedCandles.candles.length < 20 && (
                  <p className="mb-2 text-xs text-[#F5B74F]">Limited history: only {mappedCandles.candles.length} valid candles are available.</p>
                )}
                <Suspense fallback={<LoadingChart />}>
                  <MarketAnalysisCharts
                    key={`${market.symbol}:${market.timeframe}`}
                    candles={mappedCandles.candles}
                    indicators={indicators}
                    structure={structure}
                    overlays={overlays}
                    showStructure={showStructure}
                  />
                </Suspense>
              </>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-white/[0.08] pt-3">
              <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.12em] text-[#8B9BB0] uppercase">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Price overlays
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {OVERLAY_CONTROLS.map((control) => (
                  <label key={control.key} className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#B6C0CC]" title={`Toggle ${control.label} on the price chart`}>
                    <input
                      type="checkbox"
                      checked={overlays[control.key]}
                      onChange={() => toggleOverlay(control.key)}
                      disabled={!indicators}
                      className="size-3.5 accent-[#52D6A0] disabled:opacity-40"
                    />
                    <span className="size-2 rounded-full" style={{ backgroundColor: control.color }} />
                    {control.label}
                  </label>
                ))}
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#B6C0CC]" title="Toggle confirmed and potential structure markers and zones">
                  <input
                    type="checkbox"
                    checked={showStructure}
                    onChange={() => setShowStructure((visible) => !visible)}
                    disabled={!structure}
                    className="size-3.5 accent-[#52D6A0] disabled:opacity-40"
                  />
                  <span className="size-2 rounded-full bg-[#F5B74F]" />
                  Structure
                </label>
              </div>
            </div>
            <p className="mt-3 text-[10px] text-[#718096]">
              Drag to scroll · wheel or pinch to zoom · crosshair labels use the selected candle. Marker titles include confirmation availability.
            </p>
          </Panel>
        </div>

        <aside className="min-w-0 space-y-4" aria-label="Market intelligence">
          <Panel title="Market overview" eyebrow="Public market data" action={<Activity className="h-4 w-4 text-[#52D6A0]" />}>
            {market.tickerQuery.isPending ? (
              <SkeletonBlock className="h-40 rounded-md" />
            ) : market.tickerQuery.isError && !ticker ? (
              <ErrorState title="Ticker unavailable" message={displayError(market.tickerQuery.error)} onRetry={() => void market.tickerQuery.refetch()} />
            ) : ticker ? (
              <>
                <p className="font-mono-num text-[11px] text-[#8B9BB0]">{ticker.symbol}</p>
                <p className="mt-1 break-words font-mono-num text-2xl font-semibold text-[#F1F3F5]">
                  {ticker.last_price === null ? "Price unavailable" : `${formatNumber(ticker.last_price, 8)} ${currency}`}
                </p>
                <div className="mt-2 flex items-center gap-1.5">
                  {ticker.price_change_percentage === null ? (
                    <span className="text-xs text-[#8B9BB0]">24h change unavailable</span>
                  ) : (
                    <span className={`inline-flex items-center gap-1 font-mono-num text-xs font-semibold ${ticker.price_change_percentage >= 0 ? "text-[#52D6A0]" : "text-[#F06470]"}`}>
                      {ticker.price_change_percentage >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                      {formatNumber(ticker.price_change_percentage)}% · 24h
                    </span>
                  )}
                </div>
                <div className="mt-3 border-t border-white/[0.07] pt-1">
                  <Reading label="24h high" value={ticker.high_24h === null ? "—" : `${formatNumber(ticker.high_24h, 8)} ${currency}`} />
                  <Reading label="24h low" value={ticker.low_24h === null ? "—" : `${formatNumber(ticker.low_24h, 8)} ${currency}`} />
                  <Reading label="Provider" value={ticker.exchange || market.provider?.exchange || "—"} detail={market.provider?.status ?? "Status unavailable"} />
                  <Reading label="Last data update" value={formatDate(ticker.timestamp)} />
                </div>
              </>
            ) : (
              <EmptyState title="Waiting for ticker" description="The provider has not returned market statistics yet." />
            )}
          </Panel>

          <Panel title="Trend analysis" eyebrow="Confirmed structure" action={<Layers3 className="h-4 w-4 text-[#F5B74F]" />}>
            {market.structureQuery.isPending ? (
              <SkeletonBlock className="h-40 rounded-md" />
            ) : market.structureQuery.isError && !structure ? (
              <ErrorState title="Structure unavailable" message={displayError(market.structureQuery.error)} onRetry={() => void market.structureQuery.refetch()} />
            ) : structure ? (
              <>
                <Reading label="Structural trend" value={structure.trend.classification.toUpperCase()} detail={`As of ${formatDate(structure.as_of)}`} />
                <Reading
                  label="Latest confirmed swing"
                  value={latestSwing ? `${latestSwing.classification ?? `${latestSwing.swing_type.toUpperCase()} · unclassified`} · ${formatNumber(latestSwing.price, 8)}` : "—"}
                  detail={latestSwing ? `Pivot ${formatDate(latestSwing.timestamp)} · confirmed ${formatDate(latestSwing.confirmation_candle_timestamp)} · available ${formatDate(latestSwing.available_at)}` : "No classified swing returned"}
                />
                <Reading
                  label="Latest confirmed event"
                  value={latestBreak ? `${latestBreak.event_type} · ${latestBreak.direction}` : "—"}
                  detail={latestBreak ? `Confirmed ${formatDate(latestBreak.confirmation_candle_timestamp)} · available ${formatDate(latestBreak.available_at)}` : "No confirmed BOS or CHoCH"}
                />
                {latestPotential && (
                  <div className="my-2 rounded-md border border-[#F5B74F]/25 bg-[#F5B74F]/[0.06] px-3 py-2" role="status">
                    <p className="text-[10px] font-semibold tracking-[0.12em] text-[#F5B74F] uppercase">Potential · unconfirmed</p>
                    <p className="mt-1 text-xs text-[#F1F3F5]">{latestPotential.event_type} · {latestPotential.direction}</p>
                    <p className="mt-1 text-[10px] text-[#8B9BB0]">Observed {formatDate(latestPotential.observation_candle_timestamp)} · available {formatDate(latestPotential.available_at)}</p>
                  </div>
                )}
                <div className="mt-3 border-t border-white/[0.07] pt-2">
                  <p className="mb-1 text-[10px] font-semibold tracking-[0.12em] text-[#8B9BB0] uppercase">Support zones</p>
                  {supportZones.length ? supportZones.map((zone) => (
                    <Reading key={`support-${zone.source_swing_ids.join("-")}`} label={`${zone.contributing_swings} swings`} value={`${formatNumber(zone.lower_bound, 8)} – ${formatNumber(zone.upper_bound, 8)}`} detail={`First ${formatDate(zone.first_available_at)} · updated ${formatDate(zone.last_available_at)}`} />
                  )) : <p className="py-2 text-xs text-[#718096]">No available support zones</p>}
                  <p className="mb-1 mt-3 text-[10px] font-semibold tracking-[0.12em] text-[#8B9BB0] uppercase">Resistance zones</p>
                  {resistanceZones.length ? resistanceZones.map((zone) => (
                    <Reading key={`resistance-${zone.source_swing_ids.join("-")}`} label={`${zone.contributing_swings} swings`} value={`${formatNumber(zone.lower_bound, 8)} – ${formatNumber(zone.upper_bound, 8)}`} detail={`First ${formatDate(zone.first_available_at)} · updated ${formatDate(zone.last_available_at)}`} />
                  )) : <p className="py-2 text-xs text-[#718096]">No available resistance zones</p>}
                </div>
              </>
            ) : (
              <EmptyState title="No structural readings" description="Market structure will appear when sufficient closed candle history is available." />
            )}
          </Panel>

          <Panel title="Technical readings" eyebrow="Backend indicators" action={<CandlestickChart className="h-4 w-4 text-[#8B7CFF]" />}>
            {!market.analysisEnabled ? (
              <EmptyState title="Indicator history unavailable" description="The configured provider limit is below the 50-candle minimum required by the analysis endpoints." />
            ) : market.indicatorsQuery.isPending ? (
              <SkeletonBlock className="h-64 rounded-md" />
            ) : market.indicatorsQuery.isError && !indicators ? (
              <ErrorState title="Indicators unavailable" message={displayError(market.indicatorsQuery.error)} onRetry={() => void market.indicatorsQuery.refetch()} />
            ) : indicators ? (
              <>
                <Reading label="RSI · 14" value={formatNumber(indicators.latest.rsi_14)} />
                <Reading label="MACD · line" value={formatNumber(indicators.latest.macd.line, 6)} />
                <Reading label="MACD · signal" value={formatNumber(indicators.latest.macd.signal, 6)} />
                <Reading label="MACD · histogram" value={formatNumber(indicators.latest.macd.histogram, 6)} />
                <Reading label="SMA · 20 / 50" value={`${formatNumber(indicators.latest.sma_20, 8)} / ${formatNumber(indicators.latest.sma_50, 8)}`} />
                <Reading label="EMA · 20 / 50" value={`${formatNumber(indicators.latest.ema_20, 8)} / ${formatNumber(indicators.latest.ema_50, 8)}`} />
                <Reading label="Bollinger upper" value={formatNumber(indicators.latest.bollinger_bands.upper, 8)} />
                <Reading label="Bollinger middle" value={formatNumber(indicators.latest.bollinger_bands.middle, 8)} />
                <Reading label="Bollinger lower" value={formatNumber(indicators.latest.bollinger_bands.lower, 8)} />
                <Reading label="ATR · 14" value={formatNumber(indicators.latest.atr_14, 8)} />
                <p className="mt-3 border-t border-white/[0.07] pt-3 text-[10px] text-[#718096]">
                  {indicators.exchange} · {indicators.candle_count} candles · values calculated by the analysis API
                </p>
              </>
            ) : (
              <EmptyState title="No indicator values" description="The analysis endpoint returned no indicator series for this market." />
            )}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
