import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, SectionHeader, SkeletonBlock, Surface } from "@/components/ui/Primitives";
import { useMarketContext } from "@/hooks/useMarketContext";
import { ApiRequestError } from "@/lib/api-client";
import { tradingApi } from "@/services/trading-api";
import type { VolumeMapResponse } from "@/types/bias";

const FRAMES = ["15m", "1h", "4h", "1d"] as const;
const ROW = 17, COL = 58, HEAD = 26, AXIS = 72;
const short = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}K` : Math.round(v).toString());

/** Pale for quiet prices, deep blue for busy ones. */
function shade(share: number) {
  const mix = (a: number, b: number) => Math.round(a + (b - a) * share);
  return { background: `rgb(${mix(214, 27)},${mix(220, 73)},${mix(230, 140)})`, color: share > 0.45 ? "#FFFFFF" : "#0B1118" };
}

function Grid({ data }: { data: VolumeMapResponse }) {
  const digits = data.pip >= 0.01 ? 3 : 5;
  const prices = data.candles.flatMap((c) => c.rows.map((r) => Math.round(r.price / data.step - 0.5)));
  const top = Math.max(...prices), bottom = Math.min(...prices);
  const y = (price: number) => HEAD + (top + 1 - price / data.step) * ROW;
  const height = HEAD + (top - bottom + 1) * ROW + 8;
  const every = Math.max(1, Math.ceil((top - bottom) / 20));
  const width = data.candles.length * COL;
  const box = useRef<HTMLDivElement>(null);
  // On narrow screens, start at the newest candle.
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, [data.symbol, data.timeframe]);
  const label = (t: number) => new Date(t).toLocaleString(undefined, data.timeframe === "1d" ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" });
  return (
    <div ref={box} className="overflow-x-auto">
      <div className="relative" style={{ height, width: width + AXIS, minWidth: "100%" }}>
        {data.candles.map((c, i) => (
          <div key={c.timestamp}>
            <span className="absolute text-center text-xs text-[#8B9BB0]" style={{ left: i * COL, top: 4, width: COL }}>{label(c.timestamp)}</span>
            <span aria-hidden className="absolute w-[3px]" style={{ left: i * COL + 3, top: y(Math.max(c.open, c.close)), height: Math.max(2, (Math.abs(c.close - c.open) / data.step) * ROW), background: c.close >= c.open ? "#52D6A0" : "#F06470" }} />
            {c.rows.map((r) => {
              const poc = r.price === c.poc;
              const busiest = c.rows.reduce((m, x) => Math.max(m, x.volume), 0);
              return (
                <span key={r.price} title={`${r.price.toFixed(digits)}: ${short(r.volume)}`} className="font-mono-num absolute flex items-center justify-center text-[10px]"
                  style={{ left: i * COL + 8, top: y(r.price) - ROW / 2, width: COL - 11, height: ROW - 1, ...(poc ? { background: "#F5952F", color: "#0B1118", fontWeight: 700 } : shade(r.volume / busiest)) }}>
                  {short(r.volume)}
                </span>);
            })}
          </div>
        ))}
        {data.price >= bottom * data.step && data.price <= (top + 1) * data.step && <div aria-hidden className="absolute border-t border-dashed border-[#52D6A0]" style={{ left: 0, top: y(data.price), width }} />}
        <div className="sticky right-0 ml-auto bg-[#111A25]" style={{ width: AXIS, height }}>
          {Array.from({ length: Math.floor((top - bottom) / every) + 1 }, (_, k) => top - k * every).map((row) => (
            <span key={row} className="font-mono-num absolute right-1 text-[11px] text-[#8B9BB0]" style={{ top: y(row * data.step) - 8 }}>{(row * data.step).toFixed(digits)}</span>))}
        </div>
      </div>
    </div>
  );
}

export function VolumeMapPage() {
  const { symbol, provider } = useMarketContext();
  const [frame, setFrame] = useState<(typeof FRAMES)[number]>("1h");
  const query = useQuery({
    queryKey: ["volume-map", symbol, frame], queryFn: () => tradingApi.getVolumeMap({ symbol, timeframe: frame }), enabled: Boolean(provider), refetchInterval: 30_000, retry: 1,
  });
  const data = query.data;
  const digits = data && data.pip >= 0.01 ? 3 : 5;
  const untested = data?.candles.filter((c) => c.untested) ?? [];
  return (
    <div className="space-y-6">
      <SectionHeader eyebrow={symbol} title="Volume Map" subtitle="How much traded at each price inside every candle. Orange is the busiest price."
        action={FRAMES.map((f) => (
          <button key={f} type="button" aria-pressed={f === frame} onClick={() => setFrame(f)}
            className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${f === frame ? "border-[#8B7CFF] bg-[#8B7CFF]/15 text-[#F1F3F5]" : "border-white/10 text-[#8B9BB0]"}`}>{f.toUpperCase()}</button>))} />
      {query.isError && <ErrorState message={query.error instanceof ApiRequestError ? query.error.message : "The backend isn't responding. Check that it is running on port 8000."} onRetry={() => void query.refetch()} />}
      {!data && !query.isError && <SkeletonBlock className="h-96" />}
      {data && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
          <Surface className="p-3"><Grid data={data} /></Surface>
          <div className="space-y-6">
            <Surface className="p-5">
              <h2 className="font-display text-lg font-semibold">Busy prices not revisited</h2>
              {untested.length ? <ul className="font-mono-num mt-2 divide-y divide-white/[0.06] text-sm">{[...untested].reverse().map((c) => (
                <li key={c.timestamp} className="flex justify-between py-2"><span>{c.poc.toFixed(digits)}</span><span className="text-[#8B9BB0]">{c.poc > data.price ? "+" : ""}{((c.poc - data.price) / data.pip).toFixed(0)} pips</span></li>))}</ul>
                : <p className="mt-2 text-sm text-[#8B9BB0]">Price has been back to all of them.</p>}
              <p className="mt-3 text-sm leading-relaxed text-[#8B9BB0]">Many traders watch these for a reaction. Treat one near your supply or demand zone as extra support, not a signal.</p>
            </Surface>
            <Surface className="p-5 text-sm leading-relaxed text-[#8B9BB0]">
              <h2 className="font-display text-lg font-semibold text-[#F1F3F5]">How to read it</h2>
              <ul className="mt-2 list-disc space-y-2 pl-4">
                <li>Orange prices stepping up candle by candle: buyers are accepting higher prices. Stepping down: the opposite.</li>
                <li>Orange near the top of a falling candle, or the bottom of a rising one: most trading happened before the move.</li>
                <li>Pale gaps: price passed through quickly and may do so again.</li>
              </ul>
              <p className="mt-3">Forex has no central exchange, so these numbers count your broker's price updates, not money traded.</p>
            </Surface>
          </div>
        </div>
      )}
    </div>
  );
}
