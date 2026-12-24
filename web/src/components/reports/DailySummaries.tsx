"use client";

import { useState } from "react";
import CopyButton from "@/components/actions/CopyButton";
import { useApi } from "@/components/actions/useApi";
import { niceDay, type Language } from "@/lib/reports/daily-text";
import { messageOf, send } from "./send";

type Summary = { id: string; day: string; body: string; webhook_status: string };
type Data = { set_up: boolean; message?: string; can_edit: boolean; schedule_ready: boolean; settings: { daily_enabled: boolean; language: Language }; summaries: Summary[] };

const SENT: Record<string, string> = { sent: "Sent to your other tool.", pending: "Waiting to be sent to your other tool.", sending: "Being sent to your other tool.", failed: "Could not be sent to your other tool. Send it by hand." };

/** A short WhatsApp text for every day, newest first. */
export default function DailySummaries({ clientId }: { clientId: string }) {
  const url = `/api/clients/${clientId}/reports/daily`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<Data>(url, "Could not load the daily summaries.", reload);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await work(); setReload((n) => n + 1); } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  const s = data?.settings;
  const save = (patch: Partial<Data["settings"]>) => run(() => send("PUT", url, { ...s, ...patch }));

  return (
    <section aria-label="Daily summary" className="print:hidden">
      <h2 className="text-2xl font-bold tracking-tight">Daily summary for WhatsApp</h2>
      <p className="mt-1 text-gray-700">Yesterday's spend, results, cost against the target, and ads that need a decision.</p>
      {loading && !data && <p role="status" className="mt-4 text-gray-600">Loading summaries...</p>}
      {error && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{error}</p>}
      {data && s && (data.set_up === false ? <p role="status" className="mt-4 bg-marker-soft p-4">{data.message}</p> : (
        <>
          {data.can_edit && (
            <div className="mt-5 flex flex-wrap items-end gap-x-6 gap-y-4">
              <label className="flex min-h-[44px] items-center gap-3 font-semibold">
                <input type="checkbox" checked={s.daily_enabled} disabled={busy} onChange={(e) => save({ daily_enabled: e.target.checked })} className="h-5 w-5 accent-[var(--color-black)]" />
                Write one every morning
              </label>
              <label className="block text-sm font-semibold">Language
                <select value={s.language} disabled={busy} onChange={(e) => save({ language: e.target.value as Language })} className="mt-1 block min-h-[44px] rounded-md border px-3 text-base font-normal">
                  <option value="hinglish">Hinglish</option><option value="english">English</option>
                </select>
              </label>
              <button type="button" disabled={busy} onClick={() => run(() => send("POST", url, undefined, "Could not write the summary."))} className="min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60">{busy ? "Working..." : "Write yesterday's now"}</button>
            </div>
          )}
          {s.daily_enabled && !data.schedule_ready && <p role="status" className="mt-4 bg-marker-soft p-4">The morning job is not set up on this platform yet, so nothing is written by itself. You can still write one by hand.</p>}
          {err && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
          {data.summaries.length === 0 ? <p className="mt-5 text-gray-600">{data.can_edit ? "No summaries yet. Write yesterday's now, or turn on the morning one." : "No summaries yet. An owner or manager can turn them on."}</p> : (
            <ul className="mt-6 border-t">
              {data.summaries.map((d) => (
                <li key={d.id} className="border-b py-4">
                  <h3 className="font-semibold">{niceDay(d.day)}</h3>
                  <p className="mt-1 whitespace-pre-line break-words">{d.body}</p>
                  {SENT[d.webhook_status] && <p className="mt-2 text-sm text-gray-600">{SENT[d.webhook_status]}</p>}
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <CopyButton text={d.body} label="Copy" className="min-h-[40px] hover:bg-gray-50" />
                    <a href={`https://wa.me/?text=${encodeURIComponent(d.body)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[40px] items-center rounded border px-3 text-sm hover:bg-gray-50">Open WhatsApp</a>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ))}
    </section>
  );
}
