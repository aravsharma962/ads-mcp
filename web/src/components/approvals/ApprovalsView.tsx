"use client";

import { useState } from "react";
import type { ActionsResponse, AdAction } from "@/lib/actions/types";
import { needsMetaCheck, type DecisionResponse, type DecisionRow, type DecisionStatus, type DecisionsResponse, type ProposalKind } from "@/lib/decisions/types";
import { isReduceCandidate } from "@/lib/recommendations/recommend";
import { shortMoney } from "@/components/today/money";
import { useApi } from "@/components/actions/useApi";

type TabKey = "today" | "implemented" | "blocked" | "closed";
const TABS: { key: TabKey; label: string; statuses: DecisionStatus[] }[] = [
  { key: "today", label: "Today", statuses: ["pending", "approved", "executing"] },
  { key: "implemented", label: "Implemented", statuses: ["executed"] },
  { key: "blocked", label: "Blocked", statuses: ["blocked", "failed"] },
  { key: "closed", label: "Closed", statuses: ["rejected", "expired"] },
];
const OPEN: DecisionStatus[] = ["pending", "approved", "executing"];
export const NOT_SWITCHED_ON = "Changes in Meta are not switched on yet";

const STATUS_LABEL: Record<DecisionStatus, string> = {
  pending: "Waiting for approval", approved: "Approved", executing: "Running...", executed: "Done in Meta",
  rejected: "Rejected", expired: "Expired", failed: "Failed", blocked: "Blocked",
};

export function describeKind(kind: ProposalKind, percent?: number): string {
  if (kind === "reduce") return `Lower budget by ${percent ?? 20}%`;
  return kind === "pause" ? "Pause this ad" : `Raise budget by at most ${percent ?? 20}%`;
}

/** "expires in 3h 5m" from the server clock (no polling, no browser clock). */
export function expiresIn(expiresAt: string, now: string): string {
  const ms = Date.parse(expiresAt) - Date.parse(now);
  if (!Number.isFinite(ms) || ms <= 0) return "Expired";
  const mins = Math.floor(ms / 60_000);
  const h = Math.floor(mins / 60);
  return `Expires in ${h}h ${mins % 60}m`;
}

const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

async function post(url: string, body?: unknown): Promise<DecisionResponse> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong. Try again.");
  return data as DecisionResponse;
}

function DecisionCard({ d, now, isOwner, writesEnabled, demo, busy, onApprove, onReject, onExecute, onResolve }: {
  d: DecisionRow; now: string; isOwner: boolean; writesEnabled: boolean; demo: boolean; busy: boolean;
  onApprove: (d: DecisionRow) => void; onReject: (d: DecisionRow, reason: string) => void; onExecute: (d: DecisionRow) => void;
  onResolve: (d: DecisionRow, outcome: "done" | "not_done") => void;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const p = d.payload;
  const open = d.status === "pending" || d.status === "approved";
  const stuck = needsMetaCheck(d, now);
  const note = d.status === "executed" && typeof d.result?.note === "string" ? d.result.note : null;
  return (
    <li data-status={d.status} className="space-y-2 rounded border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium">{d.ad_name || d.ad_id}</p>
          <p className="text-sm text-gray-700">{describeKind(d.kind, p.percent)}</p>
        </div>
        <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-700">{stuck ? "Check Meta" : demo && d.status === "executed" ? "Done in the demo" : STATUS_LABEL[d.status]}</span>
      </div>
      <p className="text-xs text-gray-600">Confidence: {p.confidence} · Data from {new Date(p.data_timestamp).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · Last {p.window_days} days</p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm text-gray-800">
        {p.reasons.map((r, i) => <li key={i}>{r}</li>)}
      </ul>
      <p className="text-sm text-gray-700">
        Spend {shortMoney(p.recent.spend, p.currency)} · {num(p.recent.impressions)} impressions · {num(p.recent.results)} results
        {p.recent.cost_per_result !== null ? ` · ${shortMoney(p.recent.cost_per_result, p.currency)} per result` : ""}
      </p>
      {open && <p className="text-xs text-gray-500">{expiresIn(d.expires_at, now)}</p>}
      {d.kind === "reduce" && open && <p className="text-sm text-gray-600">The cut applies to the whole ad set, or to the campaign if that is where the budget is. It is allowed once every 3 days.</p>}
      {note && <p className="text-sm text-gray-700">{note}</p>}
      {stuck && (
        <div className="space-y-2 rounded bg-marker-soft p-3 text-sm text-gray-900">
          <p>This change started but never reported back, so we do not know if it happened. Open Ads Manager and look at the ad. It is not tried again by itself.</p>
          {isOwner ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => onResolve(d, "done")} className="rounded border bg-white px-3 py-1 disabled:opacity-50">It was done in Meta</button>
              <button type="button" disabled={busy} onClick={() => onResolve(d, "not_done")} className="rounded border bg-white px-3 py-1 disabled:opacity-50">It was not done</button>
            </div>
          ) : <p>Ask the agency owner to check and settle it.</p>}
        </div>
      )}
      {d.status === "rejected" && d.reject_reason && <p className="text-sm text-gray-600">Reason: {d.reject_reason}</p>}
      {d.error && (d.status === "blocked" || d.status === "failed") && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{d.error}</p>}
      {isOwner && open && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {d.status === "pending" && (
              <button type="button" disabled={busy} onClick={() => onApprove(d)} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">Approve</button>
            )}
            {d.status === "approved" && (
              <button type="button" disabled={busy || !writesEnabled} onClick={() => onExecute(d)} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">Execute</button>
            )}
            <button type="button" disabled={busy} onClick={() => setRejecting((r) => !r)} className="rounded border px-3 py-1 text-sm disabled:opacity-50">Reject</button>
          </div>
          {d.status === "approved" && !writesEnabled && <p className="text-sm text-amber-900">{NOT_SWITCHED_ON}. Execute stays disabled.</p>}
          {rejecting && (
            <div className="space-y-1">
              <label className="block text-sm">Reason (optional)
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className="mt-1 w-full rounded border px-2 py-1 text-sm" />
              </label>
              <button type="button" disabled={busy} onClick={() => onReject(d, reason)} className="rounded border border-red-300 px-3 py-1 text-sm text-rose-800 disabled:opacity-50">Confirm reject</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function ApprovalsView({ clientId, isOwner = false }: { clientId: string; isOwner?: boolean }) {
  const [reload, setReload] = useState(0);
  const [tab, setTab] = useState<TabKey>("today");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const base = `/api/clients/${clientId}/decisions`;
  const { data, error: loadError, loading } = useApi<DecisionsResponse>(base, "Could not load approvals.", reload);
  const { data: actions } = useApi<ActionsResponse>(`/api/clients/${clientId}/actions`, "Could not load suggestions.", reload);

  async function run(key: string, fn: () => Promise<DecisionResponse>, done: string | ((d: DecisionRow) => string)) {
    if (busy) return;
    setBusy(key);
    setError(null);
    setNote(null);
    try {
      const r = await fn();
      setNote(typeof done === "string" ? done : done(r.decision));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(null);
      setReload((n) => n + 1);
    }
  }

  const decisions = data?.decisions ?? [];
  const now = data?.now ?? new Date().toISOString();
  const writesEnabled = data?.writes_enabled === true;
  const demo = data?.demo === true;
  const openAds = new Set(decisions.filter((d) => OPEN.includes(d.status)).map((d) => d.ad_id));
  const held = new Set(actions?.held ?? []);
  // The same step as Today suggests: a cut where a pause would be too much, otherwise the pause or raise itself.
  const suggestions: { ad: AdAction; kind: ProposalKind }[] = (actions?.actions ?? [])
    .filter((a) => !openAds.has(a.ad_id) && !held.has(a.ad_id) && (a.verdict === "pause" || a.verdict === "scale" || isReduceCandidate(a)))
    .map((a) => ({ ad: a, kind: isReduceCandidate(a) ? "reduce" : (a.verdict as ProposalKind) }));
  const current = TABS.find((t) => t.key === tab)!;
  const rows = decisions.filter((d) => current.statuses.includes(d.status));

  return (
    <div className="space-y-4">
      <p className="rounded bg-gray-50 p-3 text-sm text-gray-700">
        Every change is approved here first. An approval is tied to the exact change you see and expires after 24 hours. Nothing runs in Meta until you press Execute.{demo && " This is the demo client: you can approve and execute, and nothing is sent to Meta."}
      </p>
      {!isOwner && <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Only the agency owner can approve or run changes. You can see what is waiting.</p>}
      {data && !writesEnabled && <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">{NOT_SWITCHED_ON}. You can still approve; Execute stays disabled.</p>}
      {note && <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">{note}</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
      {loading && <p role="status" className="text-sm text-gray-500">{data ? "Refreshing..." : "Loading..."}</p>}
      {loadError && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{loadError}</p>}

      {data && (
        <>
          <section aria-label="Suggested now" className="space-y-2">
            <h2 className="text-lg font-semibold">Suggested now</h2>
            {suggestions.length === 0 ? (
              <p className="text-sm text-gray-600">No ads need a pause or a budget change right now.</p>
            ) : (
              <ul className="space-y-2">
                {suggestions.map(({ ad, kind }) => (
                  <li key={`${ad.ad_id}:${kind}`} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3">
                    <div>
                      <p className="font-medium">{ad.name || ad.ad_id}</p>
                      <p className="text-sm text-gray-700">{describeKind(kind)} · {ad.confidence} confidence</p>
                    </div>
                    {isOwner && (
                      <button type="button" disabled={busy !== null} onClick={() => run(`s:${ad.ad_id}:${kind}`, () => post(base, { ad_id: ad.ad_id, kind }), "Sent for approval.")}
                        className="rounded border px-3 py-1 text-sm disabled:opacity-50">Send for approval</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <nav role="tablist" aria-label="Approval status" className="flex gap-4 border-b text-sm">
            {TABS.map((t) => {
              const count = decisions.filter((d) => t.statuses.includes(d.status)).length;
              return (
                <button key={t.key} role="tab" type="button" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
                  className={`border-b-2 px-1 pb-2 ${tab === t.key ? "border-black font-medium" : "border-transparent"}`}>
                  {t.label} ({count})
                </button>
              );
            })}
          </nav>

          {rows.length === 0 ? (
            <p className="text-sm text-gray-600">Nothing here yet.</p>
          ) : (
            <ul className="space-y-3">
              {rows.map((d) => (
                <DecisionCard key={d.id} d={d} now={now} isOwner={isOwner} writesEnabled={writesEnabled} demo={demo} busy={busy !== null}
                  onApprove={(x) => run(x.id, () => post(`${base}/${x.id}/approve`, { payload_hash: x.payload_hash }), demo ? "Approved. Press Execute to try it in the demo." : "Approved. Press Execute to run it in Meta.")}
                  onReject={(x, reason) => run(x.id, () => post(`${base}/${x.id}/reject`, reason.trim() ? { reason: reason.trim() } : {}), "Rejected.")}
                  onExecute={(x) => run(x.id, () => post(`${base}/${x.id}/execute`), (r) =>
                    r.status === "executed" ? (demo && typeof r.result?.note === "string" ? r.result.note : "Executed. Check the result under Implemented.")
                      : `Not done. ${r.error ?? ""} See Blocked.`)}
                  onResolve={(x, outcome) => run(x.id, () => post(`${base}/${x.id}/resolve`, { outcome }), outcome === "done" ? "Marked as done." : "Marked as not done.")} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
