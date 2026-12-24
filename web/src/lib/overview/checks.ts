import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows, fetchPerformance, todayIn, type Performance } from "@/lib/actions/data";
import { parseActionRules } from "@/lib/actions/rules";
import { accountCostLimit } from "@/lib/actions/target-check";
import { resultCount, resultLabel } from "@/lib/actions/verdicts";
import { NotSetUpError, check } from "@/lib/alerts/db";
import { deliverForTenant, listDeliveryTenants, tidyDeliveries } from "@/lib/alerts/deliver";
import { evaluateRule, periodRange, periodsNeeded, type Hit, type Range } from "@/lib/alerts/evaluate";
import type { Noun, Period } from "@/lib/alerts/rules";
import { listRules, proposePauses, recount, syncAlerts } from "@/lib/alerts/store";
import { getOwnedClient, type ClientRow } from "@/lib/api";
import { HubError } from "@/lib/hub";
import type { Targets } from "@/lib/metrics";
import type { PerfRow } from "@/lib/performance";
import { isMissingTable, isUnique } from "@/lib/reports/db";
import { loadTargets } from "@/lib/targets";
import type { Problem, SnapshotState } from "./types";

const HOUR = 3_600_000;
/** The schedule reads a client at most once an hour. A person can ask again after 5 minutes. */
export const SCHEDULE_GAP_MS = HOUR;
export const MANUAL_GAP_MS = 5 * 60_000;

export type Snapshot = {
  window_from: string; window_to: string; currency: string; result_label: Noun; spend: number; results: number; cost: number | null; cost_limit: number | null; state: SnapshotState;
};

/** Which plain sentence fits a failed read. The error text itself is never stored or shown. */
export function problemOf(e: unknown): Problem {
  if (!(e instanceof HubError)) return "read_failed";
  if (e.status === 429 || /request limit reached|too many calls|rate limit/i.test(e.message)) return "busy";
  if (/access token|session has expired|do not have access to this account/i.test(e.message)) return "reconnect";
  return "read_failed";
}

type Getter = (r: Range) => Promise<Performance>;
/** Each date range is read once per check, however many rules, the snapshot and the pause check need it. */
function reader(svc: SupabaseClient, client: ClientRow): Getter {
  const seen = new Map<string, Promise<Performance>>();
  return (r) => {
    const k = `${r.from}|${r.to}`;
    let p = seen.get(k);
    if (!p) { p = fetchPerformance({ ctx: { tenantId: client.tenant_id }, db: svc }, client, r, "ad"); seen.set(k, p); }
    return p;
  };
}

/** The last 7 full days against the client's target. Same rules as Today. */
export function toSnapshot(client: ClientRow, week: Performance, targets: Targets, earlier: PerfRow[], range: Range): Snapshot {
  const type = client.business_type;
  let spend = 0, results = 0;
  for (const r of week.rows) { spend += r.spend; results += resultCount(r, type); }
  const limit = accountCostLimit({ type, targets, rows: [...week.rows, ...earlier] });
  const cost = results > 0 ? spend / results : null;
  const state: SnapshotState = week.accounts === 0 ? "not_connected" : spend <= 0 ? "no_spend" : cost === null ? "no_results" : limit === null ? "no_target" : cost <= limit ? "on_target" : "over_target";
  return { window_from: range.from, window_to: range.to, currency: week.currency || client.currency, result_label: resultLabel(type) as Noun, spend, results, cost, cost_limit: limit, state };
}

/** Reads the 7 days (and for shops the 7 before, which the sale value needs). Throws when the ad account cannot be read. */
export async function readWeek(client: ClientRow, get: Getter, targets: Targets, today: string): Promise<{ snapshot: Snapshot; week: Performance }> {
  const range = periodRange("last_7d", today);
  const before = periodRange("last_7d", range.from);
  const [week, earlier] = await Promise.all([get(range), client.business_type === "ecommerce" ? get(before) : null]);
  return { snapshot: toSnapshot(client, week, targets, earlier?.rows ?? [], range), week };
}

/** The demo client only: worked out on the spot from made-up numbers, so it is never empty. Nothing leaves the app. */
export async function demoSnapshot(db: SupabaseClient, client: ClientRow, now: Date): Promise<Snapshot> {
  if (client.is_demo !== true) throw new Error("only for the demo client");
  return (await readWeek(client, reader(db, client), await loadTargets(db, client.id, client.business_type), todayIn(client.timezone, now))).snapshot;
}

/** Takes the client for one check. Only one caller gets it, and only when the last try is long enough ago. */
export async function claimCheck(svc: SupabaseClient, tenantId: string, clientId: string, now: Date, gapMs: number): Promise<boolean> {
  const at = now.toISOString();
  const found = await svc.from("client_snapshots").select("attempted_at").eq("client_id", clientId).maybeSingle();
  check(found.error, "Could not start the check.");
  if (!found.data) {
    const { error } = await svc.from("client_snapshots").insert({ client_id: clientId, tenant_id: tenantId, attempted_at: at, open_alerts: 0, checked_at: null });
    if (isUnique(error)) return false;
    check(error, "Could not start the check.");
    return true;
  }
  const { data, error } = await svc.from("client_snapshots").update({ attempted_at: at }).eq("client_id", clientId).lte("attempted_at", new Date(now.getTime() - gapMs).toISOString()).select("client_id");
  check(error, "Could not start the check.");
  return ((data ?? []) as unknown[]).length === 1;
}

export type CheckResult = { ok: boolean; problem: Problem | null; new_alerts: number; proposals: number };

/** One client, already claimed: reads the numbers once, saves the snapshot, then applies the rules. Never changes anything in Meta. */
export async function checkClient(svc: SupabaseClient, client: ClientRow, now: Date): Promise<CheckResult> {
  const today = todayIn(client.timezone, now);
  const [targets, all] = await Promise.all([loadTargets(svc, client.id, client.business_type), listRules(svc, client.id)]);
  const rules = all.filter((r) => r.enabled);
  const get = reader(svc, client);
  const periods = periodsNeeded(rules);
  // Started together. Extra periods may fail on their own: then only the rules that need them wait for the next check.
  const extra = Promise.allSettled(periods.map((p) => get(periodRange(p, today))));
  let read: Awaited<ReturnType<typeof readWeek>>;
  try {
    read = await readWeek(client, get, targets, today);
  } catch (e) {
    await extra;
    const problem = problemOf(e);
    const { error } = await svc.from("client_snapshots").update({ problem }).eq("client_id", client.id);      // the last good numbers stay
    check(error, "Could not save the check.");
    return { ok: false, problem, new_alerts: 0, proposals: 0 };
  }
  const { snapshot, week } = read;
  const saved = await svc.from("client_snapshots").update({ ...snapshot, problem: null, checked_at: now.toISOString() }).eq("client_id", client.id);
  check(saved.error, "Could not save the check.");

  const rows: Partial<Record<Period, PerfRow[]>> = {};
  (await extra).forEach((r, i) => { if (r.status === "fulfilled") rows[periods[i]] = r.value.rows; });
  const input = { type: client.business_type, currency: snapshot.currency, limit: snapshot.cost_limit, minImpressions: parseActionRules(client.action_rules).min_impressions, rows };
  const hits = new Map<string, Hit[] | null>(rules.map((r) => [r.id, week.accounts === 0 ? [] : evaluateRule(r, input)]));
  const { created } = await syncAlerts(svc, client, rules, hits, today, now);
  let proposals = 0;
  try {
    proposals = await proposePauses(svc, client, created, get, targets, today, now);
  } catch {
    console.error("pause suggestions failed for one client");      // the alerts themselves are saved
  }
  await recount(svc, client.id);
  return { ok: true, problem: null, new_alerts: created.length, proposals };
}

/** "Check now" for one client. null when it was checked less than 5 minutes ago. */
export async function checkNow(svc: SupabaseClient, client: ClientRow, now = new Date()): Promise<CheckResult | null> {
  if (!(await claimCheck(svc, client.tenant_id, client.id, now, MANUAL_GAP_MS))) return null;
  const r = await checkClient(svc, client, now);
  try { await deliverForTenant(svc, client.tenant_id, now); } catch { console.error("alert delivery failed for one agency"); }
  return r;
}

export type ChecksRun = { set_up: boolean; clients: number; checked: number; unreadable: number; recent: number; not_reached: number; new_alerts: number; proposals: number; sent: number; send_failed: number; errors: number };

const PARALLEL = 4;
/** No new client after this, and no new agency's messages after the second one, so the run ends before the 60 second limit. */
const START_WINDOW_MS = 25_000, SEND_WINDOW_MS = 45_000;

async function pool<T>(items: T[], work: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => { while (i < items.length) await work(items[i++]); }));
}

/** One pass of the schedule, meant for every 30 minutes: the clients checked longest ago come first, then waiting messages go out. */
export async function runChecks(svc: SupabaseClient, now = new Date(), clock: () => number = Date.now): Promise<ChecksRun> {
  const sum: ChecksRun = { set_up: true, clients: 0, checked: 0, unreadable: 0, recent: 0, not_reached: 0, new_alerts: 0, proposals: 0, sent: 0, send_failed: 0, errors: 0 };
  const started = clock();
  let missing = false;
  let clients: { id: string; tenant_id: string }[], tried: Map<string, number>;
  try {
    const [c, s] = await Promise.all([
      fetchAllRows<{ id: string; tenant_id: string }>((from, to) => svc.from("clients").select("id, tenant_id").order("id").range(from, to)),
      fetchAllRows<{ client_id: string; attempted_at: string }>((from, to) =>
        Promise.resolve(svc.from("client_snapshots").select("client_id, attempted_at").order("client_id").range(from, to)).then((r) => { if (isMissingTable(r.error)) missing = true; return r; })),
    ]);
    clients = c.rows;
    tried = new Map(s.rows.map((r) => [r.client_id, Date.parse(r.attempted_at)]));
  } catch {
    if (missing) return { ...sum, set_up: false };
    throw new Error("Could not load the clients to check.");
  }
  sum.clients = clients.length;
  const due = clients.filter((c) => now.getTime() - (tried.get(c.id) ?? 0) >= SCHEDULE_GAP_MS).sort((a, b) => (tried.get(a.id) ?? 0) - (tried.get(b.id) ?? 0));
  sum.recent = clients.length - due.length;

  await pool(due, async (c) => {
    if (clock() - started > START_WINDOW_MS) { sum.not_reached++; return; }
    try {
      const client = await getOwnedClient(svc, c.tenant_id, c.id);
      if (!client) return;
      if (!(await claimCheck(svc, c.tenant_id, c.id, now, SCHEDULE_GAP_MS))) { sum.recent++; return; }
      const r = await checkClient(svc, client, now);
      if (r.ok) sum.checked++; else sum.unreadable++;
      sum.new_alerts += r.new_alerts; sum.proposals += r.proposals;
    } catch (e) {
      if (e instanceof NotSetUpError) sum.set_up = false;
      sum.errors++;
      console.error("check failed for one client");
    }
  });

  try {
    await pool(await listDeliveryTenants(svc), async (tenantId) => {
      if (clock() - started > SEND_WINDOW_MS) return;        // the next run sends the rest
      try {
        const d = await deliverForTenant(svc, tenantId, now);
        sum.sent += d.sent; sum.send_failed += d.failed;
      } catch {
        sum.errors++;
        console.error("alert delivery failed for one agency");
      }
    });
    await tidyDeliveries(svc, now);
  } catch {
    sum.errors++;
    console.error("alert delivery could not start");
  }
  return sum;
}
