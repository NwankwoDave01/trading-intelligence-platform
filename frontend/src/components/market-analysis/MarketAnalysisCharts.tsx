import { useEffect, useMemo, useRef } from "react";
import {
  CandlestickSeries,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LogicalRange,
  type Time,
} from "lightweight-charts";
import type { IndicatorResponse, MarketStructureResponse } from "@/types/api";
import {
  mapMarketCandles,
  mapIndicatorSeries,
  mapStructureAnnotations,
  type ChartCandle,
  type IndicatorLine,
  type OverlayKey,
} from "@/lib/market-analysis-mapping";

interface MarketAnalysisChartsProps {
  candles: ChartCandle[];
  indicators?: IndicatorResponse;
  structure?: MarketStructureResponse;
  overlays: Record<OverlayKey, boolean>;
  showStructure: boolean;
}

interface ChartState {
  priceChart: IChartApi;
  rsiChart: IChartApi;
  macdChart: IChartApi;
  candleSeries: ISeriesApi<"Candlestick">;
  volumeSeries: ISeriesApi<"Histogram">;
  overlaySeries: Record<OverlayKey, ISeriesApi<"Line">>;
  rsiSeries: ISeriesApi<"Line">;
  macdSeries: ISeriesApi<"Line">;
  macdSignalSeries: ISeriesApi<"Line">;
  macdHistogramSeries: ISeriesApi<"Histogram">;
  markers: ISeriesMarkersPluginApi<Time>;
  zoneSeries: ISeriesApi<"Line">[];
  rangeHandlers: Array<{ chart: IChartApi; handler: (range: LogicalRange | null) => void }>;
}

const OVERLAY_STYLE: Record<OverlayKey, { color: string; title: string }> = {
  sma_20: { color: "#F5B74F", title: "SMA 20" },
  sma_50: { color: "#F06470", title: "SMA 50" },
  ema_20: { color: "#52D6A0", title: "EMA 20" },
  ema_50: { color: "#8B7CFF", title: "EMA 50" },
  bollinger_upper: { color: "rgba(139, 155, 176, 0.8)", title: "BB upper" },
  bollinger_middle: { color: "rgba(139, 155, 176, 0.55)", title: "BB middle" },
  bollinger_lower: { color: "rgba(139, 155, 176, 0.8)", title: "BB lower" },
};

const CHART_COLORS = {
  background: "#0B1118",
  text: "#8B9BB0",
  grid: "rgba(139, 155, 176, 0.10)",
  border: "rgba(139, 155, 176, 0.18)",
};

function chartOptions(height: number, showTime: boolean) {
  return {
    autoSize: true,
    height,
    layout: {
      background: { color: CHART_COLORS.background },
      textColor: CHART_COLORS.text,
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      fontSize: 11,
    },
    grid: {
      vertLines: { color: CHART_COLORS.grid },
      horzLines: { color: CHART_COLORS.grid },
    },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: CHART_COLORS.border, minimumWidth: 72 },
    timeScale: {
      borderColor: CHART_COLORS.border,
      timeVisible: true,
      secondsVisible: false,
      visible: showTime,
      rightOffset: 6,
    },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
  } as const;
}

function asLineData(points: IndicatorLine[]) {
  return points;
}

export function MarketAnalysisCharts({
  candles,
  indicators,
  structure,
  overlays,
  showStructure,
}: MarketAnalysisChartsProps) {
  const priceHost = useRef<HTMLDivElement>(null);
  const rsiHost = useRef<HTMLDivElement>(null);
  const macdHost = useRef<HTMLDivElement>(null);
  const stateRef = useRef<ChartState | null>(null);
  const didFitContent = useRef(false);

  const indicatorData = useMemo(
    () => mapIndicatorSeries(candles, indicators?.series ?? []),
    [candles, indicators?.series]
  );
  const annotations = useMemo(
    () => (structure ? mapStructureAnnotations(structure, candles) : null),
    [candles, structure]
  );

  useEffect(() => {
    const priceElement = priceHost.current;
    const rsiElement = rsiHost.current;
    const macdElement = macdHost.current;
    if (!priceElement || !rsiElement || !macdElement) return;

    const priceChart = createChart(priceElement, chartOptions(390, false));
    const rsiChart = createChart(rsiElement, chartOptions(132, false));
    const macdChart = createChart(macdElement, chartOptions(156, true));
    const candleSeries = priceChart.addSeries(CandlestickSeries, {
      upColor: "#52D6A0",
      downColor: "#F06470",
      borderUpColor: "#52D6A0",
      borderDownColor: "#F06470",
      wickUpColor: "#52D6A0",
      wickDownColor: "#F06470",
      lastValueVisible: true,
      priceLineVisible: true,
    });
    const volumeSeries = priceChart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    const overlaySeries = Object.fromEntries(
      Object.entries(OVERLAY_STYLE).map(([key, style]) => [
        key,
        priceChart.addSeries(LineSeries, {
          color: style.color,
          lineWidth: 1,
          title: style.title,
          lastValueVisible: false,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
        }),
      ])
    ) as Record<OverlayKey, ISeriesApi<"Line">>;

    const rsiSeries = rsiChart.addSeries(LineSeries, {
      color: "#8B7CFF",
      lineWidth: 2,
      title: "RSI 14",
      priceLineVisible: false,
    });
    rsiSeries.createPriceLine({ price: 70, color: "rgba(240, 100, 112, 0.55)", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "70" });
    rsiSeries.createPriceLine({ price: 30, color: "rgba(82, 214, 160, 0.55)", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "30" });
    rsiSeries.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
    rsiSeries.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) });

    const macdHistogramSeries = macdChart.addSeries(HistogramSeries, {
      base: 0,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    const macdSeries = macdChart.addSeries(LineSeries, {
      color: "#52D6A0",
      lineWidth: 2,
      title: "MACD",
      priceLineVisible: false,
    });
    const macdSignalSeries = macdChart.addSeries(LineSeries, {
      color: "#F5B74F",
      lineWidth: 1,
      title: "Signal",
      priceLineVisible: false,
    });
    const markers = createSeriesMarkers(candleSeries, []);

    const charts = [priceChart, rsiChart, macdChart];
    let synchronizing = false;
    const rangeHandlers = charts.map((source) => {
      const handler = (range: LogicalRange | null) => {
        if (synchronizing || !range) return;
        synchronizing = true;
        for (const target of charts) {
          if (target !== source) target.timeScale().setVisibleLogicalRange(range);
        }
        synchronizing = false;
      };
      source.timeScale().subscribeVisibleLogicalRangeChange(handler);
      return { chart: source, handler };
    });

    stateRef.current = {
      priceChart,
      rsiChart,
      macdChart,
      candleSeries,
      volumeSeries,
      overlaySeries,
      rsiSeries,
      macdSeries,
      macdSignalSeries,
      macdHistogramSeries,
      markers,
      zoneSeries: [],
      rangeHandlers,
    };

    return () => {
      const state = stateRef.current;
      if (state) {
        for (const { chart, handler } of state.rangeHandlers) {
          chart.timeScale().unsubscribeVisibleLogicalRangeChange(handler);
        }
      }
      priceChart.remove();
      rsiChart.remove();
      macdChart.remove();
      stateRef.current = null;
      didFitContent.current = false;
    };
  }, []);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;

    const mapped = mapMarketCandles(candles);
    const visibleRange = didFitContent.current
      ? state.priceChart.timeScale().getVisibleLogicalRange()
      : null;
    state.candleSeries.setData(mapped.candles);
    state.volumeSeries.setData(mapped.volume);

    for (const key of Object.keys(OVERLAY_STYLE) as OverlayKey[]) {
      state.overlaySeries[key].setData(asLineData(indicatorData.overlays[key]));
    }
    state.rsiSeries.setData(asLineData(indicatorData.rsi));
    state.macdSeries.setData(asLineData(indicatorData.macd));
    state.macdSignalSeries.setData(asLineData(indicatorData.macdSignal));
    state.macdHistogramSeries.setData(indicatorData.macdHistogram);

    if (mapped.candles.length > 0 && !didFitContent.current) {
      state.priceChart.timeScale().fitContent();
      state.rsiChart.timeScale().fitContent();
      state.macdChart.timeScale().fitContent();
      didFitContent.current = true;
    } else if (visibleRange) {
      state.priceChart.timeScale().setVisibleLogicalRange(visibleRange);
    }
  }, [candles, indicatorData]);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    for (const key of Object.keys(OVERLAY_STYLE) as OverlayKey[]) {
      state.overlaySeries[key].applyOptions({ visible: overlays[key] });
    }
  }, [overlays]);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;

    state.markers.setMarkers(showStructure && annotations
      ? [...annotations.confirmed, ...annotations.potential].map(({ marker }) => marker)
      : []);

    for (const series of state.zoneSeries) state.priceChart.removeSeries(series);
    state.zoneSeries = [];
    if (showStructure && annotations) {
      for (const zone of annotations.zones) {
        const availableCandles = candles.filter((candle) => candle.timestamp >= zone.last_available_at);
        if (availableCandles.length === 0) continue;
        const color = zone.zone_type === "support" ? "rgba(82, 214, 160, 0.65)" : "rgba(240, 100, 112, 0.65)";
        for (const price of [zone.lower_bound, zone.upper_bound]) {
          const series = state.priceChart.addSeries(LineSeries, {
            color,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            title: zone.zone_type === "support" ? "Support zone" : "Resistance zone",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          });
          series.setData(availableCandles.map((candle) => ({ time: candle.time, value: price })));
          state.zoneSeries.push(series);
        }
      }
    }
  }, [annotations, showStructure]);

  return (
    <div className="space-y-2" aria-label="Interactive market charts">
      <div ref={priceHost} className="h-[390px] w-full" aria-label="Candlestick and volume chart" />
      <div className="flex items-center justify-between border-t border-white/[0.07] px-3 pt-2">
        <h3 className="text-[10px] font-semibold tracking-[0.16em] text-[#8B9BB0] uppercase">RSI · 14</h3>
        <span className="font-mono-num text-[10px] text-[#8B7CFF]">0 – 100</span>
      </div>
      <div ref={rsiHost} className="h-[132px] w-full" aria-label="RSI 14 indicator chart" />
      <div className="flex items-center justify-between border-t border-white/[0.07] px-3 pt-2">
        <h3 className="text-[10px] font-semibold tracking-[0.16em] text-[#8B9BB0] uppercase">MACD · 12 / 26 / 9</h3>
        <span className="font-mono-num text-[10px] text-[#8B9BB0]">Line · Signal · Histogram</span>
      </div>
      <div ref={macdHost} className="h-[156px] w-full" aria-label="MACD indicator chart" />
      {showStructure && annotations && (annotations.confirmed.length > 0 || annotations.potential.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.07] px-3 pt-2" aria-label="Structure annotation details">
          {annotations.confirmed.slice(-6).reverse().map((annotation, index) => (
            <span
              key={`confirmed-${annotation.marker.time}-${annotation.marker.text}-${index}`}
              title={annotation.detail}
              aria-label={annotation.detail}
              className="cursor-help font-mono-num text-[10px] text-[#B6C0CC] underline decoration-dotted underline-offset-2"
            >
              {annotation.marker.text}
            </span>
          ))}
          {annotations.potential.slice(-3).reverse().map((annotation, index) => (
            <span
              key={`potential-${annotation.marker.time}-${annotation.marker.text}-${index}`}
              title={annotation.detail}
              aria-label={annotation.detail}
              className="cursor-help font-mono-num text-[10px] text-[#F5B74F] underline decoration-dotted underline-offset-2"
            >
              {annotation.marker.text} · unconfirmed
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
