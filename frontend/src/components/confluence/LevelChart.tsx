import { useEffect, useRef } from "react";
import { CandlestickSeries, createChart, LineStyle, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import type { Candle } from "@/types/api";
import type { Level } from "@/types/confluence";

export function LevelChart({ candles, levels, digits, view }: { candles: Candle[]; levels: Level[]; digits: number; view: string }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const fitted = useRef("");

  useEffect(() => {
    if (!host.current) return;
    const created = createChart(host.current, {
      autoSize: true,
      layout: { background: { color: "#0B1118" }, textColor: "#8B9BB0", fontSize: 11 },
      grid: { vertLines: { color: "rgba(139,155,176,0.08)" }, horzLines: { color: "rgba(139,155,176,0.08)" } },
      rightPriceScale: { borderColor: "rgba(139,155,176,0.18)" },
      timeScale: { borderColor: "rgba(139,155,176,0.18)", timeVisible: true, rightOffset: 4 },
    });
    chart.current = created;
    series.current = created.addSeries(CandlestickSeries, {
      upColor: "#52D6A0", downColor: "#F06470", borderVisible: false, wickUpColor: "#52D6A0", wickDownColor: "#F06470",
      priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits },
    });
    return () => {
      created.remove();
      series.current = null;
      lines.current = [];
      fitted.current = "";
    };
  }, [digits]);

  useEffect(() => {
    if (!series.current) return;
    series.current.setData(candles.map((c) => ({ time: (c.timestamp / 1000) as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
    lines.current.forEach((line) => series.current?.removePriceLine(line));
    lines.current = levels.map((level) =>
      series.current!.createPriceLine({
        price: level.price, title: level.name, color: level.near ? "#F5B74F" : "rgba(139,124,255,0.65)",
        lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true,
      })
    );
    if (fitted.current !== view && candles.length) {
      chart.current?.timeScale().setVisibleLogicalRange({ from: candles.length - 90, to: candles.length + 4 });
      fitted.current = view;
    }
  }, [candles, levels, digits, view]);

  return <div ref={host} className="h-[380px] w-full" role="img" aria-label="Candles with key price levels. The levels are also listed in the table below." />;
}
