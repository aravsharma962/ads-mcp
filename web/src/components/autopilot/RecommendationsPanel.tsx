"use client";

import { useApi } from "../actions/useApi";
import type { RecAction, RecommendationsResponse } from "@/lib/recommendations/types";

const LABEL: Record<RecAction, string> = { pause: "Pause", reduce: "Reduce budget", scale: "Scale up", hold: "Hold" };
const STYLE: Record<RecAction, string> = {
  pause: "bg-red-100 text-red-800", reduce: "bg-amber-100 text-amber-800", scale: "bg-green-100 text-green-800", hold: "bg-gray-100 text-gray-700",
};

export default function RecommendationsPanel({ clientId }: { clientId: string }) {
  const { data, error, loading } = useApi<RecommendationsResponse>(`/api/clients/${clientId}/recommendations`, "Could not load recommendations.");
  return (
    <section aria-label="Dry run recommendations" className="mt-5 max-w-3xl space-y-2">
      <h2 className="font-medium">Dry run recommendations</h2>
      <p className="rounded border p-3 text-sm text-gray-700">
        Suggestions only. Nothing here changes anything in Meta. To act on one, use the Approvals tab, which checks every rule again before it runs.
      </p>
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {data && data.ad_account === false && <p className="rounded border p-3 text-sm text-gray-600">Connect an ad account to get recommendations.</p>}
      {data && data.ad_account !== false && (data.recommendations.length === 0
        ? <p className="rounded border p-3 text-sm text-gray-600">No ads to review in this period.</p>
        : (
          <>
            <p className="text-sm text-gray-600" aria-label="Summary">
              {data.counts.scale} to scale, {data.counts.reduce} to reduce, {data.counts.pause} to pause, {data.counts.hold} on hold.
              Limits per run: {data.limits.max_scales} raises of at most {data.limits.max_scale_pct}%, {data.limits.max_reduces} cuts of {data.limits.reduce_pct}%, {data.limits.max_pauses} pauses.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b"><th className="p-2">Ad</th><th className="p-2">Suggestion</th><th className="p-2">Why</th></tr></thead>
                <tbody>
                  {data.recommendations.map((r) => (
                    <tr key={r.ad_id} className="border-b align-top">
                      <td className="max-w-[12rem] break-words p-2">{r.name || r.ad_id}</td>
                      <td className="whitespace-nowrap p-2">
                        <span className={`rounded px-2 py-0.5 text-xs ${STYLE[r.action]}`}>{LABEL[r.action]}{r.change_pct !== null ? ` ${r.change_pct > 0 ? "+" : ""}${r.change_pct}%` : ""}</span>
                      </td>
                      <td className="max-w-md break-words p-2 text-gray-700">{r.action === "hold" ? r.hold_reason : r.reasons.join(". ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ))}
    </section>
  );
}
