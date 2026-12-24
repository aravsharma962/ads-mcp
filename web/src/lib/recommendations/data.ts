import type { SupabaseClient } from "@supabase/supabase-js";
import type { TouchedMap } from "./types";

const isBudget = (action: string) => action === "scale" || action === "reduce";
const WEEK = 7 * 86_400_000;

/** Pause, resume and budget changes from the last 7 days, newest wins. Read only. */
export async function loadTouched(db: SupabaseClient, clientId: string, now: number): Promise<TouchedMap> {
  const { data } = await db.from("action_log").select("ad_id, action, created_at").eq("client_id", clientId)
    .in("action", ["pause", "resume", "scale", "reduce"]).in("status", ["ok", "unknown", "pending"])
    .gte("created_at", new Date(now - WEEK).toISOString());
  const out: TouchedMap = new Map();
  for (const r of (data ?? []) as { ad_id: string; action: "pause" | "resume" | "scale" | "reduce"; created_at: string }[]) {
    const at = Date.parse(r.created_at);
    if (!Number.isFinite(at)) continue;
    const prev = out.get(r.ad_id);
    // A pause or resume matters more than a budget change, because it blocks for 7 days instead of 3.
    if (!prev || at > prev.at || (isBudget(prev.action) && !isBudget(r.action))) out.set(r.ad_id, { action: r.action, at });
  }
  return out;
}
