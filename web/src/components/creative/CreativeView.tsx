"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import type { AssetRow } from "@/lib/creative/assets";
import type { FatigueRow } from "@/lib/creative/fatigue";

const KINDS: Record<string, string> = { headline: "Headline", primary_text: "Primary text", cta: "Button text", hook: "Hook", video_brief: "Video brief", image_brief: "Image brief" };
type LibraryResponse = { assets: AssetRow[]; ai_available: boolean; policy_note: string };
type FatigueResponse = { ad_account: boolean; ads: FatigueRow[] };

async function send(url: string, method: string, body: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: b.error ?? "Something went wrong. Try again." };
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not reach the server. Try again." };
  }
}

function Flags({ a }: { a: AssetRow }) {
  if (!a.policy_flags.length) return <span className="text-xs text-gray-500">No automatic policy notes</span>;
  return <ul className="text-xs">{a.policy_flags.map((f, i) => <li key={i} className={f.severity === "needs_human_review" ? "text-rose-800" : "text-amber-700"}>{f.severity === "needs_human_review" ? "Needs a person to review: " : "Check: "}{f.message}</li>)}</ul>;
}

function History({ clientId, id }: { clientId: string; id: string }) {
  const { data, error, loading } = useApi<{ versions: AssetRow[] }>(`/api/clients/${clientId}/creative/${id}`, "Could not load history.");
  if (loading && !data) return <p role="status" className="text-xs text-gray-500">Loading...</p>;
  if (error) return <p role="alert" className="text-xs text-rose-800">{error}</p>;
  return <ol aria-label="Version history" className="mt-1 space-y-1 border-l pl-3 text-xs">{data?.versions.map((v) => <li key={v.id}>v{v.version} ({v.status}): {v.content}</li>)}</ol>;
}

export default function CreativeView({ clientId, canWrite = false, canApprove = false }: { clientId: string; canWrite?: boolean; canApprove?: boolean }) {
  const [reload, setReload] = useState(0);
  const [kind, setKind] = useState("headline");
  const [text, setText] = useState("");
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [histOpen, setHistOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const lib = useApi<LibraryResponse>(`/api/clients/${clientId}/creative`, "Could not load the library.", reload);
  const fat = useApi<FatigueResponse>(`/api/clients/${clientId}/creative/fatigue`, "Could not load ad fatigue.");
  const base = `/api/clients/${clientId}/creative`;

  async function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: () => void) {
    setBusy(true); setMsg(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) { setMsg(r.error); return; }
    done?.(); setReload((n) => n + 1);
  }
  function setStatus(a: AssetRow, status: string) {
    void run(async () => {
      const r = await send(`${base}/${a.id}`, "PATCH", { status });
      if (r.ok || !/acknowledge_review/.test(r.error)) return r;
      if (!window.confirm("The automatic check says a person must review this text. Have you read the policy notes and still want to approve it?")) return { ok: false, error: "Not approved." } as const;
      return send(`${base}/${a.id}`, "PATCH", { status, acknowledge_review: true });
    });
  }

  return (
    <section aria-label="Creative studio" className="max-w-3xl space-y-4">
      <h1 className="text-lg font-medium">Creative studio</h1>
      <p className="rounded border p-3 text-sm text-gray-700">
        {lib.data?.policy_note ?? "The policy check is automatic and simple. It is not an approval from Meta, and Meta may still reject an ad."} Nothing here publishes an ad.
      </p>
      {msg && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{msg}</p>}
      {!canWrite && <p className="text-sm text-gray-600">Your role can read this page but not write or approve text.</p>}

      {canWrite && (
        <div className="space-y-3">
          <form className="space-y-2 rounded border p-3" onSubmit={(e) => { e.preventDefault(); void run(() => send(base, "POST", { kind, content: text }), () => setText("")); }}>
            <p className="font-medium">Write a text</p>
            <label className="block text-sm">Type<select value={kind} onChange={(e) => setKind(e.target.value)} className="mt-1 block rounded border p-2">{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="block text-sm">Text<textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className="mt-1 w-full rounded border p-2" /></label>
            <button type="submit" disabled={busy || !text.trim()} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">Save as draft</button>
          </form>
          <form className="space-y-2 rounded border p-3" onSubmit={(e) => { e.preventDefault(); void run(() => send(`${base}/generate`, "POST", { kind, brief, count: 3 }), () => setBrief("")); }}>
            <p className="font-medium">AI ideas (saved as drafts)</p>
            {lib.data && !lib.data.ai_available && <p className="text-sm text-gray-600">AI is not set up for this workspace. You can still write texts by hand.</p>}
            <label className="block text-sm">Describe the offer and who it is for<textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={3} maxLength={1500} className="mt-1 w-full rounded border p-2" /></label>
            <button type="submit" disabled={busy || brief.trim().length < 10 || (lib.data ? !lib.data.ai_available : true)} className="rounded border px-3 py-1 text-sm disabled:opacity-50">Suggest 3 ideas</button>
          </form>
        </div>
      )}

      <section aria-label="Library" className="space-y-2">
        <h2 className="font-medium">Library</h2>
        {lib.loading && !lib.data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
        {lib.error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{lib.error}</p>}
        {lib.data && (lib.data.assets.length === 0 ? <p className="rounded border p-3 text-sm text-gray-600">No texts yet.</p> : (
          <ul className="space-y-2">
            {lib.data.assets.map((a) => (
              <li key={a.id} className="rounded border p-3 text-sm">
                <p className="text-xs text-gray-500">{KINDS[a.kind] ?? a.kind} - v{a.version} - <span className="font-medium">{a.status}</span>{a.angle ? ` - ${a.angle}` : ""}</p>
                {editing?.id === a.id ? (
                  <div className="space-y-1">
                    <textarea aria-label="Edit text" value={editing.text} onChange={(e) => setEditing({ id: a.id, text: e.target.value })} rows={3} className="w-full rounded border p-2" />
                    <button type="button" disabled={busy} className="rounded bg-black px-2 py-1 text-xs text-white" onClick={() => run(() => send(`${base}/${a.id}`, "PATCH", { content: editing.text }), () => setEditing(null))}>Save as new version</button>
                    <button type="button" className="ml-2 text-xs underline" onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                ) : <p className="whitespace-pre-wrap">{a.content}</p>}
                <Flags a={a} />
                <div className="mt-1 flex flex-wrap gap-2">
                  <button type="button" className="rounded border px-2 py-0.5 text-xs" onClick={() => setHistOpen(histOpen === a.id ? null : a.id)}>History</button>
                  {canWrite && (a.status === "draft" || canApprove) && <button type="button" className="rounded border px-2 py-0.5 text-xs" onClick={() => setEditing({ id: a.id, text: a.content })}>Edit</button>}
                  {canApprove && a.status === "draft" && <button type="button" disabled={busy} className="rounded border px-2 py-0.5 text-xs" onClick={() => setStatus(a, "approved")}>Approve</button>}
                  {canApprove && a.status !== "retired" && <button type="button" disabled={busy} className="rounded border px-2 py-0.5 text-xs" onClick={() => setStatus(a, "retired")}>Retire</button>}
                  {canApprove && a.status === "retired" && <button type="button" disabled={busy} className="rounded border px-2 py-0.5 text-xs" onClick={() => setStatus(a, "draft")}>Back to draft</button>}
                </div>
                {histOpen === a.id && <History clientId={clientId} id={a.id} />}
              </li>
            ))}
          </ul>
        ))}
      </section>

      <section aria-label="Ad fatigue" className="space-y-2">
        <h2 className="font-medium">Ad fatigue</h2>
        <p className="text-xs text-gray-600">Read only. Based on the same signals as the Actions tab. A tired ad needs a new original idea, not a reworded copy.</p>
        {fat.loading && !fat.data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
        {fat.error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{fat.error}</p>}
        {fat.data && fat.data.ad_account === false && <p className="rounded border p-3 text-sm text-gray-600">Connect an ad account to see ad fatigue.</p>}
        {fat.data && fat.data.ad_account !== false && (fat.data.ads.length === 0 ? <p className="rounded border p-3 text-sm text-gray-600">No ads to review in this period.</p> : (
          <ul className="space-y-1">{fat.data.ads.map((r) => (
            <li key={r.ad_id} className="rounded border p-2 text-sm"><span className="font-medium">{r.name}</span> - {r.level === "fatigued" ? "Fatigued" : r.level === "watch" ? "Watch" : "Fine"}
              {r.signals.length > 0 && <span className="text-gray-600"> ({r.signals.join(", ")})</span>}<p className="text-xs text-gray-600">{r.suggestion}</p></li>))}</ul>
        ))}
      </section>
    </section>
  );
}
