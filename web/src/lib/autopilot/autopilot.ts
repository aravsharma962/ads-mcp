import type { SupabaseClient } from "@supabase/supabase-js";
import { getOwnedClient } from "@/lib/api";
import { loadActionsData } from "@/lib/actions/data";
import { applyAction } from "@/lib/actions/apply";
import {
  AUTOPILOT_MODES, DEFAULT_AUTOPILOT,
  type AutopilotMode, type AutopilotRun, type AutopilotSettings, type AutopilotSummary, type Decision,
} from "./types";

/** Platform kill switch. Anything but the exact value "1" keeps autopilot fully off. */
export const autopilotEnabled = () => process.env.AUTOPILOT_ENABLED === "1";

const SKIPPABLE = /already paused|no longer recommended|in progress/i;
const FAILED_CLIENT = "Autopilot could not finish for this client. Check the data service and try again.";

const asMode = (v: unknown): AutopilotMode => (AUTOPILOT_MODES as readonly string[]).includes(v as string) ? (v as AutopilotMode) : "off";

export async function loadSettings(db: SupabaseClient, clientId: string): Promise<AutopilotSettings> {
  const { data } = await db.from("autopilot_settings").select("mode, max_pauses_per_run, max_pauses_per_day").eq("client_id", clientId).maybeSingle();
  if (!data) return { ...DEFAULT_AUTOPILOT };
  const r = data as Partial<AutopilotSettings>;
  return {
    mode: asMode(r.mode),
    max_pauses_per_run: Number.isInteger(r.max_pauses_per_run) ? r.max_pauses_per_run! : DEFAULT_AUTOPILOT.max_pauses_per_run,
    max_pauses_per_day: Number.isInteger(r.max_pauses_per_day) ? r.max_pauses_per_day! : DEFAULT_AUTOPILOT.max_pauses_per_day,
  };
}

/** Service-role client only; the caller has already checked the owner. */
export async function saveSettings(svc: SupabaseClient, tenantId: string, clientId: string, input: AutopilotSettings): Promise<void> {
  const { error } = await svc.from("autopilot_settings").upsert({
    client_id: clientId, tenant_id: tenantId, mode: input.mode,
    max_pauses_per_run: input.max_pauses_per_run, max_pauses_per_day: input.max_pauses_per_day, updated_at: new Date().toISOString(),
  }, { onConflict: "client_id" });
  if (error) throw new Error("Could not save the autopilot settings.");
}

export async function loadRuns(db: SupabaseClient, clientId: string, limit = 30): Promise<AutopilotRun[]> {
  const { data } = await db.from("autopilot_runs").select("id, created_at, mode, ad_id, ad_name, decision, detail")
    .eq("client_id", clientId).order("created_at", { ascending: false }).limit(limit);
  return (data ?? []) as AutopilotRun[];
}

type Row = { tenantId: string; clientId: string; mode: AutopilotMode; ad_id: string; ad_name?: string | null; decision: Decision; detail?: string | null };

/** A logging problem must never hide or undo what autopilot already did, so it is reported and swallowed. */
async function record(svc: SupabaseClient, r: Row): Promise<void> {
  try {
    const { error } = await svc.from("autopilot_runs").insert({
      tenant_id: r.tenantId, client_id: r.clientId, created_at: new Date().toISOString(), mode: r.mode,
      ad_id: r.ad_id, ad_name: r.ad_name ?? null, decision: r.decision, detail: r.detail ? r.detail.slice(0, 500) : null,
    });
    if (error) console.error("autopilot_runs insert failed");
  } catch {
    console.error("autopilot_runs insert failed");
  }
}

async function countToday(svc: SupabaseClient, clientId: string, decision: Decision): Promise<number> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const { data } = await svc.from("autopilot_runs").select("id").eq("client_id", clientId).in("decision", [decision]).gte("created_at", start.toISOString());
  return ((data ?? []) as unknown[]).length;
}

/** Ads someone (autopilot or a person) already paused or resumed in the last week. Autopilot leaves them alone. */
async function recentlyTouched(svc: SupabaseClient, clientId: string): Promise<Set<string>> {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data } = await svc.from("action_log").select("ad_id").eq("client_id", clientId)
    .in("action", ["pause", "resume"]).in("status", ["ok", "unknown"]).gte("created_at", since);
  return new Set(((data ?? []) as { ad_id: string }[]).map((r) => r.ad_id));
}

/**
 * One cron pass over every client in dry_run or live mode. It can only ever pause ads (never scale or resume),
 * only on a high-confidence "pause" verdict, and never more than the per-run and per-day limits.
 */
export async function runAutopilot(svc: SupabaseClient): Promise<AutopilotSummary> {
  const sum: AutopilotSummary = { enabled: autopilotEnabled(), clients: 0, paused: 0, would_pause: 0, errors: 0 };
  if (!sum.enabled) return sum;

  const { data: rows } = await svc.from("autopilot_settings")
    .select("client_id, tenant_id, mode, max_pauses_per_run, max_pauses_per_day").in("mode", ["dry_run", "live"]);
  for (const s of (rows ?? []) as { client_id: string; tenant_id: string; mode: string; max_pauses_per_run: number; max_pauses_per_day: number }[]) {
    let mode = asMode(s.mode);
    if (mode === "off") continue;
    try {
      const client = await getOwnedClient(svc, s.tenant_id, s.client_id);
      if (!client) continue;
      if (client.is_demo && mode === "live") mode = "dry_run";   // a demo client is never live
      sum.clients++;
      const base = { tenantId: s.tenant_id, clientId: s.client_id, mode };
      const data = await loadActionsData({ ctx: { tenantId: s.tenant_id }, db: svc }, client);
      const touched = await recentlyTouched(svc, s.client_id);
      const candidates = data.actions
        // Live mode still acts on warning signs only. Pauses based on the cost target need a person's approval for now.
        .filter((a) => mode === "dry_run" || a.basis !== "target")
        .filter((a) => a.verdict === "pause" && a.confidence === "high" && a.recent.spend > 0 && !touched.has(a.ad_id))
        .sort((x, y) => y.recent.spend - x.recent.spend);
      if (candidates.length === 0) continue;

      const live = mode === "live";
      const doneToday = await countToday(svc, s.client_id, live ? "paused" : "would_pause");
      const remaining = Math.min(s.max_pauses_per_run, s.max_pauses_per_day - doneToday);
      if (remaining <= 0) {
        // One cap row per day is enough; the cron runs every few hours.
        if ((await countToday(svc, s.client_id, "cap_reached")) === 0) {
          await record(svc, { ...base, ad_id: "n/a", decision: "cap_reached", detail: `Daily limit of ${s.max_pauses_per_day} pauses reached.` });
        }
        continue;
      }

      let done = 0;
      let attempts = 0;
      for (const ad of candidates) {
        if (done >= remaining || attempts >= remaining * 3) break;   // skipped ads do not use up the limit, but attempts are bounded
        attempts++;
        if (!live) {
          await record(svc, { ...base, ad_id: ad.ad_id, ad_name: ad.name, decision: "would_pause", detail: ad.reasons.join(" ") });
          sum.would_pause++;
          done++;
          continue;
        }
        const r = await applyAction({ ctx: { tenantId: s.tenant_id, userId: null }, db: svc }, client, { ad_id: ad.ad_id, action: "pause" });
        if (r.status === 200) {
          await record(svc, { ...base, ad_id: ad.ad_id, ad_name: ad.name, decision: "paused", detail: ad.reasons.join(" ") });
          sum.paused++;
          done++;
          continue;
        }
        const msg = "error" in r.body ? r.body.error : "Pause did not go through.";
        const skipped = SKIPPABLE.test(msg);
        await record(svc, { ...base, ad_id: ad.ad_id, ad_name: ad.name, decision: skipped ? "skipped" : "error", detail: msg });
        if (!skipped) {
          sum.errors++;
          break;   // a real failure (writes off, hub or Meta down): stop this client now instead of retrying every ad
        }
      }
    } catch {
      sum.errors++;
      await record(svc, { tenantId: s.tenant_id, clientId: s.client_id, mode, ad_id: "n/a", decision: "error", detail: FAILED_CLIENT });
    }
  }
  return sum;
}
