import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ErrorState, MetricBlock, SectionHeader, SkeletonBlock, Surface } from "@/components/ui/Primitives";
import { useMarketContext } from "@/hooks/useMarketContext";
import { tradingApi } from "@/services/trading-api";

const change = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
const whole = (v: number) => `${Math.round(v * 100)}%`;

const FIELDS = [
  { key: "balance", label: "Account balance", min: 1, max: 1e9, hint: "Blank uses your MT5 balance" },
  { key: "risk", label: "Risk per trade (%)", min: 0.05, max: 20, hint: "Share of your current balance" },
  { key: "stop", label: "Stop size (pips)", min: 1, max: 500, hint: "Entry to stop loss" },
  { key: "winRate", label: "Win rate (%)", min: 1, max: 95, hint: "Your honest estimate" },
  { key: "trades", label: "Trades per month", min: 1, max: 300, hint: "" },
  { key: "reward", label: "Target (1 : ?)", min: 0.5, max: 20, hint: "3 means 1:3" },
  { key: "cost", label: "Cost per trade (pips)", min: 0, max: 50, hint: "Spread plus commission" },
  { key: "limit", label: "Most I can lose in a month (%)", min: 1, max: 50, hint: "Decide before you trade" },
] as const;
type Key = (typeof FIELDS)[number]["key"];

export function RiskManagementPage() {
  const { symbol, provider } = useMarketContext();
  const [params] = useSearchParams();
  const [form, setForm] = useState<Record<Key, string>>({
    balance: "", risk: "1", stop: params.get("stop") ?? "10", winRate: "30", trades: "20", reward: "3", cost: "1", limit: "6",
  });
  const invalid = FIELDS.filter((f) => {
    if (form[f.key] === "") return f.key !== "balance";
    const n = Number(form[f.key]);
    return !Number.isFinite(n) || n < f.min || n > f.max || (f.key === "trades" && !Number.isInteger(n));
  });
  const n = (key: Key) => Number(form[key]);
  const query = useQuery({
    queryKey: ["risk-plan", symbol, form],
    queryFn: () => tradingApi.getRiskPlan({
      symbol, balance: form.balance === "" ? undefined : n("balance"), risk_percent: n("risk"), stop_pips: n("stop"), win_rate: n("winRate") / 100,
      trades: n("trades"), reward: n("reward"), cost_pips: n("cost"), max_month_loss: n("limit"),
    }),
    enabled: Boolean(provider) && invalid.length === 0, retry: 1, placeholderData: (old) => old,
  });
  const data = query.data;
  const currency = data?.contract?.currency ?? "";
  const money = (v: number) => `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}`.trim();
  const overLimit = data ? -data.chosen.bad_month * 100 > data.max_month_loss : false;

  return (
    <div className="space-y-6">
      <SectionHeader eyebrow="Size it before you take it" title="Risk Management"
        subtitle="See your lot size, and what a bad month could do to your account even if your strategy works." />

      <Surface className="grid gap-x-5 gap-y-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        {FIELDS.map((f) => {
          const bad = invalid.includes(f);
          const locked = f.key === "winRate" && data?.source === "journal";
          return (
            <label key={f.key} className="text-sm text-[#8B9BB0]">
              {f.label}
              <input type="number" step="any" min={f.min} max={f.max} disabled={locked} value={form[f.key]} aria-invalid={bad}
                placeholder={f.key === "balance" && data ? String(data.balance) : undefined}
                onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                className={`font-mono-num mt-1.5 block w-full rounded-lg border bg-[#0B1118] px-3 py-2 text-[#F1F3F5] disabled:opacity-50 ${bad ? "border-[#F06470]" : "border-white/15"}`} />
              <span className={`mt-1 block text-xs ${bad ? "text-[#F06470]" : ""}`}>
                {bad ? `Enter ${f.key === "trades" ? "a whole number" : "a number"} from ${f.min} to ${f.max.toLocaleString()}` : locked ? "Using your journal results" : f.hint}
              </span>
            </label>
          );
        })}
      </Surface>

      {query.isError && <ErrorState message="The plan couldn't be calculated. Check that the backend is running." onRetry={() => void query.refetch()} />}
      {!data && !query.isError && invalid.length === 0 && <SkeletonBlock className="h-80" />}
      {data && (
        <div className={`space-y-6 ${invalid.length ? "opacity-40" : ""}`}>
          <div className="grid gap-6 lg:grid-cols-2">
            <Surface className="p-5">
              <h2 className="font-display text-lg font-semibold">This trade</h2>
              {data.size ? (
                <>
                  <div className="mt-4 grid grid-cols-2 gap-4">
                    <MetricBlock label="Lot size" value={data.size.fits ? data.size.lots.toFixed(2) : "Too small"} />
                    <MetricBlock label="Lost at stop" value={data.size.fits ? money(data.size.money_at_risk) : "–"} />
                  </div>
                  <p className="mt-4 text-sm leading-relaxed text-[#8B9BB0]">
                    {data.size.fits ? `${data.symbol}, ${data.stop_pips} pip stop, rounded down so you never risk more than ${money(data.size.budget)}. Commission and slippage are extra.`
                      : `The smallest trade, ${data.size.minimum_lot} lots, would risk ${data.size.minimum_lot_risk_percent.toFixed(1)}% of this account. Use a smaller stop or skip the trade.`}
                  </p>
                  {data.contract?.source === "standard" && <p className="mt-2 text-sm text-[#F5B74F]">MT5 isn't connected, so this assumes a USD account with standard lots. Check the size in MT5 before using it.</p>}
                </>
              ) : <p className="mt-4 text-sm text-[#8B9BB0]">Connect MT5 to get a lot size for {data.symbol}.</p>}
            </Surface>

            <Surface className="p-5">
              <h2 className="font-display text-lg font-semibold">A bad month</h2>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <MetricBlock label="1 month in 20" value={`${change(data.chosen.bad_month)} or worse`} tone={overLimit ? "bearish" : "neutral"} />
                <MetricBlock label="Chance of a losing month" value={whole(data.chosen.losing_chance)} />
              </div>
              <p className="mt-4 text-sm leading-relaxed text-[#8B9BB0]">
                Expect about {data.streak_typical} losses in a row in a normal month, and {data.streak_bad} or more in about 1 month in 20.
              </p>
              {data.expected_r <= 0 ? (
                <p className="mt-2 text-sm text-[#F06470]">This loses {Math.abs(data.expected_r).toFixed(2)}R per trade on average{data.source === "assumed" ? `. You need to win more than ${(data.break_even_win_rate * 100).toFixed(1)}%` : ""}. No position size can fix that.</p>
              ) : (
                <p className={`mt-2 text-sm ${overLimit ? "text-[#F06470]" : "text-[#52D6A0]"}`}>
                  {overLimit ? `That breaks your ${data.max_month_loss}% limit. ` : `That stays inside your ${data.max_month_loss}% limit. `}
                  {data.largest_risk === null ? "Even 0.1% risk would break it." : `The most you could risk per trade and stay inside it is ${data.largest_risk}%${data.largest_risk >= 5 ? " (the highest this page tests)" : ""}.`}
                </p>
              )}
            </Surface>
          </div>

          <Surface className="p-5">
            <h2 className="font-display text-lg font-semibold">Same strategy, different risk</h2>
            <div className="overflow-x-auto">
              <table className="mt-3 w-full min-w-[520px] text-left text-sm">
                <thead className="text-[#8B9BB0]"><tr>
                  <th className="py-2 font-medium">Risk per trade</th><th className="text-right font-medium">Typical month</th>
                  <th className="text-right font-medium">Bad month</th><th className="text-right font-medium">Good month</th><th className="text-right font-medium">Bad drop from peak</th></tr></thead>
                <tbody className="font-mono-num">{data.ladder.map((r) => (
                  <tr key={r.risk_percent} className="border-t border-white/[0.06]">
                    <td className="py-2">{r.risk_percent}%</td><td className="text-right">{change(r.typical)}</td>
                    <td className={`text-right ${-r.bad_month * 100 > data.max_month_loss ? "text-[#F06470]" : ""}`}>{change(r.bad_month)}</td>
                    <td className="text-right">{change(r.good_month)}</td><td className="text-right">−{(r.bad_dip * 100).toFixed(1)}%</td>
                  </tr>))}</tbody>
              </table>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[#8B9BB0]">
              Bad and good are each about 1 month in 20. Red means past your limit. {data.source === "journal"
                ? `Based on your ${data.journal_count} finished journal trades, minus the cost per trade.`
                : `Based on the win rate you typed. After ${data.journal_needed} finished journal trades it uses your real results (${data.journal_count} so far).`} If the real win rate is lower, every row gets worse.
            </p>
          </Surface>
        </div>
      )}
    </div>
  );
}
