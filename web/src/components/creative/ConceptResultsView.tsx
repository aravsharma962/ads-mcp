"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { shortMoney } from "../today/money";
import type { ConceptResult, ConceptResultsResponse, ConceptsResponse } from "@/lib/creative/concept-types";
import { WORKED_MIN_RESULTS } from "@/lib/creative/worked";
import { send } from "./send";
import { Loading, NotSetUp, Problem, quiet } from "./ui";

const SAYS: Record<NonNullable<ConceptResult["state"]>, string> = {
  on_target: "Within the target", over: "A little over the target", over_unsure: "Over the target, but too few results to be sure", over_far: "Well over the target",
  waiting: "Too early to judge", warning: "No result after spending twice the target", wasted: "No result after spending three times the target", no_tracking: "No results on any ad. Check tracking first",
};
const BAD = new Set(["over_far", "wasted"]);

export default function ConceptResultsView({ clientId, canWrite, onLike }: { clientId: string; canWrite: boolean; onLike: (id: string) => void }) {
  const base = `/api/clients/${clientId}/creative/concepts`;
  const [reload, setReload] = useState(0);
  const concepts = useApi<ConceptsResponse>(base, "Could not load the concepts.");
  const { data, error, loading } = useApi<ConceptResultsResponse>(`${base}/results`, "Could not load the results.", reload);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if ((loading && !data) || (concepts.loading && !concepts.data)) return <Loading what="the last days from Meta" />;
  if (error || concepts.error) return <Problem text={error ?? concepts.error} />;
  if (!data || !concepts.data) return null;
  if (!data.set_up) return <NotSetUp />;
  if (!data.ad_account) return <p className="text-gray-700">Connect an ad account in Setup to compare concepts by cost.</p>;
  const list = concepts.data.concepts, byId = new Map(list.map((c) => [c.id, c]));
  if (list.length === 0) return <p className="text-gray-700">Save a concept first. Then link your ads to it here, and compare cost by idea instead of by ad.</p>;
  const m = (n: number) => shortMoney(n, data.currency);

  async function link(ad_id: string, concept_id: string | null) {
    setBusy(true); setProblem(null);
    const r = await send(`${base}/links`, "POST", { ad_id, concept_id });
    setBusy(false);
    if (r.ok) setReload((n) => n + 1); else setProblem(r.error);
  }
  return (
    <div className="space-y-10">
      <section aria-label="Cost by concept">
        <h3 className="text-2xl font-bold tracking-tight">Which idea brings {data.result_label}s for less</h3>
        <p className="mt-1 text-gray-700">Last {data.days} days. {data.limit === null ? "Set a target to see which ideas are worth repeating." : `Your target allows ${m(data.limit)} per ${data.result_label}.`}</p>
        <Problem text={problem} />
        {data.results.length === 0 ? <p className="mt-4 bg-marker-soft p-4">No ads are linked to a concept yet. Link them below.</p> : (
          <ul className="mt-5">
            {data.results.map((r) => {
              const c = byId.get(r.concept_id);
              return (
                <li key={r.concept_id} className="border-t py-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                    <h4 className="min-w-0 break-words text-lg font-semibold">{c?.angle ?? "Concept"}</h4>
                    <p className={`text-lg font-semibold ${r.state && BAD.has(r.state) ? "text-over-ink" : r.state === "on_target" ? "text-under-ink" : ""}`}>{r.cost === null ? `No ${data.result_label}s` : `${m(r.cost)} per ${data.result_label}`}</p>
                  </div>
                  <p className="text-gray-700">{m(r.spend)} spent, {r.results.toLocaleString("en-IN")} {data.result_label}{r.results === 1 ? "" : "s"}.{r.state ? ` ${SAYS[r.state]}.` : ""}</p>
                  <ul className="mt-2 text-sm">
                    {r.ads.map((a) => <li key={a.ad_id} className="flex flex-wrap items-center gap-x-3 py-1"><span className="min-w-0 break-words">{a.name}</span>
                      {canWrite && <button type="button" disabled={busy} aria-label={`Unlink ${a.name}`} className="underline underline-offset-4" onClick={() => link(a.ad_id, null)}>Unlink</button>}</li>)}
                  </ul>
                  {canWrite && concepts.data!.ai_available && r.state === "on_target" && (r.results >= WORKED_MIN_RESULTS
                    ? <button type="button" className={`${quiet} mt-3`} onClick={() => onLike(r.concept_id)}>Make more like this</button>
                    : <p className="mt-2 text-sm text-gray-600">Wait for {WORKED_MIN_RESULTS} {data.result_label}s before you copy this idea.</p>)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-label="Ads without a concept">
        <h3 className="text-xl font-bold">Ads without a concept</h3>
        {data.unlinked.length === 0 ? <p className="mt-2 text-gray-700">Every ad from this period is linked.</p> : (
          <ul className="mt-3">
            {data.unlinked.map((a) => (
              <li key={a.ad_id} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
                <span className="min-w-0 break-words"><span className="font-semibold">{a.name}</span><span className="block text-sm text-gray-600">{m(a.spend)} spent</span></span>
                {canWrite && <select aria-label={`Concept for ${a.name}`} disabled={busy} value="" onChange={(e) => link(a.ad_id, e.target.value)} className="w-full rounded-md border px-3 py-2 sm:w-64">
                  <option value="" disabled>Choose its concept</option>
                  {list.map((c) => <option key={c.id} value={c.id}>{c.angle}: {c.headline}</option>)}
                </select>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
