import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { enqueueEvent } from "@/lib/revenue/meta-feedback";
import { eraseEvent, insertEvent, isMissing } from "@/lib/revenue/store";
import type { EventName } from "@/lib/revenue/types";
import { META_LEAD_ID_RE, type ParsedEvent } from "@/lib/revenue/webhook";
import { inboxRef, keyState } from "./crypto";
import { check, loadLeadSettings } from "./db";
import type { InboxStatus, ResultsMode } from "./types";

/**
 * Turns an inbox status into the same conversion events ENTYLO sends, so every cost per qualified lead and per sale, and
 * the feedback to Meta, keep working without a second set of sums.
 *
 * Nobody is counted twice:
 *  - one lead has one fixed key per stage, so marking twice stores one event;
 *  - when ENTYLO has reported the same stage of the same Meta lead, ENTYLO's event counts and ours is not kept,
 *    whichever came first (see handOverToEntylo, called by the ENTYLO webhook).
 * Taking a status back erases our event with the database function made for that. Meta cannot forget an event it already
 * received, so that part of an undo is reported, and marking the same stage again never sends it a second time.
 */
const STAGES = ["qualified", "appointment", "sale"] as const;
type Stage = (typeof STAGES)[number];
/** must: recorded for this status. may: kept when it was recorded earlier. Everything else is taken back. */
const WANTED: Record<InboxStatus, { must: Stage[]; may: Stage[] }> = {
  new: { must: [], may: [] }, called: { must: [], may: [] }, not_useful: { must: [], may: [] },
  interested: { must: ["qualified"], may: [] },
  visit_booked: { must: ["qualified", "appointment"], may: [] },
  won: { must: ["qualified", "sale"], may: ["appointment"] },
};
export const eventKey = (ref: string, stage: EventName) => `${ref}_${stage}`;
const QUEUE = "meta_feedback_queue";
type Held = { event_name: string; dedup_key: string; lead_ref: string | null; revenue: unknown; source: string };
type LeadRow = {
  id: string; ref: string; meta_lead_id: string; ad_id: string | null; adset_id: string | null; campaign_id: string | null;
  status: InboxStatus; status_at: string; sale_amount: unknown; no_meta: boolean; deleted_at: string | null; updated_at: string;
};
type Client = { id: string; tenant_id: string; currency: string };

/** ENTYLO events that never carry Meta's lead id cannot be matched to ours, so adding ours could count people twice. */
export async function resultsMode(svc: SupabaseClient, clientId: string): Promise<ResultsMode> {
  const entylo = () => svc.from("conversion_events").select("id").eq("client_id", clientId).eq("source", "entylo");
  const [any, withId] = await Promise.all([entylo().limit(1), entylo().gte("meta_lead_id", "1").limit(1)]);
  if (isMissing(any.error) || isMissing(withId.error)) return "off";
  check(any.error); check(withId.error);
  return (any.data ?? []).length > 0 && (withId.data ?? []).length === 0 ? "entylo_no_id" : "on";
}

async function queueStatus(svc: SupabaseClient, clientId: string, stage: EventName, key: string): Promise<string | null> {
  const { data, error } = await svc.from(QUEUE).select("status").eq("client_id", clientId).eq("event_name", stage).eq("dedup_key", key).maybeSingle();
  if (isMissing(error)) return null;
  check(error);
  return (data as { status?: string } | null)?.status ?? null;
}

/** Takes one of our own events out of the queue and the store. True when Meta already has it (or is getting it right now). */
async function takeBack(svc: SupabaseClient, clientId: string, stage: EventName, key: string): Promise<boolean> {
  const { error } = await svc.from(QUEUE).delete().eq("client_id", clientId).eq("event_name", stage).eq("dedup_key", key).eq("status", "waiting");
  if (!isMissing(error)) check(error);
  const left = await queueStatus(svc, clientId, stage, key);
  if ((await eraseEvent(svc, clientId, stage, key)) === null) throw new Error("could not take the event back");
  return left === "sent" || left === "sending";
}

async function othersFor(svc: SupabaseClient, clientId: string, metaLeadId: string | null): Promise<Held[]> {
  if (!metaLeadId) return [];
  const { data, error } = await svc.from("conversion_events").select("event_name, dedup_key, lead_ref, revenue, source")
    .eq("client_id", clientId).eq("meta_lead_id", metaLeadId).neq("source", "inbox").limit(50);
  check(error);
  return (data ?? []) as Held[];
}

/**
 * Makes the stored events match the lead's current status. Safe to repeat. Throws when the database fails: the lead stays
 * marked as pending and the job repeats it.
 */
export async function applyOutcome(svc: SupabaseClient, client: Client, leadId: string, nowMs = Date.now()): Promise<{ counted: boolean; told_meta: boolean }> {
  let told = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await svc.from("inbox_leads")
      .select("id, ref, meta_lead_id, ad_id, adset_id, campaign_id, status, status_at, sale_amount, no_meta, deleted_at, updated_at")
      .eq("id", leadId).eq("client_id", client.id).maybeSingle();
    check(error);
    const lead = data as LeadRow | null;
    if (!lead) return { counted: false, told_meta: told };
    const metaId = META_LEAD_ID_RE.test(lead.meta_lead_id) ? lead.meta_lead_id : null;
    const [mode, others, settings, ownRes] = await Promise.all([
      resultsMode(svc, client.id), othersFor(svc, client.id, metaId), loadLeadSettings(svc, client.id),
      svc.from("conversion_events").select("event_name, dedup_key, lead_ref, revenue, source")
        .eq("client_id", client.id).in("dedup_key", STAGES.map((s) => eventKey(lead.ref, s))),
    ]);
    check(ownRes.error);
    const own = new Map(((ownRes.data ?? []) as Held[]).map((e) => [e.event_name, e]));
    const want = mode === "on" && !lead.deleted_at ? WANTED[lead.status] : WANTED.new;
    const amount = lead.sale_amount === null || lead.sale_amount === undefined ? null : Number(lead.sale_amount);

    for (const stage of STAGES) {
      const key = eventKey(lead.ref, stage);
      const held = own.get(stage);
      const elsewhere = others.some((e) => e.event_name === stage);
      if (elsewhere || !(want.must.includes(stage) || want.may.includes(stage))) {
        if (held && (await takeBack(svc, client.id, stage, key)) && !elsewhere) told = true;
        continue;
      }
      if (!want.must.includes(stage)) continue;
      const revenue = stage === "sale" ? amount : null;
      const heldRevenue = held?.revenue === null || held?.revenue === undefined ? null : Number(held.revenue);
      const event: ParsedEvent = {
        dedup_key: key, lead_ref: others.find((e) => e.lead_ref)?.lead_ref ?? lead.ref,
        campaign_id: lead.campaign_id, adset_id: lead.adset_id, ad_id: lead.ad_id, event_name: stage,
        event_time: new Date(lead.status_at).toISOString(), revenue, currency: revenue === null ? null : client.currency, consent: true, meta_lead_id: metaId,
      };
      // Events cannot be edited. A corrected amount is a new copy under the same key, which Meta never hears about twice.
      if (held && heldRevenue !== revenue && (await eraseEvent(svc, client.id, stage, key)) === null) throw new Error("could not correct the amount");
      if (!held || heldRevenue !== revenue) {
        const r = await insertEvent(svc, client.tenant_id, client.id, event, "inbox");
        if (r === "error") throw new Error("could not store the event");
      }
      if (settings.share_with_meta && !lead.no_meta && (await queueStatus(svc, client.id, stage, key)) === null
        && !(await enqueueEvent(svc, client.tenant_id, client.id, event, nowMs))) throw new Error("could not queue the event");
    }
    // ENTYLO may have reported the same stage while we were writing. Whoever writes last sees the other one.
    for (const e of await othersFor(svc, client.id, metaId)) {
      if ((STAGES as readonly string[]).includes(e.event_name) && !others.some((o) => o.event_name === e.event_name)) await takeBack(svc, client.id, e.event_name as Stage, eventKey(lead.ref, e.event_name as Stage));
    }
    const { data: done, error: doneErr } = await svc.from("inbox_leads").update({ outcome_pending: false })
      .eq("id", lead.id).eq("client_id", client.id).eq("updated_at", lead.updated_at).select("id");
    check(doneErr);
    if ((done ?? []).length > 0) return { counted: mode === "on", told_meta: told };
    // The status changed meanwhile: go again with the new one.
  }
  throw new Error("the lead kept changing");
}

/** Every new lead also counts as a lead, or the share of good leads would be wrong. Meta is not told: it is Meta's own lead. */
export async function recordNewLeads(svc: SupabaseClient, client: Client, leads: { ref: string; meta_lead_id: string; created_time: string; ad_id: string | null; adset_id: string | null; campaign_id: string | null }[]): Promise<void> {
  if (leads.length === 0 || (await resultsMode(svc, client.id)) !== "on") return;
  const { data, error } = await svc.from("conversion_events").select("meta_lead_id")
    .eq("client_id", client.id).eq("event_name", "lead").neq("source", "inbox").in("meta_lead_id", leads.map((l) => l.meta_lead_id));
  check(error);
  const known = new Set(((data ?? []) as { meta_lead_id: string }[]).map((r) => r.meta_lead_id));
  const rows = leads.filter((l) => !known.has(l.meta_lead_id)).map((l) => ({
    tenant_id: client.tenant_id, client_id: client.id, source: "inbox", dedup_key: eventKey(l.ref, "lead"), lead_ref: l.ref,
    campaign_id: l.campaign_id, adset_id: l.adset_id, ad_id: l.ad_id, event_name: "lead", event_time: l.created_time, revenue: null, currency: null,
    meta_lead_id: META_LEAD_ID_RE.test(l.meta_lead_id) ? l.meta_lead_id : null,
  }));
  if (rows.length === 0) return;
  const r = await svc.from("conversion_events").upsert(rows, { onConflict: "client_id,event_name,dedup_key", ignoreDuplicates: true });
  check(r.error);
}

/**
 * ENTYLO reported a stage of a Meta lead: our own event for the same stage goes, ENTYLO's stays.
 * "told": Meta already heard this stage from us, so it must not be sent again. null: the database failed, ENTYLO should retry.
 */
export async function handOverToEntylo(svc: SupabaseClient, clientId: string, e: ParsedEvent): Promise<"none" | "told" | null> {
  if (!e.meta_lead_id || keyState() !== "ok") return "none";
  try {
    return (await takeBack(svc, clientId, e.event_name, eventKey(inboxRef(clientId, e.meta_lead_id), e.event_name))) ? "told" : "none";
  } catch {
    return null;
  }
}

/** ENTYLO says the person withdrew consent: later marks in the inbox are no longer shared with Meta either. False on failure. */
export async function stopSharing(svc: SupabaseClient, clientId: string, metaLeadId: string | null): Promise<boolean> {
  if (!metaLeadId) return true;
  // select: without it the database API leaves out why it failed, and a table that is not there yet looks like an outage.
  const { error } = await svc.from("inbox_leads").update({ no_meta: true }).eq("client_id", clientId).eq("meta_lead_id", metaLeadId).select("id");
  return !error || isMissing(error);
}
