import type { SupabaseClient } from "@supabase/supabase-js";

/** Notes that a scheduled job ran, for the setup page. Never fails the job. Call it from every cron route. */
export async function recordCronRun(svc: SupabaseClient, name: string, now = new Date()): Promise<void> {
  try {
    const { error } = await svc.from("cron_heartbeats").upsert({ name, last_run_at: now.toISOString() }, { onConflict: "name" });
    if (error) console.error("cron heartbeat was not saved");
  } catch {
    console.error("cron heartbeat was not saved");
  }
}
