import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { dialDigits } from "./contact";
import { keyState, open, seal } from "./crypto";
import { NotSetUpError, check, loadLeadSettings, metaAccounts } from "./db";
import { countStatuses, demoLeads } from "./demo";
import { applyOutcome, resultsMode } from "./outcomes";
import {
  FORM_PROBLEMS, INBOX_STATUSES, KEEP_DAYS, type Contact, type FollowedForm, type FormProblem, type InboxResponse, type InboxRow, type InboxStatus, type SaveResponse,
} from "./types";

export const PAGE_SIZE = 50;
const DAY = 86_400_000;
/** Contact details, notes, marking: owner and manager. Everyone else sees counts and rows without the person. */
export const canSeeContacts = (role: string) => role === "owner" || role === "manager";

const LEAD_COLS = "id, form_id, created_time, contact_enc, note_enc, phone_hash, ad_id, ad_name, status, sale_amount";
type Row = {
  id: string; form_id: string; created_time: string; contact_enc: string | null; note_enc: string | null; phone_hash: string | null;
  ad_id: string | null; ad_name: string | null; status: InboxStatus; sale_amount: unknown;
};
const amountOf = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));

function readRow(r: Row, clientId: string, formNames: Map<string, string>, canSee: boolean, twins: Map<string, number>): InboxRow {
  let contact: InboxRow["contact"] = null, note: string | null = null, unreadable = false;
  if (canSee) {
    const text = r.contact_enc === null ? null : open(r.contact_enc, "contact", clientId, r.id);
    try { if (text) { const c = JSON.parse(text) as Contact; contact = { ...c, dial: dialDigits(c.phone) }; } } catch { /* treated as unreadable */ }
    unreadable = contact === null;
    note = r.note_enc === null ? null : open(r.note_enc, "note", clientId, r.id);
  }
  return {
    id: r.id, created_time: r.created_time, form: formNames.get(r.form_id) ?? "A form no longer followed", ad: r.ad_name ?? (r.ad_id ? `Ad ${r.ad_id}` : null),
    status: r.status, sale_amount: amountOf(r.sale_amount), same_number: Math.max(0, (twins.get(r.phone_hash ?? "") ?? 1) - 1),
    has_note: r.note_enc !== null, hidden: !canSee, unreadable, contact, note,
  };
}

const emptyCounts = () => countStatuses([]);
const problem = (v: unknown): FormProblem | null => ((FORM_PROBLEMS as readonly unknown[]).includes(v) ? (v as FormProblem) : null);

export async function loadForms(svc: SupabaseClient, clientId: string): Promise<{ forms: FollowedForm[]; names: Map<string, string>; dueAt: string[] }> {
  const { data, error } = await svc.from("lead_inbox_forms")
    .select("id, form_id, form_name, page_id, page_name, external_id, following, last_sync_at, last_error, due_at").eq("client_id", clientId).order("form_name").limit(500);
  check(error);
  const rows = (data ?? []) as (FollowedForm & { following: boolean; last_error: string | null; due_at: string })[];
  const on = rows.filter((r) => r.following);
  return {
    names: new Map(rows.map((r) => [r.form_id, r.form_name])), dueAt: on.map((r) => r.due_at),
    forms: on.map((r) => ({
      id: r.id, form_id: r.form_id, form_name: r.form_name, page_id: r.page_id, page_name: r.page_name ?? null, external_id: r.external_id,
      last_sync_at: r.last_sync_at ?? null, problem: problem(r.last_error),
    })),
  };
}

/** Newest first. Rows past the client's keep time are not shown even when the clean-up has not run yet. */
async function loadRows(svc: SupabaseClient, clientId: string, o: { status: InboxStatus | null; offset: number; take: number; nowMs: number; keepDays: number }): Promise<Row[]> {
  let q = svc.from("inbox_leads").select(LEAD_COLS).eq("client_id", clientId).is("deleted_at", null).gte("created_time", new Date(o.nowMs - o.keepDays * DAY).toISOString());
  if (o.status) q = q.eq("status", o.status);
  const { data, error } = await q.order("created_time", { ascending: false }).order("id", { ascending: false }).range(o.offset, o.offset + o.take - 1);
  check(error);
  return (data ?? []) as Row[];
}

async function twinsOf(svc: SupabaseClient, clientId: string, rows: Row[]): Promise<Map<string, number>> {
  const hashes = [...new Set(rows.map((r) => r.phone_hash).filter((h): h is string => !!h))];
  const n = new Map<string, number>();
  if (hashes.length === 0) return n;
  const { data, error } = await svc.from("inbox_leads").select("phone_hash").eq("client_id", clientId).in("phone_hash", hashes).limit(1000);
  check(error);
  for (const r of (data ?? []) as { phone_hash: string }[]) n.set(r.phone_hash, (n.get(r.phone_hash) ?? 0) + 1);
  return n;
}

export async function loadInbox(svc: SupabaseClient, client: ClientRow, role: string, o: { status: InboxStatus | null; offset: number }, now = new Date()): Promise<InboxResponse> {
  const canSee = canSeeContacts(role);
  const base: InboxResponse = {
    state: "ready", demo: isDemo(client), can_edit: canSee, is_owner: role === "owner", currency: client.currency, timezone: client.timezone, accounts: [], forms: [],
    settings: { keep_days: KEEP_DAYS.default, share_with_meta: false }, results: "on", counts: emptyCounts(), rows: [], next: null, due: false,
  };
  if (isDemo(client)) {
    const all = demoLeads(canSee, now);
    return { ...base, counts: countStatuses(all), rows: o.offset > 0 ? [] : all.filter((r) => !o.status || r.status === o.status) };
  }
  const key = keyState();
  if (key !== "ok") return { ...base, state: key === "bad" ? "bad_key" : "no_key" };
  try {
    const settings = await loadLeadSettings(svc, client.id);
    const [accounts, forms, counted, rows, results] = await Promise.all([
      metaAccounts(svc, client.id), loadForms(svc, client.id), svc.rpc("inbox_lead_counts", { p_client: client.id }),
      loadRows(svc, client.id, { ...o, take: PAGE_SIZE + 1, nowMs: now.getTime(), keepDays: settings.keep_days }), resultsMode(svc, client.id),
    ]);
    check(counted.error);
    const counts = emptyCounts();
    for (const c of (counted.data ?? []) as { status: InboxStatus; n: unknown }[]) if ((INBOX_STATUSES as readonly string[]).includes(c.status)) counts[c.status] = Number(c.n) || 0;
    const shown = rows.slice(0, PAGE_SIZE);
    const twins = await twinsOf(svc, client.id, shown);
    return {
      ...base, accounts, forms: forms.forms, settings, results, counts, rows: shown.map((r) => readRow(r, client.id, forms.names, canSee, twins)),
      next: rows.length > PAGE_SIZE ? o.offset + PAGE_SIZE : null, due: forms.dueAt.some((d) => Date.parse(d) <= now.getTime()),
    };
  } catch (e) {
    if (e instanceof NotSetUpError) return { ...base, state: "no_table" };
    throw e;
  }
}

/** Newest leads for the download, up to `max`. The caller has checked the owner. */
export async function loadForExport(svc: SupabaseClient, client: ClientRow, max: number, now = new Date()): Promise<InboxRow[]> {
  if (isDemo(client)) return demoLeads(true, now);
  const [settings, forms] = await Promise.all([loadLeadSettings(svc, client.id), loadForms(svc, client.id)]);
  const out: InboxRow[] = [];
  while (out.length < max) {
    const take = Math.min(1000, max - out.length);
    const rows = await loadRows(svc, client.id, { status: null, offset: out.length, take, nowMs: now.getTime(), keepDays: settings.keep_days });
    out.push(...rows.map((r) => readRow(r, client.id, forms.names, true, new Map())));
    if (rows.length < take) break;
  }
  return out;
}

type Change = { status?: InboxStatus; amount?: number | null; note?: string | null };

/** null: no such lead of this client. "changed": someone else changed the status first. */
export async function saveLead(svc: SupabaseClient, client: ClientRow, leadId: string, change: Change, now = new Date()): Promise<SaveResponse | null | "changed"> {
  const { data, error } = await svc.from("inbox_leads").select("id, status, sale_amount, updated_at").eq("id", leadId).eq("client_id", client.id).is("deleted_at", null).maybeSingle();
  check(error);
  const cur = data as { status: InboxStatus; sale_amount: unknown; updated_at: string } | null;
  if (!cur) return null;
  const at = now.toISOString();
  const status = change.status ?? cur.status;
  const amount = status !== "won" ? null : change.amount !== undefined ? change.amount : amountOf(cur.sale_amount);
  const moved = status !== cur.status || amount !== amountOf(cur.sale_amount);
  const patch: Record<string, unknown> = {
    ...(change.note !== undefined ? { note_enc: change.note ? seal(change.note, "note", client.id, leadId) : null } : {}),
    ...(moved ? { status, sale_amount: amount, outcome_pending: true, updated_at: at, ...(status !== cur.status ? { status_at: at } : {}) } : {}),
  };
  if (Object.keys(patch).length > 0) {
    let q = svc.from("inbox_leads").update(patch).eq("id", leadId).eq("client_id", client.id).is("deleted_at", null);
    if (moved) q = q.eq("updated_at", cur.updated_at);
    const { data: done, error: e } = await q.select("id");
    check(e);
    if ((done ?? []).length === 0) return "changed";
  }
  if (!moved) return { status, sale_amount: amount, counted: "yes", told_meta: false };
  try {
    const r = await applyOutcome(svc, client, leadId, now.getTime());
    return { status, sale_amount: amount, counted: r.counted ? "yes" : "no", told_meta: r.told_meta };
  } catch {
    // The status is saved and marked as pending; the job writes the result later.
    return { status, sale_amount: amount, counted: "later", told_meta: false };
  }
}

const BATCH = 500;
/** One lead, or all of them in batches. `more`: time ran out, ask again. */
export async function deleteLeads(svc: SupabaseClient, clientId: string, leadId: string | null, clock: () => number = Date.now): Promise<{ deleted: number; more: boolean }> {
  const end = clock() + 35_000;
  let deleted = 0;
  for (;;) {
    const { data, error } = await svc.rpc("delete_inbox_leads", { p_client: clientId, p_lead: leadId, p_limit: BATCH });
    check(error);
    const n = Number(data) || 0;
    deleted += n;
    if (leadId || n < BATCH) return { deleted, more: false };
    if (clock() > end) return { deleted, more: true };
  }
}
