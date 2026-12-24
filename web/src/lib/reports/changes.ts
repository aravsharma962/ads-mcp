import type { SupabaseClient } from "@supabase/supabase-js";

type Row = { ad_name: string | null; action: string; before: unknown; after: unknown };

const budget = (v: unknown): number | null => {
  const n = (v as { daily_budget?: unknown } | null)?.daily_budget;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

/** One change from the log in plain words, or null when it is not something a client should read about. */
export function describeChange(r: Row): string | null {
  const ad = r.ad_name ? `"${r.ad_name}"` : "one ad";
  if (r.action === "pause") return `Paused ${ad}.`;
  if (r.action === "resume") return `Turned ${ad} back on.`;
  if (r.action !== "scale" && r.action !== "reduce") return null;
  const before = budget(r.before), after = budget(r.after);
  const pct = before !== null && after !== null ? Math.round(Math.abs(after / before - 1) * 100) : 0;
  return `${r.action === "scale" ? "Raised" : "Lowered"} the budget behind ${ad}${pct > 0 ? ` by ${pct}%` : ""}.`;
}

/** Changes that Meta confirmed (status ok) between the two instants, oldest first. */
export async function loadChanges(db: SupabaseClient, clientId: string, bounds: { gte: string; lte: string }): Promise<string[]> {
  const { data, error } = await db.from("action_log").select("ad_name, action, before, after, created_at").eq("client_id", clientId)
    .in("status", ["ok"]).gte("created_at", bounds.gte).lte("created_at", bounds.lte).order("created_at", { ascending: true }).limit(20);
  if (error) return [];
  return ((data ?? []) as Row[]).flatMap((r) => describeChange(r) ?? []);
}
