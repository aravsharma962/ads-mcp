import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { autopilotEnabled } from "@/lib/autopilot/autopilot";
import { isNotMigrated } from "@/lib/demo/client";
import { callTool, listTools } from "@/lib/hub";

/** yes / no / unknown. "off" is a switch that is off on purpose, so it is not shown as a fault. */
export type HealthState = "yes" | "no" | "off" | "unknown";
export type HealthItem = { id: string; label: string; state: HealthState; /** What to do, in one sentence. Never a value, address or error text. */ next: string | null };
export type HealthGroup = { title: string; items: HealthItem[] };

/** One table (or column) that exists only after the migration has been run. Every migration from 008 on needs a line here. */
export const MIGRATION_PROBES: { file: string; table: string; column?: string }[] = [
  { file: "008_decisions.sql", table: "decisions" },
  { file: "009_profile_roles.sql", table: "business_profiles" },
  { file: "010_brain.sql", table: "brain_sources" },
  { file: "011_competitors_creative.sql", table: "creative_assets" },
  { file: "012_growth_experiments.sql", table: "experiments" },
  { file: "013_revenue_plans.sql", table: "conversion_events" },
  { file: "014_lead_quality.sql", table: "quality_settings" },
  { file: "015_reports.sql", table: "report_settings" },
  { file: "016_creative_images.sql", table: "creative_concepts" },
  { file: "017_demo_reduce.sql", table: "cron_heartbeats" },
  { file: "018_bulk_ads.sql", table: "bulk_jobs" },
  { file: "019_creative_videos.sql", table: "creative_videos" },
  { file: "020_overview_alerts.sql", table: "client_snapshots" },
  { file: "021_lead_inbox.sql", table: "inbox_leads" },
  { file: "022_google_ads.sql", table: "google_connections", column: "tenant_id" },
];
/** The autopilot job runs every 3 hours. Two missed runs mean something is wrong. */
const CRON_LATE_MS = 7 * 3_600_000;

const item = (id: string, label: string, state: HealthState, next: string): HealthItem => ({ id, label, state, next: state === "yes" ? null : next });
const yes = (b: boolean): HealthState => (b ? "yes" : "no");
const on = (b: boolean): HealthState => (b ? "yes" : "off");

async function probe(svc: SupabaseClient, p: (typeof MIGRATION_PROBES)[number]): Promise<HealthItem> {
  const label = `Database update ${p.file}`;
  try {
    const { error } = await svc.from(p.table).select(p.column ?? "*").limit(1);
    if (!error) return item(p.file, label, "yes", "");
    if (isNotMigrated(error)) return item(p.file, label, "no", `Open the Supabase SQL Editor, paste supabase/migrations/${p.file} and press Run.`);
  } catch { /* fall through */ }
  return item(p.file, label, "unknown", "The database did not answer. Reload this page in a minute.");
}

async function hubItems(tenantId: string): Promise<HealthItem[]> {
  const labels = [["builder", "Campaign builder reachable"], ["builder_cap", "Budget cap set for new campaigns"], ["hub_writes", "Changes in Meta switched on in the data service"]] as const;
  const unknown = (why: string) => labels.map(([id, l]) => item(id, l, "unknown", why));
  if (!process.env.HUB_URL || !process.env.HUB_SERVICE_SECRET) {
    return [item("hub", "Data service reachable", "no", "Set HUB_URL and HUB_SERVICE_SECRET in the web project on Vercel, then redeploy."), ...unknown("Connect the data service first.")];
  }
  let tools: string[];
  try {
    tools = (await listTools(tenantId)).map((t) => t.name);
  } catch {
    return [item("hub", "Data service reachable", "no", "Check that the hub project is deployed and that HUB_SERVICE_SECRET is the same in both Vercel projects."), ...unknown("Fix the data service first.")];
  }
  const hub = item("hub", "Data service reachable", "yes", "");
  if (!tools.includes("platform_status")) return [hub, ...unknown("The data service runs an older version. Redeploy the hub project on Vercel.")];
  try {
    const s = (await callTool(tenantId, "platform_status", {})) as Record<string, unknown>;
    return [
      hub,
      item("builder", "Campaign builder reachable", yes(s?.builder_reachable === true), s?.builder_configured === true
        ? "The builder did not answer. A free instance needs about a minute to wake up, so reload this page once before looking further."
        : "Set BYADS_URL and BYADS_API_KEY in the hub project on Vercel. It is needed only to create campaigns and audiences."),
      item("builder_cap", "Budget cap set for new campaigns", yes(s?.budget_cap_set === true), "Set BYADS_MAX_DAILY_BUDGET_MINOR in the hub project. Without it no campaign with a budget can be created."),
      item("hub_writes", "Changes in Meta switched on in the data service", on(s?.writes_enabled === true), "This is right until you test with a Meta test account. Then follow docs/first-meta-test.md."),
    ];
  } catch {
    return [hub, ...unknown("The data service did not answer in time. Reload this page in a minute.")];
  }
}

async function cronItem(svc: SupabaseClient, now: Date, id: string, name: string, workflow: string, label: string, lateMs: number): Promise<HealthItem> {
  const fix = `Set CRON_SECRET in the web project, add CRON_SECRET and AUTOPILOT_URL as GitHub secrets, then run the ${workflow} workflow once by hand.`;
  try {
    const { data, error } = await svc.from("cron_heartbeats").select("last_run_at").eq("name", name).maybeSingle();
    if (error) return item(id, label, "unknown", isNotMigrated(error) ? "Run 017_demo_reduce.sql first, then this can be checked." : "The database did not answer. Reload this page in a minute.");
    if (!data) return item(id, label, "no", fix);
    const age = now.getTime() - Date.parse((data as { last_run_at: string }).last_run_at);
    if (age < lateMs) return item(id, label, "yes", "");
    const hours = Math.floor(age / 3_600_000);
    return item(id, label, "no", `The last run was ${hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`} ago. Open Actions on GitHub and look at the ${workflow} workflow.`);
  } catch {
    return item(id, label, "unknown", "The database did not answer. Reload this page in a minute.");
  }
}

function aiItem(): HealthItem {
  const openai = (process.env.AI_PROVIDER ?? "claude").toLowerCase() === "openai";
  const ok = openai ? !!(process.env.OPENAI_API_KEY && process.env.AI_MODEL_OPENAI) : !!(process.env.ANTHROPIC_API_KEY && process.env.AI_MODEL_CLAUDE);
  return item("ai", "AI key and model set", yes(ok), `Set ${openai ? "OPENAI_API_KEY and AI_MODEL_OPENAI" : "ANTHROPIC_API_KEY and AI_MODEL_CLAUDE"} in the web project. Only the Assistant and the drafts need it.`);
}

/** Service-role client; the caller has already checked the owner. */
export async function collectHealth(svc: SupabaseClient, tenantId: string, now = new Date()): Promise<HealthGroup[]> {
  const [hub, migrations, cron, checks] = await Promise.all([hubItems(tenantId), Promise.all(MIGRATION_PROBES.map((p) => probe(svc, p))), cronItem(svc, now, "cron", "autopilot", "autopilot", "Autopilot schedule ran in the last 7 hours", CRON_LATE_MS),
    cronItem(svc, now, "cron_checks", "checks", "jobs", "Alerts and leads schedule ran in the last 3 hours", 3 * 3_600_000)]);
  const [dataService, builder, cap, hubWrites] = hub;
  return [
    { title: "Services", items: [dataService, builder, cap, aiItem()] },
    { title: "Database", items: migrations },
    { title: "Switches", items: [
      item("web_writes", "Changes in Meta switched on in the web app", on(process.env.META_WRITES_ENABLED === "1"), "This is right until you test with a Meta test account. Then follow docs/first-meta-test.md."),
      hubWrites,
      item("autopilot", "Autopilot switched on", on(autopilotEnabled()), "Set AUTOPILOT_ENABLED to 1 in the web project when you want dry runs. See docs/autopilot.md."),
      cron,
      checks,
    ] },
  ];
}
