import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/actions/data";
import { LEAD_STATUSES, type LeadStatus } from "@/lib/actions/types";
import { isMissing } from "@/lib/revenue/store";
import { EVENT_NAMES } from "@/lib/revenue/types";
import type { MarkedLead, QualityEvent } from "./quality";

type Bounds = { gte: string; lte: string };
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A client that has never set up ENTYLO or the tracker simply has no rows, so these return empty lists. */
export async function loadQualityEvents(db: SupabaseClient, clientId: string, b: Bounds): Promise<{ events: QualityEvent[]; truncated: boolean }> {
  const COLS = "dedup_key, lead_ref, ad_id, event_name, event_time";
  let cols = `${COLS}, meta_lead_id`;
  const page = (from: number, to: number) => db.from("conversion_events").select(cols)
    .eq("client_id", clientId).gte("event_time", b.gte).lte("event_time", b.lte).order("id").range(from, to);
  const { rows, truncated } = await fetchAllRows<Record<string, unknown>>(async (from, to) => {
    let r = await page(from, to);
    if (isMissing(r.error) && cols !== COLS) { cols = COLS; r = await page(from, to); }     // before migration 014
    return isMissing(r.error) ? { data: [], error: null } : r;
  });
  // ENTYLO and the lead inbox can each report on the same Meta lead under their own reference: that is one person.
  const refs = new Map<string, string>();
  for (const r of rows) { const m = str(r.meta_lead_id), l = str(r.lead_ref); if (m && l && !refs.has(m)) refs.set(m, l); }
  const personOf = (r: Record<string, unknown>) => refs.get(str(r.meta_lead_id) ?? "") ?? str(r.lead_ref);
  const events = rows.filter((r) => (EVENT_NAMES as readonly unknown[]).includes(r.event_name)).map((r) => ({
    dedup_key: String(r.dedup_key), lead_ref: personOf(r), ad_id: str(r.ad_id),
    event_name: r.event_name as QualityEvent["event_name"], event_time: String(r.event_time),
  }));
  return { events, truncated };
}

/** Website leads with the status given in the Leads tab. One per visit: its first lead event, as the Leads tab counts them. */
export async function loadMarkedLeads(db: SupabaseClient, clientId: string, b: Bounds): Promise<{ leads: MarkedLead[]; truncated: boolean }> {
  const ev = await fetchAllRows<{ session_id: string; ad_id: unknown }>((from, to) =>
    db.from("events").select("session_id, ad_id, ts").eq("client_id", clientId).in("name", ["lead", "form_submit"])
      .gte("ts", b.gte).lte("ts", b.lte).order("ts", { ascending: false }).order("id", { ascending: false }).range(from, to));
  if (ev.rows.length === 0) return { leads: [], truncated: false };
  const marks = await fetchAllRows<{ session_id: string; status: string }>((from, to) =>
    db.from("lead_marks").select("session_id, status").eq("client_id", clientId).order("session_id", { ascending: true }).range(from, to));
  const status = new Map(marks.rows.filter((r) => (LEAD_STATUSES as readonly string[]).includes(r.status)).map((r) => [r.session_id, r.status as LeadStatus]));
  const first = new Map<string, MarkedLead>();
  for (const r of ev.rows) first.set(String(r.session_id), { ad_id: str(r.ad_id), status: status.get(String(r.session_id)) ?? "new" });   // newest first: the oldest wins
  return { leads: [...first.values()], truncated: ev.truncated || marks.truncated };
}

/** The most this client wants to pay per qualified lead. `available` is false until migration 014 has been run. */
export async function loadQualityLimit(db: SupabaseClient, clientId: string): Promise<{ limit: number | null; available: boolean }> {
  const { data, error } = await db.from("quality_settings").select("max_cost_per_qualified_lead").eq("client_id", clientId).maybeSingle();
  if (error) { if (isMissing(error)) return { limit: null, available: false }; throw new Error("Could not read the limit."); }
  const n = Number((data as { max_cost_per_qualified_lead?: unknown } | null)?.max_cost_per_qualified_lead ?? NaN);
  return { limit: Number.isFinite(n) && n > 0 ? n : null, available: true };
}

/** Service role; the caller has checked the role. */
export async function saveQualityLimit(svc: SupabaseClient, tenantId: string, clientId: string, limit: number | null): Promise<"saved" | "missing" | "error"> {
  const { error } = await svc.from("quality_settings")
    .upsert({ client_id: clientId, tenant_id: tenantId, max_cost_per_qualified_lead: limit, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  return !error ? "saved" : isMissing(error) ? "missing" : "error";
}
