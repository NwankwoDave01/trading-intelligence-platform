import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ErrorState, SectionHeader, SkeletonBlock, StatusBadge, Surface } from "@/components/ui/Primitives";
import { useMarketContext } from "@/hooks/useMarketContext";
import { ApiRequestError } from "@/lib/api-client";
import { tradingApi } from "@/services/trading-api";
import type { BiasFactor, PairBias, PastRecord } from "@/types/bias";

const VERDICT = { buy: "Buy bias", sell: "Sell bias", mixed: "Mixed", stand_aside: "Stand aside" } as const;
const TONE = { buy: "mint", sell: "bearish", mixed: "neutral", stand_aside: "amber" } as const;
const COLOR = { buy: "text-[#52D6A0]", sell: "text-[#F06470]", mixed: "text-[#F1F3F5]", stand_aside: "text-[#F5B74F]" } as const;
const SOURCE = { calendar: "News calendar", us2y: "US yields", eu2y: "Euro yields", cot: "Futures positions" } as const;
const clock = (t: number) => new Date(t).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
const digits = (pip: number) => (pip >= 0.01 ? 3 : 5);

function summary(p: PairBias) {
  if (p.verdict === "stand_aside") return `${p.news.blocking?.title} (${p.news.blocking?.currency}) is within 30 minutes. Wait until it passes.`;
  if (p.verdict === "mixed") return "Today's confluences don't agree. There is no side to trade your strategy on.";
  const side = p.verdict === "buy" ? "buys" : "sells";
  return `${p.conviction === "weak" ? "The bigger picture disagrees, so be picky" : p.conviction === "strong" ? "Today and most of the bigger picture agree" : "Today's confluences lean one way"}. Look only for ${side} with your own strategy.`;
}

function FactorRow({ f, record }: { f: BiasFactor; record?: PastRecord }) {
  const word = f.dropped ? "Not counted" : f.vote > 0 ? "Buy" : f.vote < 0 ? "Sell" : "Neutral";
  return (
    <tr className="border-t border-white/[0.06] align-top">
      <td className="py-2.5 pr-3 font-medium">{f.title}</td>
      <td className="pr-3 py-2.5"><StatusBadge tone={f.dropped || !f.vote ? "neutral" : f.vote > 0 ? "mint" : "bearish"}>{word}</StatusBadge></td>
      <td className="py-2.5 pr-3 text-[#8B9BB0]">{f.detail}</td>
      <td className="py-2.5 text-right text-[#8B9BB0]">{record ? (record.hit_rate === null ? "Too few days" : <><span className="font-mono-num text-[#F1F3F5]">{Math.round(record.hit_rate * 100)}%</span> {record.verdict}</>) : "–"}</td>
    </tr>
  );
}

export function BiasPage() {
  const { symbol, setSymbol, provider } = useMarketContext();
  const query = useQuery({ queryKey: ["bias"], queryFn: tradingApi.getBias, enabled: Boolean(provider), refetchInterval: 60_000, retry: 1 });
  const data = query.data;
  const [picked, setPicked] = useState<string | null>(null);
  const current = data?.pairs.find((p) => p.symbol === (picked ?? symbol)) ?? data?.pairs.find((p) => p.symbol === "EUR/USD") ?? data?.pairs[0];
  const record = useQuery({
    queryKey: ["bias-record", current?.symbol], queryFn: () => tradingApi.getBiasRecord(current!.symbol), enabled: Boolean(current), staleTime: 3_600_000, retry: 0,
  });
  const choose = (s: string) => { setPicked(s); setSymbol(s); };
  const header = <SectionHeader eyebrow="Start here each session" title="Bias" subtitle="Pick a side first. Then use your own strategy, only in that direction." />;

  if (!data || !current) {
    const message = query.error instanceof ApiRequestError ? query.error.message : data ? "There isn't enough hourly history yet. Open the H1 charts in MT5 once so it downloads." : "The backend isn't responding. Check that it is running on port 8000.";
    return <div className="space-y-6">{header}{query.error || data ? <ErrorState message={message} onRetry={() => void query.refetch()} /> : <SkeletonBlock className="h-96" />}</div>;
  }

  const suggested = data.pairs.filter((p) => p.suggested);
  const overall = record.data?.records.overall;
  const broken = (Object.keys(SOURCE) as (keyof typeof SOURCE)[]).filter((k) => !data.sources[k].available || data.sources[k].error);

  return (
    <div className="space-y-6">
      {header}
      {query.isError && <ErrorState title="Update failed" message="Showing the last data received." onRetry={() => void query.refetch()} />}

      <Surface className="p-5">
        <h2 className="font-display text-lg font-semibold">{suggested.length ? "Pairs worth checking now" : "No pair stands out right now"}</h2>
        <p className="mt-1 text-sm text-[#8B9BB0]">
          {suggested.length > 1 ? "These all involve the dollar, so taking two is close to doubling one trade." : suggested.length ? "It passed the checks below. Your strategy still has to give the entry."
            : data.session ? "Waiting is fine. Nothing passes enough checks." : "Suggestions appear during London and New York hours."}
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead className="text-[#8B9BB0]"><tr><th className="py-2 font-medium">Pair</th><th className="font-medium">Bias</th><th className="font-medium">Strength</th><th className="pr-6 text-right font-medium">Daily range used</th><th className="font-medium">Check first</th></tr></thead>
            <tbody>{data.pairs.map((p) => (
              <tr key={p.symbol} className={`border-t border-white/[0.06] ${p.symbol === current.symbol ? "bg-white/[0.04]" : ""}`}>
                <td className="py-1.5"><button type="button" aria-pressed={p.symbol === current.symbol} onClick={() => choose(p.symbol)} className="rounded-md px-2 py-1 font-medium text-[#F1F3F5] hover:bg-white/10">{p.symbol}</button></td>
                <td><StatusBadge tone={TONE[p.verdict]}>{VERDICT[p.verdict]}</StatusBadge></td>
                <td className="text-[#8B9BB0]">{p.verdict === "buy" || p.verdict === "sell" ? <span className="capitalize">{p.conviction}</span> : "–"}</td>
                <td className="font-mono-num pr-6 text-right">{p.range_used === null ? "–" : `${Math.round(p.range_used * 100)}%`}</td>
                <td className="text-[#8B9BB0]">{p.suggested ? <span className="text-[#52D6A0]">Passed</span> : p.blocks.join(". ") || (p.conviction === "weak" ? "Bigger picture disagrees" : "No clear side")}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </Surface>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.7fr)_minmax(280px,1fr)]">
        <Surface className="p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className={`font-display text-2xl font-semibold ${COLOR[current.verdict]}`}>{current.symbol}: {VERDICT[current.verdict]}</h2>
            <span className="font-mono-num text-[#8B9BB0]">{current.price.toFixed(digits(current.pip))}</span>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-[#8B9BB0]">{summary(current)}</p>
          {(["today", "background"] as const).map((group) => (
            <div key={group} className="mt-5 overflow-x-auto">
              <h3 className="text-sm font-semibold">{group === "today" ? "Today: sets the side" : "Bigger picture: adjusts strength only"}</h3>
              <table className="mt-1 w-full min-w-[620px] text-left text-sm">
                <thead className="text-[#8B9BB0]"><tr><th className="w-36 py-1.5 font-medium">Confluence</th><th className="w-32 font-medium">Says</th><th className="font-medium">Why</th><th className="w-36 text-right font-medium">Right in the past</th></tr></thead>
                <tbody>{current.factors.filter((f) => f.group === group).map((f) => <FactorRow key={f.key} f={f} record={record.data?.records[f.key]} />)}</tbody>
              </table>
            </div>
          ))}
          <div className="mt-5 flex flex-wrap gap-4 text-sm"><Link to="/confluence" className="text-[#A99EFF] hover:underline">Check the entry levels</Link><Link to="/volume-map" className="text-[#A99EFF] hover:underline">See volume at each price</Link></div>
        </Surface>

        <div className="space-y-6">
          <Surface className="p-5">
            <h2 className="font-display text-lg font-semibold">Has this bias worked?</h2>
            {record.isLoading && <p className="mt-2 text-sm text-[#8B9BB0]">Replaying past days…</p>}
            {record.isError && <p className="mt-2 text-sm text-[#F5B74F]">The past check couldn't run. The bias above still works.</p>}
            {overall && (overall.hit_rate === null ? <p className="mt-2 text-sm text-[#8B9BB0]">Only {overall.days} past days had a bias. It needs at least 50.</p> : (
              <>
                <p className="font-mono-num mt-3 text-3xl font-semibold">{Math.round(overall.hit_rate * 100)}%</p>
                <p className="mt-1 text-sm leading-relaxed text-[#8B9BB0]">
                  of {overall.days} past days, {current.symbol} moved with the bias between 07:00 and 17:00 UTC. The true figure is likely {Math.round(overall.low! * 100)}% to {Math.round(overall.high! * 100)}%.{" "}
                  {overall.verdict === "helped" ? "That is better than a coin flip." : overall.verdict === "hurt" ? "That is worse than a coin flip, so don't rely on it." : "That can't be told apart from a coin flip yet."}
                </p>
              </>))}
            <p className="mt-3 text-xs leading-relaxed text-[#8B9BB0]">This tests direction only, without your entries, costs or the news filter.</p>
          </Surface>
          <Surface className="p-5">
            <h2 className="font-display text-lg font-semibold">Big news, next 24 hours</h2>
            {!data.calendar_ok ? <p className="mt-2 text-sm text-[#F5B74F]">The calendar couldn't be loaded, so news is not being filtered. Check one yourself before trading.</p>
              : current.news.events.length === 0 ? <p className="mt-2 text-sm text-[#8B9BB0]">No high-impact news for {current.symbol}.</p>
              : <ul className="mt-2 divide-y divide-white/[0.06] text-sm">{current.news.events.map((e) => <li key={`${e.time}-${e.title}`} className="flex justify-between gap-3 py-2"><span>{e.currency} {e.title}</span><span className="font-mono-num shrink-0 text-[#8B9BB0]">{clock(e.time)}</span></li>)}</ul>}
            {data.calendar_ok && <p className="mt-3 text-xs text-[#8B9BB0]">Times are your local time. Covers this week only.</p>}
          </Surface>
          {broken.length > 0 && (
            <Surface className="p-5 text-sm text-[#8B9BB0]"><h2 className="font-display text-base font-semibold text-[#F1F3F5]">Data problems</h2>
              <ul className="mt-2 space-y-1">{broken.map((k) => <li key={k}>{SOURCE[k]}: {data.sources[k].available ? `using a copy ${Math.round(data.sources[k].age_hours ?? 0)} hours old` : "not available, so not counted"}</li>)}</ul></Surface>)}
        </div>
      </div>
      {data.missing.length > 0 && <p className="text-sm text-[#8B9BB0]">Your broker doesn't list {data.missing.join(", ")}.</p>}
    </div>
  );
}
