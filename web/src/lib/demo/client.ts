import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureTargetRows } from "@/lib/targets";
import { demoOutcomes } from "./generator";

export const DEMO_NAME = "Demo dental clinic";
export const NEEDS_MIGRATION = "The demo needs a database update first. Run supabase/migrations/017_demo_reduce.sql in the Supabase SQL Editor, then try again.";
/** INR per lead. The demo ads are built around this target. */
export const DEMO_TARGET = 400;
type Result = { ok: true; id: string; created: boolean } | { ok: false; status: number; error: string };
type Err = { code?: string; message?: string } | null;

/** Missing table, column or function: the migration has not been run. */
export const isNotMigrated = (e: Err) => !!e && (["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(e.code ?? "") || /does not exist|could not find the/i.test(e.message ?? ""));

/** Service-role client only; the caller has already checked the owner. One demo per agency (unique index). */
export async function createDemoClient(svc: SupabaseClient, tenantId: string, now = new Date()): Promise<Result> {
  const find = () => svc.from("clients").select("id").eq("tenant_id", tenantId).eq("is_demo", true).maybeSingle();
  const existing = await find();
  if (isNotMigrated(existing.error)) return { ok: false, status: 409, error: NEEDS_MIGRATION };
  if (existing.data) return { ok: true, id: (existing.data as { id: string }).id, created: false };

  const { data, error } = await svc.from("clients").insert({
    tenant_id: tenantId, name: DEMO_NAME, currency: "INR", timezone: "Asia/Kolkata", roas_source: "meta", business_type: "lead_gen",
    is_demo: true, created_at: now.toISOString(),
  }).select("id").single();
  if (error || !data) {
    if (isNotMigrated(error)) return { ok: false, status: 409, error: NEEDS_MIGRATION };
    const again = await find();      // two clicks at once: the unique index let one through
    if (again.data) return { ok: true, id: (again.data as { id: string }).id, created: false };
    return { ok: false, status: 500, error: "Could not create the demo client. Try again." };
  }
  const id = (data as { id: string }).id;

  // Extras. The demo works without them, so a failure here is not an error for the user.
  try {
    await svc.from("targets").insert({ client_id: id, metric: "cpl", min_value: null, max_value: DEMO_TARGET, updated_at: now.toISOString() });
    await ensureTargetRows(svc, id, "lead_gen");
    const anchor = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const events = demoOutcomes(id, anchor).map((e) => ({ ...e, tenant_id: tenantId, client_id: id, source: "demo", currency: e.revenue === null ? null : "INR" }));
    const r = await svc.from("conversion_events").insert(events);
    if (r.error) console.error("demo outcomes were not added");
  } catch {
    console.error("demo extras were not added");
  }
  return { ok: true, id, created: true };
}

/** Removes the agency's demo client and everything under it. The database function refuses any client that is not a demo. */
export async function removeDemoClient(svc: SupabaseClient, tenantId: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { data, error } = await svc.from("clients").select("id").eq("tenant_id", tenantId).eq("is_demo", true).maybeSingle();
  if (isNotMigrated(error)) return { ok: false, status: 409, error: NEEDS_MIGRATION };
  if (error) return { ok: false, status: 500, error: "Could not remove the demo client. Try again." };
  if (!data) return { ok: false, status: 404, error: "There is no demo client to remove." };
  const id = (data as { id: string }).id;
  // Read before the rows go: afterwards nothing would know these files any more, and they would fill the storage for good.
  const files = await Promise.all((["creative_images", "creative_videos"] as const).map(async (table) => {
    const q = await svc.from(table).select("storage_path").eq("client_id", id).limit(1000);       // an error: the table is not there yet
    return { bucket: table.replace("_", "-"), paths: ((q.data ?? []) as { storage_path: string }[]).map((x) => x.storage_path) };
  }));
  const r = await svc.rpc("remove_demo_client", { p_tenant: tenantId, p_client: id });
  if (isNotMigrated(r.error)) return { ok: false, status: 409, error: NEEDS_MIGRATION };
  if (r.error || r.data !== 1) return { ok: false, status: 500, error: "Could not remove the demo client. Try again." };
  await Promise.all(files.filter((f) => f.paths.length > 0).map(async (f) => {
    const gone = await svc.storage.from(f.bucket).remove(f.paths).catch(() => ({ error: true }));
    if (gone.error) console.error("demo files were not deleted");
  }));
  return { ok: true };
}
