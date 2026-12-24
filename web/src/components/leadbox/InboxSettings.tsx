"use client";

import { useState, type FormEvent } from "react";
import { messageOf, send } from "@/components/reports/send";
import { CSV_MAX_ROWS, KEEP_DAYS, type InboxResponse } from "@/lib/leadbox/types";

/** Owner only: how long leads are kept, sharing results with Meta, download, delete everything. */
export default function InboxSettings({ clientId, data, total, onChanged }: { clientId: string; data: InboxResponse; total: number; onChanged: () => void }) {
  const base = `/api/clients/${clientId}/inbox`;
  const [days, setDays] = useState(String(data.settings.keep_days));
  const [share, setShare] = useState(data.settings.share_with_meta);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(work: () => Promise<string>) {
    setBusy(true); setMsg(null);
    try { const text = await work(); setMsg({ ok: true, text }); onChanged(); } catch (e) { setMsg({ ok: false, text: messageOf(e) }); } finally { setBusy(false); }
  }
  function save(e: FormEvent) {
    e.preventDefault();
    const n = Number(days);
    if (!/^\d+$/.test(days.trim()) || n < KEEP_DAYS.min || n > KEEP_DAYS.max) { setMsg({ ok: false, text: `Enter a number of days from ${KEEP_DAYS.min} to ${KEEP_DAYS.max}.` }); return; }
    void run(async () => { await send("PUT", `${base}/settings`, { keep_days: n, share_with_meta: share, people_agreed: share }); return "Saved."; });
  }
  const removeAll = () => run(async () => {
    let deleted = 0;
    for (let more = true; more;) { const r = await send<{ deleted: number; more: boolean }>("DELETE", base, { delete_all: true }); deleted += r.deleted; more = r.more; }
    setAsking(false);
    return `${deleted} ${deleted === 1 ? "lead" : "leads"} deleted. New leads still come in from the forms you follow.`;
  });

  return (
    <section aria-label="Lead settings">
      <h3 className="text-lg font-semibold">Keeping leads</h3>
      <form onSubmit={save} className="mt-3 space-y-4">
        <div>
          <label htmlFor="keep-days" className="block text-sm font-semibold">Delete leads after this many days</label>
          <input id="keep-days" inputMode="numeric" autoComplete="off" aria-describedby="keep-help" value={days} onChange={(e) => setDays(e.target.value)} className="mt-1 min-h-[44px] w-28 rounded-md border px-3 text-base" />
          <p id="keep-help" className="mt-1 text-sm text-gray-600">From {KEEP_DAYS.min} to {KEEP_DAYS.max}. Counted from the day the person filled the form.</p>
        </div>
        <label className="flex max-w-[65ch] items-start gap-3">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
          <span>Tell Meta which leads were good. I confirm that people on these forms agreed to this.
            <span className="mt-1 block text-sm text-gray-600">Only Meta&apos;s own lead id, the stage and its time are sent. It also needs to be switched on under Results, Revenue.</span></span>
        </label>
        <button type="submit" disabled={busy} className="min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60">Save settings</button>
      </form>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-4 p-3 ${msg.ok ? "bg-gray-100" : "rounded-md bg-over-soft text-over-ink"}`}>{msg.text}</p>}
      {total > 0 && (
        <div className="mt-8 border-t pt-5">
          <p className="text-gray-700">The download has names and phone numbers in it, so keep the file safe.{total > CSV_MAX_ROWS ? ` It holds the newest ${CSV_MAX_ROWS.toLocaleString("en-IN")} leads.` : ""}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <a href={`${base}/export`} download className="inline-flex min-h-[44px] items-center rounded-md border px-4 font-semibold hover:bg-gray-50">Download leads (CSV)</a>
            {asking ? (
              <>
                <button type="button" disabled={busy} onClick={removeAll} className="min-h-[44px] rounded-md border px-4 font-semibold text-over-ink disabled:opacity-60">{busy ? "Deleting..." : `Delete all ${total} for good`}</button>
                <button type="button" disabled={busy} onClick={() => setAsking(false)} className="min-h-[44px] underline underline-offset-4">Keep them</button>
              </>
            ) : <button type="button" onClick={() => setAsking(true)} className="min-h-[44px] px-1 text-over-ink underline underline-offset-4">Delete all leads</button>}
          </div>
          {asking && <p className="mt-2 text-sm text-gray-700">This removes every lead of this client from this app, with the results counted from them. Meta keeps its own copy.</p>}
        </div>
      )}
    </section>
  );
}
