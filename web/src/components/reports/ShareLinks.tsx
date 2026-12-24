"use client";

import { useState } from "react";
import CopyButton from "@/components/actions/CopyButton";
import { useApi } from "@/components/actions/useApi";
import { niceDay } from "@/lib/reports/daily-text";
import { messageOf, send } from "./send";

type Link = { id: string; expires_at: string; period_from: string; period_to: string };

/** Owner only. Makes a read-only copy of the report that a client can open without signing in. */
export default function ShareLinks({ clientId, steps, withGoogle = true }: { clientId: string; steps: string[]; withGoogle?: boolean }) {
  const base = `/api/clients/${clientId}/reports/links`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<{ links?: Link[] }>(base, "Could not load the links.", reload);
  const [days, setDays] = useState("30");
  const [made, setMade] = useState<{ id: string; url: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const links = data?.links ?? [];

  async function run(work: () => Promise<void>) {
    setBusy(true); setErr(null);
    try { await work(); setReload((n) => n + 1); } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  const make = () => run(async () => {
    const r = await send<{ path: string; link: Link }>("POST", base, { days: Number(days), next_steps: steps, ...(withGoogle ? {} : { include_google: false }) }, "Could not make the link.");
    setMade({ id: r.link.id, url: window.location.origin + r.path });
  });
  const stop = (id: string) => run(async () => {
    await send("DELETE", `${base}/${id}`, undefined, "Could not stop the link.");
    setAsking(null);
    setMade((m) => (m?.id === id ? null : m));
  });

  return (
    <section aria-label="Share this report" className="print:hidden">
      <h3 className="text-lg font-semibold">Share this report</h3>
      <p className="mt-1 text-gray-700">Anyone with the link can read this report without signing in. The numbers stay as they are today.</p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="block text-sm font-semibold">Link works for
          <select value={days} onChange={(e) => setDays(e.target.value)} className="mt-1 block min-h-[44px] rounded-md border px-3 text-base font-normal">
            <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option>
          </select>
        </label>
        <button type="button" disabled={busy || !!error} onClick={make} className="min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60">{busy ? "Working..." : "Make a link"}</button>
      </div>
      {err && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
      {made && (
        <div role="status" className="mt-4 bg-marker-soft p-4">
          <p className="font-semibold">Copy the link now. For safety it is shown only once.</p>
          <p className="my-2 break-all">{made.url}</p>
          <CopyButton text={made.url} label="Copy link" className="bg-white" />
        </div>
      )}
      {error && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{error}</p>}
      {loading && !data && <p role="status" className="mt-4 text-gray-600">Loading links...</p>}
      {data && links.length === 0 && <p className="mt-4 text-gray-600">No links are working right now.</p>}
      {links.length > 0 && (
        <ul className="mt-5 border-t">
          {links.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b py-2.5">
              <span>
                <span className="block font-semibold">{niceDay(l.period_from, false)} to {niceDay(l.period_to)}</span>
                <span className="block text-sm text-gray-600">Works until {niceDay(l.expires_at.slice(0, 10))}</span>
              </span>
              {asking === l.id ? (
                <span className="flex items-center gap-3">
                  <button type="button" disabled={busy} onClick={() => stop(l.id)} className="min-h-[40px] rounded-md border px-3 font-semibold text-over-ink disabled:opacity-60">Stop it now</button>
                  <button type="button" disabled={busy} onClick={() => setAsking(null)} className="min-h-[40px] px-1 underline underline-offset-4">Keep it</button>
                </span>
              ) : <button type="button" onClick={() => setAsking(l.id)} aria-label={`Stop the link for ${niceDay(l.period_from, false)} to ${niceDay(l.period_to)}`} className="min-h-[40px] rounded-md border px-3 hover:bg-gray-50">Stop link</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
