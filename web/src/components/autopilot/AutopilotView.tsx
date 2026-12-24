"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import type { AutopilotMode, AutopilotResponse, Decision } from "@/lib/autopilot/types";

const MODE_LABEL: Record<AutopilotMode, string> = { off: "Off", dry_run: "Dry run (log only)", live: "Live" };
const DECISION_LABEL: Record<Decision, string> = {
  would_pause: "Would pause", paused: "Paused", skipped: "Skipped", error: "Error", cap_reached: "Limit reached",
};
const DECISION_STYLE: Record<Decision, string> = {
  would_pause: "bg-blue-100 text-blue-800", paused: "bg-green-100 text-emerald-900", skipped: "bg-gray-100 text-gray-700",
  error: "bg-red-100 text-red-800", cap_reached: "bg-amber-100 text-amber-800",
};

export default function AutopilotView({ clientId, isOwner }: { clientId: string; isOwner: boolean }) {
  const { data, error, loading } = useApi<AutopilotResponse>(`/api/clients/${clientId}/autopilot`, "Could not load autopilot.");
  if (loading && !data) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>;
  if (!data) return null;
  return <Panel clientId={clientId} isOwner={isOwner} data={data} />;
}

function Panel({ clientId, isOwner, data }: { clientId: string; isOwner: boolean; data: AutopilotResponse }) {
  const [initial, setInitial] = useState(data.settings);
  const [mode, setMode] = useState<AutopilotMode>(initial.mode);
  const [perRun, setPerRun] = useState(String(initial.max_pauses_per_run));
  const [perDay, setPerDay] = useState(String(initial.max_pauses_per_day));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save() {
    setBusy(true); setErr(null); setSaved(false);
    try {
      const res = await fetch(`/api/clients/${clientId}/autopilot`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode, max_pauses_per_run: Number(perRun), max_pauses_per_day: Number(perDay),
          ...(mode === "live" ? { confirm_live: confirm } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not save.");
      setInitial({ mode, max_pauses_per_run: Number(perRun), max_pauses_per_day: Number(perDay) });
      setSaved(true); setConfirm(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  const input = "w-full rounded border p-2 text-sm";
  const changed = mode !== initial.mode || Number(perRun) !== initial.max_pauses_per_run || Number(perDay) !== initial.max_pauses_per_day;
  const canSave = isOwner && !busy && changed && (mode !== "live" || confirm);
  return (
    <div className="max-w-3xl space-y-5">
      <p className="rounded border p-3 text-sm text-gray-700">
        Autopilot only <b>pauses</b> ads. It acts only on ads the All ads page marks <b>Pause</b> with <b>high</b> confidence, never raises budgets,
        never resumes anything, and stops at the limits below. Start with a dry run: it only writes down what it would have done.
        In Live mode, pauses based on your cost target are left out: those always wait for your approval.
      </p>
      {!data.platform_enabled && <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Autopilot is switched off for this platform, so nothing runs yet (AUTOPILOT_ENABLED).</p>}
      {!data.writes_enabled && <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Changes in Meta are switched off, so Live mode is not available yet.</p>}
      {err && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{err}</p>}
      {saved && <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">Saved.</p>}
      <section aria-label="Autopilot settings" className="space-y-3 rounded border p-3">
        <label className="block text-sm">Mode
          <select aria-label="Mode" className={input} value={mode} disabled={!isOwner} onChange={(e) => { setMode(e.target.value as AutopilotMode); setConfirm(false); }}>
            {(Object.keys(MODE_LABEL) as AutopilotMode[]).map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        <div className="flex gap-2">
          <label className="block flex-1 text-sm">Max pauses per run
            <input aria-label="Max pauses per run" inputMode="numeric" className={input} value={perRun} disabled={!isOwner} onChange={(e) => setPerRun(e.target.value)} />
          </label>
          <label className="block flex-1 text-sm">Max pauses per day
            <input aria-label="Max pauses per day" inputMode="numeric" className={input} value={perDay} disabled={!isOwner} onChange={(e) => setPerDay(e.target.value)} />
          </label>
        </div>
        {isOwner && mode === "live" && (
          <label className="flex items-start gap-2 rounded bg-red-50 p-2 text-sm text-red-900">
            <input type="checkbox" aria-label="Confirm live" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            <span>I understand this pauses ads in my live Meta account</span>
          </label>
        )}
        {isOwner
          ? <button type="button" onClick={save} disabled={!canSave} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">{busy ? "Saving..." : "Save"}</button>
          : <p className="text-sm text-gray-600">Only the agency owner can change these settings.</p>}
      </section>
      <section aria-label="Recent runs" className="space-y-2">
        <h2 className="font-medium">Recent decisions</h2>
        {data.runs.length === 0 ? <p className="rounded border p-3 text-sm text-gray-600">Nothing yet. Decisions appear here after the first run.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b"><th className="p-2">Time</th><th className="p-2">Mode</th><th className="p-2">Ad</th><th className="p-2">Decision</th><th className="p-2">Detail</th></tr></thead>
              <tbody>
                {data.runs.map((r) => (
                  <tr key={r.id} className="border-b">
                    <td className="whitespace-nowrap p-2">{new Date(r.created_at).toLocaleString()}</td>
                    <td className="p-2">{MODE_LABEL[r.mode]}</td>
                    <td className="max-w-[12rem] break-words p-2">{r.ad_name || r.ad_id}</td>
                    <td className="p-2"><span className={`rounded px-2 py-0.5 text-xs ${DECISION_STYLE[r.decision]}`}>{DECISION_LABEL[r.decision]}</span></td>
                    <td className="max-w-xs break-words p-2 text-gray-700">{r.detail ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
