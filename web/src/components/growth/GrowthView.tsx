"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { MULTIPLIERS, OBJECTIVES, RISKS, type GrowthForecastResponse, type GrowthResponse } from "@/lib/growth/types";

const OBJ_LABEL: Record<string, string> = { qualified_leads: "Qualified leads", sales: "Sales", revenue: "Revenue", profit: "Profit" };
const STATUS_STYLE = { suggested: "bg-green-100 text-emerald-900", not_now: "bg-gray-100 text-gray-700", info: "bg-blue-100 text-blue-800" } as const;
const STATUS_LABEL = { suggested: "Suggested", not_now: "Not now", info: "Info" } as const;
const ACH_STYLE = { yes: "bg-emerald-50 text-green-900", no: "bg-red-50 text-red-800", unknown: "bg-amber-50 text-amber-900" } as const;
const ACH_LABEL = { yes: "Looks achievable within your limits", no: "Does not fit your limits", unknown: "Depends on how costs react" } as const;
const fmt = (n: number | null | undefined, d = 0) => (typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: d }) : "n/a");

export default function GrowthView({ clientId }: { clientId: string }) {
  const [reload, setReload] = useState(0);
  const goal = useApi<GrowthResponse>(`/api/clients/${clientId}/growth`, "Could not load the growth goal.", reload);
  const fc = useApi<GrowthForecastResponse>(`/api/clients/${clientId}/growth/forecast`, "Could not load the forecast.", reload);
  if (goal.loading && !goal.data) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (goal.error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{goal.error}</p>;
  if (!goal.data) return null;
  return (
    <div className="max-w-4xl space-y-5">
      <GoalForm clientId={clientId} data={goal.data} onSaved={() => setReload((n) => n + 1)} />
      {fc.loading && !fc.data && <p role="status" className="text-sm text-gray-500">Building the forecast...</p>}
      {fc.error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{fc.error}</p>}
      {fc.data && <Forecast d={fc.data} />}
    </div>
  );
}

function GoalForm({ clientId, data, onSaved }: { clientId: string; data: GrowthResponse; onSaved: () => void }) {
  const g = data.goal;
  const [multiplier, setMultiplier] = useState(String(g?.multiplier ?? 2));
  const [objective, setObjective] = useState<string>(g?.objective ?? "qualified_leads");
  const [horizon, setHorizon] = useState(String(g?.horizon_days ?? 90));
  const [maxSpend, setMaxSpend] = useState(g ? String(g.max_spend) : "");
  const [cpa, setCpa] = useState(g?.target_cpa != null ? String(g.target_cpa) : "");
  const [roas, setRoas] = useState(g?.min_roas != null ? String(g.min_roas) : "");
  const [risk, setRisk] = useState<string>(g?.risk ?? "medium");
  const [cap, setCap] = useState(g?.capacity_per_month != null ? String(g.capacity_per_month) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const optNum = (s: string) => (s.trim() === "" ? null : Number(s));

  async function save() {
    setBusy(true); setErr(null); setSaved(false);
    try {
      const res = await fetch(`/api/clients/${clientId}/growth`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ multiplier: Number(multiplier), objective, horizon_days: Number(horizon), max_spend: Number(maxSpend), target_cpa: optNum(cpa), min_roas: optNum(roas), risk, capacity_per_month: optNum(cap) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not save the goal.");
      setSaved(true); onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the goal.");
    } finally {
      setBusy(false);
    }
  }
  const input = "w-full rounded border p-2 text-sm";
  const ro = !data.can_edit;
  return (
    <section aria-label="Growth goal" className="space-y-3 rounded border p-3">
      <h2 className="font-medium">Growth goal</h2>
      <p className="text-sm text-gray-600">Spend limits are per day, in the client's currency. {g ? `Saved version ${g.version}.` : "No goal saved yet."}</p>
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{err}</p>}
      {saved && <p role="status" className="rounded bg-emerald-50 p-2 text-sm text-emerald-900">Saved as a new version.</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-sm">Target
          <select aria-label="Target" className={input} value={multiplier} disabled={ro} onChange={(e) => setMultiplier(e.target.value)}>
            {MULTIPLIERS.map((m) => <option key={m} value={m}>{m}X</option>)}
          </select>
        </label>
        <label className="block text-sm">Objective
          <select aria-label="Objective" className={input} value={objective} disabled={ro} onChange={(e) => setObjective(e.target.value)}>
            {OBJECTIVES.map((o) => <option key={o} value={o}>{OBJ_LABEL[o]}</option>)}
          </select>
        </label>
        <label className="block text-sm">Time horizon (days)
          <input aria-label="Time horizon" inputMode="numeric" className={input} value={horizon} disabled={ro} onChange={(e) => setHorizon(e.target.value)} />
        </label>
        <label className="block text-sm">Maximum spend per day
          <input aria-label="Maximum spend per day" inputMode="decimal" className={input} value={maxSpend} disabled={ro} onChange={(e) => setMaxSpend(e.target.value)} />
        </label>
        <label className="block text-sm">Target cost per result (optional)
          <input aria-label="Target cost per result" inputMode="decimal" className={input} value={cpa} disabled={ro} onChange={(e) => setCpa(e.target.value)} />
        </label>
        <label className="block text-sm">Minimum ROAS (optional)
          <input aria-label="Minimum ROAS" inputMode="decimal" className={input} value={roas} disabled={ro} onChange={(e) => setRoas(e.target.value)} />
        </label>
        <label className="block text-sm">Risk tolerance
          <select aria-label="Risk tolerance" className={input} value={risk} disabled={ro} onChange={(e) => setRisk(e.target.value)}>
            {RISKS.map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
          </select>
        </label>
        <label className="block text-sm">Fulfilment capacity per month (optional)
          <input aria-label="Capacity per month" inputMode="decimal" className={input} value={cap} disabled={ro} onChange={(e) => setCap(e.target.value)} />
        </label>
      </div>
      {data.can_edit
        ? <button type="button" onClick={save} disabled={busy || maxSpend.trim() === ""} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">{busy ? "Saving..." : "Save goal"}</button>
        : <p className="text-sm text-gray-600">Only the agency owner or a manager can change the goal.</p>}
    </section>
  );
}

function Forecast({ d }: { d: GrowthForecastResponse }) {
  const cur = d.currency;
  return (
    <>
      {!d.ad_account && <p role="status" className="rounded border p-3 text-sm text-gray-600">Connect an ad account to build a forecast.</p>}
      {!d.goal && d.ad_account && <p className="rounded border p-3 text-sm text-gray-600">Save a goal above to see scenarios and strategies.</p>}
      {d.feasibility && (
        <section aria-label="Feasibility" className={`rounded p-3 text-sm ${ACH_STYLE[d.feasibility.achievable]}`}>
          <p className="font-medium">{ACH_LABEL[d.feasibility.achievable]}</p>
          <ul className="mt-1 list-disc pl-5">{d.feasibility.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        </section>
      )}
      {d.forecast && !d.forecast.available && <p role="status" className="rounded border p-3 text-sm text-gray-700">No forecast yet: {d.forecast.reason}</p>}
      {d.forecast && d.forecast.available && (
        <section aria-label="Scenarios" className="space-y-2">
          <h2 className="font-medium">Scenarios</h2>
          <p className="text-sm text-gray-600">Goal: {fmt(d.forecast.target.daily_results, 1)} results per day ({d.forecast.target.multiplier}X your recent level).</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b"><th className="p-2">Scenario</th><th className="p-2">Spend needed per day</th><th className="p-2">Within your maximum</th><th className="p-2">Avg cost per result</th><th className="p-2">Results per day at your maximum</th></tr></thead>
              <tbody>
                {d.forecast.scenarios.map((s) => (
                  <tr key={s.key} className="border-b align-top">
                    <td className="p-2"><b>{s.label}</b><div className="max-w-xs text-xs text-gray-600">{s.uncertainty}</div></td>
                    <td className="p-2">{s.required_daily_spend === null ? "n/a" : `${cur} ${fmt(s.required_daily_spend)}`}</td>
                    <td className="p-2">{s.required_within_max === null ? "n/a" : s.required_within_max ? "Yes" : "No"}</td>
                    <td className="p-2">{s.cost_per_result_at_required === null ? "n/a" : `${cur} ${fmt(s.cost_per_result_at_required, 2)}`}</td>
                    <td className="p-2">{fmt(s.at_max.results, 1)}{s.at_max.reaches_goal ? " (reaches the goal)" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-600">{d.forecast.attribution_note}</p>
        </section>
      )}
      {d.strategies.length > 0 && (
        <section aria-label="Strategies" className="space-y-2">
          <h2 className="font-medium">Strategies (advice only)</h2>
          <ul className="space-y-2">
            {d.strategies.map((s) => (
              <li key={s.id} className="rounded border p-3 text-sm">
                <div className="flex items-center gap-2"><b>{s.title}</b><span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[s.status]}`}>{STATUS_LABEL[s.status]}</span></div>
                <p className="mt-1 text-gray-700">{s.detail}</p>
                {s.evidence.length > 0 && <ul className="mt-1 list-disc pl-5 text-gray-600">{s.evidence.map((e) => <li key={e}>{e}</li>)}</ul>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Honest limits" className="rounded border bg-gray-50 p-3 text-sm text-gray-700">
        <h2 className="font-medium">Honest limits</h2>
        <ul className="mt-1 list-disc pl-5">{d.limits.map((l) => <li key={l}>{l}</li>)}</ul>
      </section>
    </>
  );
}
