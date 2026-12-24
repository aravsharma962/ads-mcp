"use client";

import { useEffect, useState } from "react";
import CopyButton from "@/components/actions/CopyButton";
import { send } from "@/components/creative/send";
import { Problem, field, primary, quiet } from "@/components/creative/ui";
import type { ItemKind, ItemView, JobResponse, JobView } from "@/lib/bulk/types";

const KIND: Record<ItemKind, string> = { image: "picture", campaign: "campaign", adset: "ad set", creative: "content of the ad", ad: "ad" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_ERRORS = 3, MAX_WAKES = 12;

type AdRow = { ad: ItemView; creative?: ItemView; image?: ItemView; state: string; why: string | null };
export function adRows(items: ItemView[]): AdRow[] {
  return items.filter((i) => i.kind === "ad").map((ad) => {
    const creative = items.find((i) => i.kind === "creative" && i.picture_no === ad.picture_no && i.text_no === ad.text_no);
    const image = items.find((i) => i.kind === "image" && i.picture_no === ad.picture_no);
    const parts = [ad, creative, image].filter((x): x is ItemView => !!x);
    const by = (s: ItemView["status"]) => (ad.status === "done" ? undefined : parts.find((p) => p.status === s));
    const state = ad.status === "done" ? "Off (paused)" : by("check") ? "Check Meta" : by("failed") ? "Not made" : ad.status === "cancelled" ? "Cancelled" : ad.status === "working" || creative?.status === "working" ? "Being made" : "Waiting";
    return { ad, creative, image, state, why: (by("check") ?? by("failed"))?.error ?? null };
  });
}

function headline(j: JobView): string {
  if (j.status === "running") return `${j.ads_done} of ${j.ads_total} ads made`;
  if (j.status === "done") return `All ${j.ads_total} ads are made and switched off`;
  return j.status === "cancelled" ? `Cancelled. ${j.ads_done} of ${j.ads_total} ads were made` : `Stopped. ${j.ads_done} of ${j.ads_total} ads were made`;
}

/** Progress and result of one run. While it is open the page asks the server for one step after another. */
export default function RunView({ clientId, first, isOwner, writes, onBack, onEdit, onCopy }: {
  clientId: string; first: JobView; isOwner: boolean; writes: boolean; onBack: () => void; onEdit: (j: JobView) => void; onCopy: (j: JobView) => void;
}) {
  const [job, setJob] = useState(first);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `/api/clients/${clientId}/bulk/${job.id}`;
  const going = job.status === "running" && isOwner && writes && !paused;

  useEffect(() => {
    if (!going) return;
    let alive = true;
    // Asking again is always safe: the server claims every step, and never sends a claimed one twice.
    (async () => {
      let errors = 0, wakes = 0;
      while (alive) {
        const r = await send<JobResponse>(`${url}/step`, "POST");
        if (!alive) return;
        if (!r.ok) {
          if (++errors >= MAX_ERRORS) { setErr(r.error); setPaused(true); return; }
          await sleep(4000);
          continue;
        }
        errors = 0;
        setJob(r.data.job); setNote(r.data.note ?? null);
        if (r.data.job.status !== "running") return;
        if (r.data.note && ++wakes >= MAX_WAKES) { setErr("The campaign builder does not answer. Nothing was lost. Try again in a few minutes."); setPaused(true); return; }
        if (r.data.wait) await sleep(r.data.note ? 8000 : 3000);
      }
    })();
    return () => { alive = false; };
  }, [going, url]);

  async function act(action: string, body?: unknown): Promise<JobView | null> {
    setBusy(true); setErr(null);
    const r = await send<JobResponse>(`${url}/${action}`, "POST", body);
    setBusy(false);
    if (!r.ok) { setErr(r.error); return null; }
    setJob(r.data.job); setNote(null);
    return r.data.job;
  }
  const rows = adRows(job.items);
  const setup = job.items.filter((i) => i.kind === "campaign" || i.kind === "adset");
  const pictures = job.items.filter((i) => i.kind === "image");
  const made = rows.filter((r) => r.ad.status === "done");
  const checks = job.items.filter((i) => i.status === "check");
  const table = ["Ad name\tAd ID\tState", ...made.map((r) => `${r.ad.name}\t${r.ad.meta_id}\tOff (paused)`)].join("\n");

  return (
    <div className="max-w-3xl space-y-6">
      <button type="button" className={quiet} onClick={onBack}>All runs</button>
      <div>
        <h2 className="text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">{headline(job)}</h2>
        <p className="mt-2 max-w-[58ch] text-[17px] text-gray-700">{job.name}. {made.length > 0 || job.campaign_id ? "Everything is switched off in Meta. Nothing is being spent by it." : "Nothing is being spent."}</p>
      </div>
      {job.status === "running" && (
        <div>
          <div role="progressbar" aria-label="Ads made" aria-valuemin={0} aria-valuemax={job.ads_total} aria-valuenow={job.ads_done} className="h-3 bg-gray-200">
            <div className="h-3 bg-black" style={{ width: `${job.ads_total ? (job.ads_done / job.ads_total) * 100 : 0}%` }} />
          </div>
          <p role="status" className="mt-2 text-gray-700">{note ?? (going ? "Working. If you close this page it pauses, and goes on when you open it again." : !isOwner ? "This run goes on while the agency owner has this page open." : !writes ? "Creating in Meta is switched off now, so this run is waiting." : "Paused.")}</p>
        </div>
      )}
      {job.stop_reason && <p role="alert" className="max-w-[58ch] rounded-md bg-over-soft p-4 text-over-ink">{job.stop_reason}</p>}
      <Problem text={err} />
      {isOwner && checks.map((i) => <CheckItem key={i.id} item={i} busy={busy} onSettle={(b) => act("settle", { item_id: i.id, ...b })} />)}
      {isOwner && (
        <div className="flex flex-wrap gap-2 empty:hidden">
          {job.status === "running" && paused && <button type="button" className={primary} onClick={() => { setErr(null); setPaused(false); }}>Continue</button>}
          {job.can_continue && <button type="button" className={primary} disabled={busy || !writes} onClick={() => { setPaused(false); void act("continue"); }}>{job.items.some((i) => i.status === "failed") ? "Try the failed parts again" : "Continue"}</button>}
          {job.can_reopen && <button type="button" className={quiet} disabled={busy} onClick={async () => { const j = await act("reopen"); if (j) onEdit(j); }}>Change the plan</button>}
          {(job.status === "running" || job.status === "stopped") && <button type="button" className={quiet} disabled={busy} onClick={() => act("cancel")}>Cancel the rest</button>}
          {job.status !== "running" && !job.can_reopen && <button type="button" className={quiet} onClick={() => onCopy(job)}>Copy to a new draft</button>}
        </div>
      )}
      {(job.status === "running" || job.status === "stopped") && isOwner && <p className="text-sm text-gray-600">Cancelling only stops what is left. It deletes nothing in Meta.</p>}

      <section aria-label="Campaign and pictures">
        <h3 className="text-lg font-semibold">Campaign and pictures</h3>
        <dl className="mt-2 border-t text-sm">
          {setup.map((i) => <Line key={i.id} label={i.kind === "campaign" ? "Campaign" : "Ad set"} item={i} />)}
          {pictures.map((i) => <Line key={i.id} label={i.name} item={i} />)}
        </dl>
      </section>
      <section aria-label="Ads">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">Ads</h3>
          {made.length > 0 && <CopyButton text={table} label="Copy names and IDs" />}
        </div>
        <table className="mt-2 w-full border-t text-left text-sm">
          <caption className="sr-only">Ads of this run</caption>
          <thead><tr className="border-b"><th scope="col" className="py-2 pr-3 font-semibold">Ad</th><th scope="col" className="w-28 py-2 font-semibold">State</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.ad.id} className="border-b align-top">
                <td className="min-w-0 break-words py-2.5 pr-3"><span className="block font-semibold">{r.ad.name}</span>
                  {r.ad.meta_id && <span className="block select-all text-gray-600">{r.ad.meta_id}</span>}
                  {r.why && <span className="block text-over-ink">{r.why}</span>}</td>
                <td className={`py-2.5 ${r.state === "Check Meta" || r.state === "Not made" ? "font-semibold text-over-ink" : ""}`}>{r.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {made.length > 0 && job.status !== "running" && (
        <section aria-label="Left to do" className="bg-gray-100 p-5">
          <h3 className="font-semibold">Left to do</h3>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm">
            <li>Open Meta Ads Manager and check the ads, the budget and the audience.</li>
            {job.plan.destination === "form" && <li>Send a test lead through the form.</li>}
            {job.plan.destination === "whatsapp" && <li>Check that a WhatsApp number is connected to the Page.</li>}
            {job.plan.destination === "website" && <li>Open the website link on a phone.</li>}
            <li>Turn on the campaign, the ad set and the ads you want there. Until then nothing is shown or spent.</li>
          </ol>
        </section>
      )}
    </div>
  );
}

const STATE: Record<ItemView["status"], string> = { pending: "Waiting", working: "Being made", done: "Made", failed: "Not made", check: "Check Meta", cancelled: "Cancelled" };
function Line({ label, item: i }: { label: string; item: ItemView }) {
  const text = i.kind === "image" ? (i.status === "done" ? "Sent to Meta" : STATE[i.status]) : i.reused ? "Was already there" : i.status === "done" ? "Off (paused)" : STATE[i.status];
  return (
    <div className="flex gap-4 border-b py-2.5"><dt className="w-20 shrink-0 font-semibold">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{i.kind !== "image" && i.name}{i.kind !== "image" && i.meta_id && <span className="block select-all text-gray-600">{i.meta_id}</span>}
        <span className={`block ${i.status === "failed" || i.status === "check" ? "text-over-ink" : "text-gray-600"}`}>{text}{i.error && `. ${i.error}`}</span></dd></div>
  );
}

/** A step without a clear answer. Only a person can settle it; nothing is sent by these buttons. */
function CheckItem({ item, busy, onSettle }: { item: ItemView; busy: boolean; onSettle: (b: { outcome: "there" | "not_there"; meta_id?: string }) => void }) {
  const [id, setId] = useState("");
  const what = KIND[item.kind], hidden = item.kind === "image" || item.kind === "creative";
  return (
    <section aria-label={`Check the ${what}`} className="max-w-xl space-y-3 bg-marker-soft p-4">
      <p><b>Check Meta: {item.name}.</b> {item.error ?? "No clear answer came back."} The app never sends it again by itself.</p>
      {hidden ? (
        <>
          <p>This is only the {what}. It shows nothing and costs nothing, so it is safe to send it once more.</p>
          <button type="button" className={`${quiet} bg-white`} disabled={busy} onClick={() => onSettle({ outcome: "not_there" })}>Allow one more try</button>
        </>
      ) : (
        <>
          <p>Look for the {what} with this name in Meta Ads Manager.</p>
          <label className="block text-sm font-semibold">If it is there, its ID (numbers)
            <input inputMode="numeric" className={`${field} bg-white`} value={id} onChange={(e) => setId(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${quiet} bg-white`} disabled={busy || !/^\d{5,30}$/.test(id.trim())} onClick={() => onSettle({ outcome: "there", meta_id: id.trim() })}>It is there</button>
            <button type="button" className={`${quiet} bg-white`} disabled={busy} onClick={() => onSettle({ outcome: "not_there" })}>It is not there</button>
          </div>
        </>
      )}
    </section>
  );
}
