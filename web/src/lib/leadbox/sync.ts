import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOwnedClient, type ClientRow } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { HubError, callTool } from "@/lib/hub";
import { dialDigits, readContact } from "./contact";
import { inboxRef, keyState, phoneHash, seal } from "./crypto";
import { NotSetUpError, check, loadLeadSettings, metaAccounts } from "./db";
import { applyOutcome, recordNewLeads } from "./outcomes";
import type { FormProblem, SyncResponse } from "./types";

/**
 * Reading leads in small steps. One step = one page (up to 100 leads) of one form, saved together with the place to go on
 * from. A step that dies half way is simply done again: a lead can be stored only once per client.
 * Each reading starts a few hours before the last one ended, because Meta can show a lead late.
 */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const OVERLAP_MS = 6 * HOUR;
/** Meta keeps leads for 90 days. */
const META_KEEPS_MS = 90 * DAY;
const PAGE = 100;
const LOCK_MS = 2 * MIN;
const NEXT_READ_MS = 10 * MIN;
const PARALLEL = 3;
const WAIT_MS: Record<FormProblem, number> = {
  busy: 30 * MIN, failed: 15 * MIN, permission: 6 * HOUR, forbidden: 6 * HOUR, not_found: 6 * HOUR, off: 6 * HOUR, no_account: 6 * HOUR,
};
const FORM_COLS = "id, tenant_id, client_id, external_id, page_id, form_id, synced_to, cycle_since, cycle_started, next_cursor, due_at";
type FormRow = {
  id: string; tenant_id: string; client_id: string; external_id: string; page_id: string; form_id: string;
  synced_to: string | null; cycle_since: string | null; cycle_started: string | null; next_cursor: string | null; due_at: string;
};
type HubLead = {
  id: string; created_time: string; ad_id: string | null; ad_name: string | null; adset_id: string | null; campaign_id: string | null;
  answers: { name: string; values: string[] }[]; ticks: { name: string; ticked: boolean }[];
};

export function problemOf(e: unknown): FormProblem {
  const m = e instanceof HubError ? e.message : "";
  if (/^permission/.test(m)) return "permission";
  if (/^forbidden/.test(m)) return "forbidden";
  if (/^notfound/.test(m)) return "not_found";
  if (/^busy/.test(m) || (e instanceof HubError && e.status === 429)) return "busy";
  if (/not enabled|not available|not configured|Unknown tool/i.test(m)) return "off";
  if (/do not have access/i.test(m)) return "no_account";
  return "failed";
}

const digits = (v: unknown, max = 30) => (typeof v === "string" && /^\d+$/.test(v) && v.length <= max ? v : null);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

/** The hub's rows, checked again. A row without an id or a readable time is left out. */
function readHubLeads(rows: unknown): HubLead[] {
  return list(rows).flatMap((r) => {
    const id = digits(r.id, 20);
    const at = typeof r.created_time === "string" ? Date.parse(r.created_time.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN;
    if (!id || id.length < 5 || !Number.isFinite(at)) return [];
    return [{
      id, created_time: new Date(at).toISOString(), ad_id: digits(r.ad_id), adset_id: digits(r.adset_id), campaign_id: digits(r.campaign_id),
      ad_name: typeof r.ad_name === "string" && r.ad_name ? r.ad_name.slice(0, 200) : null,
      answers: list(r.answers).filter((a) => typeof a.name === "string").map((a) => ({ name: a.name as string, values: Array.isArray(a.values) ? a.values.filter((v): v is string => typeof v === "string") : [] })),
      ticks: list(r.ticks).filter((t) => typeof t.name === "string").map((t) => ({ name: t.name as string, ticked: t.ticked === true })),
    }];
  });
}

/** Stores the leads we do not have yet. Contact details are encrypted before they leave this function. */
async function saveLeads(svc: SupabaseClient, client: ClientRow, form: FormRow, found: HubLead[], nowMs: number): Promise<number> {
  const byId = new Map(found.map((l) => [l.id, l]));
  if (byId.size === 0) return 0;
  // Deleted leads are still listed here (empty rows), so they do not come back.
  const { data, error } = await svc.from("inbox_leads").select("meta_lead_id").eq("client_id", client.id).in("meta_lead_id", [...byId.keys()]);
  check(error);
  for (const r of (data ?? []) as { meta_lead_id: string }[]) byId.delete(r.meta_lead_id);
  const fresh = [...byId.values()].map((l) => ({ ...l, ref: inboxRef(client.id, l.id) }));
  if (fresh.length === 0) return 0;

  // Before the leads: if this fails the page is read again, and storing an event twice is impossible.
  await recordNewLeads(svc, client, fresh.map((l) => ({ ...l, meta_lead_id: l.id })));
  const now = new Date(nowMs).toISOString();
  const rows = fresh.map((l) => {
    const id = randomUUID();
    const contact = readContact(l.answers, l.ticks);
    const dial = dialDigits(contact.phone);
    return {
      id, tenant_id: client.tenant_id, client_id: client.id, form_id: form.form_id, meta_lead_id: l.id, ref: l.ref, created_time: l.created_time,
      contact_enc: seal(JSON.stringify(contact), "contact", client.id, id), note_enc: null, phone_hash: dial ? phoneHash(client.id, dial) : null,
      ad_id: l.ad_id, ad_name: l.ad_name, adset_id: l.adset_id, campaign_id: l.campaign_id,
      status: "new", status_at: l.created_time, sale_amount: null, outcome_pending: false, no_meta: false, deleted_at: null, updated_at: now,
    };
  });
  const r = await svc.from("inbox_leads").upsert(rows, { onConflict: "client_id,meta_lead_id", ignoreDuplicates: true }).select("id");
  check(r.error);
  return ((r.data ?? []) as unknown[]).length;
}

type Step = { added: number; more: boolean; problem: FormProblem | null; skipped: boolean };

/** One page of one form. Nobody else can work on the same form while it runs. */
export async function syncStep(svc: SupabaseClient, form: FormRow, nowMs: number): Promise<Step> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const out: Step = { added: 0, more: false, problem: null, skipped: true };
  const { data: mine, error } = await svc.from("lead_inbox_forms").update({ locked_until: iso(nowMs + LOCK_MS) })
    .eq("id", form.id).eq("following", true).lte("locked_until", iso(nowMs)).lte("due_at", iso(nowMs)).select(FORM_COLS);
  check(error);
  const f = ((mine ?? []) as FormRow[])[0];
  if (!f) return out;
  out.skipped = false;
  const free = async (patch: Record<string, unknown>) => {
    const { error: e } = await svc.from("lead_inbox_forms").update({ ...patch, locked_until: iso(0) }).eq("id", f.id);
    check(e);
  };
  const stop = async (problem: FormProblem, patch: Record<string, unknown> = {}) => {
    await free({ ...patch, last_error: problem, due_at: iso(nowMs + WAIT_MS[problem]) });
    return { ...out, problem };
  };
  try {
    const [client, settings, accounts] = await Promise.all([getOwnedClient(svc, f.tenant_id, f.client_id), loadLeadSettings(svc, f.client_id), metaAccounts(svc, f.client_id)]);
    if (!client || isDemo(client) || !accounts.includes(f.external_id)) return await stop("no_account");

    const oldest = nowMs - settings.keep_days * DAY;
    const started = f.cycle_started ?? iso(nowMs);
    const since = Math.max(
      f.cycle_since ? Date.parse(f.cycle_since) : f.synced_to ? Date.parse(f.synced_to) - OVERLAP_MS : 0,
      oldest, nowMs - META_KEEPS_MS,
    );
    let res: { leads?: unknown; next?: unknown };
    try {
      res = await callTool(f.tenant_id, "meta_form_leads", {
        external_id: f.external_id, page_id: f.page_id, form_id: f.form_id, since: Math.floor(since / 1000), after: f.next_cursor, limit: PAGE,
      });
      if (!Array.isArray(res?.leads)) throw new HubError(502, "failed");
    } catch (e) {
      const problem = problemOf(e);
      // A saved place that Meta no longer accepts: next time this reading starts again from its beginning.
      return await stop(problem, f.next_cursor && (problem === "not_found" || (e instanceof HubError && /^Invalid cursor/.test(e.message))) ? { next_cursor: null } : {});
    }
    const found = readHubLeads(res.leads).filter((l) => Date.parse(l.created_time) >= oldest);
    out.added = await saveLeads(svc, client, f, found, nowMs);
    const next = typeof res.next === "string" && res.next && res.next !== f.next_cursor ? res.next : null;
    out.more = next !== null;
    await free(next
      ? { cycle_since: iso(since), cycle_started: started, next_cursor: next, last_error: null, due_at: iso(nowMs) }
      : { synced_to: started, cycle_since: null, cycle_started: null, next_cursor: null, last_error: null, last_sync_at: iso(nowMs), due_at: iso(nowMs + NEXT_READ_MS) });
    return out;
  } catch (e) {
    try { await free({ last_error: "failed", due_at: iso(nowMs + WAIT_MS.failed) }); } catch { /* the lock runs out by itself */ }
    throw e;
  }
}

type Totals = { added: number; steps: number; errors: number; left: number };
/** Works through a list of forms, several at a time, until it is done or no new step may start. */
async function work(svc: SupabaseClient, forms: FormRow[], windowMs: number, clock: () => number, now: () => number): Promise<Totals> {
  const t: Totals = { added: 0, steps: 0, errors: 0, left: 0 };
  const queue = [...forms];
  const end = clock() + windowMs;
  const worker = async () => {
    while (queue.length > 0 && clock() < end) {
      const f = queue.shift()!;
      try {
        const s = await syncStep(svc, f, now());
        if (s.skipped) continue;
        t.steps++; t.added += s.added;
        if (s.problem) t.errors++;
        if (s.more) queue.push(f);          // to the back, so one long form does not hold up the others
      } catch (e) {
        if (e instanceof NotSetUpError) throw e;
        t.errors++;
        console.error("reading leads failed for one form");
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  t.left = queue.length;
  return t;
}

const dueForms = (svc: SupabaseClient, nowMs: number, clientId?: string) => {
  let q = svc.from("lead_inbox_forms").select(FORM_COLS).eq("following", true).lte("due_at", new Date(nowMs).toISOString()).lte("locked_until", new Date(nowMs).toISOString());
  if (clientId) q = q.eq("client_id", clientId);
  return q.order("due_at", { ascending: true }).limit(100);
};

export async function purgeOld(svc: SupabaseClient): Promise<number> {
  const { data, error } = await svc.rpc("purge_inbox_leads");
  check(error);
  return Number(data) || 0;
}

/** The button. `start` makes every followed form due; the browser calls again without it while `more` is true. */
export async function syncClient(svc: SupabaseClient, client: ClientRow, o: { start: boolean; now?: () => number; clock?: () => number }): Promise<SyncResponse> {
  const now = o.now ?? Date.now;
  if (o.start) {
    const { error } = await svc.from("lead_inbox_forms").update({ due_at: new Date(now()).toISOString() }).eq("client_id", client.id).eq("following", true).select("id");
    check(error);
    await purgeOld(svc);
  }
  const { data, error } = await dueForms(svc, now(), client.id);
  check(error);
  const t = await work(svc, (data ?? []) as FormRow[], 12_000, o.clock ?? Date.now, now);
  return { added: t.added, more: t.left > 0 };
}

export type LeadsRun = { set_up: boolean; key: boolean; deleted_old: number; results_fixed: number; forms: number; added: number; errors: number; left: number };

/** One cron pass. Old leads are deleted first, whatever else is switched off. Only reads from Meta. */
export async function runLeads(svc: SupabaseClient, now = new Date(), clock: () => number = Date.now): Promise<LeadsRun> {
  const run: LeadsRun = { set_up: true, key: keyState() === "ok", deleted_old: 0, results_fixed: 0, forms: 0, added: 0, errors: 0, left: 0 };
  const started = clock();
  const nowMs = () => now.getTime() + (clock() - started);
  try {
    run.deleted_old = await purgeOld(svc);
    if (!run.key) return run;
    const { data: waiting, error } = await svc.from("inbox_leads").select("id, client_id, tenant_id").eq("outcome_pending", true)
      .order("updated_at", { ascending: true }).limit(30);
    check(error);
    for (const w of (waiting ?? []) as { id: string; client_id: string; tenant_id: string }[]) {
      if (clock() - started > 10_000) break;
      try {
        const client = await getOwnedClient(svc, w.tenant_id, w.client_id);
        if (!client) continue;
        await applyOutcome(svc, client, w.id, nowMs());
        run.results_fixed++;
      } catch { run.errors++; console.error("a lead result could not be recorded"); }
    }
    const { data, error: dueErr } = await dueForms(svc, nowMs());
    check(dueErr);
    const forms = (data ?? []) as FormRow[];
    const t = await work(svc, forms, 30_000 - (clock() - started), clock, nowMs);
    return { ...run, forms: forms.length, added: t.added, errors: run.errors + t.errors, left: t.left };
  } catch (e) {
    if (e instanceof NotSetUpError) return { ...run, set_up: false };
    throw e;
  }
}
