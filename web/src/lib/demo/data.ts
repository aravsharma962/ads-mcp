import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import type { Level } from "@/lib/performance";
import { demoRows, demoState, lowered, raised, type DemoChange, type DemoRow } from "./generator";

type Db = Pick<SupabaseClient, "from">;

/** Calendar date of an instant in the client's time zone. */
function dayIn(timezone: string, at: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** The demo's own state is its change log: simulated changes are written there and replayed here, oldest first. */
async function loadChanges(db: Db, client: ClientRow): Promise<DemoChange[]> {
  const { data, error } = await db.from("action_log").select("action, object_id, created_at")
    .eq("client_id", client.id).eq("status", "ok").order("created_at", { ascending: true }).limit(1000);
  if (error) throw new Error("demo changes could not be read");
  return ((data ?? []) as { action: DemoChange["action"]; object_id: string; created_at: string }[])
    .map((r) => ({ action: r.action, object_id: r.object_id, date: dayIn(client.timezone, new Date(r.created_at)) }));
}

/** Takes the place of the hub for a demo client. Same row shape as the hub's insights tools. */
export async function demoInsights(db: Db, client: ClientRow, range: { from: string; to: string }, level: Level): Promise<{ currency: string; rows: DemoRow[] }> {
  const today = dayIn(client.timezone, new Date());
  const anchor = client.created_at && Number.isFinite(Date.parse(client.created_at)) ? dayIn(client.timezone, new Date(client.created_at)) : today;
  return { currency: client.currency, rows: demoRows({ clientId: client.id, anchor, today, from: range.from, to: range.to, level, changes: await loadChanges(db, client) }) };
}

const MIN_BUDGET = 10_000;   // paise a day

/**
 * Takes the place of the hub's write tools for a demo client: same answers, same refusals, no network.
 * The caller records the change in action_log, which is what changes the numbers from the next day on.
 */
export async function simulateWrite(db: Db, client: ClientRow, tool: string, args: Record<string, unknown>): Promise<{ before: Record<string, unknown>; after: Record<string, unknown> }> {
  if (client.is_demo !== true) throw new Error("only a demo client can be simulated");
  const state = demoState(await loadChanges(db, client));
  const id = String(args.object_id ?? "");
  if (tool === "meta_set_status") {
    const now = state.paused.has(id) ? "PAUSED" : "ACTIVE";
    if (args.status === now) throw new Error(`unchanged: this ad is already ${now === "PAUSED" ? "paused" : "running"} in the demo, so nothing was changed.`);
    return { before: { status: now }, after: { status: args.status } };
  }
  const old = state.budget.get(id);
  if (old === undefined) throw new Error("budget_not_here: this object has no daily budget in the demo.");
  if (tool === "meta_raise_budget") return { before: { daily_budget: old }, after: { daily_budget: raised(old) } };
  if (tool === "meta_lower_budget") {
    if (lowered(old) < MIN_BUDGET) throw new Error("unchanged: this budget is already close to the smallest one allowed, so it was not lowered.");
    return { before: { daily_budget: old }, after: { daily_budget: lowered(old) } };
  }
  throw new Error("this change is not part of the demo");
}
