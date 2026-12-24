import type { SupabaseClient } from "@supabase/supabase-js";
import { getOwnedClient, type ClientRow } from "@/lib/api";
import { fetchAllRows, fetchPerformance, loadActionsData, todayIn } from "@/lib/actions/data";
import { accountCostLimit } from "@/lib/actions/target-check";
import { resultCount } from "@/lib/actions/verdicts";
import { listDecisions } from "@/lib/decisions/store";
import { recommend } from "@/lib/recommendations/recommend";
import { loadTouched } from "@/lib/recommendations/data";
import { cleanText } from "./client-report";
import { dailyText, type Language } from "./daily-text";
import { NotSetUpError, check, isMissingTable, isUnique } from "./db";
import { deliver, loadWebhook, webhookConfigured, type SummaryRow } from "./webhook";

const NOUN = { lead_gen: "lead", saas_b2b: "signup", ecommerce: "purchase" } as const;
const COLS = "id, tenant_id, client_id, day, language, body, webhook_status, webhook_attempts, webhook_at";
const asLanguage = (v: unknown): Language => (v === "english" ? "english" : "hinglish");

export type DailySettings = { daily_enabled: boolean; language: Language };

export async function loadDailySettings(db: SupabaseClient, clientId: string): Promise<DailySettings> {
  const { data, error } = await db.from("report_settings").select("daily_enabled, language").eq("client_id", clientId).maybeSingle();
  check(error, "Could not load the daily summary settings.");
  const r = data as Partial<DailySettings> | null;
  return { daily_enabled: r?.daily_enabled === true, language: asLanguage(r?.language) };
}

/** Service role only; the caller has checked the role. */
export async function saveDailySettings(svc: SupabaseClient, tenantId: string, clientId: string, s: DailySettings): Promise<void> {
  const { error } = await svc.from("report_settings").upsert({ client_id: clientId, tenant_id: tenantId, ...s, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  check(error, "Could not save the daily summary settings.");
}

export type DailySummary = { id: string; day: string; language: Language; body: string; webhook_status: string };

export async function listSummaries(db: SupabaseClient, clientId: string, limit = 14): Promise<DailySummary[]> {
  const { data, error } = await db.from("daily_summaries").select("id, day, language, body, webhook_status").eq("client_id", clientId).order("day", { ascending: false }).limit(limit);
  check(error, "Could not load the daily summaries.");
  return ((data ?? []) as DailySummary[]).map((r) => ({ id: r.id, day: r.day, language: asLanguage(r.language), body: r.body, webhook_status: r.webhook_status }));
}

/** The day before today in the client's own time zone. */
export const yesterdayIn = (timezone: string | null | undefined, now: Date): string =>
  new Date(Date.parse(`${todayIn(timezone, now)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

async function findRow(svc: SupabaseClient, clientId: string, day: string): Promise<SummaryRow | null> {
  const { data, error } = await svc.from("daily_summaries").select(COLS).eq("client_id", clientId).eq("day", day).maybeSingle();
  check(error, "Could not load the daily summary.");
  return (data as SummaryRow | null) ?? null;
}

/**
 * Yesterday's summary for one client: the stored one when it exists, otherwise a new one. One row per client per day,
 * guaranteed by the database. Null when no ad account is connected. Throws on hub failure, so nothing wrong is stored.
 */
export async function ensureDaily(svc: SupabaseClient, client: ClientRow, language: Language, now = new Date()): Promise<{ row: SummaryRow; created: boolean } | null> {
  const day = yesterdayIn(client.timezone, now);
  const existing = await findRow(svc, client.id, day);
  if (existing) return { row: existing, created: false };

  const a = { ctx: { tenantId: client.tenant_id }, db: svc };
  const [data, perf] = await Promise.all([loadActionsData(a, client), fetchPerformance(a, client, { from: day, to: day }, "ad")]);
  if (perf.accounts === 0) return null;
  const type = client.business_type;
  let spend = 0, results = 0;
  for (const r of perf.rows) { spend += r.spend; results += resultCount(r, type); }

  const touched = await loadTouched(svc, client.id, now.getTime());
  const { recommendations } = recommend({ actions: data.actions, rules: data.rules, touched, now: now.getTime() });
  const settled = new Set((await listDecisions(svc, client.id, { statuses: ["approved", "executing"], now })).map((d) => d.ad_id));
  const decisions = recommendations.filter((r) => r.action !== "hold" && !settled.has(r.ad_id)).map((r) => cleanText(r.name, 80) || "Ad without a name");

  const body = dailyText({
    clientName: client.name, day, currency: perf.currency || client.currency, noun: NOUN[type], spend, results, decisions,
    limit: accountCostLimit({ type, targets: data.targets, rows: [...data.recent.rows, ...data.previous.rows] }),
  }, language).slice(0, 2000);
  const hookOn = webhookConfigured() && (await loadWebhook(svc, client.tenant_id)).enabled;
  const { data: saved, error } = await svc.from("daily_summaries").insert({
    tenant_id: client.tenant_id, client_id: client.id, day, language, body, webhook_status: hookOn ? "pending" : "off", webhook_attempts: 0, webhook_at: null, created_at: now.toISOString(),
  }).select(COLS).single();
  if (isUnique(error)) {                                     // another run was faster: use its row
    const row = await findRow(svc, client.id, day);
    if (row) return { row, created: false };
  }
  check(error, "Could not save the daily summary.");
  return { row: saved as SummaryRow, created: true };
}

export type DailyRun = { set_up: boolean; clients: number; created: number; existing: number; no_account: number; sent: number; send_failed: number; errors: number; not_reached: number };

const PARALLEL = 3;
/** No new client is started after this, so the run ends before the 60 second limit. The next run picks up the rest. */
const START_WINDOW_MS = 30_000;

/** One cron pass. Only clients whose agency switched the daily summary on. Reads ads data, never changes anything in Meta. */
export async function runDaily(svc: SupabaseClient, now = new Date(), clock: () => number = Date.now): Promise<DailyRun> {
  const sum: DailyRun = { set_up: true, clients: 0, created: 0, existing: 0, no_account: 0, sent: 0, send_failed: 0, errors: 0, not_reached: 0 };
  let missing = false;
  let queue: { client_id: string; tenant_id: string; language: string }[];
  try {
    queue = (await fetchAllRows<(typeof queue)[number]>((from, to) => {
      const q = svc.from("report_settings").select("client_id, tenant_id, language").eq("daily_enabled", true).order("client_id").range(from, to);
      return Promise.resolve(q).then((r) => { if (isMissingTable(r.error)) missing = true; return r; });
    })).rows;
  } catch {
    if (missing) return { ...sum, set_up: false };
    throw new Error("Could not load the daily summary settings.");
  }

  const started = clock();
  let i = 0;
  const worker = async () => {
    while (i < queue.length) {
      const s = queue[i++];
      if (clock() - started > START_WINDOW_MS) { sum.not_reached++; continue; }
      try {
        const client = await getOwnedClient(svc, s.tenant_id, s.client_id);
        if (!client) continue;
        sum.clients++;
        const r = await ensureDaily(svc, client, asLanguage(s.language), now);
        if (!r) { sum.no_account++; continue; }
        if (r.created) sum.created++; else sum.existing++;
        if ((client as { is_demo?: unknown }).is_demo === true) continue;      // sample numbers never leave the app
        const d = await deliver(svc, r.row, now);
        if (d === "sent") sum.sent++; else if (d === "failed") sum.send_failed++;
      } catch (e) {
        if (e instanceof NotSetUpError) sum.set_up = false;
        sum.errors++;
        console.error("daily summary failed for one client");
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return sum;
}
