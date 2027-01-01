import { lazy, Suspense, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Minus, X } from "lucide-react";
import { Link } from "react-router-dom";
import { ErrorState, SectionHeader, SkeletonBlock, StatusBadge, Surface } from "@/components/ui/Primitives";
import { useMarketContext } from "@/hooks/useMarketContext";
import { ApiRequestError } from "@/lib/api-client";
import { tradingApi } from "@/services/trading-api";
import type { ConfluenceItem, Frame, ItemStatus, Scenario, Side } from "@/types/confluence";

const LevelChart = lazy(() => import("@/components/confluence/LevelChart").then((m) => ({ default: m.LevelChart })));

const LESSONS: Record<string, string> = {
  direction: "The bigger timeframe is the tide. Trading with it means you need less to go right.",
  break: "A 15M candle closing past a swing shows one side gave way. A wick alone doesn't count here.",
  volume: "Compares the break with the same time on past days. A break nobody took part in is easier to reverse.",
  trigger: "3M turning your way suggests the pullback is ending. Against you, it may still be running.",
  location: "Buying low in the range keeps the stop small and the target far. Halfway is the line between cheap and expensive.",
  session: "EURUSD moves most in London and New York. In quiet hours a 1:3 target often has no fuel.",
  room: "Checks whether a strong level blocks the way before your target.",
};
const LABELS: Record<string, string> = {
  direction: "1H bias", break: "15M break", volume: "Volume on the break", trigger: "3M trigger", location: "Pullback location", session: "Session", room: "Room to target",
};
const STATUS: Record<ItemStatus, { icon: typeof Check; color: string; label: string }> = {
  supports: { icon: Check, color: "text-[#52D6A0] border-[#52D6A0]/40 bg-[#52D6A0]/10", label: "Supports" },
  against: { icon: X, color: "text-[#F06470] border-[#F06470]/40 bg-[#F06470]/10", label: "Against" },
  neutral: { icon: Minus, color: "text-[#8B9BB0] border-white/15 bg-white/[0.04]", label: "Unclear" },
};
const percent = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
const signed = (v: number | null) => (v === null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(2)}R`);
const button = "rounded-lg border px-3 py-1.5 text-xs font-medium transition disabled:opacity-50";

function ChecklistRow({ item }: { item: ConfluenceItem }) {
  const { icon: Icon, color, label } = STATUS[item.status];
  return (
    <li className="flex gap-3 border-t border-white/[0.06] py-3 first:border-t-0">
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${color}`}>
        <Icon className="h-3.5 w-3.5" aria-label={label} />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium">{item.title}</p>
        <p className="text-sm text-[#8B9BB0]">{item.detail}</p>
        <details className="mt-1 text-xs text-[#8B9BB0]">
          <summary className="cursor-pointer text-[#A99EFF]">Why it matters</summary>
          <p className="mt-1 leading-relaxed">{LESSONS[item.key]}</p>
        </details>
      </div>
    </li>
  );
}

function ScenarioCard({ s, digits, hours }: { s: Scenario; digits: number; hours: number }) {
  const up = s.side === "buy";
  const p = (v: number) => <b className="font-mono-num font-medium text-[#F1F3F5]">{v.toFixed(digits)}</b>;
  return (
    <Surface className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-semibold">{up ? "If price breaks up" : "If price breaks down"}</h3>
        <StatusBadge tone={s.with_bias === null ? "neutral" : s.with_bias ? "mint" : "amber"}>
          {s.with_bias === null ? "No 1H bias" : s.with_bias ? "With 1H bias" : "Against 1H bias"}
        </StatusBadge>
      </div>
      <ol className="mt-3 list-decimal space-y-2 pl-4 text-sm leading-relaxed text-[#8B9BB0]">
        <li>
          {s.already_beyond ? <>Price is already past {p(s.trigger)}. Check that a 15M candle closed there.</> : <>Wait for a 15M close {up ? "above" : "below"} {p(s.trigger)}.</>}
          {s.chance_of_trigger !== null && <> Price covered that distance within {hours} hours on {percent(s.chance_of_trigger)} of past days.</>}
        </li>
        <li>Let it pull back toward {p(s.pullback_to)}, then look for your {up ? "demand" : "supply"} entry on 3M.</li>
        <li>{s.next_level ? <>Next level in the way: {s.next_level.name} at {p(s.next_level.price)}.</> : "No marked level beyond it."}</li>
        <li>The idea is dead if 15M closes {up ? "below" : "above"} {p(s.invalid)}.</li>
      </ol>
    </Surface>
  );
}

export function ConfluencePage() {
  const { symbol, provider } = useMarketContext();
  const client = useQueryClient();
  const [side, setSide] = useState<Side | null>(null);
  const [frame, setFrame] = useState<Frame>("15m");
  const [stop, setStop] = useState("10");
  const [note, setNote] = useState("");
  const stopPips = Math.min(500, Math.max(1, Number(stop) || 10));

  const query = useQuery({
    queryKey: ["confluence", symbol, stopPips],
    queryFn: () => tradingApi.getConfluence({ symbol, stop_pips: stopPips }),
    enabled: Boolean(provider), refetchInterval: 15_000, retry: 1, placeholderData: (old) => old,
  });
  const journal = useQuery({ queryKey: ["journal"], queryFn: tradingApi.getJournal });
  const refreshJournal = () => client.invalidateQueries({ queryKey: ["journal"] });
  const save = useMutation({ mutationFn: tradingApi.addSetup, onSuccess: () => { setNote(""); void refreshJournal(); } });
  const finish = useMutation({ mutationFn: (v: { id: number; r: number }) => tradingApi.setSetupResult(v.id, v.r), onSuccess: refreshJournal });

  const data = query.data;
  const header = (
    <SectionHeader
      eyebrow="Plan before price arrives" title="Confluence"
      subtitle="Follows your routine: 1H bias, 15M break, 3M trigger. It shows evidence and plans. You make the decision."
      action={
        <label className="flex items-center gap-2 text-sm text-[#8B9BB0]">
          Stop size
          <input type="number" min={1} max={500} value={stop} onChange={(e) => setStop(e.target.value)}
            className="font-mono-num w-20 rounded-lg border border-white/15 bg-[#111A25] px-2.5 py-1.5 text-sm text-[#F1F3F5]" />
          pips
        </label>
      }
    />
  );
  if (!data) {
    const message = query.error instanceof ApiRequestError ? query.error.message : query.error ? "The backend isn't responding. Check that it is running on port 8000." : "";
    return <div className="space-y-6">{header}{query.error ? <ErrorState message={message} onRetry={() => void query.refetch()} /> : <SkeletonBlock className="h-96" />}</div>;
  }

  const digits = data.pip >= 0.1 ? 2 : data.pip >= 0.01 ? 3 : 5;
  const active = side ?? (data.trends["1h"] === "bearish" ? "sell" : "buy");
  const list = data[active];
  const stale = data.age_minutes > 45;

  return (
    <div className="space-y-6">
      {header}
      {query.isError && <ErrorState title="Update failed" message="Showing the last data received." onRetry={() => void query.refetch()} />}
      {stale && (
        <p role="status" className="rounded-xl border border-[#F5B74F]/30 bg-[#F5B74F]/[0.07] px-4 py-3 text-sm text-[#F5B74F]">
          The last closed candle is {data.age_minutes > 2880 ? `${Math.round(data.age_minutes / 1440)} days` : `${Math.round(data.age_minutes / 60)} hours`} old. The market may be closed, so use this for review only.
        </p>
      )}

      <Surface className="flex flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4 text-sm">
        <span className="font-mono-num text-2xl font-semibold">{data.price.toFixed(digits)}</span>
        {(["1h", "15m", "3m"] as Frame[]).map((f) => {
          const t = data.trends[f];
          return (
            <span key={f} className="flex items-center gap-2"><span className="text-[#8B9BB0]">{f.toUpperCase()}</span>
              <StatusBadge tone={t === "bullish" ? "mint" : t === "bearish" ? "bearish" : "neutral"}>{t ?? "no data"}</StatusBadge></span>
          );
        })}
        <span className="text-[#8B9BB0]">{data.session}</span>
        <span className="text-[#8B9BB0]">Spread {data.spread_pips === null ? "unknown" : `${data.spread_pips.toFixed(1)} pips`}</span>
      </Surface>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)]">
        <Surface className="overflow-hidden">
          <div className="flex gap-2 border-b border-white/[0.08] p-3">
            {(["1h", "15m", "3m"] as Frame[]).map((f) => (
              <button key={f} type="button" aria-pressed={frame === f} disabled={!data.candles[f]?.length} onClick={() => setFrame(f)}
                className={`${button} ${frame === f ? "border-[#8B7CFF] bg-[#8B7CFF]/15 text-[#F1F3F5]" : "border-white/10 text-[#8B9BB0]"}`}>{f.toUpperCase()}</button>
            ))}
          </div>
          <Suspense fallback={<SkeletonBlock className="h-[380px]" />}>
            <LevelChart candles={data.candles[frame]} levels={data.levels} digits={digits} view={`${data.symbol}-${frame}`} />
          </Suspense>
          <div className="overflow-x-auto p-5">
            <h2 className="font-display font-semibold">Levels to watch</h2>
            <p className="mt-1 text-sm text-[#8B9BB0]">
              {data.history_days ? `Chance = how often price covered that distance within ${data.horizon_hours} hours, from this time of day, over ${data.history_days} past days.` : "Chances need at least 30 past days of 15M data."}
            </p>
            <table className="mt-3 w-full min-w-[400px] text-left text-sm">
              <thead className="text-[#8B9BB0]"><tr><th className="py-2 font-medium">Level</th><th className="text-right font-medium">Price</th><th className="text-right font-medium">Pips away</th><th className="text-right font-medium">Chance</th></tr></thead>
              <tbody className="font-mono-num">
                {data.levels.map((l) => (
                  <tr key={l.name} className="border-t border-white/[0.06]">
                    <td className={`py-2 font-sans ${l.near ? "text-[#F5B74F]" : ""}`}>{l.name}{l.near && " (close)"}</td>
                    <td className="text-right">{l.price.toFixed(digits)}</td>
                    <td className="text-right">{l.pips > 0 ? "+" : ""}{l.pips.toFixed(1)}</td>
                    <td className="text-right">{percent(l.chance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Surface>

        <Surface className="self-start p-5">
          <div className="grid grid-cols-2 gap-2">
            {(["buy", "sell"] as Side[]).map((s) => (
              <button key={s} type="button" aria-pressed={active === s} onClick={() => setSide(s)}
                className={`rounded-lg border px-3 py-2.5 text-sm font-semibold ${active === s ? (s === "buy" ? "border-[#52D6A0]/60 bg-[#52D6A0]/10 text-[#52D6A0]" : "border-[#F06470]/60 bg-[#F06470]/10 text-[#F06470]") : "border-white/10 text-[#8B9BB0]"}`}>
                {s === "buy" ? "Buy" : "Sell"} case {data[s].supports}/{data[s].total}
              </button>
            ))}
          </div>
          <p className="mt-3 text-sm text-[#8B9BB0]">{list.supports} support, {list.against} against. This is a count, not a win chance.</p>
          <ul className="mt-2">{list.items.map((i) => <ChecklistRow key={i.key} item={i} />)}</ul>
          <div className="mt-2 rounded-lg bg-[#0B1118] p-4 text-sm leading-relaxed text-[#8B9BB0]">
            <p>At 1:{data.reward} you need to win <b className="text-[#F1F3F5]">{percent(data.break_even_win_rate)}</b> to break even{data.cost_in_r === null ? " before costs" : " after spread"}.</p>
            {list.base_rate !== null && <p className="mt-1">Entering a {active} at this hour with no setup reached target first <b className="text-[#F1F3F5]">{percent(list.base_rate)}</b> of the time within {data.horizon_hours} hours. The rest hit the stop or were still open.</p>}
          </div>
          <Link to={`/risk-management?stop=${data.stop_pips}`} className="mt-3 inline-block text-sm text-[#A99EFF] hover:underline">Work out lot size for this stop</Link>
          <form className="mt-4 flex gap-2" onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ symbol: data.symbol, side: active, price: data.price, stop_pips: data.stop_pips, note, items: Object.fromEntries(list.items.map((i) => [i.key, i.status])) });
          }}>
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-label="Setup note" placeholder="Note, e.g. engulfing at demand"
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-[#0B1118] px-3 text-sm" />
            <button type="submit" disabled={save.isPending} className={`${button} border-[#8B7CFF] bg-[#8B7CFF] py-2 text-[#090D13]`}>Save {active} setup</button>
          </form>
          {save.isError && <p role="alert" className="mt-2 text-sm text-[#F06470]">The setup wasn't saved. Try again.</p>}
        </Surface>
      </div>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold">Your plan for what comes next</h2>
        {data.scenarios.length ? <div className="grid gap-4 md:grid-cols-2">{data.scenarios.map((s) => <ScenarioCard key={s.side} s={s} digits={digits} hours={data.horizon_hours} />)}</div>
          : <p className="text-sm text-[#8B9BB0]">There is no clear 15M range to plan around yet.</p>}
        <p className="text-sm text-[#8B9BB0]">News isn't tracked here. Check an economic calendar before every session.</p>
      </section>

      <Surface className="p-5">
        <h2 className="font-display text-xl font-semibold">What works for you</h2>
        <p className="mt-1 text-sm text-[#8B9BB0]">
          {journal.isError ? "The journal couldn't be loaded." : journal.data?.completed ? `${journal.data.completed} finished ${journal.data.completed === 1 ? "trade" : "trades"}, ${percent(journal.data.win_rate)} winners, average ${signed(journal.data.average_r)}.`
            : "Save a setup when you enter, then add its result. This shows which confluences actually help your trades."}
        </p>
        {finish.isError && <p role="alert" className="mt-2 text-sm text-[#F06470]">The result wasn't saved. Try again.</p>}
        {journal.data && journal.data.by_confluence.length > 0 && (
          <div className="overflow-x-auto"><table className="mt-4 w-full min-w-[480px] text-left text-sm">
            <thead className="text-[#8B9BB0]"><tr><th className="py-2 font-medium">Confluence</th><th className="text-right font-medium">Avg with it</th><th className="text-right font-medium">Avg without it</th><th className="text-right font-medium">Evidence</th></tr></thead>
            <tbody>{journal.data.by_confluence.map((r) => (
              <tr key={r.key} className="border-t border-white/[0.06]"><td className="py-2">{LABELS[r.key] ?? r.key}</td>
                <td className="font-mono-num text-right">{signed(r.with_r)} ({r.with_count})</td><td className="font-mono-num text-right">{signed(r.without_r)} ({r.without_count})</td>
                <td className="text-right text-[#8B9BB0]">{r.enough ? "Worth comparing" : "Need 30 each"}</td></tr>))}</tbody>
          </table></div>
        )}
        {journal.data && journal.data.setups.length > 0 && (
          <ul className="mt-4 divide-y divide-white/[0.06] text-sm">{journal.data.setups.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className={s.side === "buy" ? "text-[#52D6A0]" : "text-[#F06470]"}>{s.side === "buy" ? "Buy" : "Sell"}</span>
              <span>{s.symbol} {s.price}</span><span className="text-[#8B9BB0]">{new Date(s.created_at).toLocaleString()}</span>
              <span className="min-w-0 flex-1 truncate text-[#8B9BB0]">{s.note}</span>
              {s.result_r !== null ? <span className="font-mono-num">{signed(s.result_r)}</span> : (
                <span className="flex gap-1.5">{[-1, 0, 3].map((r) => (
                  <button key={r} type="button" disabled={finish.isPending} onClick={() => finish.mutate({ id: s.id, r })} className={`${button} border-white/15 text-[#F1F3F5]`}>
                    {r === -1 ? "Lost 1R" : r === 0 ? "Break-even" : "Won 3R"}</button>))}</span>)}
            </li>))}</ul>
        )}
      </Surface>
    </div>
  );
}
