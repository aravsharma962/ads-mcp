"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import type { RecAction, RecommendationsResponse } from "@/lib/recommendations/types";

const LABEL: Record<RecAction, string> = { pause: "Pause", reduce: "Reduce budget", scale: "Scale up", hold: "Hold" };
const STYLE: Record<RecAction, string> = {
  pause: "bg-red-100 text-red-800", reduce: "bg-amber-100 text-amber-800", scale: "bg-green-100 text-emerald-900", hold: "bg-gray-100 text-gray-700",
};

type Sent = { kind: "ok" | "err"; text: string };

export default function RecommendationsPanel({ clientId, isOwner = false }: { clientId: string; isOwner?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<Record<string, Sent>>({});
  async function send(adId: string, action: "scale" | "pause") {
    setBusy(adId);
    try {
      const res = await fetch(`/api/clients/${clientId}/recommendations/propose`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ad_id: adId, action }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not send this to Approvals.");
      setSent((s) => ({ ...s, [adId]: { kind: "ok", text: res.status === 201 ? "Sent. Open the Approvals tab to review it." : "Already waiting in the Approvals tab." } }));
    } catch (e) {
      setSent((s) => ({ ...s, [adId]: { kind: "err", text: e instanceof Error ? e.message : "Could not send this to Approvals." } }));
    } finally {
      setBusy(null);
    }
  }
  const { data, error, loading } = useApi<RecommendationsResponse>(`/api/clients/${clientId}/recommendations`, "Could not load recommendations.");
  return (
    <section aria-label="Dry run recommendations" className="mt-5 max-w-3xl space-y-2">
      <h2 className="font-medium">Dry run recommendations</h2>
      <p className="rounded border p-3 text-sm text-gray-700">
        Suggestions only. Nothing here changes anything in Meta. To act on one, send it to the Approvals tab, which checks every rule again before it runs. Budget reductions stay suggestions for now.
      </p>
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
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
                <thead><tr className="border-b"><th className="p-2">Ad</th><th className="p-2">Suggestion</th><th className="p-2">Why</th>{isOwner && <th className="p-2"><span className="sr-only">Send</span></th>}</tr></thead>
                <tbody>
                  {data.recommendations.map((r) => (
                    <tr key={r.ad_id} className="border-b align-top">
                      <td className="max-w-[12rem] break-words p-2">{r.name || r.ad_id}</td>
                      <td className="whitespace-nowrap p-2">
                        <span className={`rounded px-2 py-0.5 text-xs ${STYLE[r.action]}`}>{LABEL[r.action]}{r.change_pct !== null ? ` ${r.change_pct > 0 ? "+" : ""}${r.change_pct}%` : ""}</span>
                      </td>
                      <td className="max-w-md break-words p-2 text-gray-700">{r.action === "hold" ? r.hold_reason : r.reasons.join(". ")}</td>
                      {isOwner && (
                        <td className="p-2">
                          {(r.action === "scale" || r.action === "pause") && (
                            <>
                              <button type="button" disabled={busy !== null || sent[r.ad_id]?.kind === "ok"} onClick={() => send(r.ad_id, r.action as "scale" | "pause")}
                                className="rounded border px-2 py-1 text-xs disabled:opacity-50">
                                {busy === r.ad_id ? "Sending..." : "Send to Approvals"}
                              </button>
                              {sent[r.ad_id] && <p role={sent[r.ad_id].kind === "err" ? "alert" : "status"} className={`mt-1 text-xs ${sent[r.ad_id].kind === "err" ? "text-rose-800" : "text-emerald-900"}`}>{sent[r.ad_id].text}</p>}
                            </>
                          )}
                        </td>
                      )}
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
