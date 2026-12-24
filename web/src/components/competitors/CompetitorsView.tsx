"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import AdNotes from "./AdNotes";
import { send as sendJson } from "../creative/send";
import type { CompetitorsResponse, ObservationsResponse, ObservationView, Fact } from "@/lib/competitors/types";

const SOURCE: Record<string, string> = { landing_page: "Landing page read", ad_manual: "Ad note (typed by a person)", note: "Note" };
const AI_TEXT: Record<string, string> = {
  ok: "AI ideas included (hypotheses, not facts).", not_configured: "AI is not set up, so only the facts are shown.",
  failed: "The AI step failed, so only the facts are shown.", not_used: "No AI was used for this entry.",
};
const showValue = (f: Fact) => (Array.isArray(f.value) ? f.value.join(", ") || "none" : typeof f.value === "boolean" ? (f.value ? "yes" : "no") : String(f.value));

async function send(url: string, method: string, body?: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: b.error ?? "Something went wrong. Try again." };
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not reach the server. Try again." };
  }
}

/** Puts an idea into Experiments as a draft. Nothing starts by itself. */
function SaveAsExperiment({ clientId, text }: { clientId: string; text: string }) {
  const [state, setState] = useState<"new" | "busy" | "saved">("new");
  const [msg, setMsg] = useState<string | null>(null);
  async function save() {
    setState("busy"); setMsg(null);
    const r = await sendJson(`/api/clients/${clientId}/experiments`, "POST", { name: text.slice(0, 120), hypothesis: text });
    setState(r.ok ? "saved" : "new");
    if (!r.ok) setMsg(r.error);
  }
  if (state === "saved") return <span role="status" className="ml-2 text-gray-600">Saved as a draft in Experiments.</span>;
  return <><button type="button" disabled={state === "busy"} className="ml-2 underline underline-offset-4" onClick={save}>Save as an experiment draft</button>{msg && <span role="alert" className="ml-2 text-over-ink">{msg}</span>}</>;
}

function Observation({ o, clientId, canWrite }: { o: ObservationView; clientId: string; canWrite: boolean }) {
  return (
    <article className="space-y-2 rounded border p-3 text-sm" aria-label={`Observation ${o.observed_at}`}>
      <p className="font-medium">{SOURCE[o.source] ?? o.source} <span className="font-normal text-gray-500">{o.observed_at.slice(0, 10)}</span></p>
      <p className="text-xs text-gray-500">{AI_TEXT[o.ai_status]}</p>
      <section aria-label="Facts"><h4 className="font-medium">Facts seen on the page</h4>
        {o.facts.length === 0 ? <p className="text-gray-500">None.</p> : <ul className="list-disc pl-5">{o.facts.map((f) => <li key={f.id}>{f.label}: {showValue(f)}</li>)}</ul>}
      </section>
      {o.hypotheses.length > 0 && <section aria-label="Hypotheses"><h4 className="font-medium">Hypotheses (guesses, not proven)</h4>
        <ul className="list-disc pl-5">{o.hypotheses.map((h, i) => <li key={i}>{h.text}</li>)}</ul></section>}
      {o.recommended_tests.length > 0 && <section aria-label="Tests to try"><h4 className="font-medium">Tests you could try</h4>
        <ul className="list-disc pl-5">{o.recommended_tests.map((h, i) => <li key={i}>{h.text}{canWrite && <SaveAsExperiment clientId={clientId} text={h.text} />}</li>)}</ul></section>}
      <section aria-label="Unknowns"><h4 className="font-medium">What we cannot know</h4>
        <ul className="list-disc pl-5">{o.unknowns.map((u, i) => <li key={i}>{u}</li>)}</ul></section>
      <section aria-label="Limitations"><h4 className="font-medium">Limits of this reading</h4>
        <ul className="list-disc pl-5">{o.limitations.map((u, i) => <li key={i}>{u}</li>)}</ul></section>
    </article>
  );
}

function Detail({ clientId, id, canWrite, onChanged }: { clientId: string; id: string; canWrite: boolean; onChanged: () => void }) {
  const [reload, setReload] = useState(0);
  const [note, setNote] = useState("");
  const [adUrl, setAdUrl] = useState("");
  const [ads, setAds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const base = `/api/clients/${clientId}/competitors/${id}`;
  const { data, error, loading } = useApi<ObservationsResponse>(`${base}/observations`, "Could not load observations.", reload);
  async function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: () => void) {
    setBusy(true); setMsg(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) { setMsg(r.error); return; }
    done?.(); setReload((n) => n + 1); onChanged();
  }
  return (
    <div className="mt-2 space-y-3">
      {canWrite && (
        <div className="space-y-2">
          <button type="button" disabled={busy} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50" onClick={() => run(() => send(`${base}/analyze`, "POST"))}>
            {busy ? "Working..." : "Read this page now"}
          </button>
          <form className="space-y-2 rounded border p-3" onSubmit={(e) => { e.preventDefault(); void run(() => send(`${base}/observations`, "POST", { source: "ad_manual", note, ad_url: adUrl || undefined }), () => { setNote(""); setAdUrl(""); }); }}>
            <p className="text-sm font-medium">Add a note about one of their ads</p>
            <p className="text-xs text-gray-600">The Meta Ad Library is not read automatically. Open it yourself, then type what you saw. The link is saved as text and is never opened by this tool.</p>
            <label className="block text-sm">What you saw<textarea value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded border p-2" rows={3} maxLength={2000} /></label>
            <label className="block text-sm">Ad Library link (optional)<input value={adUrl} onChange={(e) => setAdUrl(e.target.value)} className="mt-1 w-full rounded border p-2" /></label>
            <button type="submit" disabled={busy || note.trim().length < 3} className="rounded border px-3 py-1 text-sm disabled:opacity-50">Save note</button>
          </form>
        </div>
      )}
      {msg && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{msg}</p>}
      <button type="button" className="rounded border px-3 py-1 text-sm" aria-expanded={ads} onClick={() => setAds(!ads)}>{ads ? "Hide their Ad Library ads" : "Their Ad Library ads"}</button>
      {ads && <AdNotes clientId={clientId} competitorId={id} canWrite={canWrite} onIdeas={() => { setReload((n) => n + 1); onChanged(); }} />}
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{error}</p>}
      {data && (data.observations.length === 0 ? <p className="text-sm text-gray-600">Nothing recorded yet.</p> : <div className="space-y-2">{data.observations.map((o) => <Observation key={o.id} o={o} clientId={clientId} canWrite={canWrite} />)}</div>)}
    </div>
  );
}

export default function CompetitorsView({ clientId, canWrite = false }: { clientId: string; canWrite?: boolean }) {
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const { data, error, loading } = useApi<CompetitorsResponse>(`/api/clients/${clientId}/competitors`, "Could not load competitors.", reload);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await send(`/api/clients/${clientId}/competitors`, "POST", { name, url });
    setBusy(false);
    if (!r.ok) { setMsg(r.error); return; }
    setName(""); setUrl(""); setReload((n) => n + 1);
  }
  async function remove(id: string) {
    setMsg(null);
    const r = await send(`/api/clients/${clientId}/competitors/${id}`, "DELETE");
    if (!r.ok) { setMsg(r.error); return; }
    if (open === id) setOpen(null);
    setReload((n) => n + 1);
  }

  return (
    <section aria-label="Competitors" className="max-w-3xl space-y-3">
      <h1 className="text-lg font-medium">Competitors</h1>
      <p className="rounded border p-3 text-sm text-gray-700">
        This reads public landing pages and keeps notes you type. It cannot see a competitor&apos;s budget, targeting, results or profit, and it does not copy their ads. Facts, guesses and unknowns are kept apart.
      </p>
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
      {msg && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{msg}</p>}
      {!canWrite && <p className="text-sm text-gray-600">Your role can read this page but not add or analyze competitors.</p>}
      {canWrite && (
        <form onSubmit={add} className="space-y-2 rounded border p-3">
          <label className="block text-sm">Name<input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded border p-2" maxLength={120} /></label>
          <label className="block text-sm">Web address of their landing page<input value={url} onChange={(e) => setUrl(e.target.value)} className="mt-1 w-full rounded border p-2" placeholder="https://" /></label>
          <button type="submit" disabled={busy || !name.trim() || url.trim().length < 8} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">Add competitor</button>
        </form>
      )}
      {data && (
        <>
          <p className="text-xs text-gray-500">Page reads today: {data.analyses_today} of {data.analyses_per_day}. {data.ai_available ? "AI ideas are on." : "AI is not set up; you will get facts only."}</p>
          {data.competitors.length === 0 ? <p className="rounded border p-3 text-sm text-gray-600">No competitors yet.</p> : (
            <ul className="space-y-2">
              {data.competitors.map((c) => (
                <li key={c.id} className="rounded border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="font-medium">{c.name}</p><p className="break-all text-xs text-gray-500">{c.url}</p>
                      <p className="text-xs text-gray-500">{c.observation_count} entries{c.last_observed_at ? `, last ${c.last_observed_at.slice(0, 10)}` : ""}</p></div>
                    <div className="flex gap-2">
                      <button type="button" className="rounded border px-2 py-1 text-sm" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Hide" : "Open"}</button>
                      {canWrite && <button type="button" className="rounded border px-2 py-1 text-sm text-rose-800" onClick={() => remove(c.id)}>Remove</button>}
                    </div>
                  </div>
                  {open === c.id && <Detail clientId={clientId} id={c.id} canWrite={canWrite} onChanged={() => setReload((n) => n + 1)} />}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
