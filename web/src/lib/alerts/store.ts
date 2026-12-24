import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClientRow } from "@/lib/api";
import { computeActions } from "@/lib/actions/verdicts";
import { computeWindows, type Performance } from "@/lib/actions/data";
import { parseActionRules } from "@/lib/actions/rules";
import { buildPayload, createDecision, listDecisions } from "@/lib/decisions/store";
import type { Targets } from "@/lib/metrics";
import { loadTouched } from "@/lib/recommendations/data";
import { recommend } from "@/lib/recommendations/recommend";
import { isUnique } from "@/lib/reports/db";
import { check } from "./db";
import type { Facts, Hit, Range } from "./evaluate";
import { MAX_RULES, type Rule, type RuleInput } from "./rules";

const RULE_COLS = "id, metric, direction, value, unit, period, scope, min_spend, min_spend_unit, suggest_pause, enabled";
const ALERT_COLS = "id, rule_id, ad_id, ad_name, day, status, facts, proposal, proposal_note, created_at, closed_at, closed_by";
/** New alerts per rule and check, so one careless rule cannot fill the page. Ads that spent the most come first. */
export const MAX_ADS_PER_RULE = 30;
const REJECTED_QUIET_MS = 7 * 86_400_000;
const LIVE = ["open", "seen"];

export type AlertStatus = "open" | "seen" | "closed";
export type AlertRow = {
  id: string; rule_id: string | null; ad_id: string; ad_name: string | null; day: string; status: AlertStatus; facts: Facts;
  proposal: "none" | "sent" | "not_sent"; proposal_note: string | null; created_at: string; closed_at: string | null; closed_by: string | null;
};

/** Only the fields the browser may see. Numeric columns can come back as text. */
const toRule = (row: Record<string, unknown>): Rule => {
  const r = row as Rule;
  return {
    id: r.id, metric: r.metric, direction: r.direction, value: Number(r.value), unit: r.unit, period: r.period, scope: r.scope,
    min_spend: r.min_spend === null || r.min_spend === undefined ? null : Number(r.min_spend), min_spend_unit: r.min_spend_unit, suggest_pause: r.suggest_pause, enabled: r.enabled,
  };
};

export async function listRules(db: SupabaseClient, clientId: string): Promise<Rule[]> {
  const { data, error } = await db.from("alert_rules").select(RULE_COLS).eq("client_id", clientId).order("created_at", { ascending: true }).limit(MAX_RULES);
  check(error, "Could not load the rules.");
  return ((data ?? []) as Record<string, unknown>[]).map(toRule);
}

/** Service role only; the caller has checked the role. null when the client already has the most rules allowed. */
export async function createRule(svc: SupabaseClient, i: { tenantId: string; clientId: string; userId: string }, rule: RuleInput): Promise<Rule | null> {
  if ((await listRules(svc, i.clientId)).length >= MAX_RULES) return null;
  const now = new Date().toISOString();
  const { data, error } = await svc.from("alert_rules").insert({ ...rule, tenant_id: i.tenantId, client_id: i.clientId, created_by: i.userId, created_at: now, updated_at: now }).select(RULE_COLS).single();
  if (error && /alert_rules_limit/.test(error.message ?? "")) return null;
  check(error, "Could not save the rule.");
  return toRule(data as Record<string, unknown>);
}

/** null when this client has no such rule. A changed rule starts fresh: its alerts are closed, and the next check decides again. */
export async function updateRule(svc: SupabaseClient, clientId: string, ruleId: string, rule: RuleInput): Promise<Rule | null> {
  if (!(await listRules(svc, clientId)).some((r) => r.id === ruleId)) return null;
  const { data, error } = await svc.from("alert_rules").update({ ...rule, updated_at: new Date().toISOString() }).eq("id", ruleId).eq("client_id", clientId).select(RULE_COLS);
  check(error, "Could not save the rule.");
  const row = ((data ?? []) as Record<string, unknown>[])[0];
  if (!row) return null;
  await closeRuleAlerts(svc, clientId, ruleId);
  return toRule(row);
}

export async function deleteRule(svc: SupabaseClient, clientId: string, ruleId: string): Promise<boolean> {
  if (!(await listRules(svc, clientId)).some((r) => r.id === ruleId)) return false;
  await closeRuleAlerts(svc, clientId, ruleId);          // before the delete, which empties rule_id
  const { error } = await svc.from("alert_rules").delete().eq("id", ruleId).eq("client_id", clientId);
  check(error, "Could not delete the rule.");
  return true;
}

async function closeRuleAlerts(svc: SupabaseClient, clientId: string, ruleId: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await svc.from("alerts").update({ status: "closed", closed_at: now, closed_by: "rule", updated_at: now }).eq("client_id", clientId).eq("rule_id", ruleId).in("status", LIVE);
  check(error, "Could not close the alerts of this rule.");
  await recount(svc, clientId);
}

/** Newest first: everything still open, and what was closed lately. */
export async function listAlerts(db: SupabaseClient, clientId: string): Promise<AlertRow[]> {
  const load = (statuses: string[], limit: number) => db.from("alerts").select(ALERT_COLS).eq("client_id", clientId).in("status", statuses).order("created_at", { ascending: false }).limit(limit);
  const [live, closed] = await Promise.all([load(LIVE, 200), load(["closed"], 20)]);
  check(live.error ?? closed.error, "Could not load the alerts.");
  return [...((live.data ?? []) as AlertRow[]), ...((closed.data ?? []) as AlertRow[])];
}

/** The number on the Clients page. "Seen" alerts no longer ask for attention. Never fails the caller. */
export async function recount(svc: SupabaseClient, clientId: string): Promise<number> {
  const { data, error } = await svc.from("alerts").select("id").eq("client_id", clientId).eq("status", "open").limit(1000);
  if (error) return 0;
  const n = ((data ?? []) as unknown[]).length;
  const saved = await svc.from("client_snapshots").update({ open_alerts: n }).eq("client_id", clientId);
  if (saved.error) console.error("open alert count was not saved");
  return n;
}

/** Marks alerts as seen or closed by a person. `id` null means every new alert of this client. Returns how many changed. */
export async function setAlertStatus(svc: SupabaseClient, clientId: string, id: string | null, status: "seen" | "closed"): Promise<number> {
  const now = new Date().toISOString();
  let q = svc.from("alerts").update({ status, updated_at: now, ...(status === "closed" ? { closed_at: now, closed_by: "user" } : {}) }).eq("client_id", clientId).in("status", status === "seen" ? ["open"] : LIVE);
  if (id !== null) q = q.eq("id", id);
  const { data, error } = await q.select("id");
  check(error, "Could not save this.");
  await recount(svc, clientId);
  return ((data ?? []) as unknown[]).length;
}

type Created = AlertRow & { rule: Rule };
const key = (ruleId: string | null, adId: string) => `${ruleId}|${adId}`;

/**
 * Makes the alerts agree with what the rules match now. `hits` holds one entry per enabled rule; null means its numbers could
 * not be read, and then its alerts stay as they are.
 */
export async function syncAlerts(svc: SupabaseClient, client: ClientRow, rules: Rule[], hits: Map<string, Hit[] | null>, day: string, now: Date): Promise<{ created: Created[]; closed: number }> {
  const load = () => svc.from("alerts").select(ALERT_COLS).eq("client_id", client.id);
  const [live, today] = await Promise.all([load().in("status", LIVE).limit(1000), load().eq("day", day).limit(1000)]);
  check(live.error ?? today.error, "Could not load the alerts.");
  const todays = new Map(((today.data ?? []) as AlertRow[]).map((a) => [key(a.rule_id, a.ad_id), a]));
  const nowIso = now.toISOString();
  const fresh: { rule: Rule; hit: Hit }[] = [], reopen: { row: AlertRow; hit: Hit }[] = [];
  const firing = new Set<string>(), unknown = new Set<string>();

  for (const rule of rules) {
    const list = hits.get(rule.id) ?? null;
    if (list === null) { unknown.add(rule.id); continue; }
    let added = 0;
    for (const hit of list) {
      const k = key(rule.id, hit.ad_id);
      if (firing.has(k)) continue;
      firing.add(k);
      const row = todays.get(k);
      if (!row) { if (added++ < MAX_ADS_PER_RULE) fresh.push({ rule, hit }); }
      else if (row.status === "closed" && (row.closed_by === "condition" || row.closed_by === "rule")) reopen.push({ row, hit });
    }
  }

  const created: Created[] = [];
  const record = ({ rule, hit }: { rule: Rule; hit: Hit }) => ({
    tenant_id: client.tenant_id, client_id: client.id, rule_id: rule.id, ad_id: hit.ad_id, ad_name: hit.ad_name?.replace(/\u0000/g, "").slice(0, 200).replace(/[\ud800-\udbff]$/, "") ?? null, day,
    status: "open", facts: hit.facts, proposal: "none", proposal_note: null, notify: client.is_demo === true ? "taken" : "waiting", created_at: nowIso, updated_at: nowIso, closed_at: null, closed_by: null,
  });
  const byRule = new Map(rules.map((r) => [r.id, r]));
  const keep = (rows: unknown) => { for (const r of (rows ?? []) as AlertRow[]) created.push({ ...r, rule: byRule.get(r.rule_id!)! }); };
  if (fresh.length > 0) {
    const all = await svc.from("alerts").insert(fresh.map(record)).select(ALERT_COLS);
    if (!all.error) keep(all.data);
    else {
      // Another check was faster with one of them, or a rule was deleted meanwhile: save the others one by one.
      for (const f of fresh) {
        const r = await svc.from("alerts").insert(record(f)).select(ALERT_COLS);
        if (!r.error) keep(r.data);
        else if (!isUnique(r.error) && r.error.code !== "23503") check(r.error, "Could not save an alert.");
      }
    }
  }

  const close: Record<"condition" | "newer" | "rule", string[]> = { condition: [], newer: [], rule: [] };
  for (const a of (live.data ?? []) as AlertRow[]) {
    if (a.rule_id !== null && unknown.has(a.rule_id)) continue;
    if (a.rule_id === null || !byRule.has(a.rule_id)) close.rule.push(a.id);
    else if (!firing.has(key(a.rule_id, a.ad_id))) close.condition.push(a.id);
    else if (a.day < day) close.newer.push(a.id);
  }
  let closed = 0;
  for (const [closed_by, ids] of Object.entries(close)) {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await svc.from("alerts").update({ status: "closed", closed_at: nowIso, closed_by, updated_at: nowIso }).eq("client_id", client.id).in("id", ids.slice(i, i + 100)).in("status", LIVE).select("id");
      check(error, "Could not close alerts.");
      closed += ((data ?? []) as unknown[]).length;
    }
  }
  // It came back the same day: the same alert opens again, without a second message. After the rule was changed it is news again.
  await Promise.all(reopen.slice(0, 100).map(async ({ row, hit }) => {
    const { error } = await svc.from("alerts").update({ status: "open", facts: hit.facts, closed_at: null, closed_by: null, updated_at: nowIso, ...(row.closed_by === "rule" && client.is_demo !== true ? { notify: "waiting" } : {}) })
      .eq("id", row.id).eq("client_id", client.id).eq("status", "closed");
    check(error, "Could not reopen an alert.");
  }));
  return { created, closed };
}

/**
 * "Suggest pausing". Goes through the same steps as the Today page: the app's own verdict must say pause, with its confidence,
 * cooldown and per-run limits, and the result is a pending proposal an owner still has to approve. Tried once per new alert.
 */
export async function proposePauses(svc: SupabaseClient, client: ClientRow, created: Created[], get: (r: Range) => Promise<Performance>, targets: Targets, today: string, now: Date): Promise<number> {
  const wanted = created.filter((a) => a.rule.suggest_pause && a.ad_id !== "");
  if (wanted.length === 0) return 0;
  const rules = parseActionRules(client.action_rules);
  const windows = computeWindows(rules.window_days, today);
  const [recent, previous, touched, decisions] = await Promise.all([
    get(windows.recent), get(windows.previous), loadTouched(svc, client.id, now.getTime()), listDecisions(svc, client.id, { now }),
  ]);
  const currency = recent.currency || client.currency;
  const actions = computeActions({ type: client.business_type, recent: recent.rows, previous: previous.rows, rules, targets, currency });
  const recs = new Map(recommend({ actions, rules, touched, now: now.getTime() }).recommendations.map((r) => [r.ad_id, r]));

  const propose = async (adId: string): Promise<string | null> => {
    const rec = recs.get(adId), ad = actions.find((x) => x.ad_id === adId);
    if (!rec || !ad) return "Pausing was not suggested, because this ad has no numbers for the period the app judges ads on.";
    if (rec.action === "reduce") return "Pausing was not suggested. The app would lower the budget of this ad instead. See Today.";
    if (rec.action !== "pause") return `Pausing was not suggested. ${rec.hold_reason ?? "The app's own check does not call for a pause."}`;
    if (decisions.some((d) => d.ad_id === adId && d.kind === "pause" && d.status === "rejected" && now.getTime() - Date.parse(d.rejected_at ?? "") < REJECTED_QUIET_MS)) {
      return "Pausing was not suggested again, because it was rejected in the last 7 days.";
    }
    const built = buildPayload(ad, "pause", { currency, windowDays: rules.window_days, now });
    if (!built.ok) return built.error;
    const r = await createDecision(svc, { tenantId: client.tenant_id, clientId: client.id, userId: null, payload: built.payload, hash: built.hash, now });
    return r.ok ? null : r.error;
  };
  let sent = 0;
  const done = new Map<string, string | null>();          // two rules can match the same ad
  for (const a of wanted) {
    if (!done.has(a.ad_id)) done.set(a.ad_id, await propose(a.ad_id));
    const note = done.get(a.ad_id) ?? null;
    if (note === null) sent++;
    const { error } = await svc.from("alerts").update({ proposal: note === null ? "sent" : "not_sent", proposal_note: note?.slice(0, 300) ?? null }).eq("id", a.id).eq("client_id", client.id);
    if (error) console.error("alert proposal note was not saved");
  }
  return sent;
}
