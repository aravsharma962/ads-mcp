import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/actions/data";
import { EVENT_NAMES, type EventName, type EventRow, type RevenueSettings } from "./types";
import type { ParsedEvent } from "./webhook";

const COLS = "ad_id, campaign_id, adset_id, event_name, event_time, revenue, currency";
export const isUnique = (e: { code?: string; message?: string } | null) => !!e && (e.code === "23505" || /duplicate key|unique/i.test(e.message ?? ""));

/** A table or column that does not exist yet (its migration has not been run). */
export const isMissing = (e: { code?: string } | null | undefined) => !!e && ["42P01", "42703", "PGRST204", "PGRST205"].includes(e.code ?? "");

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Events inside [gte, lte] for one client. Capped by fetchAllRows; `truncated` says when more exist. */
export async function loadEvents(db: SupabaseClient, clientId: string, bounds: { gte: string; lte: string }): Promise<{ events: EventRow[]; truncated: boolean }> {
  const { rows, truncated } = await fetchAllRows<Record<string, unknown>>((from, to) =>
    db.from("conversion_events").select(COLS).eq("client_id", clientId).gte("event_time", bounds.gte).lte("event_time", bounds.lte).order("id").range(from, to));
  const events: EventRow[] = [];
  for (const r of rows) {
    if (!(EVENT_NAMES as readonly string[]).includes(r.event_name as string)) continue;
    events.push({
      ad_id: str(r.ad_id), campaign_id: str(r.campaign_id), adset_id: str(r.adset_id), event_name: r.event_name as EventName,
      event_time: String(r.event_time ?? ""), revenue: num(r.revenue), currency: str(r.currency),
    });
  }
  return { events, truncated };
}

export async function getSettings(db: SupabaseClient, clientId: string): Promise<RevenueSettings> {
  const { data } = await db.from("revenue_settings").select("enabled, secret_version").eq("client_id", clientId).maybeSingle();
  return getSettingsFromRow(data);
}

/**
 * Service role only; the caller has already checked the owner. `rotate` bumps the version, which changes the derived secret.
 * The write is conditional on the version we read, so two concurrent changes cannot overwrite each other: the loser re-reads
 * and applies its own change on top. Enabling never touches secret_version, and the version never goes down.
 */
export async function saveSettings(svc: SupabaseClient, tenantId: string, clientId: string, patch: { enabled?: boolean; rotate?: boolean }): Promise<RevenueSettings> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data: row, error: readErr } = await svc.from("revenue_settings").select("enabled, secret_version").eq("client_id", clientId).maybeSingle();
    if (readErr) throw new Error("Could not save the revenue settings.");
    const now = new Date().toISOString();
    if (!row) {
      const first: RevenueSettings = { enabled: patch.enabled ?? false, secret_version: patch.rotate ? 2 : 1 };
      const { error } = await svc.from("revenue_settings").insert({ client_id: clientId, tenant_id: tenantId, enabled: first.enabled, secret_version: first.secret_version, updated_at: now });
      if (!error) return first;
      if (isUnique(error)) continue;                                     // someone created it first: re-read
      throw new Error("Could not save the revenue settings.");
    }
    const cur = getSettingsFromRow(row);
    const next: RevenueSettings = { enabled: patch.enabled ?? cur.enabled, secret_version: patch.rotate ? cur.secret_version + 1 : cur.secret_version };
    const { data: done, error } = await svc.from("revenue_settings")
      .update({ enabled: next.enabled, secret_version: next.secret_version, updated_at: now })
      .eq("client_id", clientId).eq("secret_version", cur.secret_version).select("client_id");
    if (error) throw new Error("Could not save the revenue settings.");
    if (Array.isArray(done) && done.length > 0) return next;
    // the version moved under us: loop and apply the change on top of the new state
  }
  throw new Error("Could not save the revenue settings.");
}

function getSettingsFromRow(data: unknown): RevenueSettings {
  const r = data as { enabled?: unknown; secret_version?: unknown } | null;
  const v = Number(r?.secret_version);
  return { enabled: r?.enabled === true, secret_version: Number.isInteger(v) && v >= 1 ? v : 1 };
}

const sameInstant = (a: unknown, b: unknown) => { const x = Date.parse(String(a)), y = Date.parse(String(b)); return Number.isFinite(x) && Number.isFinite(y) && x === y; };

/**
 * Inserts one consented event. The identity of an event is (client, event_name, dedup_key).
 * The identical event again is "duplicate" (harmless retry); the same identity with a different time, amount or currency
 * is "conflict": we keep the first one and tell the sender, rather than silently dropping a changed sale.
 */
export async function insertEvent(svc: SupabaseClient, tenantId: string, clientId: string, e: ParsedEvent, source: "entylo" | "inbox" = "entylo"): Promise<"created" | "duplicate" | "conflict" | "error"> {
  const row: Record<string, unknown> = {
    tenant_id: tenantId, client_id: clientId, source, dedup_key: e.dedup_key, lead_ref: e.lead_ref,
    campaign_id: e.campaign_id, adset_id: e.adset_id, ad_id: e.ad_id, event_name: e.event_name, event_time: e.event_time,
    revenue: e.revenue, currency: e.currency,
  };
  let { error } = await svc.from("conversion_events").insert(e.meta_lead_id ? { ...row, meta_lead_id: e.meta_lead_id } : row);
  // Before migration 014 there is no column for the Meta lead id: keep the event, leave the id out.
  if (error && e.meta_lead_id && isMissing(error)) ({ error } = await svc.from("conversion_events").insert(row));
  if (!error) return "created";
  if (!isUnique(error)) return "error";
  const { data, error: readErr } = await svc.from("conversion_events").select("event_time, revenue, currency")
    .eq("client_id", clientId).eq("event_name", e.event_name).eq("dedup_key", e.dedup_key).maybeSingle();
  if (readErr || !data) return "error";
  const ex = data as { event_time?: unknown; revenue?: unknown; currency?: unknown };
  const same = sameInstant(ex.event_time, e.event_time) && num(ex.revenue) === num(e.revenue) && str(ex.currency) === str(e.currency);
  if (!same) return "conflict";
  if (e.meta_lead_id) {
    const { data: held } = await svc.from("conversion_events").select("meta_lead_id")
      .eq("client_id", clientId).eq("event_name", e.event_name).eq("dedup_key", e.dedup_key).maybeSingle();
    const first = str((held as { meta_lead_id?: unknown } | null)?.meta_lead_id);
    if (first && first !== e.meta_lead_id) return "conflict";
  }
  return "duplicate";
}

/** Consent withdrawn: delete the one stored event through the service-role-only database function. Returns how many rows went. */
export async function eraseEvent(svc: SupabaseClient, clientId: string, eventName: string, dedupKey: string): Promise<number | null> {
  const { data, error } = await svc.rpc("erase_conversion_event", { p_client: clientId, p_event_name: eventName, p_dedup_key: dedupKey });
  if (error) return null;
  const n = Number(data);
  return Number.isFinite(n) ? n : 0;
}

/** Reads at most `max` bytes. Returns null when the body is larger (or the declared length already is). */
export async function readCappedBody(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { try { await reader.cancel(); } catch { /* ignore */ } return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}
