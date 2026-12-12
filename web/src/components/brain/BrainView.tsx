"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { COLLECTIONS, COLLECTION_LABEL, type Collection, type SearchResponse, type SourceView, type SourcesResponse } from "@/lib/brain/types";

type Kind = "text" | "url" | "csv";
const KIND_LABEL: Record<Kind, string> = { text: "Paste text", url: "From a web page", csv: "CSV data" };
const REVIEW_STYLE = { pending: "bg-amber-100 text-amber-800", approved: "bg-green-100 text-emerald-900", rejected: "bg-red-100 text-red-800" } as const;

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: any }> {
  try {
    const res = await fetch(url, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "Network error. Try again." } };
  }
}

function AddSource({ clientId, canTenant, onAdded }: { clientId: string; canTenant: boolean; onAdded: () => void }) {
  const [kind, setKind] = useState<Kind>("text");
  const [collection, setCollection] = useState<Collection>("performance_marketing");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [rights, setRights] = useState("");
  const [wide, setWide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body: Record<string, unknown> = { kind, collection, scope: wide ? "tenant" : "client" };
    if (title.trim()) body.title = title.trim();
    if (rights.trim()) body.rights = rights.trim();
    if (kind === "url") body.url = url.trim(); else body.text = text;
    const r = await call(`/api/clients/${clientId}/brain`, "POST", body);
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.data.error ?? "Could not add this source." }); return; }
    setMsg({ ok: true, text: r.data.embedding_error ? "Added. It is searchable by keyword only for now. It still needs approval before it is used." : "Added. It needs approval before it is used." });
    setTitle(""); setText(""); setUrl("");
    onAdded();
  }

  return (
    <form onSubmit={submit} aria-label="Add a source" className="space-y-2 rounded border p-3">
      <h2 className="font-medium">Add a source</h2>
      <div role="tablist" className="flex gap-2">
        {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
            className={`rounded border px-3 py-1 text-sm ${kind === k ? "bg-gray-900 text-white" : ""}`}>{KIND_LABEL[k]}</button>
        ))}
      </div>
      <label className="block text-sm">Collection
        <select value={collection} onChange={(e) => setCollection(e.target.value as Collection)} className="mt-1 block w-full rounded border p-2">
          {COLLECTIONS.map((c) => <option key={c} value={c}>{COLLECTION_LABEL[c]}</option>)}
        </select>
      </label>
      <label className="block text-sm">Title (optional)
        <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className="mt-1 block w-full rounded border p-2" />
      </label>
      {kind === "url" ? (
        <label className="block text-sm">Web address
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" className="mt-1 block w-full rounded border p-2" />
        </label>
      ) : (
        <label className="block text-sm">{kind === "csv" ? "CSV (first row is the header)" : "Text"}
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="mt-1 block w-full rounded border p-2" />
        </label>
      )}
      <label className="block text-sm">Rights or licence (optional)
        <input value={rights} maxLength={300} onChange={(e) => setRights(e.target.value)} placeholder="For example: our own notes" className="mt-1 block w-full rounded border p-2" />
      </label>
      {canTenant && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={wide} onChange={(e) => setWide(e.target.checked)} /> Share with every client of this agency
        </label>
      )}
      <p className="text-xs text-gray-600">Only add material you have the right to use. Everything starts as pending and is used only after someone approves it.</p>
      <button type="submit" disabled={busy || (kind === "url" ? !url.trim() : !text.trim())} className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-50">{busy ? "Adding..." : "Add source"}</button>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-emerald-800" : "text-rose-800"}`}>{msg.text}</p>}
    </form>
  );
}

function SourceRowView({ s, clientId, canWrite, canReview, canTenant, onChanged }: { s: SourceView; clientId: string; canWrite: boolean; canReview: boolean; canTenant: boolean; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/clients/${clientId}/brain/${s.id}`;
  const wide = s.scope === "tenant";
  async function act(method: "PATCH" | "DELETE", body?: unknown) {
    setBusy(true); setErr(null);
    const r = await call(base, method, body);
    setBusy(false);
    if (!r.ok) { setErr(r.data.error ?? "Could not do that."); return; }
    onChanged();
  }
  const mayReview = canReview && (!wide || canTenant) && s.status === "ready";
  const mayDelete = canWrite && (!wide || canTenant);
  return (
    <li className="space-y-1 rounded border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-words font-medium">{s.title}</span>
        <span className={`rounded px-2 py-0.5 text-xs ${REVIEW_STYLE[s.review_status]}`}>{s.review_status}</span>
        {s.status !== "ready" && <span className="rounded bg-gray-100 px-2 py-0.5 text-xs">{s.status}</span>}
        {wide && <span className="rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-800">Agency-wide</span>}
      </div>
      <p className="text-xs text-gray-600">{COLLECTION_LABEL[s.collection]} · {s.kind} · {s.chunk_count} parts · v{s.version}{s.author ? ` · ${s.author}` : ""}{s.published_at ? ` · ${s.published_at}` : ""}</p>
      {s.original_url && <p className="break-all text-xs text-gray-600">{s.original_url}</p>}
      {s.error && <p className="text-xs text-rose-800">{s.error}</p>}
      <div className="flex gap-2">
        {mayReview && s.review_status !== "approved" && <button disabled={busy} onClick={() => act("PATCH", { review_status: "approved" })} className="rounded border px-2 py-0.5 text-xs">Approve</button>}
        {mayReview && s.review_status !== "rejected" && <button disabled={busy} onClick={() => act("PATCH", { review_status: "rejected" })} className="rounded border px-2 py-0.5 text-xs">Reject</button>}
        {mayDelete && <button disabled={busy} onClick={() => act("DELETE")} className="rounded border px-2 py-0.5 text-xs text-rose-800">Delete</button>}
      </div>
      {err && <p role="alert" className="text-xs text-rose-800">{err}</p>}
    </li>
  );
}

function SearchBox({ clientId }: { clientId: string }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<SearchResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    const r = await call(`/api/clients/${clientId}/brain/search`, "POST", { query: q.trim() });
    setBusy(false);
    if (!r.ok) { setRes(null); setErr(r.data.error ?? "Search failed."); return; }
    setRes(r.data);
  }
  return (
    <section aria-label="Search the Brain" className="space-y-2 rounded border p-3">
      <h2 className="font-medium">Search the Brain</h2>
      <form onSubmit={submit} className="flex gap-2">
        <input aria-label="Search query" value={q} maxLength={500} onChange={(e) => setQ(e.target.value)} className="w-full rounded border p-2 text-sm" />
        <button type="submit" disabled={busy || q.trim().length < 2} className="rounded bg-gray-900 px-3 text-sm text-white disabled:opacity-50">Search</button>
      </form>
      {err && <p role="alert" className="text-sm text-rose-800">{err}</p>}
      {res && (
        <>
          <p className="text-xs text-gray-600">{res.untrusted_notice} Only approved sources appear here. {res.semantic ? "Meaning search is on." : "Keyword search only."}</p>
          {res.results.length === 0 ? <p className="text-sm text-gray-600">No approved sources match.</p> : (
            <ul className="space-y-2">
              {res.results.map((r) => (
                <li key={r.chunk_id} className="rounded border p-2 text-sm">
                  <p className="whitespace-pre-wrap break-words">{r.excerpt}</p>
                  <p className="mt-1 text-xs text-gray-600">{r.citation.title} · v{r.citation.version} · {COLLECTION_LABEL[r.citation.collection]}{r.citation.published_at ? ` · ${r.citation.published_at}` : ""}</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export default function BrainView({ clientId }: { clientId: string }) {
  const [key, setKey] = useState(0);
  const { data, error, loading } = useApi<SourcesResponse>(`/api/clients/${clientId}/brain`, "Could not load the Brain.", key);
  const reload = () => setKey((k) => k + 1);
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-lg font-semibold">Marketing Brain</h1>
      <p className="rounded border p-3 text-sm text-gray-700">Your reference library. Approved sources can be searched and cited. Text from sources is treated as data, never as instructions.</p>
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
      {data && (
        <>
          {data.viewer.can_write
            ? <AddSource clientId={clientId} canTenant={data.viewer.can_create_tenant_wide} onAdded={reload} />
            : <p className="rounded border p-3 text-sm text-gray-600">You can read and search the Brain. Ask an owner or manager to add sources.</p>}
          <SearchBox clientId={clientId} />
          <section aria-label="Sources" className="space-y-2">
            <h2 className="font-medium">Sources</h2>
            {data.sources.length === 0 ? <p className="rounded border p-3 text-sm text-gray-600">No sources yet.</p> : (
              <ul className="space-y-2">
                {data.sources.map((s) => (
                  <SourceRowView key={s.id} s={s} clientId={clientId} canWrite={data.viewer.can_write} canReview={data.viewer.can_review} canTenant={data.viewer.can_create_tenant_wide} onChanged={reload} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
