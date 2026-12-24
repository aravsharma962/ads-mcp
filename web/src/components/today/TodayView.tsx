"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useApi } from "@/components/actions/useApi";
import type { DecisionResponse } from "@/lib/decisions/types";
import type { TodayAd, TodayResponse } from "@/lib/today/types";
import { shortMoney } from "./money";

/** The target sits at 40% of the scale, so the scale ends at 2.5 times the target. */
const SCALE = 2.5;
const LINE = `${100 / SCALE}%`;
const NUMBER = ["", "one", "two", "three"];

type Group = { key: string; title: string; ads: TodayAd[] };

/** Ads grouped by what to do about them, not by campaign. */
export function groupAds(ads: TodayAd[]): Group[] {
  const watch = (a: TodayAd) => a.action === "hold" && (a.target?.state === "warning" || a.target?.state === "no_tracking");
  const pick = (f: (a: TodayAd) => boolean) => ads.filter(f);
  const pause = pick((a) => a.action === "pause"), scale = pick((a) => a.action === "scale"), reduce = pick((a) => a.action === "reduce");
  const these = (n: number) => (n === 1 ? "this one" : `these ${NUMBER[n] ?? n}`);
  return [
    { key: "pause", title: `Pause ${these(pause.length)}`, ads: pause },
    { key: "scale", title: `Give ${these(scale.length)} more budget`, ads: scale },
    { key: "reduce", title: `Spend less on ${these(reduce.length)}`, ads: reduce },
    { key: "watch", title: "Keep an eye on", ads: pick(watch) },
    { key: "hold", title: "Leave alone", ads: pick((a) => a.action === "hold" && !watch(a)) },
  ].filter((g) => g.ads.length > 0);
}

/** Reasons are stored with currency codes ("INR 1,000"); on screen they match the rest of the page. */
const sentence = (w: string, currency: string) => {
  const t = currency === "INR" ? w.replace(/\bINR (?=\d)/g, "₹") : w;
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const plural = (n: number, noun: string) => `${n.toLocaleString("en-IN")} ${noun}${n === 1 ? "" : "s"}`;

function headline(d: TodayResponse): string {
  const m = (n: number) => shortMoney(n, d.currency);
  if (d.totals.cost === null) return `${m(d.totals.spend)} spent, no ${d.result_label}s yet.`;
  const now = `${m(d.totals.cost)} per ${d.result_label}.`;
  if (d.limit === null) return now;
  return `${now} ${d.roas_target !== null ? "Your target allows" : "You wanted"} ${m(d.limit)}.`;
}

function summary(d: TodayResponse): string | null {
  const m = (n: number) => shortMoney(n, d.currency);
  const bad = d.ads.filter((a) => a.action === "pause");
  if (bad.length === 0) return d.limit !== null && d.totals.cost !== null && d.totals.cost <= d.limit ? "You are within your target." : null;
  const spend = bad.reduce((s, a) => s + a.spend, 0), results = bad.reduce((s, a) => s + a.results, 0);
  const rest = d.totals.results - results;
  const first = `${bad.length === 1 ? "One ad" : `${["", "", "Two", "Three"][bad.length] || bad.length} ads`} took ${m(spend)} of your ${m(d.totals.spend)} and brought ${results} of ${plural(d.totals.results, d.result_label)}.`;
  return rest > 0 ? `${first} The rest are at ${m((d.totals.spend - spend) / rest)} per ${d.result_label}.` : first;
}

function barWidth(a: TodayAd, limit: number | null, max: number): string {
  const value = a.cost ?? (limit !== null ? a.target?.spend ?? a.spend : max);
  const full = limit !== null ? limit * SCALE : max;
  return `${Math.min(100, Math.max(1, full > 0 ? (value / full) * 100 : 1))}%`;
}

const TONE: Record<string, { bar: string; text: string }> = {
  pause: { bar: "bg-over", text: "text-over-ink" }, scale: { bar: "bg-under", text: "text-under-ink" },
  reduce: { bar: "bg-watch", text: "text-gray-900" }, watch: { bar: "bg-watch", text: "text-gray-900" }, hold: { bar: "bg-gray-400", text: "text-gray-900" },
};

const HEAD: Record<TodayAd["action"], string> = {
  pause: "Pause this ad", scale: "Raise its budget by 20%", reduce: "Lower its budget by 20%", hold: "Leave it as it is",
};

async function post(url: string, body: unknown): Promise<DecisionResponse> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Could not approve this. Try again in a moment.");
  return data;
}

export default function TodayView({ clientId, isOwner, note }: { clientId: string; isOwner: boolean; note?: React.ReactNode }) {
  const { data, error, loading } = useApi<TodayResponse>(`/api/clients/${clientId}/today`, "Could not load today's numbers.");
  const [picked, setPicked] = useState<string | null>(null);
  const [approved, setApproved] = useState<Record<string, true>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const base = `/clients/${clientId}`;

  if (loading && !data) return <p role="status" className="text-gray-600">Loading the last 7 days...</p>;
  if (error) return <p role="alert" className="max-w-xl rounded-md bg-over-soft p-4 text-over-ink">{error}</p>;
  if (!data) return null;
  if (!data.ad_account) {
    return (
      <div className="max-w-xl py-6">
        <h2 className="text-3xl font-bold">Connect an ad account to start</h2>
        <p className="mt-3 text-gray-700">Once it is connected, this page shows which ads to pause, which to raise and which to leave.</p>
        <Link href={`${base}/accounts`} className="mt-6 inline-block rounded-md bg-black px-5 py-3 font-semibold text-white hover:opacity-90">Connect an account</Link>
      </div>
    );
  }
  if (data.ads.length === 0) {
    return (
      <div className="max-w-xl py-6">
        <h2 className="text-3xl font-bold">No ads spent money in this period</h2>
        <p className="mt-3 text-gray-700">New ads appear here the day after they start spending.</p>
      </div>
    );
  }

  const m = (n: number) => shortMoney(n, data.currency);
  const groups = groupAds(data.ads);
  const ordered = groups.flatMap((g) => g.ads);
  const sel = ordered.find((a) => a.ad_id === picked) ?? ordered[0];
  const max = Math.max(...data.ads.map((a) => a.cost ?? 0), 1);
  const canApprove = sel.action !== "hold";
  const isApproved = !!approved[sel.ad_id] || (sel.decision !== null && sel.decision.status !== "pending");

  function choose(id: string) {
    setPicked(id); setErr(null);
    // On a phone the details sit below the list, so bring them into view.
    if (window.matchMedia?.("(max-width: 1023px)").matches) panel.current?.scrollIntoView?.({ block: "start" });
  }
  async function approve(ad: TodayAd) {
    setBusy(true); setErr(null);
    try {
      // The server works out the suggestion again and refuses if it no longer holds. Approval is tied to that exact proposal.
      const { decision } = await post(`/api/clients/${clientId}/recommendations/propose`, { ad_id: ad.ad_id, action: ad.action });
      if (decision.status === "pending") await post(`/api/clients/${clientId}/decisions/${decision.id}/approve`, { payload_hash: decision.payload_hash });
      setApproved((s) => ({ ...s, [ad.ad_id]: true }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not approve this. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  const text = summary(data);
  return (
    <div className="-mx-5 -my-6 lg:-mx-9 lg:flex">
      <div className="min-w-0 flex-1 px-5 py-7 lg:px-9">
        <h2 className="text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">{headline(data)}</h2>
        {text && <p className="mt-2 max-w-[58ch] text-pretty text-[17px] text-gray-700">{text}</p>}
        {note && <div className="mt-5 empty:hidden">{note}</div>}
        {data.limit === null && (
          <p className="mt-5 max-w-[58ch] bg-marker-soft p-4 text-gray-900">
            {data.roas_target !== null
              ? "No sales with a value are recorded yet, so ads cannot be compared with your ROAS target. "
              : `Set the most you want to pay per ${data.result_label}, and every ad is judged against it. `}
            <Link href={`${base}/targets`} className="font-semibold underline underline-offset-4">Set a target</Link>
          </p>
        )}
        <div className="mt-7">
          {data.limit !== null && (
            <div aria-hidden className="ad-row hidden px-3 text-[13px] text-gray-600 sm:grid">
              <span />
              <span className="relative block h-6">
                <span className="absolute left-0">{m(0)}</span>
                <span className="absolute -translate-x-1/2 whitespace-nowrap bg-marker px-2 py-0.5 font-semibold text-rail" style={{ left: LINE }}>Target {m(data.limit)}</span>
                <span className="absolute right-0 whitespace-nowrap">{m(data.limit * SCALE)}</span>
              </span>
              <span />
            </div>
          )}
          {groups.map((g) => (
            <section key={g.key} aria-label={g.title}>
              <div className="ad-row px-3">
                <h3 className="whitespace-nowrap pb-1.5 pt-4 font-semibold">{g.title}</h3>
                <span aria-hidden className="relative hidden sm:block">{data.limit !== null && <span className="absolute -bottom-px top-0 w-0.5 bg-rail" style={{ left: LINE }} />}</span>
                <span />
              </div>
              {g.ads.map((a) => {
                const tone = TONE[g.key];
                return (
                  <button key={a.ad_id} type="button" aria-pressed={a.ad_id === sel.ad_id} onClick={() => choose(a.ad_id)}
                    className={`ad-row w-full items-center border-t px-3 text-left hover:bg-gray-50 ${a.ad_id === sel.ad_id ? "bg-gray-100" : ""}`}>
                    <span className="min-w-0 py-2.5">
                      <span className="block truncate font-semibold">{a.name}</span>
                      <span className="block text-[13.5px] text-gray-600">{m(a.spend)} spent, {a.results === 0 ? `no ${data.result_label}s` : plural(a.results, a.chats ? "chat" : data.result_label)}</span>
                    </span>
                    <span aria-hidden className="ad-lane relative block h-9 sm:h-16">
                      <span className={`absolute left-0 top-1/2 h-4 -translate-y-1/2 ${tone.bar}`} style={{ width: barWidth(a, data.limit, max) }} />
                      {data.limit !== null && <span className="absolute -bottom-px top-0 w-0.5 bg-rail" style={{ left: LINE }} />}
                    </span>
                    <span className={`text-right text-[17px] font-semibold ${tone.text}`}>{a.cost === null ? `No ${data.result_label}s` : m(a.cost)}</span>
                  </button>
                );
              })}
            </section>
          ))}
          {data.idle_ads > 0 && <div className="border-t px-3 pt-3 text-sm text-gray-600">{plural(data.idle_ads, "ad")} did not spend in this period.</div>}
        </div>
      </div>
      <aside ref={panel} aria-label="Selected ad" className="scroll-mt-4 bg-gray-100 px-5 py-8 lg:min-h-[calc(100vh-6.7rem)] lg:w-[340px] lg:shrink-0 lg:px-8">
        <div aria-live="polite">
          <p className="break-words text-gray-700">{sel.name}</p>
          <h2 className="mt-1 text-balance text-[27px] font-bold leading-tight tracking-tight">{HEAD[sel.action]}</h2>
          {sel.why.map((w, i) => <p key={i} className="mt-3 text-pretty text-base leading-relaxed">{sentence(w, data.currency)}</p>)}
        </div>
        <dl className="mt-6 border-t border-gray-300">
          {[["Spent", m(sel.spend)], [sel.chats ? "Chats started" : `${data.result_label[0].toUpperCase()}${data.result_label.slice(1)}s`, sel.results.toLocaleString("en-IN")], ["Times each person saw it", sel.frequency === null ? "Not known" : sel.frequency.toFixed(1)]].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 border-b border-gray-300 py-2.5"><dt>{k}</dt><dd className="font-semibold">{v}</dd></div>
          ))}
        </dl>
        {err && <p role="alert" className="mt-5 rounded-md bg-over-soft p-3 text-sm text-over-ink">{err}</p>}
        <div className="mt-6">
          {sel.decision?.check_meta && (
            <p role="status">
              <span className="block font-semibold">Check Meta</span>
              <span className="mt-1 block text-gray-700">A change to this ad started but never reported back. Look in Ads Manager, then settle it in Approvals.</span>
              <Link href={`${base}/approvals`} className="mt-3 inline-block font-semibold underline underline-offset-4">Open Approvals</Link>
            </p>
          )}
          {canApprove && isApproved && !sel.decision?.check_meta && (
            <p role="status">
              <span className="block font-semibold">Approved</span>
              <span className="mt-1 block text-gray-700">
                {data.demo ? "One step left: run it from Approvals. This is the demo client, so nothing is sent to Meta." : data.writes_enabled ? "One step left: run it from Approvals." : "It waits in Approvals. Changes in Meta are switched off, so nothing happens to your ads yet."}
              </span>
              <Link href={`${base}/approvals`} className="mt-3 inline-block font-semibold underline underline-offset-4">Open Approvals</Link>
            </p>
          )}
          {canApprove && !isApproved && (isOwner ? (
            <>
              <button type="button" disabled={busy} onClick={() => approve(sel)} className="min-h-[50px] w-full rounded-md bg-black font-semibold text-white hover:opacity-90 disabled:opacity-60">
                {busy ? "Approving..." : sel.action === "pause" ? "Approve pause" : sel.action === "reduce" ? "Approve 20% cut" : "Approve 20% raise"}
              </button>
              <p className="mt-3 text-sm text-gray-700">{sel.action === "pause" ? "You can resume it later." : sel.action === "reduce" ? "The cut applies to the whole ad set, or to the campaign if that is where the budget is. The next change opens after 3 days." : "The next raise opens after 3 days, so you can see the effect first."}</p>
            </>
          ) : <p className="text-sm text-gray-700">Only the agency owner can approve this.</p>)}
        </div>
      </aside>
    </div>
  );
}
