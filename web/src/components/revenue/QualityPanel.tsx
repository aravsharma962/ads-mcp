"use client";

import { useState, type FormEvent } from "react";
import { useApi } from "../actions/useApi";
import { shortMoney } from "../today/money";
import type { QualityResponse, QualityRow, QualityVerdict } from "@/lib/quality/types";

const VERDICT: Record<QualityVerdict, { text: string; tone: string }> = {
  good: { text: "Good", tone: "text-under-ink" },
  a_little_over: { text: "A little over your limit", tone: "" },
  too_costly: { text: "Too costly", tone: "bg-over-soft text-over-ink" },
  not_enough: { text: "Not enough qualified leads yet", tone: "text-gray-600" },
  no_limit: { text: "Set a limit to judge", tone: "text-gray-600" },
};
const SOURCE: Record<QualityRow["source"], string> = { entylo: "From ENTYLO or the lead inbox", marks: "Marked in Leads", none: "No leads matched" };

export default function QualityPanel({ clientId }: { clientId: string }) {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<QualityResponse>(`/api/clients/${clientId}/quality`, "Could not load lead quality.", reload);
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const text = (value ?? "").trim();
    const amount = text === "" ? null : Number(text);
    if (amount !== null && !(Number.isFinite(amount) && amount > 0)) { setMsg({ ok: false, text: "Enter an amount above 0, or leave it empty for no limit." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/clients/${clientId}/quality`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ max_cost_per_qualified_lead: amount }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error ?? "Could not save the limit.");
      setValue(null); setMsg({ ok: true, text: "Saved." }); setReload((n) => n + 1);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Could not save the limit." });
    } finally {
      setBusy(false);
    }
  }

  const m = (n: number | null) => (n === null ? "-" : shortMoney(n, data?.currency ?? "INR"));
  const rows = data?.rows.filter((r) => r.spend > 0 || r.leads > 0) ?? [];
  const anyLeads = rows.some((r) => r.leads > 0);
  return (
    <section id="lead-quality" aria-label="Lead quality" className="max-w-5xl space-y-4">
      <div>
        <h2 className="text-xl font-bold">Which ads bring good leads</h2>
        <p className="mt-1 max-w-[65ch] text-gray-700">What a qualified lead really costs, ad by ad, over the last 30 days. This is advice only. It never pauses an ad or changes a budget.</p>
      </div>
      {loading && !data && <p role="status" className="text-gray-600">Loading lead quality...</p>}
      {error && <p role="alert" className="rounded-md bg-over-soft p-4 text-over-ink">{error}</p>}
      {data && (
        <>
          {!data.limit_available ? (
            <p role="status" className="bg-gray-100 p-4 text-gray-900">You cannot set a limit yet. The platform admin needs to run database update 014 first.</p>
          ) : data.can_edit ? (
            <form onSubmit={save} className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="quality-limit" className="block font-medium">Most you want to pay per qualified lead ({data.currency})</label>
                <input id="quality-limit" inputMode="decimal" autoComplete="off" value={value ?? (data.limit === null ? "" : String(data.limit))}
                  onChange={(e) => { setValue(e.target.value); setMsg(null); }} className="mt-1 w-40 rounded border px-3 py-2" />
              </div>
              <button type="submit" disabled={busy || value === null} className="rounded-md bg-black px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Saving..." : "Save limit"}</button>
            </form>
          ) : data.limit !== null && <p>Most you want to pay per qualified lead: <b>{m(data.limit)}</b></p>}
          {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-gray-700" : "rounded-md bg-over-soft p-3 text-over-ink"}>{msg.text}</p>}
          {data.note && <p className="max-w-[65ch] bg-marker-soft p-4 text-gray-900">{data.note}</p>}
          {!data.ad_account ? (
            <p className="bg-gray-100 p-4">Connect an ad account to see what each qualified lead costs.</p>
          ) : rows.length === 0 ? (
            <p className="bg-gray-100 p-4">No ads spent money in the last 30 days.</p>
          ) : !anyLeads ? (
            <p className="bg-gray-100 p-4">No leads have been matched to an ad yet. Connect ENTYLO above, or mark website leads as qualified in Leads.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead><tr className="border-b text-gray-600">
                  <th scope="col" className="p-2 font-medium">Ad</th><th scope="col" className="p-2 font-medium">Spent</th><th scope="col" className="p-2 font-medium">Leads</th><th scope="col" className="p-2 font-medium">Qualified</th>
                  <th scope="col" className="p-2 font-medium">Cost per lead</th><th scope="col" className="p-2 font-medium">Cost per qualified lead</th><th scope="col" className="p-2 font-medium">Cost per sale</th><th scope="col" className="p-2 font-medium">Result</th>
                </tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.ad_id} className="border-b align-top">
                      <td className="max-w-[16rem] break-words p-2"><span className="font-semibold">{r.name}</span><span className="block text-gray-600">{SOURCE[r.source]}</span></td>
                      <td className="p-2">{m(r.spend)}</td>
                      <td className="p-2">{r.leads}</td>
                      <td className="p-2">{r.qualified}{r.qualified_rate !== null && ` (${Math.round(r.qualified_rate * 100)}%)`}</td>
                      <td className="p-2">{m(r.cost_per_lead)}</td>
                      <td className="p-2 font-semibold">{m(r.cost_per_qualified_lead)}</td>
                      <td className="p-2">{m(r.cost_per_sale)}</td>
                      <td className="p-2"><span className={`inline-block rounded px-1.5 py-0.5 ${VERDICT[r.verdict].tone}`}>{VERDICT[r.verdict].text}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.unmatched > 0 && <p className="text-sm text-gray-600">{data.unmatched} {data.unmatched === 1 ? "lead" : "leads"} from ENTYLO could not be matched to an ad. Ask ENTYLO to send the ad id with every event.</p>}
          {data.truncated && <p className="text-sm text-gray-600">There are more leads than can be counted here, so these numbers are incomplete.</p>}
          <p className="max-w-[75ch] text-sm text-gray-600">Each ad uses either ENTYLO or the marks from Leads, never both added together, so nobody is counted twice. A lead with an appointment or a sale also counts as qualified. An ad is called too costly at 1.5 times your limit with 8 or more qualified leads, or after spending 3 times the limit with none.</p>
        </>
      )}
    </section>
  );
}
