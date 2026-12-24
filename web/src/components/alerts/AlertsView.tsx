"use client";

import Link from "next/link";
import { useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { useCheck } from "@/components/overview/useCheck";
import { messageOf, send } from "@/components/reports/send";
import { EMPTY_RULE, MAX_RULES, needsTarget, ruleSentence, sameRule, starters, type Rule, type RuleInput } from "@/lib/alerts/rules";
import type { AlertItem, AlertsResponse } from "@/lib/alerts/types";
import { ago } from "@/lib/overview/ago";
import { PROBLEM_TEXT } from "@/lib/overview/types";
import RuleForm from "./RuleForm";

const BUTTON = "min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60";
const LINK = "min-h-[40px] underline underline-offset-4 disabled:opacity-60";
const CLOSED: Record<string, string> = { condition: "Closed by itself: this is no longer the case.", user: "Closed by hand.", rule: "Closed because the rule was changed, switched off or deleted.", newer: "Replaced by a newer alert." };

function Item({ a, base, canEdit, busy, onSet }: { a: AlertItem; base: string; canEdit: boolean; busy: boolean; onSet: (id: string, status: "seen" | "closed") => void }) {
  const name = a.whole_account ? "Whole account" : a.ad_name || "Ad without a name";
  return (
    <li className="border-b py-4">
      <h3 className={`break-words ${a.status === "open" ? "font-semibold" : ""}`}>{name}{a.status === "open" && <span className="ml-2 rounded bg-marker-soft px-2 py-0.5 text-xs font-normal">New</span>}</h3>
      <p className="mt-1">{a.text}</p>
      {a.proposal === "sent" && a.status !== "closed" && <p className="mt-1">A pause is proposed. <Link href={`${base}/approvals`} className="font-semibold underline underline-offset-4">Open Approvals</Link></p>}
      {a.proposal === "not_sent" && a.proposal_note && <p className="mt-1 text-gray-700">{a.proposal_note}</p>}
      <p className="mt-1 text-sm text-gray-600">{ago(a.created_at, Date.now())}{a.status === "closed" && a.closed_by ? `. ${CLOSED[a.closed_by] ?? ""}` : ""}</p>
      {canEdit && a.status !== "closed" && (
        <div className="mt-2 flex flex-wrap gap-4 text-sm">
          {a.status === "open" && <button type="button" disabled={busy} onClick={() => onSet(a.id, "seen")} aria-label={`Mark as seen: ${name}`} className={LINK}>Mark as seen</button>}
          <button type="button" disabled={busy} onClick={() => onSet(a.id, "closed")} aria-label={`Close: ${name}`} className={LINK}>Close for today</button>
        </div>
      )}
    </li>
  );
}

/** What needs a look, and the rules that decide it. */
export default function AlertsView({ clientId }: { clientId: string }) {
  const url = `/api/clients/${clientId}/alerts`, base = `/clients/${clientId}`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<AlertsResponse>(url, "Could not load the alerts.", reload);
  const again = () => setReload((n) => n + 1);
  const { busy: checking, message, check } = useCheck(clientId, again);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  async function run(work: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await work(); setEditing(null); setDeleting(null); again(); } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  const save = (id: string | null, r: RuleInput) => run(() => (id ? send("PUT", `${url}/rules/${id}`, r) : send("POST", `${url}/rules`, r)));
  const body = ({ id: _id, ...r }: Rule): RuleInput => r;

  if (loading && !data) return <p role="status" className="text-gray-600">Loading alerts...</p>;
  if (error && !data) return <p role="alert" className="max-w-xl rounded-md bg-over-soft p-4 text-over-ink">{error}</p>;
  if (!data) return null;
  if (!data.set_up) return <div className="max-w-xl"><h2 className="text-2xl font-bold tracking-tight">Alerts</h2><p role="status" className="mt-4 bg-marker-soft p-4">{data.message}</p></div>;

  const live = data.alerts.filter((a) => a.status !== "closed"), closed = data.alerts.filter((a) => a.status === "closed");
  const fresh = live.filter((a) => a.status === "open").length;
  const unused = starters(data.has_target).filter((s) => !data.rules.some((r) => sameRule(r, s.rule)));
  const full = data.rules.length >= MAX_RULES;
  const form = { noun: data.noun, currency: data.currency, hasTarget: data.has_target, busy, error: err, onCancel: () => { setEditing(null); setErr(null); } };
  const set = (id: string, status: "seen" | "closed") => run(() => send("PUT", `${url}/${id}`, { status }));

  return (
    <div className="max-w-3xl space-y-14">
      <section aria-label="Alerts">
        <h2 className="text-3xl font-bold tracking-tight">{fresh === 0 ? "No new alerts" : `${fresh} new ${fresh === 1 ? "alert" : "alerts"}`}</h2>
        <p className="mt-2 text-gray-700">{data.checked_at ? `Last checked ${ago(data.checked_at, Date.now())}.` : "Not checked yet."} {data.schedule_ready ? "Checked about once an hour." : "Alerts are checked by themselves once the schedule is set up on this platform. Until then, use \"Check now\"."}</p>
        {data.problem && <p role="status" className="mt-3 bg-over-soft p-4 text-over-ink">{PROBLEM_TEXT[data.problem]} Alerts stay as they were until the numbers can be read again.</p>}
        {data.can_edit && (
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" disabled={checking} onClick={check} className={BUTTON}>{checking ? "Checking..." : "Check now"}</button>
            {fresh > 1 && <button type="button" disabled={busy} onClick={() => run(() => send("POST", `${url}/seen`))} className={LINK}>Mark all as seen</button>}
          </div>
        )}
        {message && <p role={message.ok ? "status" : "alert"} className={`mt-3 ${message.ok ? "" : "rounded-md bg-over-soft p-3 text-over-ink"}`}>{message.text}</p>}
        {err && editing === null && <p role="alert" className="mt-3 rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
        {live.length === 0
          ? <p className="mt-6 border-t pt-4 text-gray-700">{data.rules.length === 0 ? "Add a rule below, and what it finds is listed here." : "Nothing matches your rules right now."}</p>
          : <ul className="mt-6 border-t">{live.map((a) => <Item key={a.id} a={a} base={base} canEdit={data.can_edit} busy={busy} onSet={set} />)}</ul>}
        {closed.length > 0 && (
          <details className="mt-5">
            <summary className="cursor-pointer font-semibold">Closed lately</summary>
            <ul className="mt-3 border-t">{closed.map((a) => <Item key={a.id} a={a} base={base} canEdit={false} busy={busy} onSet={set} />)}</ul>
          </details>
        )}
        {data.is_owner && <p className="mt-5 text-gray-700">{data.demo ? "Alerts of the demo client stay in the app." : <Link href="/settings/alerts" className="font-semibold underline underline-offset-4">Get alerts on your phone</Link>}</p>}
      </section>

      <section aria-label="Rules">
        <h2 className="text-2xl font-bold tracking-tight">Rules</h2>
        <p className="mt-1 text-gray-700">Rules only tell you something. They never change your ads. Days follow the client&apos;s time zone ({data.timezone.replace(/_/g, " ")}).</p>
        {data.rules.length === 0 && <p className="mt-4 text-gray-700">{data.can_edit ? "No rules yet. Add a ready-made one, or write your own." : "No rules yet. An owner or manager can add them."}</p>}
        {data.rules.length > 0 && (
          <ul className="mt-5 border-t">
            {data.rules.map((r) => (
              <li key={r.id} className="border-b py-4">
                {editing === r.id ? <RuleForm {...form} initial={body(r)} onSave={(x) => save(r.id, x)} /> : (
                  <>
                    <p className={r.enabled ? "" : "text-gray-600"}>{ruleSentence(r, data.noun, data.currency)}{!r.enabled && <span className="font-semibold"> Switched off.</span>}</p>
                    {r.enabled && needsTarget(r) && !data.has_target && <p className="mt-1 text-gray-700">Waiting: this client has no target yet. <Link href={`${base}/targets`} className="font-semibold underline underline-offset-4">Set a target</Link></p>}
                    {data.can_edit && (deleting === r.id ? (
                      <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                        <span>Delete this rule? Its alerts are closed.</span>
                        <button type="button" disabled={busy} onClick={() => run(() => send("DELETE", `${url}/rules/${r.id}`))} className={`${LINK} font-semibold text-over-ink`}>Yes, delete</button>
                        <button type="button" disabled={busy} onClick={() => setDeleting(null)} className={LINK}>Keep it</button>
                      </div>
                    ) : (
                      <div className="mt-2 flex flex-wrap gap-4 text-sm">
                        <button type="button" disabled={busy} onClick={() => { setErr(null); setEditing(r.id); }} className={LINK}>Edit</button>
                        <button type="button" disabled={busy} onClick={() => save(r.id, { ...body(r), enabled: !r.enabled })} className={LINK}>{r.enabled ? "Switch off" : "Switch on"}</button>
                        <button type="button" disabled={busy} onClick={() => setDeleting(r.id)} className={LINK}>Delete</button>
                      </div>
                    ))}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {data.can_edit && (
          <>
            <div className="mt-6">
              {editing === "new" ? <RuleForm {...form} initial={data.has_target ? EMPTY_RULE : { ...EMPTY_RULE, unit: "number", value: 500 }} onSave={(x) => save(null, x)} />
                : full ? <p className="text-gray-700">This client has {MAX_RULES} rules, which is the most. Delete one to add another.</p>
                  : <button type="button" onClick={() => { setErr(null); setEditing("new"); }} className="min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90">Write a rule</button>}
            </div>
            {unused.length > 0 && !full && (
              <div className="mt-8">
                <h3 className="font-semibold">Ready-made rules</h3>
                <ul className="mt-2 border-t">
                  {unused.map((s) => (
                    <li key={s.key} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b py-3">
                      <span className="min-w-0 flex-1 basis-60">
                        <span className="block">{s.title(data.noun)}</span>
                        <span className="block text-sm text-gray-600">{ruleSentence(s.rule, data.noun, data.currency)}</span>
                      </span>
                      <button type="button" disabled={busy} onClick={() => save(null, s.rule)} aria-label={`Add: ${s.title(data.noun)}`} className={BUTTON}>Add</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
