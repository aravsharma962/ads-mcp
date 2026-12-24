"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf, send } from "@/components/reports/send";
import { INBOX_STATUSES, STATUS_LABEL, type InboxResponse, type InboxRow, type InboxStatus, type SyncResponse } from "@/lib/leadbox/types";
import FormsSetup, { PROBLEM_TEXT } from "./FormsSetup";
import InboxSettings from "./InboxSettings";
import KeySetup from "./KeySetup";
import LeadItem from "./LeadItem";
import { leadTime } from "./time";

const MAX_ROUNDS = 30;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Looks only at the leads already on the screen, so nothing a person typed goes into a web address. */
export function matches(r: InboxRow, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, "");
  const words = [r.contact?.name, r.contact?.email, r.contact?.phone, r.note, r.form, r.ad, ...(r.contact?.answers.map((a) => a.answer) ?? [])];
  return words.some((w) => w?.toLowerCase().includes(q)) || (digits.length >= 4 && digits.length === q.replace(/[\s+()-]/g, "").length && !!r.contact?.dial?.includes(digits));
}

export default function InboxView({ clientId }: { clientId: string }) {
  const base = `/api/clients/${clientId}/inbox`;
  const [data, setData] = useState<InboxResponse | null>(null);
  const [status, setStatus] = useState<InboxStatus | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const turn = useRef(0);
  const checked = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async (want: InboxStatus | null, offset = 0) => {
    const mine = ++turn.current;
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${base}?offset=${offset}${want ? `&status=${want}` : ""}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : "Could not load the leads. Try again in a moment.");
      if (mine !== turn.current) return;
      const next = body as InboxResponse;
      setData((old) => {
        if (offset === 0 || !old) return next;
        const seen = new Set(old.rows.map((r) => r.id));       // new leads push older ones down, so a page can repeat some
        return { ...next, rows: [...old.rows, ...next.rows.filter((r) => !seen.has(r.id))] };
      });
    } catch (e) {
      if (mine === turn.current) setError(e instanceof TypeError ? "No connection. Check your internet and try again." : messageOf(e));
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, [base]);
  useEffect(() => { void load(status); }, [load, status]);

  const sync = useCallback(async (quiet: boolean) => {
    setSyncing(true); setMsg(null); setError(null);
    let added = 0;
    try {
      let more = true;
      for (let i = 0; more && i < MAX_ROUNDS && alive.current; i++) {
        const r = await send<SyncResponse>("POST", `${base}/sync`, { start: i === 0 }, "Could not get new leads. Try again in a moment.");
        added += r.added; more = r.more;
        if (more && alive.current) setMsg(`${count(added, "new lead")} so far. Still reading...`);
      }
      if (!alive.current) return;
      setMsg(added > 0 ? `${count(added, "new lead")} added.` : quiet ? null : "No new leads.");
      await load(status);
    } catch (e) {
      if (alive.current) { setMsg(null); setError(messageOf(e)); }
    } finally {
      if (alive.current) setSyncing(false);
    }
  }, [base, load, status]);

  // Opening the inbox reads new leads by itself once, so it is useful even before the schedule is set up.
  useEffect(() => {
    if (!data || checked.current) return;
    checked.current = true;
    if (data.state === "ready" && data.due && data.can_edit && !data.demo) void sync(true);
  }, [data, sync]);

  const change = (id: string, patch: Partial<InboxRow> | null) => setData((d) => {
    if (!d) return d;
    const old = d.rows.find((r) => r.id === id);
    if (!old) return d;
    const counts = { ...d.counts };
    if (patch === null || (patch.status && patch.status !== old.status)) {
      counts[old.status] = Math.max(0, counts[old.status] - 1);
      if (patch?.status) counts[patch.status]++;
    }
    return { ...d, counts, rows: patch === null ? d.rows.filter((r) => r.id !== id) : d.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) };
  });

  if (!data) return error ? (
    <div role="alert" className="max-w-xl rounded-md bg-over-soft p-4 text-over-ink">
      <p>{error}</p>
      <button type="button" onClick={() => load(status)} className="mt-3 min-h-[44px] rounded-md border bg-white px-4 font-semibold">Try again</button>
    </div>
  ) : <p role="status" className="text-gray-600">Loading leads...</p>;
  if (data.state === "no_table") return <p role="status" className="max-w-xl bg-gray-100 p-4">The lead inbox is not set up yet. The platform admin needs to run database update 021_lead_inbox.sql in Supabase first.</p>;
  if (data.state !== "ready") return <KeySetup bad={data.state === "bad_key"} isOwner={data.is_owner} />;

  const total = INBOX_STATUSES.reduce((n, s) => n + data.counts[s], 0);
  const rows = data.rows.filter((r) => matches(r, search));
  const following = data.forms.length > 0 || data.demo;
  const last = data.forms.map((f) => f.last_sync_at).filter((t): t is string => !!t).sort().at(-1);
  const problems = [...new Set(data.forms.map((f) => f.problem).filter((p) => p !== null))];
  return (
    <div className="max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Leads from Meta forms</h2>
          {last && <p className="mt-1 text-sm text-gray-600">Last checked {leadTime(last, data.timezone)}</p>}
        </div>
        {data.can_edit && following && (
          <button type="button" disabled={syncing || data.demo} onClick={() => sync(false)} className="min-h-[48px] w-full rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60 sm:w-auto">
            {syncing ? "Getting leads..." : "Get new leads"}
          </button>
        )}
      </div>

      {msg && <p role="status" className="mt-4 bg-gray-100 p-3">{msg}</p>}
      {error && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{error}</p>}
      {problems.map((p) => <p key={p} role="status" className="mt-4 bg-marker-soft p-3 text-gray-900">{PROBLEM_TEXT[p]}</p>)}
      {data.demo && <p className="mt-4 text-gray-700">These people are made up and their numbers do not work. Changes here are not saved.</p>}
      {!data.can_edit && <p className="mt-4 bg-gray-100 p-3">Names and phone numbers are shown only to the agency owner and managers.</p>}
      {data.results === "entylo_no_id" && data.can_edit && (
        <p className="mt-4 bg-marker-soft p-3 text-gray-900">ENTYLO already reports results for this client, but without Meta&apos;s lead id. To avoid counting people twice, statuses set here are not added to cost per qualified lead. Ask ENTYLO to send meta_lead_id with every event.</p>
      )}

      {!following && (
        <div className="mt-6 bg-gray-100 p-4 sm:p-5">
          <p className="font-semibold">No lead form is followed yet</p>
          <p className="mt-1 text-gray-700">{data.is_owner ? "Choose the forms below. Their leads then appear here, newest first, ready to call." : "Ask the agency owner to choose which lead forms to follow."}</p>
        </div>
      )}
      {!following && data.is_owner && <FormsSetup clientId={clientId} data={data} onSaved={() => sync(false)} onChanged={() => load(status)} />}

      {(following || total > 0) && (
        <>
          <div role="group" aria-label="Show leads by status" className="mt-6 flex flex-wrap gap-2">
            {([null, ...INBOX_STATUSES] as const).map((s) => (
              <button key={s ?? "all"} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
                className={`min-h-[44px] rounded-md border px-3 ${status === s ? "border-rail bg-gray-100 font-semibold" : "hover:bg-gray-50"}`}>
                {s ? STATUS_LABEL[s] : "All"} <span className="text-gray-600">{s ? data.counts[s] : total}</span>
              </button>
            ))}
          </div>
          {data.can_edit && data.rows.length > 0 && (
            <div className="mt-4">
              <label htmlFor="inbox-search" className="block text-sm font-semibold">Search the leads shown below</label>
              <input id="inbox-search" type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} className="mt-1 min-h-[44px] w-full rounded-md border px-3 text-base sm:max-w-sm" />
            </div>
          )}
          {rows.length > 0 ? (
            <ul aria-label="Leads" aria-busy={loading} className={`mt-5 border-t ${loading ? "opacity-60" : ""}`}>
              {rows.map((r) => <LeadItem key={r.id} base={base} row={r} currency={data.currency} timezone={data.timezone} canEdit={data.can_edit} isOwner={data.is_owner} demo={data.demo} onChange={(p) => change(r.id, p)} />)}
            </ul>
          ) : (
            <p role="status" className="mt-5 border-t py-5 text-gray-700">
              {loading ? "Loading leads..." : search && data.rows.length > 0 ? "None of the leads shown match your search. Clear it, or show more leads first."
                : status ? `No lead is marked ${STATUS_LABEL[status]}.`
                  : data.can_edit ? "No leads yet. New ones appear here soon after someone fills a followed form." : "No leads yet."}
            </p>
          )}
          {data.next !== null && (
            <button type="button" disabled={loading} onClick={() => load(status, data.next!)} className="mt-5 min-h-[48px] w-full rounded-md border px-5 font-semibold hover:bg-gray-50 disabled:opacity-60 sm:w-auto">{loading ? "Loading..." : "Show more leads"}</button>
          )}
        </>
      )}

      {data.is_owner && !data.demo && (
        <div className="mt-14 space-y-12 border-t pt-10">
          {following && <FormsSetup clientId={clientId} data={data} onSaved={() => sync(false)} onChanged={() => load(status)} />}
          <InboxSettings clientId={clientId} data={data} total={total} onChanged={() => load(status)} />
        </div>
      )}
    </div>
  );
}
