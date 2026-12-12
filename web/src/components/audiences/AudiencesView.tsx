"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";

type Accounts = { accounts: { platform: string; external_id: string }[] };
type Done = { id: string; kind: string };
const EVENTS = ["Purchase", "Lead", "AddToCart", "InitiateCheckout", "ViewContent"];

async function post(clientId: string, body: Record<string, unknown>): Promise<Done> {
  const res = await fetch(`/api/clients/${clientId}/audiences`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Could not create it. Nothing was created.");
  return data as Done;
}

export default function AudiencesView({ clientId, isOwner }: { clientId: string; isOwner: boolean }) {
  const { data, error, loading } = useApi<Accounts>(`/api/clients/${clientId}/accounts`, "Could not load ad accounts.");
  const meta = (data?.accounts ?? []).filter((a) => a.platform === "meta");
  const [account, setAccount] = useState("");
  const acc = account || meta[0]?.external_id || "";

  const [pName, setPName] = useState("Purchasers 30d");
  const [pixel, setPixel] = useState("");
  const [event, setEvent] = useState("Purchase");
  const [days, setDays] = useState("30");
  const [pixelDone, setPixelDone] = useState<Done | null>(null);

  const [lName, setLName] = useState("");
  const [source, setSource] = useState("");
  const [country, setCountry] = useState("IN");
  const [ratio, setRatio] = useState("1");
  const [lookDone, setLookDone] = useState<Done | null>(null);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "Could not create it."); } finally { setBusy(false); }
  }
  const createPixel = () => run(async () => {
    setPixelDone(await post(clientId, { kind: "pixel", account: acc, name: pName, pixel_id: pixel, event, retention_days: Number(days) }));
  });
  const createLookalike = () => run(async () => {
    setLookDone(await post(clientId, { kind: "lookalike", account: acc, name: lName, source_audience_id: source, country, ratio_percent: Number(ratio) }));
  });

  if (loading) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>;
  if (meta.length === 0) return <p className="rounded border p-4 text-sm text-gray-600">Connect a Meta ad account first (Accounts tab).</p>;
  if (!isOwner) return <p className="rounded border p-4 text-sm text-gray-600">Only the agency owner can create audiences.</p>;

  const input = "w-full rounded border p-2 text-sm";
  return (
    <div className="max-w-xl space-y-5">
      <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">
        Audiences do not spend money, but they change your live Meta account. Uploading a customer list (emails or phone numbers) is not supported here.
      </p>
      {err && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{err}</p>}
      {meta.length > 1 && (
        <label className="block text-sm">Ad account
          <select aria-label="Ad account" className={input} value={acc} onChange={(e) => setAccount(e.target.value)}>
            {meta.map((m) => <option key={m.external_id} value={m.external_id}>{m.external_id}</option>)}
          </select>
        </label>
      )}
      <section aria-label="Pixel audience" className="space-y-2 rounded border p-3">
        <h2 className="font-medium">Website audience from your Pixel</h2>
        <p className="text-xs text-gray-600">People who did this event on the website. A new audience takes time to fill, and small audiences cannot be used well.</p>
        <label className="block text-sm">Audience name
          <input aria-label="Audience name" className={input} value={pName} onChange={(e) => setPName(e.target.value)} disabled={!!pixelDone} />
        </label>
        <label className="block text-sm">Pixel ID (digits)
          <input aria-label="Pixel ID" inputMode="numeric" className={input} value={pixel} onChange={(e) => setPixel(e.target.value)} disabled={!!pixelDone} />
        </label>
        <div className="flex gap-2">
          <label className="block flex-1 text-sm">Event
            <select aria-label="Event" className={input} value={event} onChange={(e) => setEvent(e.target.value)} disabled={!!pixelDone}>
              {EVENTS.map((e) => <option key={e} value={e}>{e}</option>)}
            </select>
          </label>
          <label className="block flex-1 text-sm">Last N days (1-180)
            <input aria-label="Retention days" inputMode="numeric" className={input} value={days} onChange={(e) => setDays(e.target.value)} disabled={!!pixelDone} />
          </label>
        </div>
        {pixelDone
          ? <p role="status" className="text-sm text-emerald-800">Audience created. ID {pixelDone.id}</p>
          : <button type="button" onClick={createPixel} disabled={busy || !pName.trim() || !/^\d{5,30}$/.test(pixel.trim())} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
              {busy ? "Creating..." : "Create website audience"}
            </button>}
      </section>
      <section aria-label="Lookalike audience" className="space-y-2 rounded border p-3">
        <h2 className="font-medium">Lookalike audience</h2>
        <p className="text-xs text-gray-600">Needs a source audience with at least about 100 people. Meta takes around a day to fill it.</p>
        <label className="block text-sm">Lookalike name
          <input aria-label="Lookalike name" className={input} value={lName} onChange={(e) => setLName(e.target.value)} disabled={!!lookDone} />
        </label>
        <label className="block text-sm">Source audience ID (digits)
          <input aria-label="Source audience ID" inputMode="numeric" className={input} value={source} onChange={(e) => setSource(e.target.value)} disabled={!!lookDone} />
        </label>
        <div className="flex gap-2">
          <label className="block flex-1 text-sm">Country (2 letters)
            <input aria-label="Country" className={input} value={country} onChange={(e) => setCountry(e.target.value)} disabled={!!lookDone} />
          </label>
          <label className="block flex-1 text-sm">Size, % of country (1-10)
            <input aria-label="Ratio percent" inputMode="numeric" className={input} value={ratio} onChange={(e) => setRatio(e.target.value)} disabled={!!lookDone} />
          </label>
        </div>
        {lookDone
          ? <p role="status" className="text-sm text-emerald-800">Lookalike created. ID {lookDone.id}</p>
          : <button type="button" onClick={createLookalike} disabled={busy || !lName.trim() || !/^\d{5,30}$/.test(source.trim())} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">
              {busy ? "Creating..." : "Create lookalike"}
            </button>}
      </section>
    </div>
  );
}
