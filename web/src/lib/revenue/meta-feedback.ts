import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOwnedClient, type ClientRow } from "@/lib/api";
import { fetchAllRows } from "@/lib/actions/data";
import { assertNotDemo, isDemo } from "@/lib/demo/guard";
import { HubError, callTool } from "@/lib/hub";
import { isMissing, isUnique } from "./store";
import type { ParsedEvent } from "./webhook";
import type { EventName, FeedbackCounts, FeedbackReason, FeedbackSettings, SendSummary } from "./types";

/**
 * Tells Meta which of its instant form leads turned out well (Conversions API for CRM).
 * Off unless the platform switches (META_WRITES_ENABLED and ENABLE_META_CAPI, here and in the hub) AND the client's own
 * switch are on. The only thing about a person that leaves is Meta's own lead id. The queue holds no lead id: it is read
 * from the stored event right before sending, so an event erased because consent was withdrawn can never go out.
 */
export const capiEnabled = () => process.env.META_WRITES_ENABLED === "1" && process.env.ENABLE_META_CAPI === "1";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Meta refuses events older than 7 days. The margin covers the time between our check and Meta's. */
export const MAX_EVENT_AGE_MS = 7 * DAY - 10 * MIN;
export const MAX_ATTEMPTS = 5;
/** A send with no clear answer is repeated with the same event_id, but not once Meta may have forgotten that id. */
const UNSURE_RETRY_MS = 47 * HOUR;
const LOCK_MS = 10 * MIN;
const QUEUE = "meta_feedback_queue";
const UNSENT = ["waiting", "sending"];

type Row = {
  id: string; event_name: EventName; dedup_key: string; event_time: string; attempts: number;
  first_attempt_at: string | null; reason: string | null;
};
type StoredSettings = FeedbackSettings & { client_id: string; tenant_id: string };
type EventKey = Pick<ParsedEvent, "event_name" | "dedup_key">;

/** The same event always gets the same id, so a retry is not counted twice. Reveals nothing about our own ids. */
export const eventIdFor = (clientId: string, e: EventKey) =>
  createHash("sha256").update(JSON.stringify([clientId, e.event_name, e.dedup_key])).digest("hex");

const backoffMs = (attempts: number) => 15 * MIN * 4 ** Math.max(0, attempts - 1);

/** "missing" = the migration has not been run. Throws on any other database problem. */
export async function loadFeedbackSettings(db: SupabaseClient, clientId: string): Promise<StoredSettings | null | "missing"> {
  const { data, error } = await db.from("meta_feedback_settings")
    .select("client_id, tenant_id, enabled, dataset_id, external_id, no_consent_count, already_sent_count").eq("client_id", clientId).maybeSingle();
  if (error) { if (isMissing(error)) return "missing"; throw new Error("Could not read the settings."); }
  return (data as StoredSettings | null) ?? null;
}

/** Service role; the caller has checked the owner. Turning on records who confirmed that people agreed. */
export async function saveFeedbackSettings(
  svc: SupabaseClient, tenantId: string, clientId: string, userId: string,
  input: { enabled: false } | { enabled: true; dataset_id: string; external_id: string },
): Promise<"saved" | "missing" | "error"> {
  const now = new Date().toISOString();
  const { error } = input.enabled
    ? await svc.from("meta_feedback_settings").upsert({
      client_id: clientId, tenant_id: tenantId, enabled: true, dataset_id: input.dataset_id, external_id: input.external_id,
      confirmed_by: userId, confirmed_at: now, updated_at: now,
    }, { onConflict: "client_id" })
    : await svc.from("meta_feedback_settings").update({ enabled: false, updated_at: now }).eq("client_id", clientId).eq("tenant_id", tenantId);
  return !error ? "saved" : isMissing(error) ? "missing" : "error";
}

/** Only a count; losing one is harmless, so a failure is ignored. */
async function bump(svc: SupabaseClient, clientId: string, reason: "no_consent" | "already_sent") {
  try { await svc.rpc("bump_meta_feedback", { p_client: clientId, p_reason: reason }); } catch { /* a missed count is fine */ }
}

/** Puts one consented, stored event in the queue. `told`: Meta heard this stage of this lead another way, so it only gets a skipped row. True when there is nothing left to do (including "not switched on"). */
export async function enqueueEvent(svc: SupabaseClient, tenantId: string, clientId: string, e: ParsedEvent, nowMs: number, told = false): Promise<boolean> {
  try {
    const s = await loadFeedbackSettings(svc, clientId);
    if (s === null || s === "missing" || s.enabled !== true) return true;
    const reason: FeedbackReason | null = told ? "already_sent" : !e.meta_lead_id ? "no_lead_id" : nowMs - Date.parse(e.event_time) > MAX_EVENT_AGE_MS ? "too_old" : null;
    const at = new Date(nowMs).toISOString();
    const { error } = await svc.from(QUEUE).insert({
      tenant_id: tenantId, client_id: clientId, event_name: e.event_name, dedup_key: e.dedup_key, event_time: e.event_time,
      status: reason ? "skipped" : "waiting", reason, attempts: 0, next_attempt_at: at, created_at: at,
    });
    if (!error) return true;
    if (!isUnique(error)) return false;
    const { data } = await svc.from(QUEUE).select("status").eq("client_id", clientId).eq("event_name", e.event_name).eq("dedup_key", e.dedup_key).maybeSingle();
    if ((data as { status?: string } | null)?.status === "sent") await bump(svc, clientId, "already_sent");
    return true;
  } catch {
    return false;
  }
}

/**
 * Consent withdrawn. Cancels this event and every other unsent event of the same Meta lead.
 * A cancelled row stays cancelled, even if the same event is sent again later. Returns how many were cancelled, null on failure.
 */
export async function cancelForWithdrawal(svc: SupabaseClient, clientId: string, e: ParsedEvent): Promise<number | null> {
  try {
    const s = await loadFeedbackSettings(svc, clientId);
    if (s === "missing") return 0;
    const keys: EventKey[] = [e];
    const { data: held, error: heldErr } = await svc.from("conversion_events").select("meta_lead_id")
      .eq("client_id", clientId).eq("event_name", e.event_name).eq("dedup_key", e.dedup_key).maybeSingle();
    if (heldErr) return null;
    const leads = [...new Set([e.meta_lead_id, (held as { meta_lead_id?: string | null } | null)?.meta_lead_id].filter((v): v is string => !!v))];
    if (leads.length > 0) {
      const { data, error } = await svc.from("conversion_events").select("event_name, dedup_key").eq("client_id", clientId).in("meta_lead_id", leads);
      if (error) return null;
      keys.push(...((data ?? []) as EventKey[]));
    }
    let n = 0;
    for (const k of keys) {
      const { data, error } = await svc.from(QUEUE).update({ status: "cancelled", reason: "consent_withdrawn", locked_at: null })
        .eq("client_id", clientId).eq("event_name", k.event_name).eq("dedup_key", k.dedup_key).in("status", UNSENT).select("id");
      if (error) return null;
      n += ((data ?? []) as unknown[]).length;
    }
    if (!held) await bump(svc, clientId, "no_consent");      // never stored, so only this count knows about it
    return n;
  } catch {
    return null;
  }
}

export async function loadFeedbackCounts(db: SupabaseClient, clientId: string, s: FeedbackSettings | null): Promise<FeedbackCounts> {
  const { rows } = await fetchAllRows<{ status: string; reason: string | null }>((from, to) =>
    db.from(QUEUE).select("status, reason").eq("client_id", clientId).order("id").range(from, to));
  const out: FeedbackCounts = { sent: 0, waiting: 0, failed: 0, skipped: {}, last_problem: null };
  const skip = (r: FeedbackReason, n = 1) => { if (n > 0) out.skipped[r] = (out.skipped[r] ?? 0) + n; };
  for (const r of rows) {
    if (r.status === "sent") out.sent++;
    else if (r.status === "waiting" || r.status === "sending") { out.waiting++; if (r.reason) out.last_problem = r.reason as FeedbackReason; }
    else if (r.status === "failed") out.failed++;
    else if (r.reason) skip(r.reason as FeedbackReason);
  }
  skip("no_consent", s?.no_consent_count ?? 0);
  skip("already_sent", s?.already_sent_count ?? 0);
  return out;
}

/** setup: nothing can go out until someone fixes it. busy: try later. rejected: never again. unsure: retry, same event_id. */
type Failure = { kind: "setup" | "busy" | "rejected" | "unsure"; reason: FeedbackReason };
export function classifyFailure(e: unknown): Failure {
  const m = e instanceof HubError ? e.message : "";
  const status = e instanceof HubError ? e.status : 0;
  if (/^rejected|^Invalid/.test(m)) return { kind: "rejected", reason: "rejected" };
  if (/^forbidden/.test(m)) return { kind: "setup", reason: "wrong_dataset" };
  if (/^permission/.test(m)) return { kind: "setup", reason: "no_permission" };
  if (/do not have access/.test(m)) return { kind: "setup", reason: "no_account" };
  if (/^busy|^notsent/.test(m) || status === 429) return { kind: "busy", reason: "meta_busy" };
  if (/not enabled|not available|not configured|Unknown tool/i.test(m) || (status >= 400 && status < 500)) return { kind: "setup", reason: "platform_off" };
  return { kind: "unsure", reason: "no_answer" };
}

type Opts = { now?: () => number; limit?: number; deadlineMs?: number };

/** The client's account must still be connected to it. */
export async function clientAccounts(db: SupabaseClient, clientId: string): Promise<string[]> {
  const { data, error } = await db.from("client_accounts").select("external_id").eq("client_id", clientId).eq("platform", "meta");
  if (error) throw new Error("Could not read the accounts.");
  return ((data ?? []) as { external_id: string }[]).map((r) => r.external_id);
}
export { isDemo };

/** Sends what is due for one client, oldest first. Every row is claimed before it is sent, so two runs cannot send it twice. */
export async function sendQueued(svc: SupabaseClient, tenantId: string, clientId: string, o: Opts = {}): Promise<SendSummary> {
  const now = o.now ?? Date.now;
  const sum: SendSummary = { enabled: capiEnabled(), sent: 0, skipped: 0, failed: 0, left: 0, problem: null };
  if (!sum.enabled) return { ...sum, problem: "platform_off" };
  const client = await getOwnedClient(svc, tenantId, clientId);
  if (!client || isDemo(client)) return { ...sum, problem: "not_on" };
  assertNotDemo(client);
  const deadline = now() + (o.deadlineMs ?? 35_000);
  const iso = (ms = now()) => new Date(ms).toISOString();

  // A run that died mid-send: we cannot know whether Meta got it, so it goes back as "no answer".
  const { error: staleErr } = await svc.from(QUEUE).update({ status: "waiting", reason: "no_answer", locked_at: null })
    .eq("client_id", clientId).eq("status", "sending").lte("locked_at", iso(now() - LOCK_MS));
  if (staleErr) throw new Error("Could not read the queue.");
  const { data, error } = await svc.from(QUEUE).select("id, event_name, dedup_key, event_time, attempts, first_attempt_at, reason")
    .eq("client_id", clientId).eq("status", "waiting").lte("next_attempt_at", iso()).lte("event_time", iso())
    .order("event_time", { ascending: true }).limit(o.limit ?? 50);
  if (error) throw new Error("Could not read the queue.");
  const rows = (data ?? []) as Row[];

  let handled = 0;
  for (const r of rows) {
    if (now() >= deadline) break;
    /** Moves the row on, but only from the state we left it in: a cancellation in between always wins. */
    const move = async (from: "waiting" | "sending", patch: Record<string, unknown>): Promise<boolean> => {
      const { data: done, error: e } = await svc.from(QUEUE).update(patch).eq("id", r.id).eq("status", from).eq("attempts", from === "waiting" ? r.attempts : r.attempts + 1).select("id");
      return !e && Array.isArray(done) && done.length > 0;
    };
    // Read again for every event: turning the switch off stops the run at once.
    const s = await loadFeedbackSettings(svc, clientId);
    if (!s || s === "missing" || s.enabled !== true || s.tenant_id !== tenantId || !s.dataset_id || !s.external_id) { sum.problem = "not_on"; break; }
    if (!(await clientAccounts(svc, clientId)).includes(s.external_id)) { sum.problem = "no_account"; break; }

    if (now() - Date.parse(r.event_time) > MAX_EVENT_AGE_MS) { if (await move("waiting", { status: "skipped", reason: "too_old" })) sum.skipped++; handled++; continue; }
    if (r.reason === "no_answer" && (r.attempts >= MAX_ATTEMPTS || (r.first_attempt_at && now() - Date.parse(r.first_attempt_at) > UNSURE_RETRY_MS))) {
      if (await move("waiting", { status: "failed" })) sum.failed++;
      handled++; continue;
    }
    if (!(await move("waiting", { status: "sending", attempts: r.attempts + 1, locked_at: iso(), first_attempt_at: r.first_attempt_at ?? iso() }))) { handled++; continue; }

    // Read after the claim: once consent is withdrawn the event is gone and there is nothing to send.
    const { data: ev, error: evErr } = await svc.from("conversion_events").select("event_time, meta_lead_id")
      .eq("client_id", clientId).eq("event_name", r.event_name).eq("dedup_key", r.dedup_key).maybeSingle();
    const back = { status: "waiting", attempts: r.attempts, first_attempt_at: r.first_attempt_at, locked_at: null };
    if (evErr) { await move("sending", back); throw new Error("Could not read the event."); }
    const event = ev as { event_time: string; meta_lead_id: string | null } | null;
    if (!event || !event.meta_lead_id) {
      await move("sending", { ...(event ? { status: "skipped", reason: "no_lead_id" } : { status: "cancelled", reason: "consent_withdrawn" }), locked_at: null });
      sum.skipped++; handled++; continue;
    }
    try {
      const res = await callTool(tenantId, "meta_send_crm_event", {
        external_id: s.external_id, dataset_id: s.dataset_id, event_name: r.event_name,
        event_time: Math.floor(Date.parse(event.event_time) / 1000), lead_id: event.meta_lead_id, event_id: eventIdFor(clientId, r),
      });
      if (res?.ok !== true) throw new HubError(502, "unknown");
      await move("sending", { status: "sent", reason: null, sent_at: iso(), locked_at: null });
      sum.sent++; handled++;
    } catch (e) {
      const f = classifyFailure(e);
      const attempts = r.attempts + 1;
      if (f.kind === "rejected") {
        await move("sending", { status: "failed", reason: f.reason, locked_at: null });
        sum.failed++; handled++; continue;
      }
      if (f.kind === "unsure") {
        const last = attempts >= MAX_ATTEMPTS;
        await move("sending", { status: last ? "failed" : "waiting", reason: f.reason, locked_at: null, next_attempt_at: iso(now() + backoffMs(attempts)) });
        if (last) { sum.failed++; handled++; }
      } else {
        // Certain that nothing went out: the try is not counted. An earlier unclear try is still remembered.
        await move("sending", { ...back, reason: r.reason === "no_answer" ? r.reason : f.reason, ...(f.kind === "busy" ? { next_attempt_at: iso(now() + 15 * MIN) } : {}) });
      }
      sum.problem = f.reason;
      break;      // the next event would hit the same wall
    }
  }
  sum.left = rows.length - handled;
  return sum;
}

/** One scheduler pass over every client that is switched on. One client's trouble never stops the others. */
export async function runMetaFeedback(svc: SupabaseClient, o: { now?: () => number } = {}): Promise<{ enabled: boolean; clients: number; sent: number; skipped: number; failed: number; errors: number }> {
  const out = { enabled: capiEnabled(), clients: 0, sent: 0, skipped: 0, failed: 0, errors: 0 };
  if (!out.enabled) return out;
  const now = o.now ?? Date.now;
  const end = now() + 35_000;
  const { data, error } = await svc.from("meta_feedback_settings").select("client_id, tenant_id").eq("enabled", true);
  if (error) { if (!isMissing(error)) out.errors++; return out; }
  const list = ((data ?? []) as { client_id: string; tenant_id: string }[]);
  // Start somewhere else each time, so a long queue at one client cannot starve the ones after it.
  const start = list.length ? Math.floor(now() / HOUR) % list.length : 0;
  for (const s of [...list.slice(start), ...list.slice(0, start)]) {
    const leftMs = end - now();
    if (leftMs <= 0) break;
    out.clients++;
    try {
      const r = await sendQueued(svc, s.tenant_id, s.client_id, { now, deadlineMs: leftMs });
      out.sent += r.sent; out.skipped += r.skipped; out.failed += r.failed;
      if (r.problem) out.errors++;
    } catch { out.errors++; }
  }
  return out;
}
