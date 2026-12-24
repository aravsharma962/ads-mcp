"use client";

import { useState, type FormEvent } from "react";
import { useApi } from "../actions/useApi";
import type { FeedbackReason, FeedbackResponse, SendSummary } from "@/lib/revenue/types";

const SKIPPED: Partial<Record<FeedbackReason, string>> = {
  no_lead_id: "No Meta lead id (the lead did not come from an instant form, or ENTYLO did not send the id)",
  no_consent: "The person did not agree",
  consent_withdrawn: "The person changed their mind",
  too_old: "Older than 7 days, which Meta does not accept",
  already_sent: "Sent before",
};
const PROBLEM: Partial<Record<FeedbackReason, string>> = {
  platform_off: "Sending is not switched on for this platform yet.",
  not_on: "This is switched off for this client.",
  no_account: "The ad account is no longer connected to this client. Switch this off and set it up again.",
  wrong_dataset: "That dataset does not belong to the connected ad account. Check the dataset id in Meta Events Manager.",
  no_permission: "Meta says the connected access token may not send to this dataset. Give it access to the dataset in Meta Business settings.",
  meta_busy: "Meta could not take events just now. They will be tried again.",
  no_answer: "Meta did not confirm the last event. It will be tried again and will not be counted twice.",
};

export default function MetaFeedbackPanel({ clientId }: { clientId: string }) {
  const base = `/api/clients/${clientId}/revenue/meta`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<FeedbackResponse>(base, "Could not load this section.", reload);
  const [dataset, setDataset] = useState<string | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function request<T>(url: string, method: string, body?: unknown): Promise<T | null> {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error ?? "That did not work. Try again in a moment.");
      setReload((n) => n + 1);
      return out as T;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "That did not work. Try again in a moment." });
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function turnOn(e: FormEvent) {
    e.preventDefault();
    const id = (dataset ?? data?.dataset_id ?? "").trim();
    if (!/^\d{5,30}$/.test(id)) { setMsg({ ok: false, text: "Enter the dataset id. It has numbers only." }); return; }
    if (!agreed) { setMsg({ ok: false, text: "Confirm that people agreed before turning this on." }); return; }
    if (await request(base, "PUT", { enabled: true, dataset_id: id, external_id: chosen, people_agreed: true })) { setAgreed(false); setMsg({ ok: true, text: "Turned on. New results from ENTYLO will be queued from now." }); }
  }
  async function sendNow() {
    const r = await request<SendSummary>(`${base}/send`, "POST");
    if (!r) return;
    const text = `${r.sent} sent${r.left > 0 ? `, ${r.left} still waiting` : ""}${r.failed > 0 ? `, ${r.failed} not accepted` : ""}.`;
    setMsg({ ok: !r.problem, text: r.problem ? `${text} ${PROBLEM[r.problem] ?? ""}`.trim() : text });
  }

  const chosen = account ?? (data?.external_id && data.accounts.includes(data.external_id) ? data.external_id : data?.accounts[0] ?? "");
  const skipped = data ? (Object.entries(data.counts.skipped) as [FeedbackReason, number][]) : [];
  const skippedTotal = skipped.reduce((s, [, n]) => s + n, 0);
  return (
    <section aria-label="Tell Meta which leads were good" className="max-w-3xl space-y-4">
      <div>
        <h2 className="text-xl font-bold">Tell Meta which leads were good</h2>
        <p className="mt-1 text-gray-700">When ENTYLO marks a lead as qualified, booked or sold, Meta can be told, so it can look for more people like them. Only Meta&apos;s own lead id, the stage and its time are sent. Phone numbers, emails, names and sale amounts are never sent.</p>
      </div>
      {loading && !data && <p role="status" className="text-gray-600">Loading...</p>}
      {error && <p role="alert" className="rounded-md bg-over-soft p-4 text-over-ink">{error}</p>}
      {data && (!data.available ? (
        <p role="status" className="bg-gray-100 p-4">This is not set up yet. The platform admin needs to run database update 014 first.</p>
      ) : data.demo ? (
        <p role="status" className="bg-gray-100 p-4">This is a demo client, so nothing can be sent to Meta.</p>
      ) : (
        <>
          <div>
            <h3 className="font-semibold">What you need</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-gray-700">
              <li>Leads from Meta instant forms only. Website and WhatsApp leads cannot be sent this way.</li>
              <li>About 200 leads a month or more, so Meta has enough to learn from.</li>
              <li>The good stage should happen within 28 days of the lead, and reach us within 7 days of happening.</li>
              <li>ENTYLO must send the Meta lead id with every event. See the example in Connect ENTYLO above.</li>
              <li>For clinics and other health businesses, check Meta&apos;s health advertising rules first.</li>
            </ul>
          </div>
          {!data.platform_on && <p role="status" className="bg-marker-soft p-4 text-gray-900">Sending is not switched on for this platform yet. You can set this up, but nothing leaves this app until the platform admin switches it on. Events older than 7 days by then are not sent.</p>}
          <p>Status: <b>{data.enabled ? "On" : "Off"}</b></p>
          {data.enabled ? (
            <>
              <p className="break-words text-gray-700">Dataset {data.dataset_id}, ad account {data.external_id}</p>
              <dl className="max-w-sm border-t">
                {([["Sent", data.counts.sent], ["Waiting", data.counts.waiting], ["Not accepted by Meta", data.counts.failed], ["Skipped", skippedTotal]] as const).map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 border-b py-2"><dt>{k}</dt><dd className="font-semibold">{v}</dd></div>
                ))}
              </dl>
              {skippedTotal > 0 && (
                <div>
                  <h3 className="font-semibold">Why some were skipped</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-gray-700">{skipped.map(([r, n]) => <li key={r}>{SKIPPED[r] ?? "Other"}: {n}</li>)}</ul>
                </div>
              )}
              {data.counts.last_problem && PROBLEM[data.counts.last_problem] && !msg && <p role="status" className="bg-marker-soft p-4">{PROBLEM[data.counts.last_problem]}</p>}
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={sendNow} disabled={busy || !data.platform_on || data.counts.waiting === 0} className="rounded-md bg-black px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Working..." : "Send now"}</button>
                <button type="button" onClick={() => request(base, "PUT", { enabled: false })} disabled={busy} className="rounded-md border px-4 py-2 disabled:opacity-50">Turn off</button>
              </div>
            </>
          ) : data.accounts.length === 0 ? (
            <p className="bg-gray-100 p-4">Connect this client&apos;s ad account first.</p>
          ) : (
            <form onSubmit={turnOn} className="space-y-4">
              <div>
                <label htmlFor="meta-dataset" className="block font-medium">Dataset id</label>
                <p id="meta-dataset-help" className="text-sm text-gray-600">In Meta Events Manager, open the dataset and copy the number under its name. An older pixel id is the same thing.</p>
                <input id="meta-dataset" aria-describedby="meta-dataset-help" inputMode="numeric" autoComplete="off" value={dataset ?? data.dataset_id ?? ""} onChange={(e) => setDataset(e.target.value)} className="mt-1 w-full max-w-xs rounded border px-3 py-2" />
              </div>
              {data.accounts.length > 1 && (
                <div>
                  <label htmlFor="meta-account" className="block font-medium">Ad account</label>
                  <select id="meta-account" value={chosen} onChange={(e) => setAccount(e.target.value)} className="mt-1 rounded border px-3 py-2">
                    {data.accounts.map((a) => <option key={a} value={a}>{a}</option>)}
                  </select>
                </div>
              )}
              <label className="flex max-w-[60ch] items-start gap-3">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
                <span>ENTYLO sends consent as true only for people who agreed that their lead result may be shared with Meta.</span>
              </label>
              <button type="submit" disabled={busy} className="rounded-md bg-black px-4 py-2 font-semibold text-white disabled:opacity-50">{busy ? "Working..." : "Turn on"}</button>
            </form>
          )}
          {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "bg-gray-100 p-3" : "rounded-md bg-over-soft p-3 text-over-ink"}>{msg.text}</p>}
        </>
      ))}
    </section>
  );
}
